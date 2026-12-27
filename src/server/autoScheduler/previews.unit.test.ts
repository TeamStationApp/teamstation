import assert from 'node:assert/strict'
import { mock } from 'node:test'

import { expect } from 'chai'
import type { CompiledQuery } from 'kysely'
import { afterEach, beforeEach, describe, it } from 'mocha'

import {
  division,
  field,
  input,
  twoLeagues
} from '../../common/autoScheduler/fixtures.test'
import type { CrossGroup } from '../../common/divisionScheduling'
import { asPreviewRun, type PreviewRun } from '../../common/schedulePreviews'
import { TEAM_TINTS } from '../../common/teamTints'
import { withQueryReplies } from '../../test/queryReplies'
import * as access from '../access'
import * as locks from '../db/advisoryLocks'
import * as rights from '../groups/rights'
import {
  currentHoldings,
  discardPreparation,
  editPreview,
  latestPreview,
  lockGameClosures,
  lockLeaguesForWrite,
  preparePreview,
  previewFor,
  previewView,
  requireRunAdmin,
  snapshotOf
} from './previews'
import * as reschedules from './reschedule'
import type { Snapshot } from './snapshot'
import * as snapshots from './snapshot'

const actor = { userId: 'usr_admin', scopes: [], isAdmin: false }
const clock = { now: () => new Date('2027-01-01') }

const group: CrossGroup = {
  id: 'grp_majors',
  name: 'Majors',
  tint: TEAM_TINTS[0],
  divisionIds: ['sea_west', 'sea_east'],
  interleagueGames: { sea_west: 2, sea_east: 3 },
  exhibition: false
}
const RUN: PreviewRun = {
  leagues: [
    { leagueId: 'lea_west', seasonId: 'szn_w', divisionIds: ['sea_west'] },
    { leagueId: 'lea_east', seasonId: 'szn_e', divisionIds: ['sea_east'] }
  ],
  groups: [group],
  countInBoth: true
}
const snapshotFor = (run?: PreviewRun): Snapshot => ({
  engine: input(),
  existing: 'workAround',
  ...(run != null && { run }),
  teamIds: null,
  knownGameIds: [],
  replaceGameIds: [],
  reschedules: [],
  teams: [],
  divisions: [],
  fields: []
})

/** Reads the person's leagues, and counts how often it is asked. */
function administers(...leagueIds: string[]): { calls: () => number } {
  const read = mock.method(access, 'adminScopes', async () => ({
    isAdmin: false,
    leagueIds: new Set(leagueIds),
    divisionIds: new Set<string>(),
    teamIds: new Set<string>()
  }))
  return { calls: () => read.mock.callCount() }
}

const NAMES: Record<string, string> = {
  lea_east: 'Eastside',
  lea_north: 'Northside'
}
const SEASONS: Record<string, string> = {
  szn_w: 'lea_west',
  szn_e: 'lea_east',
  szn_e_past: 'lea_east'
}

/** What the tables a preparation reads hold; an insert is kept in `rows`. */
function tables(
  rows: Array<Record<string, unknown>> = []
): (query: CompiledQuery) => unknown[] {
  return ({ sql, parameters }) => {
    if (sql.includes('from "leagues"')) {
      const name = NAMES[String(parameters[0])]
      return name == null ? [] : [{ name }]
    }
    if (sql.includes('from "seasons" where "league_id"'))
      return Object.entries(SEASONS)
        .filter(([, leagueId]) => leagueId === parameters[0])
        .map(([id]) => ({ id }))
    if (sql.includes('from "seasons"'))
      return parameters.map(id => ({ id, league_id: SEASONS[String(id)] }))
    if (sql.includes('from "divisions"'))
      return [
        { id: 'sea_west', season_id: 'szn_w' },
        { id: 'sea_east', season_id: 'szn_e' }
      ].filter(({ id }) => parameters.includes(id))
    if (sql.startsWith('select')) return rows
    if (sql.startsWith('insert')) rows.push({ inserted: parameters })
    return []
  }
}

