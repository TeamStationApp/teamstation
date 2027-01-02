import { expect } from 'chai'
import { describe, it } from 'mocha'

import { practiceDeviceFixture } from '../test/practiceDeviceFixture'
import { TeamStationClient } from './api'
import { division, input } from './autoScheduler/fixtures.test'
import type {
  CrossSchedule,
  ScheduleSettings,
  ScheduleSetup
} from './divisionScheduling'
import { HttpError } from './errors'
import type { PracticeInput, PracticeResult } from './practiceScheduler/types'
import type {
  BuildEvent,
  BuildLimit,
  BuildSession,
  GameToReschedule,
  SchedulePreview
} from './schedulePreviews'
import {
  buildSchedule,
  type EngineBuild,
  EngineFailureError,
  type EngineLimit,
  type EngineRequest,
  engineResult,
  type EngineSession
} from './scheduler/engine'
import { userIdOfValue } from './userId'

const SETTINGS: ScheduleSettings = {
  fieldIds: [],
  fieldSize: '50/70',
  gameMinutes: 90,
  bufferMinutes: 10,
  regularGames: 4,
  exhibitionGames: 1,
  doubleheaders: 'never',
  maxGamesOnWeekdays: 1,
  maxGamesOnWeekend: 1,
  preferGameOn: 'weekend',
  startsOn: '2027-03-01',
  endsOn: '2027-07-31',
  blackouts: [],
  timedBlackouts: [],
  windows: [
    {
      from: '2027-03-01',
      hours: [{ weekday: 6, start: '08:00', end: '18:00' }]
    }
  ],
  fieldRanks: { fld_one: 4.5 }
}
const SETUP: ScheduleSetup = {
  leagueId: 'lea/a',
  divisionIds: ['sea_a'],
  fieldIds: ['fld_one'],
  addedFieldIds: [],
  divisions: [
    {
      id: 'sea_a',
      name: 'Demo Regular',
      year: 2027,
      timezone: 'UTC',
      participants: 7,
      teams: [{ id: 'tem_a', name: 'Demo Hawks' }],
      saved: true,
      settings: SETTINGS,
      practices: { fieldIds: ['fld_one'], fieldRanks: { fld_one: 2 } }
    }
  ],
  fields: [
    {
      id: 'fld_one',
      name: 'Field 1',
      venueId: 'ven_a',
      venueName: 'Example Park',
      byVenue: false,
      sizes: ['50/70'],
      startsOn: null,
      endsOn: '2027-09-30',
      deleted: false,
      ours: true,
      ownerNames: ['Demo League A']
    }
  ]
}

const TEAM = {
  name: 'Demo Hawks',
  shortName: null,
  logoPath: null,
  logoUrl: null,
  record: null
}

function client(answers: unknown[]): {
  api: TeamStationClient
  calls: Array<[string, string, unknown]>
} {
  const calls: Array<[string, string, unknown]> = []
  const api = new TeamStationClient({
    baseUrl: '/api/v1',
    fetch: (async (url: unknown, init?: { method?: string; body?: string }) => {
      calls.push([
        init?.method ?? 'GET',
        String(url),
        init?.body == null ? undefined : JSON.parse(init.body)
      ])
      const next = answers.shift()
      // A function answers when it is asked, as a slow server would.
      const answer: unknown = typeof next === 'function' ? next() : next
      return answer instanceof Response
        ? answer
        : new Response(JSON.stringify(answer), { status: 200 })
    }) as unknown as typeof fetch
  })
  return { api, calls }
}

