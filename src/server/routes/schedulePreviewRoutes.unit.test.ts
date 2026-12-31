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
import { afterEach, describe, it } from 'mocha'

import { asLiteral } from '../../common/asLiteral'
import type { SchedulePreview } from '../../common/schedulePreviews'
import { asFieldSize } from '../../common/venues'
import { withQueryReplies } from '../../test/queryReplies'
import * as clear from '../autoScheduler/clear'
import * as previews from '../autoScheduler/previews'
import * as publication from '../autoScheduler/publish'
import * as sends from '../autoScheduler/send'
import * as rights from '../groups/rights'
import { schedulePreviewRoutes } from './schedulePreviews'

const actor = { userId: 'staff', scopes: [], isAdmin: false }
const clock = { now: () => new Date('2027-01-01T12:00:00Z') }
async function post(
  router: Router,
  route: string,
  body: unknown,
  query: Record<string, string> = {},
  signedIn = true
): Promise<unknown> {
  return await new Promise((resolve, reject) =>
    router(
      {
        method: 'POST',
        url: route,
        query,
        body,
        actor: signedIn ? actor : null
      } as unknown as Request,
      { json: resolve } as unknown as Response,
      e => {
        reject(e ?? new Error('Route did not answer'))
      }
    )
  )
}

// The base's (e60bdd3c8) preview cleaner, as installed apps from before M1
// still read every preview the server answers.
const asBaseWirePlannedGame = asObject({
  key: asString,
  divisionId: asString,
  homeTeamId: asString,
  awayTeamId: asString,
  exhibition: asBoolean,
  fieldId: asString,
  size: asFieldSize,
  startAt: asString,
  endAt: asString
})

const asBaseNullableNumber = asEither(asNull, asNumber)

const asBaseWireOption = asObject({
  games: asArray(asBaseWirePlannedGame),
  fairness: asArray(
    asObject({
      teamId: asString,
      divisionId: asString,
      exhibitionTeam: asBoolean,
      regularGames: asNumber,
      exhibitionGames: asNumber,
      mornings: asNumber,
      afternoons: asNumber,
      evenings: asNumber,
      weekdays: asArray(asNumber),
      shortestGapDays: asBaseNullableNumber,
      longestGapDays: asBaseNullableNumber,
      doubleheaders: asNumber
    })
  ),
  reasons: asArray(asString),
  unmet: asArray(
    asObject({ divisionId: asString, message: asString, cause: asString })
  ),
  score: asArray(asNumber)
})

/** Where one published game stands. */
export type PublishedState =
  'scheduled' | 'awaiting' | 'needsRescheduling' | 'rejected' | 'resolved'

const asBaseSchedulePreview = asObject({
  id: asString,
  leagueId: asString,
  mode: asLiteral('full', 'partial'),
  existing: asEither(asNull, asLiteral('replace', 'workAround')),
  status: asLiteral('building', 'open', 'published', 'discarded'),
  createdAt: asString,
  options: asArray(asBaseWireOption),
  blocking: asEither(asNull, asString),
  /** False when the admin took the best schedule found at the time limit. */
  provenOptimal: asOptional(asBoolean, true),
  edits: asObject({
    option: asNumber,
    rejectedGameKeys: asArray(asString),
    addedGames: asArray(asBaseWirePlannedGame)
  }),
  /** Upcoming games this build replaces when it is published. */
  replacing: asNumber,
  publishedOption: asEither(asNull, asNumber),
  publishedAt: asEither(asNull, asString),
  /** Each published game's state, by its key. */
  published: asOptional(
    asArray(
      asObject({
        gameKey: asString,
        gameId: asEither(asNull, asString),
        state: asLiteral(
          'scheduled',
          'awaiting',
          'needsRescheduling',
          'rejected',
          'resolved'
        )
      })
    ),
    []
  ),
  teams: asArray(asObject({ id: asString, name: asString })),
  divisions: asArray(
    asObject({
      id: asString,
      name: asString,
      timezone: asString,
      gameMinutes: asNumber,
      /**
       * The division's first day, `YYYY-MM-DD`. Optional, so an answer from a
       * server that does not send it yet still reads; the weeks then count
       * from the first game.
       */
      startsOn: asOptional(asString),
      participants: asArray(asString),
      exhibitionTeams: asArray(asString),
      /**
       * The fields the division selected. Optional, so an answer from a server
       * that does not send it yet still reads; every field is offered then.
       */
      fieldIds: asOptional(asArray(asString))
    })
  ),
  fields: asArray(
    asObject({
      id: asString,
      name: asString,
      venueName: asString,
      sizes: asArray(asFieldSize),
      /** The field's zone: its games are placed and read in its local time. */
      timezone: asString,
      /**
       * True while the field is its venue's only live field and still named
       * Main field, so the venue's name alone names it. False when absent.
       */
      byVenue: asOptional(asBoolean, false)
    })
  )
})

