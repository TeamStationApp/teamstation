import assert from 'node:assert/strict'
import { mock } from 'node:test'

import { expect } from 'chai'
import {
  asArray,
  asBoolean,
  asEither,
  asNull,
  asNumber,
  asObject,
  asOptional,
  asString
} from 'cleaners'
import type { Request, Response, Router } from 'express'
import type { CompiledQuery } from 'kysely'
import { afterEach, describe, it } from 'mocha'

import { asTimedBlackouts } from '../../common/blackouts'
import {
  asDoubleheaders,
  asGameWeekPart,
  asScheduleSetup
} from '../../common/divisionScheduling'
import { conflict, forbidden } from '../../common/errors'
import { WINDOW_PRACTICE } from '../../common/practiceSettings'
import { asFieldSize } from '../../common/venues'
import { withQueryReplies } from '../../test/queryReplies'
import { type StoredRow, venueClaimsStore } from '../../test/venueClaimsStore'
import * as rights from '../groups/rights'
import type { GooglePlaces } from '../location/googlePlaces'
import * as practice from '../scheduler/practiceSettings'
import * as setup from '../scheduler/setup'
import * as warnings from '../venues/fieldWarnings'
import * as windows from '../venues/leagueFieldWindows'
import type { ClaimRow } from '../venues/ownership'
import * as venueNotices from '../venues/venueNotices'
import { schedulingSetupRoutes } from './schedulingSetup'

const admin = { userId: 'owner', isAdmin: false, scopes: [] }
const url = '/leagues/league/fields/field/league-hours'
const empty = {
  fieldId: 'field',
  windows: null,
  blackouts: [],
  timedBlackouts: []
}

async function request(
  router: Router,
  method: string,
  body?: unknown,
  signedIn = true,
  path = url
): Promise<unknown> {
  return await new Promise((resolve, reject) => {
    router(
      {
        url: path,
        query: Object.fromEntries(new URL(path, 'http://demo').searchParams),
        method,
        body,
        headers: {},
        actor: signedIn ? admin : undefined
      } as unknown as Request,
      { locals: {}, json: resolve } as unknown as Response,
      reject
    )
  })
}

/**
 * How an installed app reads a setup: the `asScheduleSetup` it was built
 * with, which requires each division's `exhibitionTeams` and each team's
 * `exhibition`.
 */
const asBaseScheduleStamp = (raw: unknown): string | null | undefined =>
  raw === undefined ? undefined : asEither(asNull, asString)(raw)
const asBaseWireSetupDivision = asObject({
  changedAt: asBaseScheduleStamp,
  sentAt: asBaseScheduleStamp,
  id: asString,
  name: asString,
  year: asNumber,
  timezone: asString,
  participants: asNumber,
  exhibitionTeams: asNumber,
  teams: asArray(
    asObject({ id: asString, name: asString, exhibition: asBoolean })
  ),
  saved: asBoolean,
  settings: asObject({
    fieldIds: asOptional(asArray(asString), []),
    fieldSize: asFieldSize,
    gameMinutes: asNumber,
    bufferMinutes: asNumber,
    regularGames: asNumber,
    exhibitionGames: asNumber,
    doubleheaders: asDoubleheaders,
    maxGamesOnWeekdays: asOptional(asNumber, 1),
    maxGamesOnWeekend: asOptional(asNumber, 1),
    preferGameOn: asOptional(asGameWeekPart, 'weekend'),
    startsOn: asString,
    endsOn: asString,
    blackouts: asArray(asString),
    timedBlackouts: asOptional(asTimedBlackouts, []),
    windows: asArray(
      asObject({
        from: asString,
        until: asOptional(asString),
        hours: asArray(
          asObject({ weekday: asNumber, start: asString, end: asString })
        )
      })
    )
  }),
  divisionDates: asOptional(asObject({ startsOn: asString, endsOn: asString }))
})
const asBaseScheduleSetup = asObject({
  avoidHeadCoachConflicts: asOptional(asBoolean, true),
  leagueId: asString,
  divisionIds: asArray(asString),
  fieldIds: asArray(asString),
  addedFieldIds: asOptional(asArray(asString), []),
  divisions: asArray(asBaseWireSetupDivision),
  fields: asArray(
    asObject({
      id: asString,
      name: asString,
      venueId: asString,
      venueName: asString,
      sizes: asArray(asFieldSize),
      startsOn: asEither(asNull, asString),
      endsOn: asEither(asNull, asString),
      deleted: asBoolean,
      ours: asBoolean,
      ownerNames: asArray(asString),
      byVenue: asOptional(asBoolean, false)
    })
  )
})