describe('api client scheduling setup', () => {
  it('keeps an untouched division’s null send marks and reads recorded change and send times', async () => {
    const marks = [
      { changedAt: null, sentAt: null },
      { changedAt: '2027-03-01T10:00:00Z', sentAt: '2027-03-02T14:00:00Z' }
    ]
    const divisions = marks.map((stamps, i) => ({
      ...SETUP.divisions[0],
      id: `sea_${i}`,
      ...stamps
    }))
    const { api } = client([{ ...SETUP, divisions }])
    expect((await api.scheduleSetup('lea/a')).divisions).deep.equals(divisions)
  })

  it('reads one season’s setup, and saves the run alone', async () => {
    const crossSchedule: CrossSchedule = {
      leagues: [{ leagueId: 'lea_b', seasonId: 'szn_b' }],
      groups: [],
      countInBoth: false
    }
    const { api, calls } = client([
      { ...SETUP, crossSchedule },
      { crossSchedule },
      { crossSchedule }
    ])
    expect(
      (await api.scheduleSetup('lea/a', { seasonId: 'szn_a' })).crossSchedule
    ).deep.equals(crossSchedule)
    expect(await api.saveCrossSchedule('lea/a', crossSchedule)).deep.equals(
      crossSchedule
    )
    // With the season it was read for, so that the others' part is kept.
    await api.saveCrossSchedule('lea/a', crossSchedule, 'szn_a')
    const path = '/api/v1/leagues/lea%2Fa/schedule-setup'
    expect(calls).deep.equals([
      ['GET', `${path}?seasonId=szn_a`, undefined],
      ['PUT', path, { crossSchedule }],
      ['PUT', path, { crossSchedule, seasonId: 'szn_a' }]
    ])
  })

  it('reads a division’s settings as they are stored', async () => {
    const stored = { divisionId: 'sea/a', saved: true, settings: SETTINGS }
    const { api, calls } = client([stored])
    expect(await api.scheduleSettings('sea/a')).deep.equals(stored)
    expect(calls).deep.equals([
      ['GET', '/api/v1/divisions/sea%2Fa/schedule-settings', undefined]
    ])
  })

  it('sends the selected divisions and reads the team and released approval counts', async () => {
    const counts = { teams: 4, released: 2 }
    const { api, calls } = client([counts])
    const ids = ['spring', 'playoffs']
    expect(await api.sendSchedules('league/a', ids)).deep.equals(counts)
    expect(calls).deep.equals([
      [
        'POST',
        '/api/v1/leagues/league%2Fa/schedule-sends',
        { divisionIds: ids }
      ]
    ])
  })

  it('names the run’s other leagues with a send of several leagues’ divisions', async () => {
    const { api, calls } = client([{ teams: 4, released: 2 }])
    await api.sendSchedules('league/a', ['spring'], { runLeagueIds: ['b'] })
    expect(calls).deep.equals([
      [
        'POST',
        '/api/v1/leagues/league%2Fa/schedule-sends',
        { divisionIds: ['spring'], runLeagueIds: ['b'] }
      ]
    ])
  })

  it('narrows a division’s and a player’s statistics to games in season', async () => {
    const division = { divisionId: 'division/a', batting: [], pitching: [] }
    const { api, calls } = client([
      division,
      division,
      {
        userId: userIdOfValue(7n),
        filter: { divisionId: null, teamId: null, year: null },
        games: 0,
        batting: null,
        pitching: null,
        options: { divisions: [], teams: [], years: [] }
      }
    ])
    await api.divisionStats('division/a', { includeExhibitions: false })
    await api.divisionStats('division/a')
    await api.playerStats(userIdOfValue(7n), { includeExhibitions: false })
    expect(calls.map(([, path]) => path)).deep.equals([
      '/api/v1/divisions/division%2Fa/stats?includeExhibitions=false',
      '/api/v1/divisions/division%2Fa/stats',
      `/api/v1/players/${userIdOfValue(7n)}/stats?includeExhibitions=false`
    ])
  })

  it('previews a clearing and applies the same chosen divisions, dates and event kinds', async () => {
    const counts = {
      games: { cleared: 2, kept: 1 },
      practices: { deleted: 4 },
      pendingRequests: 1,
      interleagueLeft: { games: 2, leagueNames: ['Westside'] },
      reviewToken: 'review'
    }
    const selection = {
      divisionIds: ['regular', 'playoffs'],
      from: '2027-03-01',
      until: '2027-04-30',
      games: true,
      practices: true
    }
    const { api, calls } = client([counts, counts])
    expect(await api.clearSchedule('league/a', selection)).deep.equals(counts)
    expect(
      await api.clearSchedule('league/a', selection, counts.reviewToken)
    ).deep.equals(counts)
    const path = '/api/v1/leagues/league%2Fa/schedule-clearings'
    expect(calls).deep.equals([
      ['POST', path + '?dryRun=1', selection],
      ['POST', path, { ...selection, reviewToken: counts.reviewToken }]
    ])
  })

  it('reads a clearing from a server that counts no interleague games left', async () => {
    const { api } = client([
      {
        games: { cleared: 2, kept: 1 },
        practices: { deleted: 0 },
        pendingRequests: 0,
        reviewToken: 'review'
      }
    ])
    const counts = await api.clearSchedule('league/a', {
      divisionIds: ['regular'],
      from: '2027-03-01',
      until: '2027-04-30',
      games: true,
      practices: false
    })
    expect(counts.interleagueLeft).deep.equals({ games: 0, leagueNames: [] })
  })

  it('loads the selected practice fields and saves division-specific settings', async () => {
    const saved = {
      fieldIds: [],
      blocks: [
        {
          from: '2027-03-01',
          until: '2027-05-31',
          hours: [{ weekday: 1, start: '16:00', end: '20:00' }],
          weekdayPractices: 1,
          weekendPractices: 0,
          practiceMinutes: 120,
          sameSlot: false,
          shareTeams: 2
        }
      ],
      blackouts: [],
      timedBlackouts: [],
      teamPreferences: {
        hawks: [{ weekday: 2, on: true, start: '16:30', end: '19:00' }]
      }
    }
    const reply = { ...saved, selectedFields: [] }
    const { api, calls } = client([reply, saved, saved])
    expect(await api.practiceSettings('division/id')).deep.equals(reply)
    expect(await api.savePracticeSettings('division/id', saved)).deep.equals(
      saved
    )
    // A screen names the fields it added since its last answer.
    expect(
      await api.savePracticeSettings('division/id', saved, ['fld/1'])
    ).deep.equals(saved)
    const path = '/api/v1/divisions/division%2Fid/practice-settings'
    expect(calls).deep.equals([
      ['GET', path, undefined],
      ['PUT', path, saved],
      ['PUT', path, { ...saved, addedFieldIds: ['fld/1'] }]
    ])
  })

  it('reads and saves a single league’s hours and closures on a shared field', async () => {
    const changes = {
      windows: SETTINGS.windows,
      blackouts: ['2027-04-01'],
      timedBlackouts: [{ date: '2027-04-02', start: '08:00', end: '10:00' }]
    }
    const fieldId = 'field/a'
    const response = { fieldId, ...changes }
    const { api, calls } = client([response, response])
    expect(await api.leagueFieldHours('league/a', fieldId)).deep.equals(
      response
    )
    expect(
      await api.saveLeagueFieldHours('league/a', fieldId, changes)
    ).deep.equals(response)
    const path = '/api/v1/leagues/league%2Fa/fields/field%2Fa/league-hours'
    expect(calls).deep.equals([
      ['GET', path, undefined],
      ['PUT', path, changes]
    ])
  })

  it('opens a league’s times with a POST to their path, sends what the page read, and surfaces a changed role as a conflict', async () => {
    const times = {
      fieldId: 'field/a',
      windows: SETTINGS.windows,
      blackouts: [],
      timedBlackouts: []
    }
    const copied = { ...times, stored: true, usesFieldTimes: false }
    const { api, calls } = client([
      { ...copied, extra: 'dropped' },
      times,
      times,
      new Response(
        JSON.stringify({
          code: 'conflict',
          message: 'This league’s times changed. Open them again.'
        }),
        { status: 409 }
      )
    ])
    expect(await api.copyLeagueFieldHours('league/a', 'field/a')).deep.equals(
      copied
    )
    const changes = {
      windows: SETTINGS.windows,
      blackouts: [],
      timedBlackouts: []
    }
    await api.saveLeagueFieldHours('league/a', 'field/a', {
      ...changes,
      usesFieldTimes: false
    })
    await api.saveLeagueFieldHours('league/a', 'field/a', changes)
    const refused = await api
      .saveLeagueFieldHours('league/a', 'field/a', {
        ...changes,
        usesFieldTimes: true
      })
      .catch((caught: unknown) => caught)
    expect(refused).instanceOf(HttpError)
    expect(refused).include({ code: 'conflict', status: 409 })
    const path = '/api/v1/leagues/league%2Fa/fields/field%2Fa/league-hours'
    expect(calls).deep.equals([
      ['POST', path, undefined],
      ['PUT', path, { ...changes, usesFieldTimes: false }],
      ['PUT', path, changes],
      ['PUT', path, { ...changes, usesFieldTimes: true }]
    ])
  })

  it('reads and chooses the setup, saves settings and flags exhibition teams', async () => {
    const { api, calls } = client([
      SETUP,
      SETUP,
      { divisionId: 'sea/a', saved: true, settings: SETTINGS },
      { divisionId: 'sea/a', teamId: 'tem/b', exhibition: true },
      [
        { ...TEAM, id: 'tem_a', exhibition: true },
        { ...TEAM, id: 'tem_b' }
      ]
    ])
    expect(await api.scheduleSetup('lea/a')).deep.equals({
      ...SETUP,
      avoidHeadCoachConflicts: true
    })
    await api.saveScheduleSetup('lea/a', {
      divisionIds: [],
      fieldIds: ['fld_one']
    })
    expect(
      (await api.saveScheduleSettings('sea/a', SETTINGS)).settings
    ).deep.equals(SETTINGS)
    await api.setExhibitionTeam('sea/a', 'tem/b', true)
    const teams = await api.divisionTeams('sea/a')
    expect(teams.map(team => team.exhibition)).deep.equals([true, undefined])
    expect(calls).deep.equals([
      ['GET', '/api/v1/leagues/lea%2Fa/schedule-setup', undefined],
      [
        'PUT',
        '/api/v1/leagues/lea%2Fa/schedule-setup',
        { divisionIds: [], fieldIds: ['fld_one'] }
      ],
      ['PUT', '/api/v1/divisions/sea%2Fa/schedule-settings', SETTINGS],
      [
        'PUT',
        '/api/v1/divisions/sea%2Fa/memberships/tem%2Fb',
        { exhibition: true }
      ],
      ['GET', '/api/v1/divisions/sea%2Fa/teams', undefined]
    ])
  })

  it('reads whether a setup or preview field’s venue alone names it, false from a server that does not say', async () => {
    const [field] = SETUP.fields
    const { byVenue: _setupByVenue, ...unsaid } = field
    const place = {
      id: 'fld_one',
      name: 'Main field',
      venueName: 'Example Park',
      sizes: ['50/70'],
      timezone: 'UTC'
    }
    const preview = {
      id: 'spv/1',
      leagueId: 'lea/a',
      mode: 'full',
      existing: 'workAround',
      status: 'open',
      createdAt: '2026-10-22T12:00:00.000Z',
      options: [],
      blocking: null,
      provenOptimal: true,
      edits: { option: 0, rejectedGameKeys: [], addedGames: [] },
      replacing: 0,
      publishedOption: null,
      publishedAt: null,
      published: [],
      teams: [],
      divisions: []
    }
    const { api } = client([
      { ...SETUP, fields: [{ ...field, byVenue: true }, unsaid] },
      { ...preview, fields: [{ ...place, byVenue: true }, place] }
    ])
    expect(
      (await api.scheduleSetup('lea/a')).fields.map(each => each.byVenue)
    ).deep.equals([true, false])
    expect(
      (await api.schedulePreview('spv/1')).fields.map(each => each.byVenue)
    ).deep.equals([true, false])
  })
  it('reads an explicit off setting and sends a deliberate change', async () => {
    const { api, calls } = client([
      { ...SETUP, avoidHeadCoachConflicts: false },
      { ...SETUP, avoidHeadCoachConflicts: true }
    ])
    expect((await api.scheduleSetup('lea/a')).avoidHeadCoachConflicts).equals(
      false
    )
    const choice = {
      divisionIds: SETUP.divisionIds,
      fieldIds: SETUP.fieldIds,
      avoidHeadCoachConflicts: true
    }
    expect(
      (await api.saveScheduleSetup('lea/a', choice)).avoidHeadCoachConflicts
    ).equals(true)
    expect(calls[1]).deep.equals([
      'PUT',
      '/api/v1/leagues/lea%2Fa/schedule-setup',
      choice
    ])
  })

  it('keeps a period’s end date through the setup, and sends it again with a save', async () => {
    const windows = [
      {
        from: '2027-03-01',
        until: '2027-05-20',
        hours: [{ weekday: 6, start: '08:00', end: '18:00' }]
      },
      {
        from: '2027-06-01',
        hours: [{ weekday: 6, start: '09:00', end: '17:00' }]
      }
    ]
    const ended = { ...SETTINGS, windows }
    const { api, calls } = client([
      { ...SETUP, divisions: [{ ...SETUP.divisions[0], settings: ended }] },
      { divisionId: 'sea_a', saved: true, settings: ended }
    ])
    const [division] = (await api.scheduleSetup('lea/a')).divisions
    expect(division.settings.windows).deep.equals(windows)
    // A grid cell saves the division's settings with one number changed.
    const saved = await api.saveScheduleSettings('sea_a', {
      ...division.settings,
      gameMinutes: 100
    })
    expect(calls[1][2]).deep.equals({ ...ended, gameMinutes: 100 })
    expect(saved.settings.windows).deep.equals(windows)
  })

  it('builds, reads, edits and publishes previews, and lists games to reschedule', async () => {
    const preview: SchedulePreview = {
      id: 'spv/1',
      leagueId: 'lea/a',
      mode: 'full',
      existing: 'workAround',
      status: 'open',
      createdAt: '2026-10-22T12:00:00.000Z',
      options: [],
      blocking: 'not enough 50/70 field time to give every team 4 games',
      provenOptimal: true,
      edits: { option: 0, rejectedGameKeys: [], addedGames: [] },
      replacing: 0,
      publishedOption: null,
      publishedAt: null,
      published: [],
      teams: [],
      divisions: [],
      fields: []
    }
    const listed: GameToReschedule = {
      previewId: 'spv/1',
      gameKey: 'g1',
      gameId: null,
      divisionId: 'sea_a',
      homeTeamId: 'tem_a',
      awayTeamId: 'tem_b',
      homeTeamName: 'Demo Hawks',
      awayTeamName: 'Demo Owls',
      startAt: '2027-04-17T14:00:00.000Z',
      endAt: null,
      timezone: 'UTC',
      exhibition: false,
      fieldId: null,
      reason: 'declined'
    }
    const added = {
      divisionId: 'sea_a',
      homeTeamId: 'tem_a',
      awayTeamId: 'tem_b',
      exhibition: false,
      fieldId: 'fld_one',
      size: '50/70' as const,
      startAt: '2027-04-17T14:00:00.000Z',
      endAt: '2027-04-17T15:30:00.000Z'
    }
    const engine = input({ divisions: [], fields: [] })
    const { api, calls } = client([
      { id: 'spv/1', input: engine, solverLimitMs: 120000 },
      preview,
      preview,
      preview,
      { preview, scheduled: 1, awaiting: 0, removed: 0 },
      { items: [listed] }
    ])
    expect(
      await api.buildSchedulePreview('lea/a', {
        mode: 'full',
        existing: 'workAround'
      })
    ).deep.equals(preview)
    await api.schedulePreview('spv/1')
    await api.editSchedulePreview('spv/1', { option: 0, addedGames: [added] })
    expect((await api.publishSchedulePreview('spv/1', 0)).scheduled).equals(1)
    expect(await api.gamesToReschedule('lea/a', 'szn/a')).deep.equals([listed])
    expect(calls).deep.equals([
      [
        'POST',
        '/api/v1/leagues/lea%2Fa/schedule-previews/preparations',
        // The flag says this app builds from the input without exhibition
        // games; the server refuses an installed app that does not send it.
        { mode: 'full', existing: 'workAround', supportsRunInput: true }
      ],
      [
        'PUT',
        '/api/v1/schedule-previews/spv%2F1/result',
        engineResult(await buildSchedule({ input: engine, limitMs: 120000 }))
      ],
      ['GET', '/api/v1/schedule-previews/spv%2F1', undefined],
      [
        'PUT',
        '/api/v1/schedule-previews/spv%2F1',
        { option: 0, addedGames: [added], supportsScheduleSend: true }
      ],
      [
        'POST',
        '/api/v1/schedule-previews/spv%2F1/publications',
        { option: 0, supportsScheduleSend: true, supportsPractices: true }
      ],
      [
        'GET',
        '/api/v1/leagues/lea%2Fa/games-to-reschedule?seasonId=szn%2Fa',
        undefined
      ]
    ])
  })

  it('builds with this platform’s engine', async () => {
    const engine = input({
      divisions: [
        division({
          regularGames: 2,
          windows: [
            {
              from: '2027-03-01',
              hours: [{ weekday: 6, start: '08:00', end: '18:00' }]
            }
          ]
        })
      ]
    })
    const preview: SchedulePreview = {
      id: 'spv/1',
      leagueId: 'lea',
      mode: 'full',
      existing: 'workAround',
      status: 'open',
      createdAt: '2026-10-22T12:00:00.000Z',
      options: [],
      blocking: null,
      provenOptimal: true,
      edits: { option: 0, rejectedGameKeys: [], addedGames: [] },
      replacing: 0,
      publishedOption: null,
      publishedAt: null,
      published: [],
      teams: [],
      divisions: [],
      fields: []
    }
    const { api, calls } = client([
      { id: 'spv/1', input: engine, solverLimitMs: 120000 },
      preview
    ])
    await api.buildSchedulePreview('lea', { mode: 'full' })
    const sent = calls[1][2] as { options: Array<{ games: unknown[] }> }
    expect(sent.options[0].games.length).greaterThan(0)
    expect(sent).deep.equals(
      engineResult(await buildSchedule({ input: engine, limitMs: 120000 }))
    )
    expect(sent).include({ provenOptimal: true })
  }).timeout(60_000)

  it('sends no result when the engine fails, discards the preparation, and throws its typed failure', async () => {
    const engine = input({ divisions: [], fields: [] })
    const path = require.resolve('./scheduler/engine')
    const real = require.cache[path]
    for (const failure of ['noSolver', 'broken', 'blocked'] as const) {
      require.cache[path] = {
        ...real,
        exports: {
          ...(real?.exports as object),
          buildSchedule: async () => ({
            kind: 'failure',
            failure,
            message: `The build failed: ${failure}`
          })
        }
      } as unknown as NodeJS.Module
      try {
        const { api, calls } = client([
          { id: 'spv/1', input: engine, solverLimitMs: 120000 },
          { discarded: true }
        ])
        let thrown: unknown
        try {
          await api.buildSchedulePreview('lea', { mode: 'full' })
        } catch (error) {
          thrown = error
        }
        expect(thrown, failure).instanceOf(EngineFailureError)
        expect(thrown).include({
          failure,
          message: `The build failed: ${failure}`
        })
        expect(calls.map(([method, url]) => `${method} ${url}`)).deep.equals([
          'POST /api/v1/leagues/lea/schedule-previews/preparations',
          'DELETE /api/v1/schedule-previews/spv%2F1/preparation'
        ])
      } finally {
        require.cache[path] = real
      }
    }
  })

  it('reads a preparation without a time limit as two minutes', async () => {
    const engine = input({ divisions: [], fields: [] })
    const path = require.resolve('./scheduler/engine')
    const real = require.cache[path]
    let limitMs: number | undefined
    require.cache[path] = {
      ...real,
      exports: {
        ...(real?.exports as object),
        buildSchedule: async (request: EngineRequest) => {
          limitMs = request.limitMs
          return { kind: 'failure', failure: 'broken', message: 'Stop.' }
        }
      }
    } as unknown as NodeJS.Module
    try {
      const { api } = client([{ id: 'spv/1', input: engine }, {}])
      await api
        .buildSchedulePreview('lea', { mode: 'full' })
        .catch(() => undefined)
      expect(limitMs).equals(120_000)
    } finally {
      require.cache[path] = real
    }
  })

  it('sends the same result again while offline or the server fails, and stops at a refusal of the result', async () => {
    const engine = input({ divisions: [], fields: [] })
    const refusal = (code: string, status: number): Response =>
      new Response(JSON.stringify({ code, message: 'Refused.' }), { status })
    const preview = { id: 'spv/1' }
    let dropped = false
    let offlinePuts = 0
    const offline = new TeamStationClient({
      baseUrl: '/api/v1',
      fetch: async (_url: unknown, init?: { method?: string }) => {
        if (init?.method === 'PUT') offlinePuts++
        if (init?.method === 'PUT' && !dropped) {
          dropped = true
          throw new TypeError('Network request failed')
        }
        return new Response(
          JSON.stringify(
            init?.method === 'POST'
              ? { id: 'spv/1', input: engine, solverLimitMs: 120000 }
              : preview
          ),
          { status: 200 }
        )
      }
    })
    await offline
      .buildSchedulePreview('lea', { mode: 'full' }, {}, [0, 0])
      .catch(() => undefined)
    expect(dropped).equals(true)
    expect(offlinePuts).equals(2)
    // A failing server is asked again too, and a gateway's bare 502.
    const failing = client([
      { id: 'spv/1', input: engine, solverLimitMs: 120000 },
      refusal('unavailable', 503),
      new Response('Bad gateway', { status: 502 }),
      preview
    ])
    await failing.api
      .buildSchedulePreview('lea', { mode: 'full' }, {}, [0, 0])
      .catch(() => undefined)
    expect(failing.calls.filter(([method]) => method === 'PUT')).has.length(3)
    // A refusal of the result itself is final.
    const final = client([
      { id: 'spv/1', input: engine, solverLimitMs: 120000 },
      refusal('badRequest', 400)
    ])
    const error = await final.api
      .buildSchedulePreview('lea', { mode: 'full' }, {}, [0, 0])
      .catch((caught: unknown) => caught)
    expect(String(error)).includes('Refused.')
    expect(final.calls.filter(([method]) => method === 'PUT')).has.length(1)
    // The refused result leaves nothing behind.
    expect(final.calls.map(([method]) => method)).deep.equals([
      'POST',
      'PUT',
      'DELETE'
    ])
  })

  it('reads the league’s previous preview, or none', async () => {
    const latest = {
      id: 'spv/1',
      status: 'published',
      createdAt: '2026-10-22T12:00:00.000Z',
      divisionIds: ['sea_a'],
      publishedAt: '2026-10-23T12:00:00.000Z'
    }
    const { api, calls } = client([latest, null])
    expect(await api.latestSchedulePreview('lea/a')).deep.equals(latest)
    expect(await api.latestSchedulePreview('lea/a')).equals(null)
    expect(calls[0]).deep.equals([
      'GET',
      '/api/v1/leagues/lea%2Fa/schedule-previews/latest',
      undefined
    ])
  })

  it('reads each preview division’s first day, and a division without one', async () => {
    const division = {
      id: 'sea_a',
      name: 'Demo Regular',
      timezone: 'UTC',
      gameMinutes: 90,
      startsOn: '2027-03-01',
      participants: [],
      exhibitionTeams: []
    }
    const preview = {
      id: 'spv/1',
      leagueId: 'lea/a',
      mode: 'full',
      existing: null,
      status: 'open',
      createdAt: '2026-10-22T12:00:00.000Z',
      options: [],
      blocking: null,
      edits: { option: 0, rejectedGameKeys: [], addedGames: [] },
      replacing: 0,
      publishedOption: null,
      publishedAt: null,
      published: [],
      teams: [],
      divisions: [division],
      fields: []
    }
    const { startsOn: _dropped, ...undated } = division
    const stored = {
      ...preview,
      divisions: [
        {
          ...division,
          participants: ['tem_a'],
          exhibitionTeams: ['tem_x', 'tem_a']
        }
      ]
    }
    const { api } = client([
      preview,
      { ...preview, divisions: [undated] },
      stored
    ])
    const [read] = (await api.schedulePreview('spv/1')).divisions
    expect(read.startsOn).equals('2027-03-01')
    // The key the server keeps for installed apps is not kept.
    expect(read).not.have.property('exhibitionTeams')
    // An answer from a server that does not send it yet still reads.
    expect((await api.schedulePreview('spv/1')).divisions[0].startsOn).equals(
      undefined
    )
    // A preview stored before M1 kept its flagged teams apart: they read
    // as participants, once each.
    expect(
      (await api.schedulePreview('spv/1')).divisions[0].participants
    ).deep.equals(['tem_a', 'tem_x'])
  })
})

