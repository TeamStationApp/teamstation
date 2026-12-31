import { expect } from 'chai'
import { sql } from 'kysely'
import { afterEach, beforeEach, describe, it } from 'mocha'
import { Client } from 'pg'

import type {
  CrossSchedule,
  DivisionScheduleSettings,
  ScheduleSettings,
  ScheduleSetup
} from '../../common/divisionScheduling'
import { makeId } from '../../common/ids'
import {
  type PracticeSettings,
  WINDOW_PRACTICE
} from '../../common/practiceSettings'
import { TEAM_TINTS } from '../../common/teamTints'
import { userIdOfGumbo } from '../../common/userId'
import { migration111ScheduleWeekParts } from '../../migrate/migrations/111scheduleWeekParts'
import { withSeasonNames } from '../../migrate/testDatabase'
import { type GroupFixture, groupFixture } from '../../test/groupFixtures'
import {
  chosenDivisionIds,
  saveCrossSchedule,
  scheduleSetup
} from '../scheduler/setup'
import { CLAIM_WAIT_MS } from '../venues/ownership'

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
  endsOn: '2027-05-31',
  blackouts: ['2027-04-04'],
  timedBlackouts: [{ date: '2027-04-11', start: '09:00', end: '12:00' }],
  windows: [
    {
      from: '2027-04-01',
      hours: [{ weekday: 6, start: '09:00', end: '17:00' }]
    },
    {
      from: '2027-03-01',
      hours: [{ weekday: 2, start: '17:30', end: '21:00' }]
    }
  ]
}