describe('who may build a run', function () {
  afterEach(function () {
    mock.restoreAll()
  })

  it('reads what the person administers once for every league, and names the first they do not', async function () {
    const { calls } = administers('lea_west')
    await withQueryReplies(tables(), async db => {
      await assert.rejects(
        requireRunAdmin(db, actor, ['lea_west', 'lea_east', 'lea_north']),
        {
          status: 403,
          message: 'Only an administrator of Eastside can schedule it'
        }
      )
    })
    expect(calls()).equals(1)
  })

  it('lets in an admin of them all, and a site admin, with that one read', async function () {
    const { calls } = administers('lea_west', 'lea_east', 'lea_north')
    // No other read: there is no league to name.
    await withQueryReplies([], async db => {
      await requireRunAdmin(db, actor, ['lea_west', 'lea_east', 'lea_north'])
    })
    expect(calls()).equals(1)
    mock.restoreAll()
    mock.method(access, 'adminScopes', async () => ({
      isAdmin: true,
      leagueIds: new Set()
    }))
    await withQueryReplies([], async db => {
      await requireRunAdmin(db, actor, ['lea_anything'])
    })
  })

  it('knows no league that is not there', async function () {
    administers('lea_west')
    await withQueryReplies(tables(), async db => {
      await assert.rejects(requireRunAdmin(db, actor, ['lea_gone']), {
        status: 404
      })
    })
  })
})