/** Runs `work` with `./scheduler/engine`'s `buildSchedule` replaced by `fake`. */
async function withEngine(
  fake: (
    request: EngineRequest,
    session: EngineSession
  ) => Promise<EngineBuild>,
  work: () => Promise<void>
): Promise<void> {
  const path = require.resolve('./scheduler/engine')
  const real = require.cache[path]
  require.cache[path] = {
    ...real,
    exports: { ...(real?.exports as object), buildSchedule: fake }
  } as unknown as NodeJS.Module
  try {
    await work()
  } finally {
    require.cache[path] = real
  }
}

describe('api client schedule builds', () => {
  const engine = input({ divisions: [], fields: [] })
  const built: EngineBuild = {
    kind: 'options',
    options: [],
    causes: [],
    blocking: 'not enough field time',
    blockingCause: null,
    targets: [],
    provenOptimal: false
  }
  const preview: SchedulePreview = {
    id: 'spv/1',
    leagueId: 'lea',
    mode: 'full',
    existing: null,
    status: 'open',
    createdAt: '2026-10-22T12:00:00.000Z',
    options: [],
    blocking: 'not enough field time',
    provenOptimal: false,
    edits: { option: 0, rejectedGameKeys: [], addedGames: [] },
    replacing: 0,
    publishedOption: null,
    publishedAt: null,
    published: [],
    teams: [],
    divisions: [],
    fields: []
  }
  const limit: EngineLimit = {
    kind: 'limit',
    stage: 'targets',
    bestGames: 330,
    boundGames: 338,
    solvedMs: 3000
  }

  it('times the preparation and the upload, forwards the engine’s events, passes the limit and answers it', async () => {
    const heard: BuildEvent[] = []
    const asked: BuildLimit[] = []
    let sentRequest: EngineRequest | undefined
    let decision: string | undefined
    await withEngine(
      async (request, session) => {
        sentRequest = request
        session.onProgress?.({ kind: 'phase', phase: 'context', ms: 12 })
        session.onProgress?.(limit)
        decision = await session.onLimit?.(limit)
        return built
      },
      async () => {
        const { api, calls } = client([
          { id: 'spv/1', input: engine, solverLimitMs: 3000 },
          preview
        ])
        const answer = await api.buildSchedulePreview(
          'lea',
          { mode: 'full' },
          {
            onProgress: event => heard.push(event),
            onLimit: async state => {
              asked.push(state)
              return 'continue'
            }
          }
        )
        expect(answer).deep.equals(preview)
        expect(sentRequest).deep.equals({ input: engine, limitMs: 3000 })
        expect(decision).equals('continue')
        expect(asked).deep.equals([limit])
        // The client's own steps are heard starting, then ending, around
        // the engine's.
        expect(heard.map(event => event.kind)).deep.equals([
          'phase-start',
          'phase',
          'phase',
          'limit',
          'phase-start',
          'phase'
        ])
        expect(heard[0]).deep.equals({
          kind: 'phase-start',
          phase: 'preparing'
        })
        expect(heard[1]).include({ kind: 'phase', phase: 'preparing' })
        expect(heard[2]).deep.equals({
          kind: 'phase',
          phase: 'context',
          ms: 12
        })
        expect(heard[4]).deep.equals({ kind: 'phase-start', phase: 'upload' })
        expect(heard[5]).include({ kind: 'phase', phase: 'upload' })
        for (const event of heard)
          if (event.kind === 'phase') expect(event.ms).at.least(0)
        // A schedule taken at the limit is stored as not proven the best.
        expect(calls[1][2]).deep.equals({
          options: [],
          blocking: 'not enough field time',
          provenOptimal: false
        })
      }
    )
  })

  it('cancels the engine on abort, discards the preparation and rejects as canceled', async () => {
    const abort = new AbortController()
    let stopped = false
    await withEngine(
      async (_request, session) =>
        await new Promise<EngineBuild>(resolve => {
          session.signal?.addEventListener('abort', () => {
            stopped = true
            resolve({
              kind: 'failure',
              failure: 'canceled',
              message: 'The build was canceled'
            })
          })
          setTimeout(() => {
            abort.abort()
          }, 0)
        }),
      async () => {
        const { api, calls } = client([
          { id: 'spv/1', input: engine, solverLimitMs: 120000 },
          { discarded: true }
        ])
        const error = await api
          .buildSchedulePreview(
            'lea',
            { mode: 'full' },
            { signal: abort.signal }
          )
          .catch((caught: unknown) => caught)
        expect(stopped).equals(true)
        expect(error).instanceOf(EngineFailureError)
        expect(error).include({ failure: 'canceled' })
        expect(calls.map(([method, url]) => `${method} ${url}`)).deep.equals([
          'POST /api/v1/leagues/lea/schedule-previews/preparations',
          'DELETE /api/v1/schedule-previews/spv%2F1/preparation'
        ])
      }
    )
  })

  it('discards the preparation when the build is canceled at its limit, or aborted before or after the engine runs', async () => {
    // Canceled at the limit: the engine answers the failure itself.
    await withEngine(
      async () => ({
        kind: 'failure',
        failure: 'canceled',
        message: 'The build was canceled'
      }),
      async () => {
        const { api, calls } = client([
          { id: 'spv/1', input: engine, solverLimitMs: 120000 },
          new Response('{"code":"internal","message":"Down."}', { status: 500 })
        ])
        const error = await api
          .buildSchedulePreview('lea', { mode: 'full' })
          .catch((caught: unknown) => caught)
        // The discard's own failure is not the build's.
        expect(error).include({ failure: 'canceled' })
        expect(calls.map(([method]) => method)).deep.equals(['POST', 'DELETE'])
      }
    )
    let ran = false
    await withEngine(
      async () => {
        ran = true
        return built
      },
      async () => {
        // Aborted before it starts: nothing is asked of the server.
        const before = new AbortController()
        before.abort()
        const early = client([])
        expect(
          await early.api
            .buildSchedulePreview(
              'lea',
              { mode: 'full' },
              { signal: before.signal }
            )
            .catch((caught: unknown) => caught)
        ).include({ failure: 'canceled' })
        expect(early.calls).deep.equals([])
        // Aborted while the server prepares: the engine never runs.
        const during = new AbortController()
        const preparing = client([
          () => {
            during.abort()
            return { id: 'spv/1', input: engine, solverLimitMs: 120000 }
          },
          { discarded: true }
        ])
        const answer = preparing.api
          .buildSchedulePreview(
            'lea',
            { mode: 'full' },
            { signal: during.signal }
          )
          .catch((caught: unknown) => caught)
        expect(await answer).include({ failure: 'canceled' })
        expect(ran).equals(false)
        expect(preparing.calls.map(([method]) => method)).deep.equals([
          'POST',
          'DELETE'
        ])
        // Aborted as the engine returns: nothing is sent.
        const returning = new AbortController()
        const returned = client([
          { id: 'spv/1', input: engine, solverLimitMs: 120000 },
          { discarded: true }
        ])
        await withEngine(
          async () => {
            returning.abort()
            return built
          },
          async () => {
            expect(
              await returned.api
                .buildSchedulePreview(
                  'lea',
                  { mode: 'full' },
                  { signal: returning.signal }
                )
                .catch((caught: unknown) => caught)
            ).include({ failure: 'canceled' })
          }
        )
        expect(returned.calls.map(([method]) => method)).deep.equals([
          'POST',
          'DELETE'
        ])
        // Aborted while the result waits to be sent again.
        const retrying = new AbortController()
        const offline = client([
          { id: 'spv/1', input: engine, solverLimitMs: 120000 },
          new Response('{"code":"unavailable","message":"Later."}', {
            status: 503
          }),
          { discarded: true }
        ])
        const waiting = offline.api
          .buildSchedulePreview(
            'lea',
            { mode: 'full' },
            { signal: retrying.signal },
            [20]
          )
          .catch((caught: unknown) => caught)
        await new Promise(resolve => setTimeout(resolve, 5))
        retrying.abort()
        expect(await waiting).include({ failure: 'canceled' })
        expect(offline.calls.map(([method]) => method)).deep.equals([
          'POST',
          'PUT',
          'DELETE'
        ])
      }
    )
  })

  it('discards the preparation when the engine throws, and rethrows its error', async () => {
    for (const thrown of [
      new RangeError('Invalid time zone specified: Mars/Olympus'),
      new Error('The scheduler stopped working')
    ]) {
      await withEngine(
        async () => {
          throw thrown
        },
        async () => {
          const { api, calls } = client([
            { id: 'spv/1', input: engine, solverLimitMs: 120000 },
            { discarded: true }
          ])
          const error = await api
            .buildSchedulePreview('lea', { mode: 'full' })
            .catch((caught: unknown) => caught)
          expect(error).equals(thrown)
          expect(calls.map(([method, url]) => `${method} ${url}`)).deep.equals([
            'POST /api/v1/leagues/lea/schedule-previews/preparations',
            'DELETE /api/v1/schedule-previews/spv%2F1/preparation'
          ])
        }
      )
    }
  })

  it('discards the preparation when the upload runs out of retries', async () => {
    await withEngine(
      async () => built,
      async () => {
        const { api, calls } = client([
          { id: 'spv/1', input: engine, solverLimitMs: 120000 },
          new Response('{"code":"unavailable","message":"Later."}', {
            status: 503
          }),
          new Response('{"code":"unavailable","message":"Still later."}', {
            status: 503
          }),
          { discarded: true }
        ])
        const error = await api
          .buildSchedulePreview('lea', { mode: 'full' }, {}, [0])
          .catch((caught: unknown) => caught)
        expect(String(error)).includes('Still later.')
        expect(calls.map(([method]) => method)).deep.equals([
          'POST',
          'PUT',
          'PUT',
          'DELETE'
        ])
      }
    )
  })

  it('opens the preview the server kept when Cancel comes after its result was stored', async () => {
    await withEngine(
      async () => built,
      async () => {
        const retrying = new AbortController()
        const { api, calls } = client([
          { id: 'spv/1', input: engine, solverLimitMs: 120000 },
          // The server stored the result, but its answer was lost.
          new Response('{"code":"unavailable","message":"Later."}', {
            status: 503
          }),
          new Response(
            '{"code":"conflict","message":"This schedule was already built"}',
            { status: 409 }
          ),
          preview
        ])
        const waiting = api
          .buildSchedulePreview(
            'lea',
            { mode: 'full' },
            { signal: retrying.signal },
            [20]
          )
          .catch((caught: unknown) => caught)
        await new Promise(resolve => setTimeout(resolve, 5))
        retrying.abort()
        expect(await waiting).deep.equals(preview)
        expect(calls.map(([method, url]) => `${method} ${url}`)).deep.equals([
          'POST /api/v1/leagues/lea/schedule-previews/preparations',
          'PUT /api/v1/schedule-previews/spv%2F1/result',
          'DELETE /api/v1/schedule-previews/spv%2F1/preparation',
          'GET /api/v1/schedule-previews/spv%2F1'
        ])
      }
    )
    // A published preview the server kept opens the same way.
    await withEngine(
      async () => built,
      async () => {
        const { api } = client([
          { id: 'spv/1', input: engine, solverLimitMs: 120000 },
          new Response('{"code":"internal","message":"Lost."}', {
            status: 500
          }),
          new Response('{"code":"badRequest","message":"Refused."}', {
            status: 400
          }),
          new Response(
            '{"code":"conflict","message":"This schedule was already built"}',
            { status: 409 }
          ),
          { ...preview, status: 'published' }
        ])
        expect(
          await api
            .buildSchedulePreview('lea', { mode: 'full' }, {}, [0])
            .catch((caught: unknown) => caught)
        ).include({ id: 'spv/1', status: 'published' })
      }
    )
    // Before any result is sent, a refused discard is still a cancel.
    await withEngine(
      async () => ({
        kind: 'failure',
        failure: 'canceled',
        message: 'The build was canceled'
      }),
      async () => {
        const { api, calls } = client([
          { id: 'spv/1', input: engine, solverLimitMs: 120000 },
          new Response('{"code":"conflict","message":"Built."}', {
            status: 409
          })
        ])
        expect(
          await api
            .buildSchedulePreview('lea', { mode: 'full' })
            .catch((caught: unknown) => caught)
        ).include({ failure: 'canceled' })
        expect(calls.map(([method]) => method)).deep.equals(['POST', 'DELETE'])
      }
    )
  })

  it('says why a recalculation placed nothing again, rather than open the preview the server discarded', async () => {
    await withEngine(
      async () => built,
      async () => {
        const nothing =
          'None of the rejected games could be placed again (not enough field time). The preview is as it was.'
        const { api, calls } = client([
          { id: 'spv/2', input: engine, solverLimitMs: 120000 },
          new Response(JSON.stringify({ code: 'conflict', message: nothing }), {
            status: 409
          }),
          // The server discarded the recalculation itself, so it refuses
          // the discard as built.
          new Response(
            '{"code":"conflict","message":"This schedule was already built"}',
            { status: 409 }
          ),
          { ...preview, id: 'spv/2', status: 'discarded' }
        ])
        const error = await api
          .buildSchedulePreview(
            'lea',
            { mode: 'full', fromPreviewId: 'spv/1', option: 0 },
            {},
            [0]
          )
          .catch((caught: unknown) => caught)
        expect(error).instanceOf(Error)
        expect(String(error)).includes(nothing)
        expect(calls.map(([method, url]) => `${method} ${url}`)).deep.equals([
          'POST /api/v1/leagues/lea/schedule-previews/preparations',
          'PUT /api/v1/schedule-previews/spv%2F2/result',
          'DELETE /api/v1/schedule-previews/spv%2F2/preparation',
          'GET /api/v1/schedule-previews/spv%2F2'
        ])
      }
    )
  })

  it('discards at once when Cancel comes during a wait between uploads', async () => {
    await withEngine(
      async () => built,
      async () => {
        const waiting = new AbortController()
        const { api, calls } = client([
          { id: 'spv/1', input: engine, solverLimitMs: 120000 },
          new Response('{"code":"unavailable","message":"Later."}', {
            status: 503
          }),
          { discarded: true }
        ])
        const started = Date.now()
        const build = api
          .buildSchedulePreview(
            'lea',
            { mode: 'full' },
            { signal: waiting.signal },
            [60_000]
          )
          .catch((caught: unknown) => caught)
        await new Promise(resolve => setTimeout(resolve, 5))
        waiting.abort()
        expect(await build).include({ failure: 'canceled' })
        expect(Date.now() - started).lessThan(5000)
        expect(calls.map(([method]) => method)).deep.equals([
          'POST',
          'PUT',
          'DELETE'
        ])
      }
    )
  })
})