describe('a league’s schedule setup, as installed apps read it', () => {
  afterEach(() => {
    mock.restoreAll()
  })
  it('answers the flagged count and each team’s flag to a read and to the head-coach save, which this app leaves out', async () => {
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    /** One division of three teams, one flagged. */
    const rows = ({ sql }: CompiledQuery): unknown[] => {
      if (sql.includes('from "divisions"'))
        return [
          {
            id: 'div_a',
            name: 'Majors',
            year: 2027,
            timezone: 'America/Los_Angeles',
            league_id: 'league',
            starts_on: '2027-03-01',
            ends_on: '2027-06-30'
          }
        ]
      const ids = ['tem_a', 'tem_b', 'tem_x']
      if (sql.includes('from "division_teams"'))
        return ids.map(id => ({ division_id: 'div_a', team_id: id }))
      if (sql.includes('from "division_team_flags"'))
        return [{ division_id: 'div_a', team_id: 'tem_x' }]
      if (sql.includes('from "teams"'))
        return ids.map(id => ({ id, name: `Demo ${id}`, kind: 'team' }))
      return []
    }
    const path = '/leagues/league/schedule-setup'
    await withQueryReplies(rows, async db => {
      const router = schedulingSetupRoutes(db)
      for (const [method, body] of [
        ['GET', undefined],
        [
          'PUT',
          { divisionIds: [], fieldIds: [], avoidHeadCoachConflicts: false }
        ]
      ] as const) {
        // As it crosses the wire.
        const sent: unknown = JSON.parse(
          JSON.stringify(await request(router, method, body, true, path))
        )
        const [older] = asBaseScheduleSetup(sent).divisions
        expect(older, method).deep.includes({
          participants: 3,
          exhibitionTeams: 1
        })
        expect(older.teams.map(team => team.exhibition)).deep.equals([
          false,
          false,
          true
        ])
        const [current] = asScheduleSetup(sent).divisions
        expect(current.participants).equals(3)
        expect(current).not.have.property('exhibitionTeams')
        expect(current.teams[2]).deep.equals({
          id: 'tem_x',
          name: 'Demo tem_x'
        })
      }
    })
  })
})

describe('a league’s schedule setup by season', () => {
  afterEach(() => {
    mock.restoreAll()
  })
  const path = '/leagues/league/schedule-setup'
  const run = {
    leagues: [{ leagueId: 'other', seasonId: 'szn_o' }],
    groups: [],
    countInBoth: true
  }

  it('reads the season asked for, `none` for no season, or every division, and prunes the run against it', async () => {
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    const read = mock.method(setup, 'scheduleSetup', async () => ({
      crossSchedule: run
    }))
    const prune = mock.method(setup, 'readableCrossSchedule', async () => ({
      ...run,
      leagues: []
    }))
    await withQueryReplies([], async db => {
      const router = schedulingSetupRoutes(db)
      for (const [query, seasonId] of [
        ['', undefined],
        ['?seasonId=szn_a', 'szn_a'],
        ['?seasonId=none', null]
      ] as const) {
        expect(
          await request(router, 'GET', undefined, true, path + query)
        ).deep.equals({
          crossSchedule: { ...run, leagues: [] },
          leftLeagueIds: ['other']
        })
        expect(read.mock.calls.at(-1)!.arguments.slice(1, 3)).deep.equals([
          'league',
          { seasonId }
        ])
        expect(prune.mock.calls.at(-1)!.arguments.slice(1)).deep.equals([
          admin,
          'league',
          run,
          seasonId
        ])
      }
      for (const bad of ['sea_a', '', 'null'])
        await assert.rejects(
          request(router, 'GET', undefined, true, `${path}?seasonId=${bad}`),
          { status: 400, message: 'Choose a season of this league.' }
        )
    })
    expect(read.mock.callCount()).equals(3)
  })

  it('saves the run alone, and answers no run to any other save', async () => {
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    const saveRun = mock.method(
      setup,
      'saveCrossSchedule',
      async (
        _db: unknown,
        _actor: unknown,
        _leagueId: string,
        value: unknown
      ) => value
    )
    const save = mock.method(setup, 'saveScheduleSetup', async () => ({
      leagueId: 'league',
      crossSchedule: run
    }))
    await withQueryReplies([], async db => {
      const router = schedulingSetupRoutes(db)
      expect(
        await request(router, 'PUT', { crossSchedule: run }, true, path)
      ).deep.equals({ crossSchedule: run })
      expect(save.mock.callCount()).equals(0)
      const choice = { avoidHeadCoachConflicts: false, seasonId: 'szn_a' }
      expect(await request(router, 'PUT', choice, true, path)).deep.equals({
        leagueId: 'league'
      })
      expect(save.mock.calls[0].arguments[2]).deep.equals(choice)
      expect(saveRun.mock.callCount()).equals(1)
      await request(
        router,
        'PUT',
        { crossSchedule: run, seasonId: 'szn_a' },
        true,
        path
      )
      expect(
        saveRun.mock.calls.map(call => call.arguments.slice(1))
      ).deep.equals([
        [admin, 'league', run, undefined],
        [admin, 'league', run, 'szn_a']
      ])
    })
  })
})