/** A preview as the current server builds it: no exhibition keys. */
const PREVIEW: SchedulePreview = {
  id: 'spv_1',
  leagueId: 'league',
  mode: 'full',
  existing: 'workAround',
  status: 'open',
  createdAt: '2027-01-01T12:00:00.000Z',
  options: [
    {
      games: [
        {
          key: 'g1',
          divisionId: 'sea_a',
          homeTeamId: 'tem_a',
          awayTeamId: 'tem_b',
          exhibition: false,
          fieldId: 'fld_one',
          size: '50/70',
          startAt: '2027-03-06T15:00:00.000Z',
          endAt: '2027-03-06T16:30:00.000Z'
        }
      ],
      fairness: [
        {
          teamId: 'tem_a',
          divisionId: 'sea_a',
          regularGames: 1,
          mornings: 1,
          afternoons: 0,
          evenings: 0,
          weekdays: [0, 0, 0, 0, 0, 0, 1],
          shortestGapDays: null,
          longestGapDays: null,
          doubleheaders: 0
        }
      ],
      reasons: [],
      unmet: [],
      score: [0]
    }
  ],
  blocking: null,
  provenOptimal: true,
  edits: { option: 0, rejectedGameKeys: [], addedGames: [] },
  replacing: 0,
  publishedOption: null,
  publishedAt: null,
  published: [],
  teams: [
    { id: 'tem_a', name: 'Demo Hawks' },
    { id: 'tem_b', name: 'Demo Otters' }
  ],
  divisions: [
    {
      id: 'sea_a',
      name: 'Demo Regular',
      timezone: 'UTC',
      gameMinutes: 90,
      startsOn: '2027-03-01',
      participants: ['tem_a', 'tem_b'],
      fieldIds: ['fld_one']
    }
  ],
  fields: [
    {
      id: 'fld_one',
      name: 'Field 1',
      venueName: 'Demo Park',
      sizes: ['50/70'],
      timezone: 'UTC',
      byVenue: false
    }
  ]
}

/** What a route answered, and with which status. */
async function answer(
  router: Router,
  method: string,
  route: string,
  body?: unknown
): Promise<{ status: number; body: unknown }> {
  return await new Promise((resolve, reject) => {
    let status = 200
    const res = {
      status(code: number) {
        status = code
        return res
      },
      json(sent: unknown) {
        resolve({ status, body: sent })
      }
    }
    router(
      {
        method,
        url: route,
        query: {},
        headers: {},
        body,
        actor
      } as unknown as Request,
      res as unknown as Response,
      e => {
        reject(e ?? new Error('Route did not answer'))
      }
    )
  })
}

/** The keys an installed app's cleaner requires, filled empty. */
function expectInstalledKeys(sent: unknown): void {
  const read = asBaseSchedulePreview(sent)
  expect(read.divisions[0].exhibitionTeams).deep.equals([])
  expect(read.options[0].fairness[0]).deep.include({
    exhibitionTeam: false,
    exhibitionGames: 0
  })
  expect(read.divisions[0].participants).deep.equals(['tem_a', 'tem_b'])
}