describe('scheduling setup routes', function () {
  this.timeout(120000)
  let f: GroupFixture
  const json = async <T>(response: Response, status = 200): Promise<T> => {
    const text = await response.text()
    expect(response.status, text).equals(status)
    return JSON.parse(text) as T
  }
  const flag = async (
    divisionId: string,
    teamId: string,
    exhibition: unknown,
    user = 101
  ): Promise<Response> =>
    await f.h.request(
      'PUT',
      `/divisions/${divisionId}/memberships/${teamId}`,
      { exhibition },
      user
    )
  /** A team taking part actively, not owned by the division. */
  const activeTeam = async (id: string, divisionId: string): Promise<void> => {
    await f.h.db
      .insertInto('teams')
      .values({ id, name: `Demo ${id}` })
      .execute()
    await f.h.db
      .insertInto('division_teams')
      .values({ division_id: divisionId, team_id: id, joined_at: new Date() })
      .execute()
  }
  /** A venue with one field, claimed by a league. */
  const venue = async (
    id: string,
    leagueId: string | null,
    status: 'pending' | 'approved' = 'approved'
  ): Promise<string> => {
    await f.h.db
      .insertInto('venues')
      .values({
        id,
        google_place_id: `place-${id}`,
        name: `Demo Park ${id}`,
        latitude: 40,
        longitude: -75,
        timezone: 'America/New_York'
      })
      .execute()
    await f.h.db
      .insertInto('venue_fields')
      .values({
        id: `fld_${id}`,
        venue_id: id,
        name: 'Field 1',
        sizes: ['46/60', '50/70', '60/90'],
        starts_on: '2027-03-15',
        ends_on: '2027-10-31'
      })
      .execute()
    if (leagueId != null)
      await f.h.db
        .insertInto('venue_claims')
        .values({
          id: `vcl_${id}`,
          venue_id: id,
          league_id: leagueId,
          kind: 'claim',
          requested_by: userIdOfGumbo(101),
          status,
          requested_at: f.clock.now(),
          approves_at: new Date(f.clock.now().getTime() + CLAIM_WAIT_MS),
          decided_at: status === 'pending' ? null : f.clock.now()
        })
        .execute()
    return `fld_${id}`
  }
  beforeEach(async () => {
    f = await groupFixture()
  })
  afterEach(async () => {
    await f?.h.close()
  })

  it('round-trips practice-only fields and blocks independently of game settings for a league admin', async () => {
    const path = `/divisions/${f.divisionA}/practice-settings`
    const defaults = {
      fieldIds: [],
      blocks: [],
      blackouts: [],
      timedBlackouts: [],
      teamPreferences: {},
      fieldRanks: {},
      ...WINDOW_PRACTICE
    }
    expect(
      await json(await f.h.request('GET', path, undefined, 101))
    ).deep.equals({ ...defaults, selectedFields: [] })
    const fieldId = await venue('practice-area', null)
    await f.h.db
      .updateTable('venue_fields')
      .set({ sizes: [] })
      .where('id', '=', fieldId)
      .execute()
    const saved: PracticeSettings = {
      fieldIds: [fieldId],
      blocks: [
        {
          from: '2026-12-01',
          until: '2026-12-31',
          weekdayPractices: 2,
          weekendPractices: 1,
          hours: [{ weekday: 2, start: '16:00', end: '19:00' }],
          practiceMinutes: 60,
          sameSlot: false,
          shareTeams: 2
        }
      ],
      blackouts: ['2026-12-25'],
      timedBlackouts: [{ date: '2026-12-08', start: '16:00', end: '17:30' }],
      teamPreferences: {},
      fieldRanks: { [fieldId]: 4.9 }
    }
    // Beside each window's own, the first one's values for an older app.
    const answered = {
      ...saved,
      practiceMinutes: 60,
      sameSlot: false,
      shareTeams: 2
    }
    expect(await json(await f.h.request('PUT', path, saved, 101))).deep.equals(
      answered
    )
    const { selectedFields, ...read } = await json<
      PracticeSettings & {
        selectedFields: Array<{ id: string; sizes: string[] }>
      }
    >(await f.h.request('GET', path, undefined, 101))
    expect(read).deep.equals(answered)
    expect(
      await f.h.db
        .selectFrom('division_practice_settings')
        .select('blocks')
        .where('division_id', '=', f.divisionA)
        .executeTakeFirstOrThrow()
    ).deep.equals({ blocks: saved.blocks })
    expect(selectedFields).length(1)
    expect(selectedFields[0]).deep.includes({ id: fieldId, sizes: [] })
    expect((await f.h.request('GET', path, undefined, 102)).status).equals(403)
    expect((await f.h.request('PUT', path, defaults, 102)).status).equals(403)
    expect(
      (
        await f.h.request(
          'PUT',
          path,
          { ...saved, blocks: [...saved.blocks, ...saved.blocks] },
          101
        )
      ).status
    ).equals(400)
    // A slot holds the team and at most four others.
    const tooMany = await f.h.request(
      'PUT',
      path,
      { ...saved, blocks: [{ ...saved.blocks[0], shareTeams: 5 }] },
      101
    )
    expect(tooMany.status).equals(400)
    expect(await tooMany.text()).includes(
      'Choose from 0 to 4 other teams to share a practice'
    )
    expect(
      await json(await f.h.request('GET', path, undefined, 101))
    ).deep.equals({ ...answered, selectedFields })
    // Each save replaces both blackout lists: an empty one clears what was
    // stored, and so does one left out.
    const { blackouts, timedBlackouts, ...unlisted } = saved
    const none = { blackouts: [], timedBlackouts: [] }
    const cleared = { ...answered, ...none }
    for (const body of [{ ...saved, ...none }, unlisted]) {
      expect(
        await json(await f.h.request('PUT', path, saved, 101))
      ).deep.includes({ blackouts, timedBlackouts })
      expect(await json(await f.h.request('PUT', path, body, 101))).deep.equals(
        cleared
      )
      expect(
        await json(await f.h.request('GET', path, undefined, 101))
      ).deep.equals({ ...cleared, selectedFields })
    }
  })

  it('keeps each window’s own practice values, and the preferred times, through a save from an app that sends one set for the division', async () => {
    const path = `/divisions/${f.divisionA}/practice-settings`
    const hours = [{ weekday: 2, start: '16:00', end: '19:00' }]
    const sent = {
      from: '2026-12-01',
      until: '2026-12-31',
      weekdayPractices: 2,
      weekendPractices: 1,
      hours
    }
    const later = { ...sent, from: '2027-01-01', until: '2027-01-31' }
    const own = { practiceMinutes: 120, sameSlot: false, shareTeams: 3 }
    const tuesday = [{ weekday: 2, on: true, start: '16:30', end: '19:00' }]
    await activeTeam('tem_prefers', f.divisionA)
    const saved = await json<PracticeSettings>(
      await f.h.request(
        'PUT',
        path,
        {
          fieldIds: [],
          blocks: [{ ...sent, ...own }],
          teamPreferences: { tem_prefers: tuesday, tem_elsewhere: tuesday }
        },
        101
      )
    )
    // Only the division's own teams have preferred times.
    expect(saved.teamPreferences).deep.equals({ tem_prefers: tuesday })
    const older = await json<PracticeSettings>(
      await f.h.request(
        'PUT',
        path,
        {
          fieldIds: [],
          // As it was answered for the division: its first window's.
          ...own,
          blocks: [sent, later]
        },
        101
      )
    )
    expect(older.blocks).deep.equals([
      { ...sent, ...own },
      { ...later, ...own }
    ])
    expect(older).include(own)
    // Changing one would be lost, and says so.
    expect(
      (
        await f.h.request(
          'PUT',
          path,
          { fieldIds: [], ...own, practiceMinutes: 60, blocks: [sent, later] },
          101
        )
      ).status
    ).equals(410)
    expect(older.teamPreferences).deep.equals(saved.teamPreferences)
    const { selectedFields, ...read } = await json<
      PracticeSettings & { selectedFields: unknown[] }
    >(await f.h.request('GET', path, undefined, 101))
    expect(selectedFields).deep.equals([])
    expect(read).deep.equals(older)
  })

  it('keeps each division’s field priorities for games and for practices, through a save that sends none', async () => {
    const north = await venue('north', f.leagueA)
    const games = { [north]: 5 }
    const practices = { [north]: 2.5 }
    const gamePath = `/divisions/${f.divisionA}/schedule-settings`
    const practicePath = `/divisions/${f.divisionA}/practice-settings`
    const older = { ...SETTINGS, fieldIds: [north] }
    const olderPractices = { fieldIds: [north], blocks: [] }
    for (const fieldRanks of [games, undefined])
      expect(
        (
          await json<DivisionScheduleSettings>(
            await f.h.request('PUT', gamePath, { ...older, fieldRanks }, 101)
          )
        ).settings.fieldRanks
      ).deep.equals(games)
    for (const fieldRanks of [practices, undefined])
      expect(
        (
          await json<PracticeSettings>(
            await f.h.request(
              'PUT',
              practicePath,
              { ...olderPractices, fieldRanks },
              101
            )
          )
        ).fieldRanks
      ).deep.equals(practices)
    const setup = await json<ScheduleSetup>(
      await f.h.request(
        'GET',
        `/leagues/${f.leagueA}/schedule-setup`,
        undefined,
        101
      )
    )
    const ranked = setup.divisions.find(({ id }) => id === f.divisionA)!
    expect(ranked.settings.fieldRanks).deep.equals(games)
    expect(ranked.practices).deep.equals({
      fieldIds: [north],
      fieldRanks: practices,
      // It has a practice field, and no window to practice in.
      scheduled: false
    })
    expect(
      setup.divisions.find(({ id }) => id !== f.divisionA)!.practices
    ).deep.equals({ fieldIds: [], fieldRanks: {}, scheduled: false })
    for (const [path, body] of [
      [gamePath, older],
      [practicePath, olderPractices]
    ] as const)
      for (const rank of [0, 100, 2.55, '5'])
        expect(
          (
            await f.h.request(
              'PUT',
              path,
              { ...body, fieldRanks: { [north]: rank } },
              101
            )
          ).status,
          `${path} ${rank}`
        ).equals(400)
  })

  it('answers whether the venue alone names each chosen field: its only live field, still named Main field', async () => {
    const path = `/divisions/${f.divisionA}/practice-settings`
    const main = await venue('main', f.leagueA)
    await f.h.db
      .updateTable('venue_fields')
      .set({ name: 'Main field', sizes: [] })
      .where('id', '=', main)
      .execute()
    const other = await venue('other', null)
    await json(
      await f.h.request(
        'PUT',
        path,
        {
          fieldIds: [main, other],
          blocks: [],
          blackouts: [],
          timedBlackouts: []
        },
        101
      )
    )
    const byVenue = async (): Promise<Record<string, boolean>> =>
      Object.fromEntries(
        (
          await json<{
            selectedFields: Array<{ id: string; byVenue: boolean }>
          }>(await f.h.request('GET', path, undefined, 101))
        ).selectedFields.map(field => [field.id, field.byVenue])
      )
    expect(await byVenue()).deep.equals({ [main]: true, [other]: false })
    // The league's own venue's fields in its setup answer it the same way.
    const setup = await json<{
      fields: Array<{ id: string; byVenue: boolean }>
    }>(
      await f.h.request(
        'GET',
        `/leagues/${f.leagueA}/schedule-setup`,
        undefined,
        101
      )
    )
    expect(setup.fields.find(field => field.id === main)?.byVenue).equals(true)
    // A live field beside it names it with its venue again; a deleted one
    // does not.
    await f.h.db
      .insertInto('venue_fields')
      .values({ id: 'fld_beside', venue_id: 'main', name: 'Beside', sizes: [] })
      .execute()
    expect(await byVenue()).deep.equals({ [main]: false, [other]: false })
    await f.h.db
      .updateTable('venue_fields')
      .set({ deleted_at: f.clock.now() })
      .where('id', '=', 'fld_beside')
      .execute()
    expect(await byVenue()).deep.equals({ [main]: true, [other]: false })
    // Renamed, the only field is named with its venue.
    await f.h.db
      .updateTable('venue_fields')
      .set({ name: 'North diamond' })
      .where('id', '=', main)
      .execute()
    expect(await byVenue()).deep.equals({ [main]: false, [other]: false })
  })

  it('saves weekly portion caps, preserves omitted fields, and validates new values', async () => {
    const path = `/divisions/${f.divisionA}/schedule-settings`
    const initial = await json<DivisionScheduleSettings>(
      await f.h.request('GET', path, undefined, 101)
    )
    expect(initial.settings).includes({
      maxGamesOnWeekdays: 1,
      maxGamesOnWeekend: 1,
      preferGameOn: 'weekend'
    })
    const settings = {
      ...initial.settings,
      maxGamesOnWeekdays: 2,
      maxGamesOnWeekend: 0,
      preferGameOn: 'weekdays'
    }
    await json(await f.h.request('PUT', path, settings, 101))
    const { maxGamesOnWeekdays, maxGamesOnWeekend, preferGameOn, ...legacy } =
      settings
    const saved = await json<DivisionScheduleSettings>(
      await f.h.request('PUT', path, { ...legacy, gameMinutes: 90 }, 101)
    )
    expect(saved.settings).includes({
      maxGamesOnWeekdays,
      maxGamesOnWeekend,
      preferGameOn,
      gameMinutes: 90
    })
    for (const [key, value] of [
      ['maxGamesOnWeekdays', -1],
      ['maxGamesOnWeekend', 0.5],
      ['maxGamesOnWeekend', 201],
      ['preferGameOn', 'daily'],
      ['maxGamesOnWeekend', null]
    ])
      expect(
        (
          await f.h.request(
            'PUT',
            path,
            { ...settings, [key as string]: value },
            101
          )
        ).status
      ).equals(400)
    expect((await f.h.request('PUT', path, settings, 102)).status).equals(403)
  })

  it('migrates populated division settings to checked defaults and reverses the columns', async () => {
    const path = `/divisions/${f.divisionA}/schedule-settings`
    const initial = await json<DivisionScheduleSettings>(
      await f.h.request('GET', path, undefined, 101)
    )
    await json(await f.h.request('PUT', path, initial.settings, 101))
    await withSeasonNames(
      async text => await sql.raw(text).execute(f.h.db),
      async () => {
        await sql.raw(migration111ScheduleWeekParts.down).execute(f.h.db)
        await sql.raw(migration111ScheduleWeekParts.up).execute(f.h.db)
      }
    )
    const saved = await json<DivisionScheduleSettings>(
      await f.h.request('GET', path, undefined, 101)
    )
    expect(saved.settings).includes({
      maxGamesOnWeekdays: 1,
      maxGamesOnWeekend: 1,
      preferGameOn: 'weekend'
    })
    for (const assignment of [
      'max_games_on_weekdays = -1',
      'max_games_on_weekend = 201',
      "prefer_game_on = 'daily'"
    ]) {
      let rejected = false
      await sql
        .raw(`update division_schedule_settings set ${assignment}`)
        .execute(f.h.db)
        .catch(() => {
          rejected = true
        })
      expect(rejected).equals(true)
    }
  })

  it('flags exhibition teams for a division admin, parent-managed or active, and lists them as exhibition teams', async () => {
    await activeTeam('tem_active', f.divisionA)
    expect((await flag(f.divisionA, f.teamA, true, 102)).status).equals(403)
    expect((await flag(f.divisionA, f.teamA, 'yes')).status).equals(400)
    expect((await flag(f.divisionA, f.teamB, true)).status).equals(404)
    expect(await json(await flag(f.divisionA, f.teamA, true))).deep.equals({
      divisionId: f.divisionA,
      teamId: f.teamA,
      exhibition: true
    })
    await json(await flag(f.divisionA, 'tem_active', true))
    await json(await flag(f.divisionA, 'tem_active', false))
    const teams = await json<
      Array<{ id: string; exhibition: boolean; divisionCategory: string }>
    >(
      await f.h.request(
        'GET',
        `/divisions/${f.divisionA}/teams`,
        undefined,
        101
      )
    )
    expect(
      teams.map(team => [team.id, team.exhibition, team.divisionCategory])
    ).deep.equals([
      [f.teamA, true, 'exhibition'],
      ['tem_active', false, 'unscheduled']
    ])
  })

  it('reads defaults, then round-trips a division’s settings, for its league’s admin', async () => {
    const path = `/divisions/${f.divisionA}/schedule-settings`
    expect(
      await json<DivisionScheduleSettings>(
        await f.h.request('GET', path, undefined, 101)
      )
    ).deep.equals({
      divisionId: f.divisionA,
      saved: false,
      settings: {
        fieldIds: [],
        fieldSize: '46/60',
        gameMinutes: 120,
        bufferMinutes: 15,
        regularGames: 0,
        exhibitionGames: 0,
        doubleheaders: 'ifNecessary',
        maxGamesOnWeekdays: 1,
        maxGamesOnWeekend: 1,
        preferGameOn: 'weekend',
        startsOn: '2027-03-01',
        endsOn: '2027-05-31',
        blackouts: [],
        timedBlackouts: [],
        windows: [],
        fieldRanks: {}
      }
    })
    expect((await f.h.request('GET', path, undefined, 102)).status).equals(403)
    expect((await f.h.request('PUT', path, SETTINGS, 102)).status).equals(403)
    for (const bad of [
      { ...SETTINGS, gameMinutes: 92 },
      { ...SETTINGS, bufferMinutes: 300 },
      { ...SETTINGS, regularGames: -1 },
      { ...SETTINGS, fieldSize: '70/100' },
      { ...SETTINGS, doubleheaders: 'sometimes' },
      { ...SETTINGS, endsOn: '2027-02-01' },
      { ...SETTINGS, windows: [SETTINGS.windows[0], SETTINGS.windows[0]] },
      // An end date before its start, and one that overlaps the next period.
      {
        ...SETTINGS,
        windows: [{ ...SETTINGS.windows[1], until: '2027-02-28' }]
      },
      {
        ...SETTINGS,
        windows: [
          SETTINGS.windows[0],
          { ...SETTINGS.windows[1], until: '2027-04-01' }
        ]
      },
      'settings'
    ])
      expect(
        (await f.h.request('PUT', path, bad, 101)).status,
        JSON.stringify(bad)
      ).equals(400)
    const saved = await json<DivisionScheduleSettings>(
      await f.h.request('PUT', path, SETTINGS, 101)
    )
    expect(saved).deep.equals({
      divisionId: f.divisionA,
      saved: true,
      settings: {
        ...SETTINGS,
        // Windows sent without end dates end at the next one and at the
        // division's last day; the division's dates are those they cover.
        windows: [
          { ...SETTINGS.windows[1], until: '2027-03-31' },
          { ...SETTINGS.windows[0], until: '2027-05-31' }
        ],
        fieldRanks: {}
      }
    })
    // A period's end date is kept, and read back, and dates the division.
    const ended = [
      { ...SETTINGS.windows[1], until: '2027-03-20' },
      { ...SETTINGS.windows[0], until: '2027-04-30' }
    ]
    expect(
      await json(
        await f.h.request('PUT', path, { ...SETTINGS, windows: ended }, 101)
      )
    ).deep.nested.include({ 'settings.windows': ended })
    expect(
      await json(await f.h.request('GET', path, undefined, 101))
    ).deep.nested.include({
      'settings.windows': ended,
      'settings.startsOn': '2027-03-01',
      'settings.endsOn': '2027-04-30'
    })
    expect(
      await json(
        await f.h.request('PUT', path, { ...SETTINGS, windows: [] }, 101)
      )
    ).deep.nested.include({ 'settings.windows': [] })
    expect(
      await json(await f.h.request('GET', path, undefined, 101))
    ).deep.equals({
      ...saved,
      settings: { ...SETTINGS, windows: [], fieldRanks: {} }
    })
    // A division outside any league can't be scheduled.
    expect(
      (
        await f.h.request(
          'GET',
          `/divisions/${f.standaloneDivision}/schedule-settings`,
          undefined,
          103
        )
      ).status
    ).equals(409)
    expect(
      (
        await f.h.request(
          'GET',
          '/divisions/sea_missing/schedule-settings',
          undefined,
          105
        )
      ).status
    ).equals(404)
  })

  it('writes no zone to a division with its settings, and supersedes none of its pending requests', async () => {
    const path = `/divisions/${f.divisionA}/schedule-settings`
    const stored = async (): Promise<string> =>
      (
        await f.h.db
          .selectFrom('divisions')
          .select('timezone')
          .where('id', '=', f.divisionA)
          .executeTakeFirstOrThrow()
      ).timezone
    const sent = await f.h.request(
      'POST',
      '/relationship-requests',
      {
        kind: 'participation',
        teamId: f.teamB,
        divisionId: f.divisionA,
        sender: { kind: 'division', id: f.divisionA },
        idempotencyKey: 'division-settings-no-zone'
      },
      101
    )
    expect(sent.status, await sent.clone().text()).equals(201)
    const { id } = (await sent.json()) as { id: string }
    expect(await stored()).equals('UTC')
    // A zone sent with the settings is not part of them, and is ignored.
    const saved = await json<DivisionScheduleSettings>(
      await f.h.request(
        'PUT',
        path,
        { ...SETTINGS, timezone: 'America/Los_Angeles' },
        101
      )
    )
    expect(saved).not.have.property('timezone')
    await json(await f.h.request('PUT', path, SETTINGS, 101))
    expect(await stored()).equals('UTC')
    expect(
      (
        await f.h.db
          .selectFrom('group_requests')
          .select('status')
          .where('id', '=', id)
          .executeTakeFirstOrThrow()
      ).status
    ).equals('pending')
  })

  it('reads the chosen divisions still of the league, in the order the setup lists them', async () => {
    expect(await chosenDivisionIds(f.h.db, f.leagueA)).deep.equals([])
    // Another league's division is not one of this league's run.
    await f.h.db
      .insertInto('league_schedule_setups')
      .values({
        league_id: f.leagueA,
        division_ids: [f.playoffs, f.divisionB, f.divisionA]
      })
      .execute()
    const ids = await chosenDivisionIds(f.h.db, f.leagueA)
    expect(ids).deep.equals([f.playoffs, f.divisionA])
    expect(ids).deep.equals(
      (await scheduleSetup(f.h.db, f.leagueA)).divisionIds
    )
  })

  it('keeps the fields added from other venues listed, checked or not, until they are removed', async () => {
    const own = await venue('ven_own', f.leagueA)
    const other = await venue('ven_other', f.leagueB)
    const unclaimed = await venue('ven_none', null)
    const path = `/leagues/${f.leagueA}/schedule-setup`
    const put = async (body: unknown): Promise<ScheduleSetup> =>
      await json<ScheduleSetup>(await f.h.request('PUT', path, body, 101))
    const listed = (setup: ScheduleSetup): string[] =>
      setup.fields.map(field => field.id)
    const read = async (): Promise<ScheduleSetup> =>
      await json<ScheduleSetup>(await f.h.request('GET', path, undefined, 101))
    expect((await read()).addedFieldIds).deep.equals([])
    // Add field chooses a field and adds it to the list.
    const added = await put({
      divisionIds: [],
      fieldIds: [own, unclaimed, other],
      addedFieldIds: [unclaimed, other]
    })
    expect(added.addedFieldIds).deep.equals([unclaimed, other])
    expect(listed(added)).deep.equals([unclaimed, other, own])
    // Unchecked, both stay listed; a save that leaves the list out keeps it.
    const unchecked = await put({ divisionIds: [], fieldIds: [own] })
    expect(unchecked.fieldIds).deep.equals([own])
    expect(unchecked.addedFieldIds).deep.equals([unclaimed, other])
    expect(listed(unchecked)).deep.equals([unclaimed, other, own])
    expect(listed(await read())).deep.equals([unclaimed, other, own])
    // Remove takes one off the list.
    const removed = await put({
      divisionIds: [],
      fieldIds: [own],
      addedFieldIds: [other]
    })
    expect(removed.addedFieldIds).deep.equals([other])
    expect(listed(removed)).deep.equals([other, own])
    // The list must be one of ids; an unknown one is dropped from it.
    for (const addedFieldIds of ['all', ['']]) {
      const response = await f.h.request(
        'PUT',
        path,
        { divisionIds: [], fieldIds: [], addedFieldIds },
        101
      )
      expect(response.status, JSON.stringify(addedFieldIds)).equals(400)
    }
    const unknown = await put({
      divisionIds: [],
      fieldIds: [own],
      addedFieldIds: ['fld_missing', other, other]
    })
    expect(unknown.addedFieldIds).deep.equals([other])
    // Deleted, an unchecked added field is no longer listed, and a chosen
    // one is listed as deleted, not as added.
    await put({
      divisionIds: [],
      fieldIds: [own, other],
      addedFieldIds: [other]
    })
    await f.h.db
      .updateTable('venue_fields')
      .set({ deleted_at: new Date() })
      .where('id', '=', other)
      .execute()
    const deleted = await read()
    expect(deleted.addedFieldIds).deep.equals([])
    expect(deleted.fields.find(field => field.id === other)?.deleted).equals(
      true
    )
    const resent = await put({
      divisionIds: [],
      fieldIds: [own],
      addedFieldIds: deleted.addedFieldIds
    })
    expect(listed(resent)).deep.equals([own])
  })

  it('drops an added field deleted while the setup is open from the list a later save resends', async () => {
    const own = await venue('ven_own', f.leagueA)
    const other = await venue('ven_other', f.leagueB)
    const unclaimed = await venue('ven_none', null)
    const path = `/leagues/${f.leagueA}/schedule-setup`
    const put = async (body: unknown): Promise<ScheduleSetup> =>
      await json<ScheduleSetup>(await f.h.request('PUT', path, body, 101))
    // Both added, the other league's unchecked.
    const open = await put({
      divisionIds: [],
      fieldIds: [own, unclaimed],
      addedFieldIds: [unclaimed, other]
    })
    expect(open.addedFieldIds).deep.equals([unclaimed, other])
    // Its owner deletes it while the screen still lists it.
    await f.h.db
      .updateTable('venue_fields')
      .set({ deleted_at: new Date() })
      .where('id', '=', other)
      .execute()
    // A division's checkbox resends the list the screen holds, and saves.
    const toggled = await put({
      divisionIds: [f.divisionA],
      fieldIds: open.fieldIds,
      addedFieldIds: open.addedFieldIds
    })
    expect(toggled.divisionIds).deep.equals([f.divisionA])
    expect(toggled.fieldIds).deep.equals([own, unclaimed])
    expect(toggled.addedFieldIds).deep.equals([unclaimed])
    const stored = await f.h.db
      .selectFrom('league_schedule_setups')
      .select('added_field_ids')
      .where('league_id', '=', f.leagueA)
      .executeTakeFirstOrThrow()
    expect(stored.added_field_ids).deep.equals([unclaimed])
    // A deleted field can still not be chosen.
    const chosen = await f.h.request(
      'PUT',
      path,
      {
        divisionIds: [f.divisionA],
        fieldIds: [own, other],
        addedFieldIds: [unclaimed, other]
      },
      101
    )
    expect(chosen.status).equals(400)
    expect(await chosen.text()).includes('Choose fields that exist')
  })

  it('takes a field removed from the list off every division of the league, keeping the league’s own', async () => {
    const path = `/leagues/${f.leagueA}/schedule-setup`
    const added = await venue('ven_added', null)
    const own = await venue('ven_mine', f.leagueA)
    await json(
      await f.h.request(
        'PUT',
        path,
        { divisionIds: [], fieldIds: [], addedFieldIds: [added, own] },
        101
      )
    )
    const settingsPath = (division: string): string =>
      `/divisions/${division}/schedule-settings`
    for (const division of [f.divisionA, f.playoffs]) {
      const { settings } = await json<DivisionScheduleSettings>(
        await f.h.request('GET', settingsPath(division), undefined, 101)
      )
      await json(
        await f.h.request(
          'PUT',
          settingsPath(division),
          { ...settings, fieldIds: [added, own] },
          101
        )
      )
    }
    // Another admin, holding a list read before the field was added, adds
    // a field of its own: the first field stays listed and chosen.
    const later = await venue('ven_later', null)
    const stale = await json<ScheduleSetup>(
      await f.h.request(
        'PUT',
        path,
        {
          divisionIds: [],
          fieldIds: [],
          addedFieldIds: [later],
          removedFieldIds: []
        },
        101
      )
    )
    expect(stale.addedFieldIds).to.include.members([added, own, later])
    await json(
      await f.h.request(
        'PUT',
        path,
        {
          divisionIds: [],
          fieldIds: [],
          addedFieldIds: [],
          removedFieldIds: [added, own, later]
        },
        101
      )
    )
    for (const division of [f.divisionA, f.playoffs]) {
      const { settings } = await json<DivisionScheduleSettings>(
        await f.h.request('GET', settingsPath(division), undefined, 101)
      )
      expect(settings.fieldIds).deep.equals([own])
    }
  })

  /** A second live field of a venue the `venue` helper made. */
  const secondField = async (
    venueId: string,
    name = 'Harbor Annex',
    sizes = ['46/60', '50/70', '60/90']
  ): Promise<string> => {
    const id = `fld_${venueId}_2`
    await f.h.db
      .insertInto('venue_fields')
      .values({ id, venue_id: venueId, name, sizes })
      .execute()
    return id
  }
  /** A league's use of a venue, as its admin `user` changes it. */
  const saveUse = async (
    venueId: string,
    change: unknown,
    user = 101,
    leagueId = f.leagueA
  ): Promise<Response> =>
    await f.h.request(
      'PUT',
      `/leagues/${leagueId}/venues/${venueId}/use`,
      change,
      user
    )
  const setupOf = async (
    leagueId = f.leagueA,
    user = 101
  ): Promise<ScheduleSetup> =>
    await json<ScheduleSetup>(
      await f.h.request(
        'GET',
        `/leagues/${leagueId}/schedule-setup`,
        undefined,
        user
      )
    )
  const usesOf = async (
    venueId: string,
    user: number
  ): Promise<Array<{ leagueId: string; fieldIds: string[] }>> =>
    (
      await json<{ uses: Array<{ leagueId: string; fieldIds: string[] }> }>(
        await f.h.request('GET', `/venues/${venueId}`, undefined, user)
      )
    ).uses
  /** A division's practice settings with these fields and nothing else. */
  const practiceOn = (fieldIds: string[]): Record<string, unknown> => ({
    fieldIds,
    blocks: [],
    blackouts: [],
    timedBlackouts: []
  })
  /** A division's games and practices both on these fields. */
  const chooseFields = async (
    division: string,
    fieldIds: string[]
  ): Promise<void> => {
    const settingsPath = `/divisions/${division}/schedule-settings`
    const { settings } = await json<DivisionScheduleSettings>(
      await f.h.request('GET', settingsPath, undefined, 101)
    )
    await json(
      await f.h.request('PUT', settingsPath, { ...settings, fieldIds }, 101)
    )
    await json(
      await f.h.request(
        'PUT',
        `/divisions/${division}/practice-settings`,
        practiceOn(fieldIds),
        101
      )
    )
  }
  /** A division's game fields, then its practice fields. */
  const chosenFields = async (division: string): Promise<string[][]> => {
    const { settings } = await json<DivisionScheduleSettings>(
      await f.h.request(
        'GET',
        `/divisions/${division}/schedule-settings`,
        undefined,
        101
      )
    )
    const practice = await json<PracticeSettings>(
      await f.h.request(
        'GET',
        `/divisions/${division}/practice-settings`,
        undefined,
        101
      )
    )
    return [settings.fieldIds ?? [], practice.fieldIds]
  }

  it('uses a venue the league does not own through its fields, for that league’s admin, and answers each admin’s use on the venue', async () => {
    const diamond = await venue('ven_harbor', null)
    const annex = await secondField('ven_harbor')
    const answer = await json(
      await saveUse('ven_harbor', { addedFieldIds: [annex, diamond] })
    )
    expect(answer).deep.equals({
      leagueId: f.leagueA,
      leagueName: 'Demo League A',
      fieldIds: [diamond, annex]
    })
    const both = await setupOf()
    expect(both.addedFieldIds).deep.equals([diamond, annex])
    expect(both.fields.map(field => field.id)).deep.equals([diamond, annex])
    // One turned off: the setup lists the other alone.
    expect(
      await json(await saveUse('ven_harbor', { removedFieldIds: [diamond] }))
    ).deep.include({ fieldIds: [annex] })
    const one = await setupOf()
    expect(one.addedFieldIds).deep.equals([annex])
    expect(one.fields.map(field => field.id)).deep.equals([annex])
    // Each admin reads their own league's use; nobody reads another's.
    expect(await usesOf('ven_harbor', 101)).deep.equals([
      { leagueId: f.leagueA, leagueName: 'Demo League A', fieldIds: [annex] }
    ])
    expect(await usesOf('ven_harbor', 102)).deep.equals([
      { leagueId: f.leagueB, leagueName: 'Demo League B', fieldIds: [] }
    ])
    // Not the league's admin; another venue's field, on or off; a deleted
    // one; a field turned both on and off.
    expect((await saveUse('ven_harbor', {}, 102)).status).equals(403)
    const elsewhere = await venue('ven_elsewhere', null)
    for (const change of [
      { addedFieldIds: [elsewhere] },
      { removedFieldIds: [elsewhere] }
    ]) {
      const refused = await saveUse('ven_harbor', change)
      expect(refused.status).equals(400)
      expect(await refused.text()).includes('Choose fields of this venue')
    }
    const contrary = await saveUse('ven_harbor', {
      addedFieldIds: [annex],
      removedFieldIds: [annex]
    })
    expect(contrary.status).equals(400)
    expect(await contrary.text()).includes(
      'Turn each field on or off, not both'
    )
    await f.h.db
      .updateTable('venue_fields')
      .set({ deleted_at: new Date() })
      .where('id', '=', diamond)
      .execute()
    for (const change of [
      { addedFieldIds: [diamond] },
      { removedFieldIds: [diamond] }
    ])
      expect((await saveUse('ven_harbor', change)).status).equals(400)
    expect((await saveUse('ven_missing', {})).status).equals(404)
    expect(
      (await saveUse('ven_harbor', { addedFieldIds: 'all' })).status
    ).equals(400)
    expect((await setupOf()).addedFieldIds).deep.equals([annex])
  })

  it('leaves every other field of the venue as the league has it, so a field listed after a screen read survives another field’s switch', async () => {
    const diamond = await venue('ven_harbor', null)
    const annex = await secondField('ven_harbor')
    // A screen reads the venue with neither field used.
    expect(await usesOf('ven_harbor', 101)).deep.equals([
      { leagueId: f.leagueA, leagueName: 'Demo League A', fieldIds: [] }
    ])
    // Another admin adds the annex through the setup's Add field.
    await json(
      await f.h.request(
        'PUT',
        `/leagues/${f.leagueA}/schedule-setup`,
        {
          divisionIds: [],
          fieldIds: [],
          addedFieldIds: [annex],
          removedFieldIds: []
        },
        105
      )
    )
    // The screen turns the diamond on, then off: the annex stays listed.
    expect(
      await json(await saveUse('ven_harbor', { addedFieldIds: [diamond] }))
    ).deep.include({ fieldIds: [diamond, annex] })
    expect(
      await json(await saveUse('ven_harbor', { removedFieldIds: [diamond] }))
    ).deep.include({ fieldIds: [annex] })
    expect((await setupOf()).addedFieldIds).deep.equals([annex])
    // Neither list answers the use as it stands.
    expect(await json(await saveUse('ven_harbor', {}))).deep.include({
      fieldIds: [annex]
    })
  })

  it('refuses a venue the league owns, by a claim that counts, leaving its lists and its divisions as they were', async () => {
    const own = await venue('ven_own', f.leagueA)
    const settingsPath = `/divisions/${f.divisionA}/schedule-settings`
    const { settings } = await json<DivisionScheduleSettings>(
      await f.h.request('GET', settingsPath, undefined, 101)
    )
    await json(
      await f.h.request(
        'PUT',
        settingsPath,
        { ...settings, fieldIds: [own] },
        101
      )
    )
    const refused = await saveUse('ven_own', { removedFieldIds: [own] })
    expect(refused.status).equals(409)
    expect(await refused.text()).includes(
      'This venue is already your league’s.'
    )
    expect(await usesOf('ven_own', 101)).deep.equals([])
    const { settings: after } = await json<DivisionScheduleSettings>(
      await f.h.request('GET', settingsPath, undefined, 101)
    )
    expect(after.fieldIds).deep.equals([own])
    // A first claim still waiting does not make it the league's.
    const waiting = await venue('ven_waiting', f.leagueA, 'pending')
    expect(
      await json(await saveUse('ven_waiting', { addedFieldIds: [waiting] }))
    ).deep.include({ fieldIds: [waiting] })
  })

  it('reads a venue’s fields its divisions chose while the league owned it as used once the league leaves its claim', async () => {
    const diamond = await venue('ven_own', f.leagueA)
    const annex = await secondField('ven_own')
    // One division practises on the diamond, another plays games on the
    // annex, both chosen while the venue was the league's: neither list
    // holds them.
    await json(
      await f.h.request(
        'PUT',
        `/divisions/${f.divisionA}/practice-settings`,
        practiceOn([diamond]),
        101
      )
    )
    const settingsPath = `/divisions/${f.playoffs}/schedule-settings`
    const { settings } = await json<DivisionScheduleSettings>(
      await f.h.request('GET', settingsPath, undefined, 101)
    )
    await json(
      await f.h.request(
        'PUT',
        settingsPath,
        { ...settings, fieldIds: [annex] },
        101
      )
    )
    expect(await usesOf('ven_own', 101)).deep.equals([])
    const left = await json<{
      uses: Array<{ leagueId: string; fieldIds: string[] }>
    }>(
      await f.h.request(
        'DELETE',
        '/venues/ven_own/claims/vcl_ven_own',
        undefined,
        101
      )
    )
    const both = [
      {
        leagueId: f.leagueA,
        leagueName: 'Demo League A',
        fieldIds: [diamond, annex]
      }
    ]
    expect(left.uses).deep.equals(both)
    expect(await usesOf('ven_own', 101)).deep.equals(both)
    expect(await chosenFields(f.divisionA)).deep.equals([[], [diamond]])
    expect(await chosenFields(f.playoffs)).deep.equals([[annex], []])
    // Turned off through its switch, a field leaves the divisions, as before.
    expect(
      await json(await saveUse('ven_own', { removedFieldIds: [diamond] }))
    ).deep.include({ fieldIds: [annex] })
    expect(await chosenFields(f.divisionA)).deep.equals([[], []])
    expect(await chosenFields(f.playoffs)).deep.equals([[annex], []])
  })

  it('lists a sizeless Main field turned on for practices only, and keeps it through later setup saves', async () => {
    const main = await venue('ven_bay', null)
    await f.h.db
      .updateTable('venue_fields')
      .set({ name: 'Main field', sizes: [] })
      .where('id', '=', main)
      .execute()
    await json(await saveUse('ven_bay', { addedFieldIds: [main] }))
    const listed = async (): Promise<void> => {
      const setup = await setupOf()
      // Among the fields for practices, and offered for no game.
      expect(setup.fields.find(field => field.id === main)).deep.include({
        sizes: [],
        byVenue: true
      })
      expect(setup.addedFieldIds).not.includes(main)
      expect(await usesOf('ven_bay', 101)).deep.equals([
        { leagueId: f.leagueA, leagueName: 'Demo League A', fieldIds: [main] }
      ])
    }
    await listed()
    const settingsPath = `/divisions/${f.divisionA}/schedule-settings`
    const { settings } = await json<DivisionScheduleSettings>(
      await f.h.request('GET', settingsPath, undefined, 101)
    )
    const games = await f.h.request(
      'PUT',
      settingsPath,
      { ...settings, fieldIds: [main] },
      101
    )
    expect(games.status).equals(400)
    expect(await games.text()).includes('Main field is for practices only')
    // A save that names its removals, and an older client's whole list,
    // which never held it, both keep it.
    const path = `/leagues/${f.leagueA}/schedule-setup`
    for (const body of [
      { divisionIds: [], fieldIds: [], addedFieldIds: [], removedFieldIds: [] },
      { divisionIds: [], fieldIds: [], addedFieldIds: [] }
    ]) {
      await json(await f.h.request('PUT', path, body, 101))
      await listed()
    }
  })

  it('takes a field turned off off every division’s game and practice choices', async () => {
    const diamond = await venue('ven_harbor', null)
    const annex = await secondField('ven_harbor')
    await json(await saveUse('ven_harbor', { addedFieldIds: [diamond, annex] }))
    for (const division of [f.divisionA, f.playoffs])
      await chooseFields(division, [diamond, annex])
    await json(await saveUse('ven_harbor', { removedFieldIds: [diamond] }))
    for (const division of [f.divisionA, f.playoffs])
      expect(await chosenFields(division), division).deep.equals([
        [annex],
        [annex]
      ])
  })

  it('takes a field turned off that the list never held off every division’s game and practice choices', async () => {
    const diamond = await venue('ven_harbor', null)
    await json(await saveUse('ven_harbor', { addedFieldIds: [diamond] }))
    for (const division of [f.divisionA, f.playoffs])
      await chooseFields(division, [diamond])
    // Chosen before the league's list held what its divisions practise on:
    // the list holds it nowhere, and its switch reads off.
    await f.h.db
      .updateTable('league_schedule_setups')
      .set({ added_field_ids: [], field_ids: [] })
      .where('league_id', '=', f.leagueA)
      .execute()
    expect(await usesOf('ven_harbor', 101)).deep.equals([
      { leagueId: f.leagueA, leagueName: 'Demo League A', fieldIds: [] }
    ])
    for (const division of [f.divisionA, f.playoffs])
      expect(await chosenFields(division), division).deep.equals([
        [diamond],
        [diamond]
      ])
    expect(
      await json(await saveUse('ven_harbor', { removedFieldIds: [diamond] }))
    ).deep.include({ fieldIds: [] })
    for (const division of [f.divisionA, f.playoffs])
      expect(await chosenFields(division), division).deep.equals([[], []])
  })

  it('rewrites only the divisions whose game or practice choices hold a field taken off', async () => {
    const diamond = await venue('ven_harbor', null)
    const annex = await secondField('ven_harbor')
    await json(await saveUse('ven_harbor', { addedFieldIds: [diamond, annex] }))
    await chooseFields(f.divisionA, [diamond, annex])
    await chooseFields(f.playoffs, [annex])
    /** Each of a division's two rows, by its list, with its row version. */
    const versions = async (
      division: string
    ): Promise<Array<{ list: string; version: string }>> =>
      (
        await sql<{ list: string; version: string }>`
          select 'games' as list, xmin::text as version
            from division_schedule_settings where division_id = ${division}
          union all
          select 'practices', xmin::text
            from division_practice_settings where division_id = ${division}
          order by 1`.execute(f.h.db)
      ).rows
    const chose = await versions(f.divisionA)
    const kept = await versions(f.playoffs)
    expect(kept.map(row => row.list)).deep.equals(['games', 'practices'])
    await json(await saveUse('ven_harbor', { removedFieldIds: [diamond] }))
    // The playoffs never chose the diamond: neither row is written.
    expect(await versions(f.playoffs)).deep.equals(kept)
    const rewritten = await versions(f.divisionA)
    for (const [i, row] of rewritten.entries())
      expect(row.version, row.list).not.equals(chose[i].version)
    expect(await chosenFields(f.divisionA)).deep.equals([[annex], [annex]])
  })

  it('takes a field removed by name off every division’s practice fields as well as its game choice', async () => {
    const path = `/leagues/${f.leagueA}/schedule-setup`
    const added = await venue('ven_added', null)
    const own = await venue('ven_mine', f.leagueA)
    await json(
      await f.h.request(
        'PUT',
        path,
        { divisionIds: [], fieldIds: [], addedFieldIds: [added] },
        101
      )
    )
    const practicePath = `/divisions/${f.divisionA}/practice-settings`
    await json(
      await f.h.request('PUT', practicePath, practiceOn([added, own]), 101)
    )
    await json(
      await f.h.request(
        'PUT',
        path,
        {
          divisionIds: [],
          fieldIds: [],
          addedFieldIds: [],
          removedFieldIds: [added, own]
        },
        101
      )
    )
    const practice = await json<PracticeSettings>(
      await f.h.request('GET', practicePath, undefined, 101)
    )
    expect(practice.fieldIds).deep.equals([own])
  })

  it('adds a field of a venue the league does not own, chosen for practices, to the setup’s added fields', async () => {
    const unclaimed = await venue('ven_none', null)
    const own = await venue('ven_own', f.leagueA)
    const practicePath = `/divisions/${f.divisionA}/practice-settings`
    await json(
      await f.h.request('PUT', practicePath, practiceOn([unclaimed, own]), 101)
    )
    const setup = await setupOf()
    expect(setup.addedFieldIds).deep.equals([unclaimed])
    expect(await usesOf('ven_none', 101)).deep.equals([
      {
        leagueId: f.leagueA,
        leagueName: 'Demo League A',
        fieldIds: [unclaimed]
      }
    ])
    // Saved again, nothing is added twice.
    await json(
      await f.h.request('PUT', practicePath, practiceOn([unclaimed]), 101)
    )
    expect(
      (
        await f.h.db
          .selectFrom('league_schedule_setups')
          .select('added_field_ids')
          .where('league_id', '=', f.leagueA)
          .executeTakeFirstOrThrow()
      ).added_field_ids
    ).deep.equals([unclaimed])
  })

  it('keeps a field turned off out of the run that a setup screen read before resends, and lets one it adds join', async () => {
    const path = `/leagues/${f.leagueA}/schedule-setup`
    const diamond = await venue('ven_harbor', null)
    const own = await venue('ven_own', f.leagueA)
    await json(await saveUse('ven_harbor', { addedFieldIds: [diamond] }))
    const change = { addedFieldIds: [], removedFieldIds: [] }
    // A screen chooses the diamond for the run, and holds what it read.
    const read = await json<ScheduleSetup>(
      await f.h.request(
        'PUT',
        path,
        { ...change, divisionIds: [], fieldIds: [diamond, own] },
        101
      )
    )
    expect(read.fieldIds).deep.equals([diamond, own])
    // Another admin turns the diamond off on the venue.
    await json(await saveUse('ven_harbor', { removedFieldIds: [diamond] }, 105))
    // The screen ticks a division, resending the run as it read it.
    const ticked = await json<ScheduleSetup>(
      await f.h.request(
        'PUT',
        path,
        { ...change, divisionIds: [f.divisionA], fieldIds: read.fieldIds },
        101
      )
    )
    expect(ticked.divisionIds).deep.equals([f.divisionA])
    expect(ticked.fieldIds).deep.equals([own])
    expect((await setupOf()).fieldIds).deep.equals([own])
    expect(await usesOf('ven_harbor', 101)).deep.equals([
      { leagueId: f.leagueA, leagueName: 'Demo League A', fieldIds: [] }
    ])
    // Chosen anew through Add field, it joins the run and the list.
    const added = await json<ScheduleSetup>(
      await f.h.request(
        'PUT',
        path,
        {
          ...change,
          divisionIds: [f.divisionA],
          fieldIds: [own, diamond],
          addedFieldIds: [diamond]
        },
        101
      )
    )
    expect(added.fieldIds).deep.equals([own, diamond])
    expect(added.addedFieldIds).deep.equals([diamond])
    expect(await usesOf('ven_harbor', 101)).deep.equals([
      { leagueId: f.leagueA, leagueName: 'Demo League A', fieldIds: [diamond] }
    ])
  })

  it('keeps a field turned off out of a division’s practices that a practices screen read before resends, and lists one it adds', async () => {
    const diamond = await venue('ven_harbor', null)
    const lake = await venue('ven_lake', null)
    await json(await saveUse('ven_harbor', { addedFieldIds: [diamond] }))
    const practicePath = `/divisions/${f.divisionA}/practice-settings`
    const practised = async (): Promise<string[]> =>
      (
        await json<PracticeSettings>(
          await f.h.request('GET', practicePath, undefined, 101)
        )
      ).fieldIds
    // A practices screen saves the diamond, and holds what it saved.
    await json(
      await f.h.request(
        'PUT',
        practicePath,
        { ...practiceOn([diamond]), addedFieldIds: [] },
        101
      )
    )
    // Another admin turns the diamond off on the venue.
    await json(await saveUse('ven_harbor', { removedFieldIds: [diamond] }, 105))
    expect(await practised()).deep.equals([])
    // The screen adds a blackout, resending the diamond, and
    // its Add field chooses the lake.
    const saved = await json<PracticeSettings>(
      await f.h.request(
        'PUT',
        practicePath,
        {
          ...practiceOn([diamond, lake]),
          blackouts: ['2026-12-25'],
          addedFieldIds: [lake]
        },
        101
      )
    )
    expect(saved.fieldIds).deep.equals([lake])
    expect(saved.blackouts).deep.equals(['2026-12-25'])
    expect(await practised()).deep.equals([lake])
    expect((await setupOf()).addedFieldIds).deep.equals([lake])
    expect(await usesOf('ven_harbor', 101)).deep.equals([
      { leagueId: f.leagueA, leagueName: 'Demo League A', fieldIds: [] }
    ])
    // A direct caller that names nothing lists every field it chooses.
    const direct = await json<PracticeSettings>(
      await f.h.request('PUT', practicePath, practiceOn([diamond, lake]), 101)
    )
    expect(direct.fieldIds).deep.equals([diamond, lake])
    expect(await usesOf('ven_harbor', 101)).deep.equals([
      { leagueId: f.leagueA, leagueName: 'Demo League A', fieldIds: [diamond] }
    ])
  })

  /** A league of 101's own, with a season of `divisions` and one before it. */
  const seasonedLeague = async (
    name: string,
    divisions = 8
  ): Promise<{ league: string; now: string; past: string; ids: string[] }> => {
    const league = makeId('league')
    await f.h.db.insertInto('leagues').values({ id: league, name }).execute()
    await f.h.db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userIdOfGumbo(101),
        scope_type: 'league',
        scope_id: league,
        role: 'admin',
        granted_by: userIdOfGumbo(101)
      })
      .execute()
    const now = await season(league, 'Now', 2027)
    const past = await season(league, 'Past', 2026)
    const ids = await fill(league, now, 2027, divisions)
    return { league, now, past, ids }
  }
  const season = async (
    league: string,
    name: string,
    year: number
  ): Promise<string> => {
    const id = makeId('season')
    await f.h.db
      .insertInto('seasons')
      .values({
        id,
        league_id: league,
        name,
        starts_on: `${year}-03-01`,
        ends_on: `${year}-05-31`,
        timezone: 'UTC'
      })
      .execute()
    return id
  }
  /** Divisions of a season, or of none, each with a team. */
  const fill = async (
    league: string,
    seasonId: string | null,
    year: number,
    count: number
  ): Promise<string[]> => {
    const ids = Array.from({ length: count }, () => makeId('division'))
    await f.h.db
      .insertInto('divisions')
      .values(
        ids.map((id, index) => ({
          id,
          league_id: league,
          season_id: seasonId,
          name: `Division ${index}`,
          year,
          timezone: 'UTC',
          starts_on: `${year}-03-01`,
          ends_on: `${year}-05-31`
        }))
      )
      .execute()
    for (const id of ids) await activeTeam(makeId('team'), id)
    return ids
  }
  const setupPath = (league: string, query = ''): string =>
    `/leagues/${league}/schedule-setup${query}`
  const group = (
    ...divisionIds: string[]
  ): CrossSchedule['groups'][number] => ({
    id: 'grp_a',
    name: 'Majors',
    tint: TEAM_TINTS[0],
    divisionIds,
    interleagueGames: Object.fromEntries(
      divisionIds.map((id, index) => [id, 2 + index])
    ),
    exhibition: false
  })

  it('reads one season’s divisions, or those in none, and refuses a season that is not one', async () => {
    const west = await seasonedLeague('West', 2)
    const past = await fill(west.league, west.past, 2026, 1)
    const none = await fill(west.league, null, 2025, 1)
    const read = async (query: string): Promise<ScheduleSetup> =>
      await json(await f.h.request('GET', setupPath(west.league, query)))
    const idsOf = ({ divisions }: ScheduleSetup): string[] =>
      divisions.map(division => division.id).sort()
    const now = await read(`?seasonId=${west.now}`)
    expect(idsOf(now)).deep.equals([...west.ids].sort())
    expect(now.divisions[0].seasonId).equals(west.now)
    expect(idsOf(await read(`?seasonId=${west.past}`))).deep.equals(past)
    expect(idsOf(await read('?seasonId=none'))).deep.equals(none)
    expect(idsOf(await read(''))).deep.equals(
      [...west.ids, ...past, ...none].sort()
    )
    for (const bad of ['sea_a', '', 'null'])
      expect(
        (await f.h.request('GET', setupPath(west.league, `?seasonId=${bad}`)))
          .status,
        bad
      ).equals(400)
  })

  it('answers a save with its season’s setup, and leaves the other seasons’ choices', async () => {
    const west = await seasonedLeague('West', 2)
    const [past] = await fill(west.league, west.past, 2026, 1)
    const save = async (body: unknown): Promise<ScheduleSetup> =>
      await json(await f.h.request('PUT', setupPath(west.league), body))
    await save({ divisionIds: [past], fieldIds: [], seasonId: west.past })
    const chosen = await save({
      divisionIds: [west.ids[0]],
      fieldIds: [],
      seasonId: west.now
    })
    expect(chosen.divisionIds).deep.equals([west.ids[0]])
    expect(chosen.divisions).length(2)
    expect(chosen).not.have.property('crossSchedule')
    const coaches = await save({
      avoidHeadCoachConflicts: false,
      seasonId: west.now
    })
    expect(coaches.avoidHeadCoachConflicts).equals(false)
    expect(coaches.divisions).length(2)
    const whole = await json<ScheduleSetup>(
      await f.h.request('GET', setupPath(west.league))
    )
    expect([...whole.divisionIds].sort()).deep.equals(
      [past, west.ids[0]].sort()
    )
    // Choosing none of this season's keeps the other's too.
    await save({ divisionIds: [], fieldIds: [], seasonId: west.now })
    expect((await scheduleSetup(f.h.db, west.league)).divisionIds).deep.equals([
      past
    ])
  })

  it('keeps what a run takes in, and shows a reader only the leagues they administer and the divisions still in its seasons', async () => {
    const [west, east, north] = [
      await seasonedLeague('West', 2),
      await seasonedLeague('East', 2),
      await seasonedLeague('North', 1)
    ]
    const [last] = await fill(west.league, west.past, 2026, 1)
    const run: CrossSchedule = {
      leagues: [
        { leagueId: east.league, seasonId: east.now },
        { leagueId: north.league, seasonId: north.now }
      ],
      groups: [
        group(west.ids[0], east.ids[0], north.ids[0]),
        { ...group(last, east.ids[1]), id: 'grp_last' }
      ],
      countInBoth: false
    }
    const path = setupPath(west.league)
    expect(
      await json(await f.h.request('PUT', path, { crossSchedule: run }))
    ).deep.equals({ crossSchedule: run })
    const read = async (seasonId: string): Promise<CrossSchedule> =>
      (
        await json<ScheduleSetup>(
          await f.h.request('GET', `${path}?seasonId=${seasonId}`)
        )
      ).crossSchedule!
    // Last season's division is no member of this season's run, and is of
    // last season's.
    expect(await read(west.now)).deep.equals({
      ...run,
      groups: [run.groups[0]]
    })
    expect(await read(west.past)).deep.equals({
      ...run,
      groups: [
        {
          ...run.groups[0],
          divisionIds: [east.ids[0], north.ids[0]],
          interleagueGames: { [east.ids[0]]: 3, [north.ids[0]]: 4 }
        },
        run.groups[1]
      ]
    })
    // North is another's now, and East's division is gone.
    await f.h.db
      .deleteFrom('scope_roles')
      .where('scope_id', '=', north.league)
      .execute()
    await f.h.db
      .updateTable('divisions')
      .set({ season_id: east.past })
      .where('id', '=', east.ids[0])
      .execute()
    expect(await read(west.now)).deep.equals({
      leagues: [run.leagues[0]],
      groups: [],
      countInBoth: false
    })
    expect(
      (
        await json<ScheduleSetup>(
          await f.h.request('GET', `${path}?seasonId=${west.now}`)
        )
      ).leftLeagueIds
    ).deep.equals([north.league])
    // What was saved stays: only the answer leaves them out.
    expect(
      (await scheduleSetup(f.h.db, west.league)).crossSchedule
    ).deep.equals(run)
    // Another change by somebody who is not shown them keeps them saved.
    await json(
      await f.h.request('PUT', path, {
        crossSchedule: { ...(await read(west.now)), countInBoth: true },
        seasonId: west.now
      })
    )
    const { crossSchedule } = await scheduleSetup(f.h.db, west.league)
    expect(crossSchedule).deep.include({
      leagues: run.leagues,
      countInBoth: true
    })
    expect(crossSchedule.groups).have.deep.members(run.groups)
    for (const bad of [
      { crossSchedule: { ...run, leagues: ['x'] } },
      { crossSchedule: run, avoidHeadCoachConflicts: true }
    ])
      expect((await f.h.request('PUT', path, bad)).status).equals(400)
    expect(
      (await f.h.request('PUT', path, { crossSchedule: run }, 104)).status
    ).equals(403)
  })

  it('takes one number of interleague games for a group or one for each division, and answers each division’s', async () => {
    const west = await seasonedLeague('West', 1)
    const east = await seasonedLeague('East', 1)
    const path = setupPath(west.league)
    const [ours] = west.ids
    const [theirs] = east.ids
    const run = (interleagueGames: unknown): unknown => ({
      crossSchedule: {
        leagues: [{ leagueId: east.league, seasonId: east.now }],
        groups: [{ ...group(ours, theirs), interleagueGames }],
        countInBoth: true
      }
    })
    const read = async (): Promise<unknown> =>
      (
        await json<ScheduleSetup>(
          await f.h.request('GET', `${path}?seasonId=${west.now}`)
        )
      ).crossSchedule?.groups[0]?.interleagueGames
    for (const [sent, stored] of [
      [4, { [ours]: 4, [theirs]: 4 }],
      [
        { [ours]: 6, [theirs]: 5 },
        { [ours]: 6, [theirs]: 5 }
      ]
    ]) {
      const { crossSchedule } = await json<ScheduleSetup>(
        await f.h.request('PUT', path, run(sent))
      )
      expect(crossSchedule?.groups[0].interleagueGames).deep.equals(stored)
      expect(await read()).deep.equals(stored)
    }
    const refused = await f.h.request('PUT', path, run({ [ours]: 6 }))
    expect(refused.status).equals(400)
    expect(await refused.text()).includes(
      `Majors: choose 0 to 40 interleague games for division ${theirs}`
    )
    // A row from before divisions had their own number.
    await f.h.db
      .updateTable('league_schedule_setups')
      .set({
        cross_schedule: JSON.stringify(
          (run(3) as { crossSchedule: unknown }).crossSchedule
        )
      })
      .where('league_id', '=', west.league)
      .execute()
    expect(await read()).deep.equals({ [ours]: 3, [theirs]: 3 })
    // Somebody not shown the other league saves theirs, and its number stays.
    await json(await f.h.request('PUT', path, run({ [ours]: 1, [theirs]: 8 })))
    await f.h.db
      .deleteFrom('scope_roles')
      .where('scope_id', '=', east.league)
      .execute()
    expect(await read()).equals(undefined)
    await json(
      await f.h.request('PUT', path, {
        crossSchedule: { leagues: [], groups: [], countInBoth: false },
        seasonId: west.now
      })
    )
    expect(
      (await scheduleSetup(f.h.db, west.league)).crossSchedule.groups[0]
        .interleagueGames
    ).deep.equals({ [ours]: 1, [theirs]: 8 })
  })

  /**
   * The statements the server sends while `run` runs, but for a transaction's
   * own and the audit row every write's request leaves.
   */
  const statements = async (run: () => Promise<unknown>): Promise<string[]> => {
    const sent: string[] = []
    // eslint-disable-next-line @typescript-eslint/unbound-method -- put back, and called with its client
    const query = Client.prototype.query
    Client.prototype.query = function (this: Client, ...args: unknown[]) {
      const [first] = args
      const text =
        typeof first === 'string' ? first : (first as { text: string }).text
      if (
        !/^(begin|commit|rollback|start transaction|insert into "audit_log")/i.test(
          text
        )
      )
        sent.push(text)
      return (query as (...args: unknown[]) => unknown).apply(this, args)
    } as typeof query
    try {
      await run()
    } finally {
      Client.prototype.query = query
    }
    return sent
  }

  it('reads a season’s setup in 15 statements, whatever the league’s history, by the function and over HTTP', async () => {
    const leagues = [
      await seasonedLeague('West'),
      await seasonedLeague('East'),
      await seasonedLeague('North')
    ]
    const [west, east, north] = leagues
    // The most a setup reads: a field, whose venue's owners are read too, that
    // the league chose for divisions whose settings were never saved.
    for (const { league } of leagues) {
      const field = await venue(`park_${league}`, league)
      await f.h.db
        .insertInto('league_schedule_setups')
        .values({ league_id: league, field_ids: [field] })
        .execute()
    }
    const older = async (): Promise<void> => {
      for (const { league, past } of leagues) {
        await fill(league, past, 2026, 20)
        await fill(league, null, 2025, 20)
      }
    }
    const actor = { userId: userIdOfGumbo(101), scopes: [], isAdmin: false }
    await saveCrossSchedule(f.h.db, actor, west.league, {
      leagues: [east, north].map(({ league, now }) => ({
        leagueId: league,
        seasonId: now
      })),
      groups: [group(west.ids[0], east.ids[0], north.ids[0])],
      countInBoth: true
    })
    const counts = async (): Promise<Record<string, number>> => {
      const measured: Record<string, number> = {}
      const count = async (
        name: string,
        run: () => Promise<unknown>
      ): Promise<void> => {
        measured[name] = (await statements(run)).length
      }
      const ask = async (
        league: string,
        query: string,
        status = 200
      ): Promise<void> => {
        await json(await f.h.request('GET', setupPath(league, query)), status)
      }
      // A refused season is read by nobody: the route's own checks alone.
      await count('checks', async () => {
        await ask(west.league, '?seasonId=bad', 400)
      })
      await count('PUT checks', async () => {
        await json(
          await f.h.request('PUT', setupPath(east.league), { seasonId: 'bad' }),
          400
        )
      })
      for (const [name, { league, now }] of [
        ['west', west],
        ['east', east],
        ['north', north]
      ] as const) {
        await count(`${name} setup`, async () => {
          expect(
            (await scheduleSetup(f.h.db, league, { seasonId: now })).divisions
          ).length(8)
        })
        await count(`${name} GET`, async () => {
          await ask(league, `?seasonId=${now}`)
        })
      }
      await count('none GET', async () => {
        await ask(east.league, '?seasonId=none')
      })
      await count('every GET', async () => {
        await ask(east.league, '')
      })
      await count('coach PUT', async () => {
        await json(
          await f.h.request('PUT', setupPath(east.league), {
            avoidHeadCoachConflicts: true,
            seasonId: east.now
          })
        )
      })
      await count('run PUT', async () => {
        await json(
          await f.h.request('PUT', setupPath(east.league), {
            crossSchedule: { leagues: [], groups: [], countInBoth: true }
          })
        )
      })
      return measured
    }
    await older()
    const first = await counts()
    console.log(`setup query counts: ${JSON.stringify(first)}`)
    await older()
    const second = await counts()
    console.log(`with the older divisions doubled: ${JSON.stringify(second)}`)
    expect(second).deep.equals(first)
    const { checks } = first
    for (const name of ['west', 'east', 'north'])
      expect(first[`${name} setup`], name).equals(15)
    for (const name of ['east GET', 'north GET', 'none GET', 'every GET'])
      expect(first[name] - checks, name).equals(15)
    // The run's own league reads who the reader is and where the divisions are.
    expect(first['west GET'] - checks).equals(15 + 7)
    // Its lock, what it read before, and its write.
    expect(first['coach PUT'] - first['PUT checks']).equals(15 + 3)
    expect(first['run PUT'] - first['PUT checks']).equals(3)
  })

  it('prepares a run of three leagues in 30 statements more than a run of one, whatever the leagues’ history', async () => {
    const leagues = [
      await seasonedLeague('West'),
      await seasonedLeague('East'),
      await seasonedLeague('North')
    ]
    const [west, east, north] = leagues
    for (const { league, ids } of leagues) {
      const field = await venue(`prepared_${league}`, league)
      await f.h.db
        .insertInto('league_schedule_setups')
        .values({ league_id: league, field_ids: [field] })
        .execute()
      await f.h.db
        .insertInto('division_schedule_settings')
        .values(
          // One still has none saved, which a setup reads the most for.
          ids.slice(1).map(id => ({
            division_id: id,
            field_ids: [field],
            field_size: '50/70',
            game_minutes: 90,
            buffer_minutes: 15,
            regular_games: 4,
            exhibition_games: 0,
            doubleheaders: 'ifNecessary',
            starts_on: '2027-03-01',
            ends_on: '2027-05-31',
            blackouts: [],
            windows: JSON.stringify([
              {
                from: '2027-03-01',
                until: '2027-05-31',
                hours: [{ weekday: 6, start: '08:00', end: '18:00' }]
              }
            ])
          }))
        )
        .execute()
    }
    const prepare = async (runs: typeof leagues): Promise<number> =>
      (
        await statements(async () => {
          await json(
            await f.h.request(
              'POST',
              `/leagues/${west.league}/schedule-previews/preparations`,
              {
                supportsRunInput: true,
                mode: 'full',
                existing: 'workAround',
                run: {
                  leagues: runs.map(({ league, now, ids }) => ({
                    leagueId: league,
                    seasonId: now,
                    divisionIds: ids
                  })),
                  groups:
                    runs.length > 1
                      ? [group(...runs.map(({ ids }) => ids[1]))]
                      : [],
                  countInBoth: true
                }
              }
            ),
            201
          )
        })
      ).length
    const setup = async ({ league, now }: typeof west): Promise<number> =>
      (
        await statements(async () => {
          await scheduleSetup(f.h.db, league, { seasonId: now })
        })
      ).length
    const counts = async (): Promise<Record<string, number>> => ({
      setups: (await setup(west)) + (await setup(east)) + (await setup(north)),
      one: await prepare([west]),
      three: await prepare(leagues)
    })
    // The first preparation may write what the later ones only read.
    await prepare(leagues)
    const first = await counts()
    console.log(
      `preparation query counts: ${JSON.stringify(first)}, so ${first.setups} + ${first.three - first.setups} for three leagues`
    )
    for (const { league, past } of leagues) await fill(league, past, 2026, 20)
    expect(await counts()).deep.equals(first)
    expect(first.setups).equals(45)
    expect(first.three - first.one).equals(30)
  })

  it('saves only the constraint after another administrator changes the run', async () => {
    const path = `/leagues/${f.leagueA}/schedule-setup`
    const field = await venue('new-selection', f.leagueA)
    await json(
      await f.h.request(
        'PUT',
        path,
        {
          divisionIds: [f.divisionA],
          fieldIds: [field],
          addedFieldIds: [field]
        },
        101
      )
    )
    const saved = await json<ScheduleSetup>(
      await f.h.request('PUT', path, { avoidHeadCoachConflicts: false }, 105)
    )
    expect(saved.avoidHeadCoachConflicts).equals(false)
    expect(saved.divisionIds).deep.equals([f.divisionA])
    expect(saved.fieldIds).deep.equals([field])
    expect(saved.addedFieldIds).deep.equals([field])
  })

  it('chooses the league’s divisions and any field in the registry, for a league admin only', async () => {
    const own = await venue('ven_own', f.leagueA)
    const other = await venue('ven_other', f.leagueB)
    const unclaimed = await venue('ven_none', null)
    const waiting = await venue('ven_waiting', f.leagueB, 'pending')
    const gone = await venue('ven_gone', f.leagueA)
    await f.h.db
      .updateTable('venue_fields')
      .set({ deleted_at: new Date() })
      .where('id', '=', gone)
      .execute()
    await activeTeam('tem_active', f.divisionA)
    await json(await flag(f.divisionA, f.teamA, true))
    const path = `/leagues/${f.leagueA}/schedule-setup`
    expect((await f.h.request('GET', path, undefined, 102)).status).equals(403)
    expect(
      (await f.h.request('PUT', path, { divisionIds: [], fieldIds: [] }, 102))
        .status
    ).equals(403)
    const first = await json<ScheduleSetup>(
      await f.h.request('GET', path, undefined, 101)
    )
    expect(first).include({ leagueId: f.leagueA })
    expect(first.divisionIds).deep.equals([])
    expect(first.fields.map(field => field.id)).deep.equals([own])
    expect(first.fields[0]).deep.include({
      name: 'Field 1',
      venueName: 'Demo Park ven_own',
      sizes: ['46/60', '50/70', '60/90'],
      startsOn: '2027-03-15',
      endsOn: '2027-10-31',
      deleted: false,
      ours: true,
      ownerNames: ['Demo League A']
    })
    expect(first.divisions.map(division => division.id).sort()).deep.equals(
      [f.divisionA, f.playoffs].sort()
    )
    expect(
      first.divisions.find(division => division.id === f.divisionA)
    ).deep.include({
      // The flagged Hawks are a participant too.
      participants: 2,
      exhibitionTeams: 1,
      teams: [
        { id: f.teamA, name: 'Demo Hawks', exhibition: true },
        { id: 'tem_active', name: 'Demo tem_active', exhibition: false }
      ],
      saved: false
    })
    for (const bad of [
      { divisionIds: [f.divisionB], fieldIds: [] },
      { divisionIds: 'all', fieldIds: [] },
      { divisionIds: [''], fieldIds: [] },
      []
    ])
      expect(
        (await f.h.request('PUT', path, bad, 101)).status,
        JSON.stringify(bad)
      ).equals(400)
    // A deleted or unknown field can't be chosen.
    for (const fieldIds of [[gone], ['fld_missing'], [own, 'fld_missing']]) {
      const response = await f.h.request(
        'PUT',
        path,
        { divisionIds: [], fieldIds },
        101
      )
      const text = await response.text()
      expect(response.status, JSON.stringify(fieldIds)).equals(400)
      expect(text).includes('Choose fields that exist')
    }
    // A field of another league's venue, of an unclaimed venue, or of a
    // venue whose claim is still waiting, can be chosen.
    const chosen = await json<ScheduleSetup>(
      await f.h.request(
        'PUT',
        path,
        {
          divisionIds: [f.divisionA, f.divisionA],
          fieldIds: [own, other, unclaimed, waiting]
        },
        101
      )
    )
    expect(chosen.divisionIds).deep.equals([f.divisionA])
    expect(chosen.fieldIds).deep.equals([own, other, unclaimed, waiting])
    // Chosen fields of other venues are listed with the league's, each with
    // whose venue it is.
    expect(
      chosen.fields.map(field => ({
        id: field.id,
        ours: field.ours,
        ownerNames: field.ownerNames
      }))
    ).deep.equals([
      { id: unclaimed, ours: false, ownerNames: [] },
      { id: other, ours: false, ownerNames: ['Demo League B'] },
      { id: own, ours: true, ownerNames: ['Demo League A'] },
      { id: waiting, ours: false, ownerNames: [] }
    ])
    // A pending claim counts once its seven days pass, and a co-owner's
    // claim adds its league, sorted by name.
    await f.h.db
      .insertInto('venue_claims')
      .values({
        id: 'vcl_coowner',
        venue_id: 'ven_other',
        league_id: f.leagueA,
        kind: 'coOwner',
        requested_by: userIdOfGumbo(101),
        status: 'approved',
        requested_at: f.clock.now(),
        approves_at: new Date(f.clock.now().getTime() + CLAIM_WAIT_MS),
        decided_at: f.clock.now()
      })
      .execute()
    f.advance(CLAIM_WAIT_MS)
    const matured = await json<ScheduleSetup>(
      await f.h.request('GET', path, undefined, 101)
    )
    expect(
      matured.fields
        .filter(field => field.id === waiting || field.id === other)
        .map(field => ({
          id: field.id,
          ours: field.ours,
          ownerNames: field.ownerNames
        }))
    ).deep.equals([
      { id: other, ours: true, ownerNames: ['Demo League A', 'Demo League B'] },
      { id: waiting, ours: false, ownerNames: ['Demo League B'] }
    ])
    await json(
      await f.h.request(
        'PUT',
        path,
        { divisionIds: [f.divisionA], fieldIds: [waiting] },
        101
      )
    )
    // A chosen field deleted later is still listed, marked deleted.
    await f.h.db
      .updateTable('venue_fields')
      .set({ deleted_at: new Date() })
      .where('id', '=', waiting)
      .execute()
    const later = await json<ScheduleSetup>(
      await f.h.request('GET', path, undefined, 105)
    )
    expect(later.fieldIds).deep.equals([waiting])
    expect(later.fields.find(field => field.id === waiting)?.deleted).equals(
      true
    )
    expect(
      (
        await f.h.request(
          'GET',
          '/leagues/lea_missing/schedule-setup',
          undefined,
          105
        )
      ).status
    ).equals(404)
  })

  it('still refuses another league’s admin a league’s hours for a field, read or saved', async () => {
    const field = await venue('ven_hours', f.leagueA)
    const path = `/leagues/${f.leagueA}/fields/${field}/league-hours`
    const hours = {
      windows: [
        {
          from: '2027-03-15',
          until: '2027-06-30',
          hours: [{ weekday: 2, start: '17:00', end: '20:00' }]
        }
      ],
      blackouts: ['2027-04-17'],
      timedBlackouts: []
    }
    const saved = await json<Record<string, unknown>>(
      await f.h.request('PUT', path, hours, 101)
    )
    expect(saved).deep.equals({ fieldId: field, ...hours })
    // League B's admin, and someone who runs no league, may do neither.
    for (const user of [102, 103]) {
      expect(
        (await f.h.request('GET', path, undefined, user)).status,
        `read as ${user}`
      ).equals(403)
      expect(
        (
          await f.h.request(
            'PUT',
            path,
            { windows: null, blackouts: [], timedBlackouts: [] },
            user
          )
        ).status,
        `saved as ${user}`
      ).equals(403)
    }
    expect((await f.h.request('GET', path, undefined, null)).status).equals(401)
    // League A's times are as its admin saved them.
    expect(
      await json(await f.h.request('GET', path, undefined, 101))
    ).deep.equals({ fieldId: field, ...hours })
  })
})