describe('writing to every league of a run', function () {
  afterEach(function () {
    mock.restoreAll()
  })
  const spv = {
    id: 'spv_1',
    league_id: 'lea_west',
    status: 'open',
    mode: 'full',
    existing: 'workAround',
    created_at: new Date('2027-01-01'),
    input: { ...snapshotFor(RUN), engine: twoLeagues() },
    options: [],
    edits: { option: 0, rejectedGameKeys: [], addedGames: [] },
    blocking: null,
    published_option: null,
    published_at: null
  }

  it('takes every league’s lock at once, then reads the person’s leagues once under it', async function () {
    const lock = mock.method(locks, 'lockKeys', async () => undefined)
    const { calls } = administers('lea_west')
    await withQueryReplies(tables(), async db => {
      await db.transaction().execute(async trx => {
        await assert.rejects(
          lockLeaguesForWrite(trx, actor, ['lea_west', 'lea_east']),
          { status: 403 }
        )
      })
    })
    expect(lock.mock.calls.map(call => call.arguments[1])).deep.equals([
      [
        'creation:parent-graph',
        'schedule-league:lea_west',
        'schedule-league:lea_east'
      ]
    ])
    expect(calls()).equals(1)
  })

  it('checks one league as before', async function () {
    mock.method(locks, 'lockKeys', async () => undefined)
    const { calls } = administers()
    const one = mock.method(rights, 'requireGroupAdmin', async () => undefined)
    await withQueryReplies(tables(), async db => {
      await db.transaction().execute(async trx => {
        await lockLeaguesForWrite(trx, actor, ['lea_west'])
      })
    })
    expect(one.mock.calls[0].arguments[2]).deep.equals({
      kind: 'league',
      id: 'lea_west'
    })
    expect(calls()).equals(0)
  })

  it('locks every league’s settings with the fields its games are on, and nothing for no game', async function () {
    const lock = mock.method(locks, 'lockKeys', async () => undefined)
    const sqls: string[] = []
    await withQueryReplies(
      ({ sql }) => {
        sqls.push(sql)
        return []
      },
      async db => {
        await db.transaction().execute(async trx => {
          await lockGameClosures(trx, ['lea_west', 'lea_east'], [])
          expect(sqls).deep.equals([])
          await lockGameClosures(
            trx,
            ['lea_west', 'lea_east'],
            [{ fieldId: 'fld_a' }]
          )
        })
      }
    )
    expect(lock.mock.calls.map(call => call.arguments[1])).deep.equals([
      ['schedule-setup:lea_west', 'schedule-setup:lea_east']
    ])
    expect(sqls).length(1)
  })

  it('opens a run’s preview only to an admin of every league in it', async function () {
    administers('lea_west')
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    await withQueryReplies(tables([spv]), async db => {
      await assert.rejects(previewFor(db, actor, 'spv_1'), {
        status: 403,
        message: 'Only an administrator of Eastside can schedule it'
      })
    })
    mock.restoreAll()
    administers('lea_west', 'lea_east')
    await withQueryReplies(tables([spv]), async db => {
      expect(await previewFor(db, actor, 'spv_1')).includes({ id: 'spv_1' })
    })
  })

  it('discards a run still being built for whoever prepared it, and otherwise for an admin of every league in it', async function () {
    administers('lea_west')
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    const discard = async (createdBy: string): Promise<string[]> => {
      const deleted: string[] = []
      const building = { ...spv, status: 'building', created_by: createdBy }
      const read = tables([building])
      await withQueryReplies(
        query => {
          if (!query.sql.startsWith('delete')) return read(query)
          deleted.push(String(query.parameters[0]))
          return []
        },
        async db => {
          await discardPreparation(db, actor, 'spv_1')
        }
      )
      return deleted
    }
    expect(await discard(actor.userId)).deep.equals(['spv_1'])
    await assert.rejects(discard('usr_other'), { status: 403 })
  })

  it('offers the latest preview among those whose every league the person administers, and reads no other’s snapshot', async function () {
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    const asked = async (): Promise<CompiledQuery> => {
      let query: CompiledQuery | undefined
      await withQueryReplies(
        sent => {
          query = sent
          return []
        },
        async db => {
          expect(await latestPreview(db, actor, 'lea_west')).equals(null)
        }
      )
      return query!
    }
    administers('lea_west', 'lea_north')
    const limited = await asked()
    expect(limited.sql).includes('(run_league_ids is null or run_league_ids <@')
    expect(limited.parameters).deep.include(['lea_west', 'lea_north'])
    // The snapshot is read of the preview found, never to find it.
    expect(limited.sql.slice(limited.sql.indexOf('where "id" = (select "id"')))
      .includes('limit')
      .not.includes('input')
    mock.restoreAll()
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    mock.method(access, 'adminScopes', async () => ({
      isAdmin: true,
      leagueIds: new Set()
    }))
    expect((await asked()).sql).not.includes('<@')
  })

  it('names a run’s leagues and groups, and each division’s league', async function () {
    const named = (sql: string): unknown[] =>
      sql.includes('from "leagues"')
        ? [
            { id: 'lea_east', name: 'Eastside' },
            { id: 'lea_west', name: 'Westside' }
          ]
        : []
    await withQueryReplies(
      ({ sql }) => named(sql),
      async db => {
        const view = await previewView(
          db,
          spv as unknown as Parameters<typeof previewView>[1],
          clock
        )
        expect(view.leagues).deep.equals([
          { id: 'lea_west', name: 'Westside' },
          { id: 'lea_east', name: 'Eastside' }
        ])
        expect(view.groups).deep.equals([
          {
            id: group.id,
            name: group.name,
            divisionIds: group.divisionIds
          }
        ])
        expect(
          view.divisions.map(({ name, leagueId }) => [name, leagueId])
        ).deep.equals([
          ['Westside_Majors', 'lea_west'],
          ['Westside_Minors', 'lea_west'],
          ['Eastside_Majors', 'lea_east'],
          ['Eastside_Minors', 'lea_east']
        ])
        // A preview of one league's divisions says nothing of either.
        const alone = await previewView(
          db,
          {
            ...spv,
            input: snapshotFor()
          } as unknown as Parameters<typeof previewView>[1],
          clock
        )
        expect(alone).not.any.keys('leagues', 'groups')
        expect(alone.divisions[0]).not.property('leagueId')
      }
    )
  })

  it('reads the flagged teams an older preview kept apart as participants, once', function () {
    const snap = snapshotFor()
    const [first] = snap.engine.divisions
    const [flagged, ...others] = first.participants
    Object.assign(first, {
      participants: others,
      exhibitionTeams: [flagged, others[0]]
    })
    for (let read = 0; read < 2; read++) {
      const [division] = snapshotOf({ input: snap }).engine.divisions
      expect(division.participants).deep.equals([...others, flagged])
      expect(division).not.property('exhibitionTeams')
    }
  })
})