describe('league field hours HTTP routes', () => {
  afterEach(() => {
    mock.restoreAll()
  })
  it('returns defaults and saved hours for live fields to the league administrator', async () => {
    const known = { ...empty, blackouts: ['2027-03-09'] }
    const read = mock.method(
      windows,
      'leagueFieldWindowsOf',
      async () => new Map<string, typeof known>()
    )
    const access = mock.method(
      rights,
      'requireGroupAdmin',
      async () => undefined
    )
    await withQueryReplies(
      [
        ['from "venue_fields"', [{ id: 'field' }]],
        ['from "venue_fields"', [{ id: 'field' }]],
        ['from "venue_fields"', []]
      ],
      async db => {
        const router = schedulingSetupRoutes(db)
        expect(await request(router, 'GET')).deep.equals(empty)
        read.mock.mockImplementation(async () => new Map([['field', known]]))
        expect(await request(router, 'GET')).deep.equals(known)
        expect(read.mock.calls[0].arguments.slice(1)).deep.equals([
          'league',
          ['field']
        ])
        expect(access.mock.calls[0].arguments.slice(1)).deep.equals([
          admin,
          { kind: 'league', id: 'league' }
        ])
        await assert.rejects(request(router, 'GET'), { code: 'notFound' })
        access.mock.mockImplementation(async () => {
          throw forbidden()
        })
        await assert.rejects(request(router, 'GET'), { code: 'forbidden' })
        await assert.rejects(request(router, 'GET', undefined, false), {
          code: 'unauthorized'
        })
      }
    )
  })
  it('passes the caller’s update through the service and refreshes field warnings', async () => {
    const clock = { now: () => new Date('2027-01-01T00:00:00Z') }
    const edit = { windows: [], blackouts: ['2027-03-09'], timedBlackouts: [] }
    const refreshed = mock.method(
      warnings,
      'refreshFieldWarnings',
      async () => undefined
    )
    const respond: typeof windows.saveLeagueFieldWindows = async (
      db,
      _actor,
      _league,
      _field,
      _body,
      _clock,
      changed
    ) => {
      await changed?.(db, ['field'])
      return { fieldId: 'field', ...edit }
    }
    const save = mock.method(windows, 'saveLeagueFieldWindows', respond)
    await withQueryReplies([], async db => {
      const router = schedulingSetupRoutes(db, { clock })
      expect(await request(router, 'PUT', edit)).deep.equals({
        fieldId: 'field',
        ...edit
      })
      expect(save.mock.calls[0].arguments.slice(1, 6)).deep.equals([
        admin,
        'league',
        'field',
        edit,
        clock
      ])
      expect(refreshed.mock.calls[0].arguments.slice(1)).deep.equals([
        ['field'],
        clock
      ])
      await assert.rejects(request(router, 'PUT', edit, false), {
        code: 'unauthorized'
      })
    })
  })
})