describe('league schedule administration routes', () => {
  afterEach(() => {
    mock.restoreAll()
  })
  it('requires a client with Send before publishing', async () => {
    const service = mock.method(publication, 'publishPreview', async () => ({
      preview: PREVIEW,
      scheduled: 1,
      awaiting: 0,
      removed: 0
    }))
    await withQueryReplies([], async db => {
      const router = schedulePreviewRoutes(db, { clock })
      const path = '/schedule-previews/preview/publications'
      for (const body of [
        { option: 0 },
        { option: 0, supportsScheduleSend: false }
      ])
        await assert.rejects(post(router, path, body), {
          code: 'gone',
          message: /Send notifications/
        })
      expect(service.mock.callCount()).equals(0)
      const published = (await post(router, path, {
        option: 0,
        supportsScheduleSend: true
      })) as { preview: unknown; scheduled: number }
      expect(published.scheduled).equals(1)
      expectInstalledKeys(published.preview)
      await post(router, path, {
        option: 0,
        supportsScheduleSend: true,
        supportsPractices: true
      })
      for (const [index, supportsPractices] of [false, true].entries())
        expect(service.mock.calls[index].arguments.slice(1)).deep.equals([
          actor,
          'preview',
          0,
          clock,
          { supportsPractices }
        ])
    })
  })
  it('sends the listed divisions under the signed-in actor and rejects invalid selections', async () => {
    const result = { teams: 4, released: 1 }
    const service = mock.method(sends, 'sendSchedules', async () => result)
    await withQueryReplies([], async db => {
      const router = schedulePreviewRoutes(db, { clock })
      const path = '/leagues/league/schedule-sends'
      await assert.rejects(
        post(router, path, { divisionIds: ['regular'] }, {}, false),
        { code: 'unauthorized' }
      )
      for (const body of [
        null,
        {},
        { divisionIds: [] },
        { divisionIds: [''] },
        { divisionIds: [4] },
        { divisionIds: Array(401).fill('regular') }
      ]) {
        await assert.rejects(post(router, path, body), { code: 'badRequest' })
      }
      expect(
        await post(router, path, { divisionIds: ['regular', 'playoffs'] })
      ).deep.equals(result)
      expect(service.mock.callCount()).equals(1)
      expect(service.mock.calls[0].arguments.slice(1)).deep.equals([
        actor,
        'league',
        ['regular', 'playoffs'],
        clock,
        []
      ])
    })
  })
  it('sends a run of several leagues, with as many divisions as they can schedule together', async () => {
    const result = { teams: 4, released: 1 }
    const service = mock.method(sends, 'sendSchedules', async () => result)
    await withQueryReplies([], async db => {
      const router = schedulePreviewRoutes(db, { clock })
      const path = '/leagues/league/schedule-sends'
      const divisions = (count: number): string[] =>
        Array.from({ length: count }, (_, n) => `division_${n}`)
      const runLeagueIds = ['east', 'north']
      expect(
        await post(router, path, { divisionIds: divisions(24), runLeagueIds })
      ).deep.equals(result)
      expect(service.mock.calls[0].arguments.slice(2)).deep.equals([
        'league',
        divisions(24),
        clock,
        runLeagueIds
      ])
      await post(router, path, {
        divisionIds: divisions(40),
        runLeagueIds: ['east']
      })
      expect(service.mock.callCount()).equals(2)
      for (const [count, others] of [
        [21, undefined],
        [21, []],
        [41, ['east']]
      ] as Array<[number, string[] | undefined]>)
        await assert.rejects(
          post(router, path, {
            divisionIds: divisions(count),
            runLeagueIds: others
          }),
          { code: 'badRequest', message: 'Choose the divisions to send' }
        )
      const eight = Array.from({ length: 8 }, (_, n) => `league_${n}`)
      for (const others of [
        ['league'],
        ['east', 'east'],
        eight,
        [''],
        [4],
        'east'
      ])
        await assert.rejects(
          post(router, path, {
            divisionIds: ['regular'],
            runLeagueIds: others
          }),
          { code: 'badRequest', message: 'Choose the leagues of this run.' }
        )
      expect(service.mock.callCount()).equals(2)
    })
  })
  it('validates a clearing and only previews it for dryRun=1', async () => {
    const counts = { games: { cleared: 3, kept: 1 }, practices: { deleted: 4 } }
    const selection = {
      divisionIds: ['one'],
      from: '2027-03-01',
      until: '2027-04-30',
      games: true,
      practices: true
    }
    const clearSchedule = mock.method(
      clear,
      'clearSchedule',
      async () => counts
    )
    await withQueryReplies([], async db => {
      const route = schedulePreviewRoutes(db, { clock })
      const path = '/leagues/league/schedule-clearings'
      for (const preview of [true, false]) {
        expect(
          await post(
            route,
            path,
            preview ? selection : { ...selection, reviewToken: 'review' },
            preview ? { dryRun: '1' } : {}
          )
        ).deep.equals(counts)
        expect(clearSchedule.mock.calls.at(-1)?.arguments.slice(1)).deep.equals(
          [actor, 'league', selection, preview ? undefined : 'review', clock]
        )
      }
      await assert.rejects(post(route, path, selection), { code: 'badRequest' })
      await assert.rejects(post(route, path, selection, {}, false), {
        code: 'unauthorized'
      })
      await assert.rejects(post(route, path, selection, { dryRun: 'wrong' }), {
        code: 'badRequest'
      })
      for (const change of [
        { divisionIds: [] },
        { divisionIds: [4] },
        { from: '2027-05-01' },
        { until: '2027-02-31' },
        { games: false, practices: false }
      ]) {
        await assert.rejects(post(route, path, { ...selection, ...change }), {
          code: 'badRequest'
        })
      }
      expect(clearSchedule.mock.callCount()).equals(2)
    })
  })
  it('refuses a game preparation from an app without supportsRunInput, and prepares one with it', async () => {
    const prepared = { id: 'spv_1', input: {}, solverLimitMs: 120000 }
    const prepare = mock.method(
      previews,
      'preparePreview',
      async () => prepared
    )
    await withQueryReplies([], async db => {
      const router = schedulePreviewRoutes(db, { clock })
      const path = '/leagues/league/schedule-previews/preparations'
      for (const body of [
        { mode: 'full' },
        { mode: 'full', supportsRunInput: false },
        { mode: 'full', supportsRunInput: 'true' }
      ])
        await assert.rejects(answer(router, 'POST', path, body), {
          code: 'gone',
          message:
            'Update the app or open TeamStation on the web to build schedules.'
        })
      expect(prepare.mock.callCount()).equals(0)
      expect(
        await answer(router, 'POST', path, {
          mode: 'full',
          supportsRunInput: true
        })
      ).deep.equals({ status: 201, body: prepared })
      expect(prepare.mock.calls[0].arguments[2]).equals('league')
    })
  })
  it('answers every preview with the keys installed apps read, filled empty', async () => {
    // A preview stored before M1, with real exhibition figures.
    const stored = {
      ...PREVIEW,
      options: PREVIEW.options.map(option => ({
        ...option,
        fairness: option.fairness.map(row => ({
          ...row,
          exhibitionTeam: true,
          exhibitionGames: 2
        }))
      }))
    }
    mock.method(previews, 'previewFor', async () => ({}))
    mock.method(previews, 'previewView', async () => stored)
    mock.method(previews, 'editPreview', async () => PREVIEW)
    mock.method(previews, 'completePreview', async () => PREVIEW)
    await withQueryReplies(
      query =>
        query.sql.includes('from "schedule_previews"')
          ? [{ league_id: 'league' }]
          : [],
      async db => {
        const router = schedulePreviewRoutes(db, { clock })
        const read = await answer(router, 'GET', '/schedule-previews/spv_1')
        expectInstalledKeys(read.body)
        const edited = await answer(router, 'PUT', '/schedule-previews/spv_1', {
          option: 0
        })
        expectInstalledKeys(edited.body)
        // A device's result, checked for an admin of the preview's league.
        mock.method(rights, 'requireGroupAdmin', async () => undefined)
        const completed = await answer(
          router,
          'PUT',
          '/schedule-previews/spv_1/result',
          { options: [], blocking: 'Not enough field time' }
        )
        expectInstalledKeys(completed.body)
      }
    )
  })
})