describe('a preview’s divisions as they are now', function () {
  const weekend = [{ weekday: 6, start: '08:00', end: '18:00' }]
  /** The first division's windows once its settings are read again. */
  const windowsNow = async (
    stored: unknown,
    snap = snapshotFor()
  ): Promise<unknown> => {
    snap.avoidHeadCoachConflicts = false
    const [{ id }] = snap.engine.divisions
    const row = {
      division_id: id,
      starts_on: '2027-03-01',
      ends_on: '2027-07-31',
      windows: stored
    }
    await withQueryReplies(
      ({ sql }) =>
        sql.includes('from "division_schedule_settings"') ? [row] : [],
      async db => {
        await currentHoldings(db, 'lea_west', snap, clock, [])
      }
    )
    return snap.engine.divisions[0].settings.windows
  }

  it('have the date windows saved since it was built, none included, each with its end', async function () {
    const spring = { from: '2027-03-01', until: '2027-04-30', hours: weekend }
    const summer = { from: '2027-06-01', until: '2027-07-31', hours: weekend }
    expect(await windowsNow([spring, summer])).deep.equals([spring, summer])
    expect(await windowsNow([])).deep.equals([])
    // One saved before windows had ends lasts until the division's.
    expect(
      await windowsNow([{ from: '2027-06-01', hours: weekend }])
    ).deep.equals([summer])
  })

  it('stay without windows in a preview stored without them', async function () {
    const snap = snapshotFor()
    Reflect.deleteProperty(snap.engine.divisions[0].settings, 'windows')
    expect(await windowsNow([], snap)).equals(undefined)
  })

  it('are read with those of the divisions its games were filed with, in the same query', async function () {
    const snap = snapshotFor()
    snap.avoidHeadCoachConflicts = false
    snap.filedDivisions = {
      sea_out: { name: 'Northside Majors', blackouts: ['2027-03-06'] },
      sea_unsaved: { name: 'Northside Minors' }
    }
    const asked: CompiledQuery[] = []
    await withQueryReplies(
      query => {
        if (!query.sql.includes('from "division_schedule_settings"')) return []
        asked.push(query)
        return [
          {
            division_id: 'sea_out',
            starts_on: '2027-03-01',
            ends_on: '2027-07-31',
            windows: [{ from: '2027-03-01', hours: weekend }],
            blackouts: ['2027-03-13']
          }
        ]
      },
      async db => {
        await currentHoldings(db, 'lea_west', snap, clock, [])
      }
    )
    expect(asked).length(1)
    expect(asked[0].parameters).include.members(['sea_out', 'sea_unsaved'])
    expect(snap.filedDivisions).deep.equals({
      sea_out: {
        name: 'Northside Majors',
        startsOn: '2027-03-01',
        endsOn: '2027-07-31',
        windows: [{ from: '2027-03-01', until: '2027-07-31', hours: weekend }],
        blackouts: ['2027-03-13']
      },
      sea_unsaved: { name: 'Northside Minors' }
    })
  })

  it('leave a day free to an added game that an older preview booked its team off for another', async function () {
    administers('lea_west')
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    const snap = snapshotFor()
    const [{ id, participants }] = snap.engine.divisions
    const booking = (key: string): Snapshot['engine']['bookings'][number] => ({
      key,
      fieldId: null,
      size: null,
      teamIds: [participants[1]],
      holdsManager: false,
      start: Date.parse('2027-03-06T06:00:00Z'),
      end: Date.parse('2027-03-07T06:00:00Z')
    })
    const adding = async (key: string): Promise<number> => {
      const row = {
        id: 'spv_1',
        league_id: 'lea_west',
        status: 'open',
        created_at: new Date('2027-01-01'),
        input: {
          ...structuredClone(snap),
          engine: { ...structuredClone(snap.engine), bookings: [booking(key)] }
        },
        options: [
          { games: [], fairness: [], reasons: [], unmet: [], score: [] }
        ],
        edits: { option: 0, rejectedGameKeys: [], addedGames: [] }
      }
      let saved: { addedGames: unknown[] } | undefined
      await withQueryReplies(
        ({ sql, parameters }) => {
          if (sql.startsWith('update "schedule_previews"'))
            saved = JSON.parse(String(parameters[0]))
          return sql.includes('from "schedule_previews"') ? [row] : []
        },
        async db => {
          await editPreview(
            db,
            actor,
            'spv_1',
            {
              option: 0,
              rejectedGameKeys: [],
              addedGames: [
                {
                  divisionId: id,
                  homeTeamId: participants[0],
                  awayTeamId: participants[1],
                  exhibition: false,
                  fieldId: snap.engine.fields[0].id,
                  size: '50/70',
                  startAt: '2027-03-06T16:00:00.000Z',
                  endAt: '2027-03-06T17:30:00.000Z'
                }
              ]
            },
            clock
          )
        }
      )
      return saved!.addedGames.length
    }
    expect(await adding('closed:sea_out:America/Chicago:2027-03-06')).equals(1)
    // Any other hold of the team's still stops it.
    await assert.rejects(adding('gam_other'), {
      message: 'A team already plays at this time.'
    })
    mock.restoreAll()
  })
})