describe('opening a league’s times for a field', () => {
  const now = new Date('2027-03-01T12:00:00Z')
  const clock = { now: () => now }
  afterEach(() => {
    mock.restoreAll()
  })
  /** `league`'s claim, filed `days` ago, approved or still pending. */
  const claim = (
    league: string,
    status: 'approved' | 'pending',
    days: number,
    kind: 'claim' | 'coOwner' = 'claim'
  ): ClaimRow => {
    const requested = new Date(+now - days * 86400000)
    return {
      id: `vcl_${league}`,
      venue_id: 'venue',
      league_id: league,
      kind,
      requested_by: 'usr',
      status,
      requested_at: requested,
      approves_at: new Date(+requested + 7 * 86400000),
      decided_by: null,
      decided_at: null
    }
  }
  /** The opening POST's answers to `league`'s admin, and what it stored. */
  async function open(
    claims: ClaimRow[],
    rows: Record<string, StoredRow> = {},
    times = 1
  ): Promise<{
    answers: Array<Record<string, unknown>>
    store: ReturnType<typeof venueClaimsStore>
    refreshed: number
  }> {
    // A mock of a mocked method restores to the first mock: start clean.
    mock.restoreAll()
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    const refreshed = mock.method(
      warnings,
      'refreshFieldWarnings',
      async () => undefined
    )
    mock.method(venueNotices, 'noticeClaimDecided', async () => undefined)
    const store = venueClaimsStore(now, claims, rows)
    const answers: Array<Record<string, unknown>> = []
    await withQueryReplies(store.reply, async db => {
      const router = schedulingSetupRoutes(db, { clock })
      for (let i = 0; i < times; i++)
        answers.push(
          (await request(router, 'POST', undefined, true, url)) as Record<
            string,
            unknown
          >
        )
    })
    return { answers, store, refreshed: refreshed.mock.callCount() }
  }
  /** The owners' times, from the day the field opens to the day it closes. */
  const copied = [
    {
      from: '2027-03-01',
      until: '2027-06-30',
      hours: [{ weekday: 6, start: '08:00', end: '19:00' }]
    }
  ]

  it('stores a copy of the owners’ times once for a league that does not own the venue, and answers it to both openings', async () => {
    const { answers, store, refreshed } = await open(
      [claim('lea_own', 'approved', 30)],
      {},
      2
    )
    expect(answers[0]).deep.equals({
      fieldId: 'field',
      windows: copied,
      blackouts: ['2027-04-03'],
      timedBlackouts: [],
      stored: true,
      usesFieldTimes: false
    })
    expect(answers[1]).deep.equals({ ...answers[0], stored: false })
    expect(store.log.filter(line => line.startsWith('copied'))).deep.equals([
      'copied league'
    ])
    // The field's warnings follow the league's new times once.
    expect(refreshed).equals(1)
    // The venue's key, then the league's, before anything is read.
    expect(store.log.slice(0, 2)).deep.equals([
      'lock venue:venue',
      'lock schedule-league:league schedule-setup:league'
    ])
  })

  it('settles a matured claim that ends the caller’s keeping, freezing its row before it reads the role', async () => {
    const narrowing = {
      windows: [
        {
          from: '0001-01-01',
          hours: [{ weekday: 6, start: '10:00', end: '12:00' }]
        }
      ],
      blackouts: [],
      timed_blackouts: []
    }
    const { answers, store } = await open(
      [claim('league', 'pending', 2), claim('lea_co', 'pending', 8, 'coOwner')],
      { league: narrowing }
    )
    expect(store.log).deep.equals([
      'lock venue:venue',
      'lock schedule-league:league schedule-setup:league',
      'lock venue:venue',
      'settle',
      'claims read',
      'froze league',
      'claims read'
    ])
    expect(answers[0]).deep.includes({
      stored: false,
      usesFieldTimes: false,
      windows: [
        {
          from: '2027-03-01',
          until: '2027-06-30',
          hours: [{ weekday: 6, start: '10:00', end: '12:00' }]
        }
      ],
      blackouts: ['2027-04-03']
    })
  })

  it('fills a league’s row of null windows with the owners’ times whole, its own blackouts with theirs, for a league that does not keep the field’s times, and leaves the first claimant’s', async () => {
    const blank = {
      windows: null,
      blackouts: ['2027-05-01'],
      timed_blackouts: []
    }
    const filled = await open([claim('lea_own', 'approved', 30)], {
      league: blank
    })
    expect(filled.answers[0]).deep.includes({
      windows: copied,
      blackouts: ['2027-04-03', '2027-05-01'],
      stored: true,
      usesFieldTimes: false
    })
    const kept = await open([claim('league', 'pending', 2)], { league: blank })
    expect(kept.answers[0]).deep.includes({
      windows: null,
      blackouts: ['2027-05-01'],
      stored: false,
      usesFieldTimes: true
    })
    expect(kept.refreshed).equals(0)
  })

  it('stores nothing for a league that keeps the field’s times or has windows, and says which leagues keep them', async () => {
    const own = { windows: [], blackouts: [], timed_blackouts: [] }
    const cases: Array<[ClaimRow[], Record<string, StoredRow>, boolean]> = [
      // An owner, with no row and with one.
      [[claim('league', 'approved', 30)], {}, true],
      [[claim('league', 'approved', 30)], { league: own }, true],
      // The first pending claimant while no claim counts.
      [[claim('league', 'pending', 2)], {}, true],
      // A later claimant, and a league with windows of its own.
      [
        [claim('lea_own', 'pending', 3), claim('league', 'pending', 2)],
        { league: own },
        false
      ],
      [[claim('lea_own', 'approved', 30)], { league: own }, false]
    ]
    for (const [claims, rows, keeps] of cases) {
      const { answers, store } = await open(claims, rows)
      expect(answers[0]).deep.includes({ stored: false, usesFieldTimes: keeps })
      expect(store.log.some(line => /copied|filled/.test(line))).equals(false)
    }
    const { answers } = await open([claim('league', 'pending', 2)])
    expect(answers[0]).deep.equals({
      fieldId: 'field',
      windows: null,
      blackouts: [],
      timedBlackouts: [],
      stored: false,
      usesFieldTimes: true
    })
  })

  it('refuses a caller who does not run the league', async () => {
    mock.method(rights, 'requireGroupAdmin', async () => {
      throw forbidden()
    })
    await withQueryReplies([], async db => {
      await assert.rejects(
        request(schedulingSetupRoutes(db), 'POST', undefined, true, url),
        { code: 'forbidden' }
      )
    })
  })

  it('passes the role a save was opened with through, and answers the conflict when it changed', async () => {
    const body = { ...empty, usesFieldTimes: false }
    const save = mock.method(windows, 'saveLeagueFieldWindows', async () => {
      throw conflict('Open them again')
    })
    await withQueryReplies([], async db => {
      await assert.rejects(request(schedulingSetupRoutes(db), 'PUT', body), {
        code: 'conflict'
      })
    })
    expect(save.mock.calls[0].arguments[4]).deep.equals(body)
  })
})