describe('api client builds with practices', () => {
  const league = practiceDeviceFixture()
  const preview = {
    id: 'spv/1',
    leagueId: 'lea',
    mode: 'full',
    existing: null,
    status: 'open',
    createdAt: '2026-10-22T12:00:00.000Z',
    options: [],
    blocking: null,
    edits: { option: 0, rejectedGameKeys: [], addedGames: [] },
    replacing: 0,
    publishedOption: null,
    publishedAt: null,
    teams: [],
    divisions: [],
    fields: []
  }
  /** Runs `work` with the device's practice build replaced by `fake`. */
  async function withDevice(
    fake: (
      input: PracticeInput,
      session: BuildSession
    ) => Promise<PracticeResult>,
    work: () => Promise<void>
  ): Promise<void> {
    const path = require.resolve('./practiceScheduler/device')
    const real = require.cache[path]
    require.cache[path] = {
      ...real,
      exports: { buildDevicePractices: fake }
    } as unknown as NodeJS.Module
    try {
      await work()
    } finally {
      if (real == null) Reflect.deleteProperty(require.cache, path)
      else require.cache[path] = real
    }
  }

  const games: EngineBuild = {
    kind: 'options',
    options: [1, 2].map(number => ({
      games: [
        {
          key: `g${number}`,
          divisionId: 'majors',
          homeTeamId: 'hawks',
          awayTeamId: 'owls',
          exhibition: false,
          fieldId: 'far',
          size: '50/70',
          startAt: `2027-03-0${number}T16:00:00.000Z`,
          endAt: `2027-03-0${number}T17:30:00.000Z`
        }
      ],
      fairness: [],
      reasons: [],
      unmet: [],
      score: [number]
    })),
    causes: [],
    blocking: null,
    blockingCause: null,
    targets: [],
    provenOptimal: true
  }
  const played = input({ divisions: [division()], fields: [] })
  const unplayed = input({ divisions: [], fields: [] })
  const prepared = {
    id: 'spv/1',
    input: played,
    solverLimitMs: 120000,
    practices: [{ leagueId: 'lea', name: 'Eastside', input: league }],
    practiceLimitMs: 130_000
  }
  const none: PracticeResult = { practices: [], shortfalls: [] }
  const PREPARE = 'POST /api/v1/leagues/lea/schedule-previews/preparations'
  const RESULT = 'PUT /api/v1/schedule-previews/spv%2F1/result'
  const DISCARD = 'DELETE /api/v1/schedule-previews/spv%2F1/preparation'
  const asked = (calls: Array<[string, string, unknown]>): string[] =>
    calls.map(([method, url]) => `${method} ${url}`)

  it('places each option’s practices after the games, and stores both at once', async () => {
    const heard: string[] = []
    const sent: PracticeInput[] = []
    await withEngine(
      async () => games,
      async () => {
        await withDevice(
          async given => {
            sent.push(given)
            return none
          },
          async () => {
            const { api, calls } = client([prepared, preview])
            await api.buildSchedulePreview(
              'lea',
              { mode: 'full', practices: true },
              {
                onProgress: event => {
                  heard.push(
                    'phase' in event ? `${event.kind} ${event.phase}` : ''
                  )
                }
              }
            )
            expect(asked(calls)).deep.equals([PREPARE, RESULT])
            expect(calls[0][2]).deep.equals({
              mode: 'full',
              practices: true,
              supportsRunInput: true
            })
            expect(calls[1][2]).deep.equals({
              ...engineResult(games),
              practices: [none, none]
            })
          }
        )
      }
    )
    // Each option's own game holds its teams.
    expect(sent.map(({ teamBusy }) => teamBusy[0].start)).deep.equals([
      Date.parse('2027-03-01T16:00:00.000Z'),
      Date.parse('2027-03-02T16:00:00.000Z')
    ])
    expect(sent[0].solverLimitMs).equals(130_000)
    expect(heard).deep.equals([
      'phase-start preparing',
      'phase preparing',
      'phase-start practices',
      'phase practices',
      'phase-start practices',
      'phase practices',
      'phase-start upload',
      'phase upload'
    ])
  })

  it('skips the engine only when no division plays games, and has it count a recalculation’s kept games', async () => {
    let engines = 0
    const counts = async (): Promise<EngineBuild> => {
      engines++
      return {
        ...games,
        options: [
          { games: [], fairness: [], reasons: ['Even'], unmet: [], score: [] }
        ]
      }
    }
    await withEngine(counts, async () => {
      await withDevice(
        async () => none,
        async () => {
          const alone = client([{ ...prepared, input: unplayed }, preview])
          await alone.api.buildSchedulePreview('lea', { mode: 'full' })
          expect(engines).equals(0)
          expect(alone.calls[1][2]).deep.equals({
            options: [
              { games: [], fairness: [], reasons: [], unmet: [], score: [] }
            ],
            blocking: null,
            practices: [none]
          })
          const again = client([
            {
              ...prepared,
              input: { ...played, required: [] },
              keep: { games: [], practices: [] }
            },
            preview
          ])
          await again.api.buildSchedulePreview('lea', {
            mode: 'partial',
            fromPreviewId: 'spv/0',
            option: 0,
            practices: true
          })
          expect(engines).equals(1)
          expect(again.calls[1][2]).deep.include({ practices: [none] })
          // With no practices either, the engine says why there is nothing.
          const empty = client([
            { ...prepared, input: unplayed, practices: [] },
            preview
          ])
          await empty.api.buildSchedulePreview('lea', { mode: 'full' })
          expect(engines).equals(2)
          expect(empty.calls[1][2]).not.have.property('practices')
        }
      )
    })
  })

  it('builds no practices for a blocked game build', async () => {
    await withEngine(
      async () => ({
        ...games,
        options: [],
        blocking: 'not enough field time'
      }),
      async () => {
        await withDevice(
          async () => {
            throw new Error('It started')
          },
          async () => {
            const { api, calls } = client([prepared, preview])
            await api.buildSchedulePreview('lea', { mode: 'full' })
            expect(calls[1][2]).deep.equals({
              options: [],
              blocking: 'not enough field time',
              provenOptimal: true
            })
          }
        )
      }
    )
  })

  it('stores the games when the practices break, and with no game discards and fails', async () => {
    const broken = new Error('The worker broke')
    await withEngine(
      async () => games,
      async () => {
        await withDevice(
          async () => {
            throw broken
          },
          async () => {
            const { api, calls } = client([prepared, preview])
            await api.buildSchedulePreview('lea', { mode: 'full' })
            expect(calls[1][2]).deep.equals({
              ...engineResult(games),
              practices: [{ failed: true }, { failed: true }]
            })
            const alone = client([{ ...prepared, input: unplayed }, {}])
            expect(
              await alone.api
                .buildSchedulePreview('lea', { mode: 'full' })
                .catch((error: unknown) => error)
            ).equals(broken)
            expect(asked(alone.calls)).deep.equals([PREPARE, DISCARD])
          }
        )
      }
    )
  })

  it('cancels on abort while the device places: nothing is sent, and the preparation is discarded', async () => {
    const abort = new AbortController()
    await withEngine(
      async () => games,
      async () => {
        await withDevice(
          async (_input, { signal }) => {
            abort.abort()
            expect(signal?.aborted).equals(true)
            throw new Error('The worker stopped')
          },
          async () => {
            const { api, calls } = client([prepared, {}])
            const failure = await api
              .buildSchedulePreview(
                'lea',
                { mode: 'full' },
                { signal: abort.signal }
              )
              .catch((error: unknown) => error)
            expect(failure).instanceOf(EngineFailureError)
            expect(failure).include({ failure: 'canceled' })
            expect(asked(calls)).deep.equals([PREPARE, DISCARD])
          }
        )
      }
    )
  })
})