describe('preparing a run', function () {
  let lock: { mock: { callCount: () => number } }
  beforeEach(function () {
    lock = mock.method(locks, 'lockKeys', async () => undefined)
    // The earlier preview's own check, of its one league.
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    mock.method(reschedules, 'gamesToReschedule', async () => [])
  })
  afterEach(function () {
    mock.restoreAll()
  })
  const prepare = async (
    request: Parameters<typeof preparePreview>[3],
    rows: Array<Record<string, unknown>> = [],
    leagueId = 'lea_west'
  ): Promise<unknown> => {
    let answer: unknown
    await withQueryReplies(tables(rows), async db => {
      answer = await preparePreview(db, actor, leagueId, request, clock)
    })
    return answer
  }

  it('takes no lock, and hands the snapshot each league in its own season', async function () {
    const { calls } = administers('lea_west', 'lea_east')
    const read = mock.method(snapshots, 'snapshot', async () =>
      snapshotFor(RUN)
    )
    await prepare({
      mode: 'full',
      existing: 'workAround',
      run: {
        ...RUN,
        leagues: [
          RUN.leagues[0],
          // A division of another season, or another league, is left out.
          { ...RUN.leagues[1], divisionIds: ['sea_east', 'sea_west', 'sea_x'] }
        ]
      }
    })
    expect(lock.mock.callCount()).equals(0)
    expect(calls()).equals(1)
    expect(
      (read.mock.calls[0].arguments[1] as { run?: PreviewRun }).run
    ).deep.equals(RUN)
  })

  it('refuses a run of another league’s, and a league that is not in its season', async function () {
    administers('lea_west', 'lea_east')
    const [west, east] = RUN.leagues
    await assert.rejects(
      prepare({
        mode: 'full',
        existing: 'workAround',
        run: { ...RUN, leagues: [east, west] }
      }),
      { status: 400, message: 'Build this schedule from its first league' }
    )
    for (const seasonId of ['szn_w', 'szn_gone'])
      await assert.rejects(
        prepare({
          mode: 'full',
          existing: 'workAround',
          run: { ...RUN, leagues: [west, { ...east, seasonId }] }
        }),
        {
          status: 400,
          message: 'Every league in a schedule needs a season of its own'
        }
      )
  })

  it('refuses a league with no season when no run is named, first built or recalculated', async function () {
    const read = mock.method(snapshots, 'snapshot', async () => snapshotFor())
    const full = { mode: 'full', existing: 'workAround' } as const
    const again = {
      mode: 'partial',
      fromPreviewId: 'spv_old',
      option: 0
    } as const
    const earlier = (leagueId: string): Record<string, unknown> => ({
      id: 'spv_old',
      league_id: leagueId,
      status: 'open',
      mode: 'full',
      input: snapshotFor(),
      options: [{ games: [], fairness: [], reasons: [], unmet: [], score: [] }],
      edits: { option: 0, rejectedGameKeys: [], addedGames: [] }
    })
    for (const request of [full, again])
      await assert.rejects(
        prepare(request, [earlier('lea_north')], 'lea_north'),
        {
          status: 400,
          message: 'Every league in a schedule needs a season of its own'
        }
      )
    expect(read.mock.callCount()).equals(0)
    for (const request of [full, again])
      await prepare(request, [earlier('lea_west')])
    expect(read.mock.callCount()).equals(2)
  })

  it('counts the upcoming games of every league’s divisions before it replaces any', async function () {
    administers('lea_west', 'lea_east')
    const asked = mock.method(snapshots, 'runGames', async () => [
      { status: 'scheduled', start_at: new Date('2027-04-01') }
    ])
    await assert.rejects(prepare({ mode: 'full', run: RUN }), {
      status: 409,
      details: { existingGames: 1 }
    })
    expect(asked.mock.calls[0].arguments[1]).deep.equals([
      'sea_west',
      'sea_east'
    ])
  })

  it('refuses a run too large for the engine, naming its largest parts', async function () {
    administers('lea_west', 'lea_east')
    const many = (id: string, count: number): ReturnType<typeof division> =>
      division(
        { fieldIds: ['fld_one', 'fld_two', 'fld_three'] },
        {
          id,
          name: id === 'sea_west' ? 'Westside Majors' : 'Eastside Majors',
          participants: Array.from({ length: count }, (_, n) => `${id}_${n}`)
        }
      )
    const engine = input({
      divisions: [many('sea_west', 30), many('sea_east', 28)],
      fields: ['fld_one', 'fld_two', 'fld_three'].map(id => field({ id })),
      groups: [
        {
          id: group.id,
          name: group.name,
          divisionIds: group.divisionIds,
          interleagueGames: group.interleagueGames
        }
      ]
    })
    let built: Snapshot = { ...snapshotFor(RUN), engine }
    mock.method(snapshots, 'snapshot', async () => built)
    const request = {
      mode: 'full',
      existing: 'workAround',
      run: RUN
    } as const
    await assert.rejects(prepare(request), (error: Error) => {
      expect(error).includes({ status: 409 })
      expect(error.message)
        .matches(
          /^This run is too large to build at once \([\d,]+ columns, limit 400,000\)\. Remove a league, split a group, or narrow the fields\./
        )
        .includes('The largest: group Majors (')
        .includes('division Westside Majors (')
      return true
    })
    // The few games a recalculation places again fit, whatever the run's size.
    built = { ...built, engine: { ...engine, required: [] } }
    await prepare(request)
  })

  it('answers others while it counts a run', async function () {
    administers('lea_west', 'lea_east')
    mock.method(snapshots, 'snapshot', async () => ({
      ...snapshotFor(RUN),
      engine: twoLeagues()
    }))
    // Each look at the clock finds a stretch gone by.
    let now = 0
    mock.method(performance, 'now', () => (now += 100))
    let turns = 0
    let counting = true
    const turn = (): void => {
      turns++
      if (counting) setImmediate(turn)
    }
    setImmediate(turn)
    await prepare({
      mode: 'full',
      existing: 'workAround',
      run: RUN
    }).finally(() => {
      counting = false
    })
    // One for each date of each division, at the least.
    expect(turns).greaterThan(100)
  })

  it('recalculates a preview stored with one number of interleague games a group, for a run sent with one or with one each', async function () {
    administers('lea_west', 'lea_east')
    const read = mock.method(snapshots, 'snapshot', async () =>
      snapshotFor(RUN)
    )
    const older = { ...group, interleagueGames: 2 }
    const { id, name, divisionIds } = group
    const earlier = (): Record<string, unknown> => ({
      id: 'spv_old',
      league_id: 'lea_west',
      status: 'open',
      mode: 'full',
      input: {
        ...snapshotFor({ ...RUN, groups: [older] } as unknown as PreviewRun),
        engine: {
          ...input(),
          leagues: ['lea_west', 'lea_east'],
          groups: [{ id, name, divisionIds, interleagueGames: 2 }]
        }
      },
      options: [{ games: [], fairness: [], reasons: [], unmet: [], score: [] }],
      edits: { option: 0, rejectedGameKeys: [], addedGames: [] }
    })
    const each = { ...group, interleagueGames: { sea_west: 2, sea_east: 2 } }
    // By no run at all, by one as an older app sends it, and by one as this
    // app does.
    for (const groups of [undefined, [older], [each]])
      await prepare(
        {
          mode: 'partial',
          fromPreviewId: 'spv_old',
          option: 0,
          ...(groups != null && { run: asPreviewRun({ ...RUN, groups }) })
        },
        [earlier()]
      )
    expect(read.mock.callCount()).equals(3)
    for (const { arguments: args } of read.mock.calls)
      expect((args[1] as { run?: PreviewRun }).run?.groups).deep.equals([each])
    const snap = snapshotOf(
      earlier() as unknown as Parameters<typeof snapshotOf>[0]
    )
    expect(snap.engine.groups).deep.equals([
      { id, name, divisionIds, interleagueGames: each.interleagueGames }
    ])
    // Read again it is as it was.
    expect(snapshotOf({ input: snap })).deep.equals(snap)
    await assert.rejects(
      prepare(
        {
          mode: 'partial',
          fromPreviewId: 'spv_old',
          option: 0,
          run: { ...RUN, groups: [group] }
        },
        [earlier()]
      ),
      { message: 'A recalculation keeps the leagues of its preview' }
    )
  })

  it('recalculates in the run its preview was built for, and in no other', async function () {
    const { calls } = administers('lea_west', 'lea_east')
    const earlier = {
      id: 'spv_old',
      league_id: 'lea_west',
      status: 'open',
      mode: 'full',
      input: {
        ...snapshotFor(RUN),
        engine: { ...input(), leagues: ['lea_west', 'lea_east'] }
      },
      options: [{ games: [], fairness: [], reasons: [], unmet: [], score: [] }],
      edits: { option: 0, rejectedGameKeys: [], addedGames: [] }
    }
    const read = mock.method(snapshots, 'snapshot', async () =>
      snapshotFor(RUN)
    )
    const again = {
      mode: 'partial',
      fromPreviewId: 'spv_old',
      option: 0
    } as const
    await prepare(again, [earlier])
    expect(
      (read.mock.calls[0].arguments[1] as { run?: PreviewRun }).run
    ).deep.equals(RUN)
    expect(calls()).greaterThan(0)
    // The run as it was asked for, with what its preview left out of it: a
    // division of another season, and the group that leaves too small.
    const [west, east] = RUN.leagues
    await prepare(
      {
        ...again,
        run: {
          ...RUN,
          leagues: [
            west,
            { ...east, divisionIds: ['sea_past', ...east.divisionIds] }
          ],
          groups: [
            group,
            {
              ...group,
              id: 'grp_past',
              divisionIds: ['sea_east', 'sea_past'],
              interleagueGames: { sea_east: 1, sea_past: 1 }
            }
          ]
        }
      },
      [earlier]
    )
    expect(
      (read.mock.calls[1].arguments[1] as { run?: PreviewRun }).run
    ).deep.equals(RUN)
    await assert.rejects(
      prepare({ ...again, run: { ...RUN, countInBoth: false } }, [earlier]),
      {
        status: 400,
        message: 'A recalculation keeps the leagues of its preview'
      }
    )
    await assert.rejects(
      prepare({ ...again, run: { ...RUN, leagues: [west] } }, [earlier]),
      { status: 400 }
    )
    // Eastside's administrator no more.
    mock.restoreAll()
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    mock.method(reschedules, 'gamesToReschedule', async () => [])
    administers('lea_west')
    await assert.rejects(prepare(again, [earlier]), {
      status: 403,
      message: 'Only an administrator of Eastside can schedule it'
    })
  })
})