describe('division practice settings HTTP routes', () => {
  afterEach(() => {
    mock.restoreAll()
  })
  it('authenticates reads and sends the submitted settings and actor to the write service', async () => {
    const path = '/divisions/division/practice-settings'
    const own = { practiceMinutes: 120, sameSlot: false, shareTeams: 2 }
    const window = {
      from: '2027-02-02',
      until: '2027-03-06',
      hours: [],
      weekdayPractices: 1,
      weekendPractices: 0
    }
    const settings = {
      fieldIds: [],
      blocks: [
        { ...window, ...own },
        {
          ...window,
          from: '2027-03-07',
          until: '2027-04-03',
          ...WINDOW_PRACTICE
        }
      ],
      blackouts: [],
      timedBlackouts: [],
      teamPreferences: {}
    }
    const check = mock.method(
      rights,
      'requireGroupAdmin',
      async () => undefined
    )
    mock.method(practice, 'practiceSettingsOf', async () => settings)
    const save = mock.method(
      practice,
      'savePracticeSettings',
      async () => settings
    )
    await withQueryReplies(
      [['from "divisions"', [{ id: 'division', league_id: 'league' }]]],
      async db => {
        const router = schedulingSetupRoutes(db)
        expect(await request(router, 'GET', undefined, true, path)).deep.equals(
          // An older app reads its first window's values for the division.
          { ...settings, ...own, selectedFields: [] }
        )
        expect(check.mock.calls[0].arguments.slice(1)).deep.equals([
          admin,
          { kind: 'league', id: 'league' }
        ])
        expect(await request(router, 'PUT', settings, true, path)).deep.equals({
          ...settings,
          ...own
        })
        expect(save.mock.calls[0].arguments.slice(1, 4)).deep.equals([
          admin,
          'division',
          settings
        ])
        await assert.rejects(request(router, 'GET', undefined, false, path))
        await assert.rejects(request(router, 'PUT', settings, false, path))
      }
    )
  })
})

/** A league's use of a venue it does not own, as the route's world holds it. */
interface UseWorld {
  /** The venue's live fields, in its order; none for an unknown venue. */
  venueFields: string[] | null
  added: string[]
  run: string[]
  /** Whether the league's claim on the venue counts. */
  owns?: boolean
  divisions?: number
  /** The league has never saved a setup. */
  unset?: boolean
}

/** What the route wrote, and every statement it made, by its start. */
interface UseWrites {
  statements: string[]
  row?: Record<string, unknown>
  cuts: Array<{ table: string; dropped: unknown }>
}

/** The columns an insert sets, by name. */
function inserted(query: CompiledQuery): Record<string, unknown> {
  const columns = /\(([^)]+)\) values/.exec(query.sql)![1]
  return Object.fromEntries(
    columns
      .split(', ')
      .map((name, i) => [name.replaceAll('"', ''), query.parameters[i]])
  )
}

describe('a league’s use of a venue it does not own', () => {
  const path = '/leagues/league/venues/ven_harbor/use'
  const now = new Date('2027-01-01T00:00:00Z')
  const clock = { now: () => now }
  afterEach(() => {
    mock.restoreAll()
  })
  /** Sends `body` over `world`, answering what was written and the answer. */
  const use = async (
    world: UseWorld,
    body: unknown
  ): Promise<{ answer?: unknown; failure?: unknown; writes: UseWrites }> => {
    const writes: UseWrites = { statements: [], cuts: [] }
    let answer: unknown
    let failure: unknown
    await withQueryReplies(
      query => {
        const { sql } = query
        writes.statements.push(sql.split(' where ')[0])
        if (sql.includes('pg_advisory_xact_lock')) {
          expect(query.parameters).deep.includes(['schedule-setup:league'])
          return []
        }
        if (sql.startsWith('select * from "venue_claims"')) {
          expect(query.parameters).includes.members(['ven_harbor', 'league'])
          return world.owns === true
            ? [
                {
                  venue_id: 'ven_harbor',
                  league_id: 'league',
                  status: 'pending',
                  approves_at: new Date('2026-12-01T00:00:00Z')
                }
              ]
            : []
        }
        if (sql.includes('from "venues" left join "venue_fields"')) {
          expect(sql).includes('"venue_fields"."deleted_at" is null')
          expect(query.parameters).includes('ven_harbor')
          if (world.venueFields == null) return []
          return world.venueFields.length === 0
            ? [{ field_id: null }]
            : world.venueFields.map(id => ({ field_id: id }))
        }
        if (sql.startsWith('select "added_field_ids", "field_ids"')) {
          expect(sql).includes('where "league_id" = $1')
          return world.unset === true
            ? []
            : [{ added_field_ids: world.added, field_ids: world.run }]
        }
        if (sql.startsWith('insert into "league_schedule_setups"')) {
          expect(sql).includes('on conflict ("league_id") do update')
          writes.row = inserted(query)
          return []
        }
        if (sql.startsWith('update ')) {
          expect(sql).includes(
            '"division_id" in (select "id" from "divisions" where "league_id" = $'
          )
          // Only the divisions whose choices hold a field taken off.
          expect(sql).matches(/ and field_ids && \$3::text\[\]$/)
          expect(query.parameters[2]).deep.equals(query.parameters[0])
          writes.cuts.push({
            table: /^update "(\w+)"/.exec(sql)![1],
            dropped: query.parameters[0]
          })
          return []
        }
        if (sql.includes('from "leagues"'))
          return [{ id: 'league', name: 'Demo League' }]
        // Nothing reads the league's divisions, however many it has had.
        if (sql.includes('from "divisions"'))
          return Array.from({ length: world.divisions ?? 1 }, (_, i) => ({
            id: `division_${i}`
          }))
        throw new Error(sql)
      },
      async db => {
        await request(
          schedulingSetupRoutes(db, { clock }),
          'PUT',
          body,
          true,
          path
        ).then(
          result => {
            answer = result
          },
          (error: unknown) => {
            failure = error
          }
        )
      }
    )
    return { answer, failure, writes }
  }
  const harbor: UseWorld = {
    venueFields: ['fld_diamond', 'fld_annex'],
    added: ['fld_elsewhere'],
    run: []
  }

  it('turns fields on, one at a time, as the league’s added fields', async () => {
    const access = mock.method(
      rights,
      'requireGroupAdmin',
      async () => undefined
    )
    const { answer, writes } = await use(harbor, {
      addedFieldIds: ['fld_diamond']
    })
    expect(answer).deep.equals({
      leagueId: 'league',
      leagueName: 'Demo League',
      fieldIds: ['fld_diamond']
    })
    expect(access.mock.calls[0].arguments.slice(1)).deep.equals([
      admin,
      { kind: 'league', id: 'league' }
    ])
    expect(writes.row).deep.include({
      league_id: 'league',
      added_field_ids: ['fld_elsewhere', 'fld_diamond'],
      field_ids: [],
      updated_at: now
    })
    expect(writes.cuts).deep.equals([])
    // A league that has never saved a setup starts one with the field.
    const first = await use(
      { ...harbor, unset: true },
      { addedFieldIds: ['fld_annex'] }
    )
    expect(first.writes.row).deep.include({
      added_field_ids: ['fld_annex'],
      field_ids: []
    })
    const both = await use(harbor, {
      addedFieldIds: ['fld_annex', 'fld_diamond']
    })
    // In the venue's order, whatever order they were sent in.
    expect(both.answer).deep.include({ fieldIds: ['fld_diamond', 'fld_annex'] })
    expect(both.writes.row?.added_field_ids).deep.equals([
      'fld_elsewhere',
      'fld_diamond',
      'fld_annex'
    ])
    // A field listed already is listed once.
    const again = await use(
      { ...harbor, added: ['fld_elsewhere', 'fld_diamond'] },
      { addedFieldIds: ['fld_diamond'] }
    )
    expect(again.writes.row?.added_field_ids).deep.equals([
      'fld_elsewhere',
      'fld_diamond'
    ])
  })

  it('leaves every other field of the venue as the league has it, so a field listed after a screen read survives another field’s switch', async () => {
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    // The annex joined the list after the screen read the venue unused.
    const on = await use(
      { ...harbor, added: ['fld_annex'] },
      { addedFieldIds: ['fld_diamond'] }
    )
    expect(on.answer).deep.include({ fieldIds: ['fld_diamond', 'fld_annex'] })
    expect(on.writes.row?.added_field_ids).deep.equals([
      'fld_annex',
      'fld_diamond'
    ])
    const off = await use(
      { ...harbor, added: ['fld_annex', 'fld_diamond'] },
      { removedFieldIds: ['fld_diamond'] }
    )
    expect(off.answer).deep.include({ fieldIds: ['fld_annex'] })
    expect(off.writes.row?.added_field_ids).deep.equals(['fld_annex'])
    expect(off.writes.cuts.map(cut => cut.dropped)).deep.equals([
      ['fld_diamond'],
      ['fld_diamond']
    ])
    // A field in the run's choice alone stays there, and reads used.
    const run = await use(
      { ...harbor, added: [], run: ['fld_annex'] },
      { addedFieldIds: ['fld_diamond'] }
    )
    expect(run.answer).deep.include({ fieldIds: ['fld_diamond', 'fld_annex'] })
    expect(run.writes.row).deep.include({
      added_field_ids: ['fld_diamond'],
      field_ids: ['fld_annex']
    })
  })

  it('turns fields off, taking them off the run’s choice and every division’s lists in the one upsert', async () => {
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    const { answer, writes } = await use(
      {
        ...harbor,
        added: ['fld_elsewhere', 'fld_diamond'],
        // Another venue's field chosen for the run stays chosen.
        run: ['fld_annex', 'fld_elsewhere']
      },
      { removedFieldIds: ['fld_diamond', 'fld_annex'] }
    )
    expect(answer).deep.include({ fieldIds: [] })
    expect(writes.row).deep.include({
      added_field_ids: ['fld_elsewhere'],
      field_ids: ['fld_elsewhere']
    })
    expect(writes.cuts).deep.equals([
      {
        table: 'division_schedule_settings',
        dropped: ['fld_diamond', 'fld_annex']
      },
      {
        table: 'division_practice_settings',
        dropped: ['fld_diamond', 'fld_annex']
      }
    ])
    // A field neither list holds, which a division chose before the list was
    // the league's, still leaves every division's choices.
    const unlisted = await use(harbor, { removedFieldIds: ['fld_annex'] })
    expect(unlisted.writes.row?.added_field_ids).deep.equals(['fld_elsewhere'])
    expect(unlisted.writes.cuts.map(cut => cut.dropped)).deep.equals([
      ['fld_annex'],
      ['fld_annex']
    ])
  })

  it('answers the use as it stands, writing nothing, when it turns no field on or off', async () => {
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    const { answer, writes } = await use(
      { ...harbor, added: ['fld_annex'], run: ['fld_diamond'] },
      {}
    )
    expect(answer).deep.include({ fieldIds: ['fld_diamond', 'fld_annex'] })
    expect(writes.row).equals(undefined)
    expect(writes.cuts).deep.equals([])
    const unset = await use(
      { ...harbor, unset: true },
      { addedFieldIds: [], removedFieldIds: [] }
    )
    expect(unset.answer).deep.include({ fieldIds: [] })
    expect(unset.writes.row).equals(undefined)
  })

  it('makes the same statements for a league of one division and one of ten, and never reads the whole setup', async () => {
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    const read = mock.method(setup, 'scheduleSetup')
    const save = mock.method(setup, 'saveScheduleSetup')
    const off = { ...harbor, added: ['fld_diamond', 'fld_annex'] }
    const change = { removedFieldIds: ['fld_diamond'] }
    const one = await use({ ...off, divisions: 1 }, change)
    const ten = await use({ ...off, divisions: 10 }, change)
    expect(one.writes.cuts.map(cut => cut.dropped)).deep.equals([
      ['fld_diamond'],
      ['fld_diamond']
    ])
    expect(ten.writes.statements).deep.equals(one.writes.statements)
    expect(one.writes.statements).deep.equals([
      'select pg_advisory_xact_lock(hashtextextended(k, 0)) from unnest($1::text[]) as k order by k',
      'select * from "venue_claims"',
      'select "venue_fields"."id" as "field_id" from "venues" left join "venue_fields" on "venue_fields"."venue_id" = "venues"."id" and "venue_fields"."deleted_at" is null',
      'select "added_field_ids", "field_ids" from "league_schedule_setups"',
      one.writes.statements[4],
      'update "division_schedule_settings" set "field_ids" = array(select id from unnest(field_ids) as id',
      'update "division_practice_settings" set "field_ids" = array(select id from unnest(field_ids) as id',
      'select "id", "name" from "leagues"'
    ])
    expect(one.writes.statements[4]).matches(
      /^insert into "league_schedule_setups"/
    )
    expect(read.mock.callCount()).equals(0)
    expect(save.mock.callCount()).equals(0)
  })

  it('refuses another venue’s field, a deleted one, an unknown venue, a bad body and a caller who is not the league’s admin, writing nothing', async () => {
    const access = mock.method(
      rights,
      'requireGroupAdmin',
      async () => undefined
    )
    // Another venue's field, or a deleted one, turned on or off: neither is
    // among this venue's live fields.
    for (const change of [
      { addedFieldIds: ['fld_elsewhere'] },
      { removedFieldIds: ['fld_elsewhere'] },
      { addedFieldIds: ['fld_annex'], removedFieldIds: ['fld_deleted'] }
    ]) {
      const { failure, writes } = await use(harbor, change)
      expect(failure).deep.include({
        code: 'badRequest',
        message: 'Choose fields of this venue'
      })
      expect(writes.row).equals(undefined)
      expect(writes.cuts).deep.equals([])
    }
    const unknown = await use({ ...harbor, venueFields: null }, {})
    expect(unknown.failure).deep.include({ code: 'notFound' })
    // A venue with no live field has nothing to use.
    const empty = await use({ ...harbor, venueFields: [] }, {})
    expect(empty.answer).deep.include({ fieldIds: [] })
    // A list that is not one, and a field turned both on and off.
    for (const body of [
      { addedFieldIds: 'fld_diamond' },
      { addedFieldIds: ['fld_diamond'], removedFieldIds: ['fld_diamond'] }
    ]) {
      const bad = await use(harbor, body)
      expect(bad.failure).deep.include({ code: 'badRequest' })
      expect(bad.writes.statements).deep.equals([])
    }
    access.mock.mockImplementation(async () => {
      throw forbidden()
    })
    const stranger = await use(harbor, { addedFieldIds: ['fld_diamond'] })
    expect(stranger.failure).deep.include({ code: 'forbidden' })
    expect(stranger.writes.statements).deep.equals([])
  })

  it('refuses a venue whose claims count for the league, leaving its lists and its divisions’ as they were', async () => {
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    const { failure, writes } = await use(
      { ...harbor, owns: true, added: [], run: ['fld_diamond'] },
      { removedFieldIds: ['fld_diamond'] }
    )
    expect(failure).deep.include({
      code: 'conflict',
      message: 'This venue is already your league’s.'
    })
    expect(writes.row).equals(undefined)
    expect(writes.cuts).deep.equals([])
  })
})

describe('a league’s use of a Google place', () => {
  const path = '/leagues/league/places/example-park/use'
  const clock = { now: () => new Date('2027-01-01T00:00:00Z') }
  afterEach(() => {
    mock.restoreAll()
  })
  /**
   * The PUT over a registry that holds the place with one field, the league
   * owning the venue or not: the answer or the failure, and each write.
   */
  const use = async (
    owns = false,
    signedIn = true
  ): Promise<{
    answer?: unknown
    failure?: unknown
    statements: number
    writes: string[]
    lookups: number
  }> => {
    const writes: string[] = []
    let statements = 0
    let lookups = 0
    let answer: unknown
    let failure: unknown
    const places = {
      venueDetails: async () => {
        lookups++
        throw new Error('The place is registered')
      }
    } as unknown as GooglePlaces
    await withQueryReplies(
      ({ sql }) => {
        statements++
        if (/^(insert|update|delete)/.test(sql)) writes.push(sql)
        if (sql.startsWith('select "id" from "venues"'))
          return [{ id: 'ven_harbor' }]
        if (sql.startsWith('select "id" from "venue_fields"'))
          return [{ id: 'fld_main' }]
        if (sql.startsWith('select * from "venue_claims"'))
          return owns
            ? [
                {
                  league_id: 'league',
                  status: 'approved',
                  approves_at: new Date('2026-12-01T00:00:00Z')
                }
              ]
            : []
        if (sql.includes('from "venues" left join "venue_fields"'))
          return [{ field_id: 'fld_main' }]
        if (sql.includes('from "leagues"'))
          return [{ id: 'league', name: 'Demo League' }]
        return []
      },
      async db => {
        await request(
          schedulingSetupRoutes(db, { clock, places }),
          'PUT',
          undefined,
          signedIn,
          path
        ).then(
          result => {
            answer = result
          },
          (error: unknown) => {
            failure = error
          }
        )
      }
    )
    return { answer, failure, statements, writes, lookups }
  }

  it('answers the venue and the field the league now uses', async () => {
    const access = mock.method(
      rights,
      'requireGroupAdmin',
      async () => undefined
    )
    const { answer, writes } = await use()
    expect(answer).deep.equals({ venueId: 'ven_harbor', fieldId: 'fld_main' })
    expect(writes.at(-1)).includes('insert into "league_schedule_setups"')
    expect(access.mock.calls[0].arguments.slice(1)).deep.equals([
      admin,
      { kind: 'league', id: 'league' }
    ])
  })

  it('refuses a caller who does not run the league, or is not signed in, before it looks anything up', async () => {
    mock.method(rights, 'requireGroupAdmin', async () => {
      throw forbidden()
    })
    for (const [signedIn, code] of [
      [true, 'forbidden'],
      [false, 'unauthorized']
    ] as const) {
      const refused = await use(false, signedIn)
      expect(refused.failure).deep.include({ code })
      expect([refused.statements, refused.lookups]).deep.equals([0, 0])
    }
  })

  it('refuses a venue whose claim counts for the league, leaving its lists', async () => {
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    const { failure, writes } = await use(true)
    expect(failure).deep.include({
      code: 'conflict',
      message: 'This venue is already your league’s.'
    })
    expect(
      writes.filter(sql => sql.includes('league_schedule_setups'))
    ).deep.equals([])
  })
})
