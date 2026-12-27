import { performance } from 'node:perf_hooks'
import { mock } from 'node:test'

import { expect } from 'chai'
import { Kysely, PostgresDialect, sql } from 'kysely'
import { after, afterEach, before, beforeEach, describe, it } from 'mocha'
import { Pool } from 'pg'

import {
  addDays,
  openAllDay,
  wallInstant,
  weekdayOf
} from '../../common/fieldAvailability'
import { gameCalendarDay } from '../../common/gameTime'
import { makeId } from '../../common/ids'
import {
  asPreparedPreview,
  asSchedulePreview,
  type PreviewRun,
  type Publication,
  type SchedulePreview
} from '../../common/schedulePreviews'
import { buildSchedule, engineResult } from '../../common/scheduler/engine'
import { TEAM_TINTS } from '../../common/teamTints'
import { userIdOfGumbo } from '../../common/userId'
import type { WindowPeriod } from '../../common/windowPeriods'
import { migrations } from '../../migrate/migrations'
import {
  createMigratedDatabase,
  dropScratchDatabase,
  testDatabaseUrl,
  testDatabaseUrlOf
} from '../../migrate/testDatabase'
import {
  DIVISION_A_SETTINGS,
  DIVISION_ENDS_ON,
  DIVISION_STARTS_ON,
  DIVISION_TIMEZONE,
  G1,
  seedHarborField
} from '../../test/autoSchedulerFixture'
import { demoLocality } from '../../test/groupFixtures'
import {
  type LeagueRunWorld,
  leagueRunWorld,
  openRun
} from '../../test/leagueRunWorld'
import { type SchedulerWorld, schedulerWorld } from '../../test/schedulerWorld'
import { lockPlayerEdits } from '../admin/people'
import * as advisoryLocks from '../db/advisoryLocks'
import { lockKeys } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import { type Database, makePool } from '../db/database'
import { makeNonce } from '../dev/fixtures/accounts'
import { NODE_SETTINGS } from '../dev/fixtures/nodeSettings'
import { runPackedLeague } from '../dev/fixtures/packedLeague'
import { swapGameSides } from '../games/swapSides'
import { decideGameRequest } from '../schedule/gameApprovals'
import { createTeam } from '../teams/createTeam'
import { insertUser } from '../users/insertUser'
import { gameFieldWarnings } from '../venues/fieldWarnings'
import { occupancy } from '../venues/occupancy'
import {
  completePreview,
  currentHoldings,
  editPreview,
  latestPreview,
  preparePreview
} from './previews'
import { publishPreview } from './publish'
import { gamesToReschedule } from './reschedule'
import { pendingSchedulerProposals, type Snapshot } from './snapshot'

describe('publishing a schedule preview', function () {
  this.timeout(240000)
  let w: SchedulerWorld
  const build = async (
    body: unknown,
    user = 101
  ): Promise<{ status: number; body: SchedulePreview }> =>
    await w.call<SchedulePreview>(
      user,
      'POST',
      `/leagues/${w.fx.f.leagueA}/schedule-previews/preparations`,
      // The current app's flag: its engine takes the run input without
      // exhibition games.
      { supportsRunInput: true, ...(body as object) }
    )
  const publish = async (
    previewId: string,
    option = 0,
    user = 101
  ): Promise<{ status: number; body: Publication }> =>
    await w.call<Publication>(
      user,
      'POST',
      `/schedule-previews/${previewId}/publications`,
      { option, supportsScheduleSend: true }
    )
  const sendWaiting = async (): Promise<void> => {
    const leagueId = w.fx.f.leagueA
    const divisions = await w.fx.f.h.db
      .selectFrom('divisions')
      .select('id')
      .where('league_id', '=', leagueId)
      .execute()
    const sent = await w.call(
      101,
      'POST',
      `/leagues/${leagueId}/schedule-sends`,
      { divisionIds: divisions.map(s => s.id) }
    )
    expect(sent.status).equals(200)
  }
  // Every active team of the division, the flagged exhibition teams too.
  const participants = (): string[] =>
    [
      'Hawks',
      'Owls',
      'Foxes',
      'Comets',
      'Bears',
      'Rockets',
      'Visitors',
      'Otters',
      'Herons'
    ].map(name => w.fx.teams[name])
  beforeEach(async () => {
    w = await schedulerWorld()
  })
  afterEach(async () => {
    await w?.close()
  })

  it('places again, rather than keeps, a game on a field its division has since deselected', async () => {
    const { f } = w.fx
    const harbor = await seedHarborField(w.fx)
    const settingsPath = `/divisions/${f.divisionA}/schedule-settings`
    expect(
      (
        await w.call(101, 'PUT', `/leagues/${f.leagueA}/schedule-setup`, {
          divisionIds: [f.divisionA],
          fieldIds: [w.fieldId],
          addedFieldIds: [harbor]
        })
      ).status
    ).equals(200)
    const choose = async (fieldIds: string[]): Promise<void> => {
      const current = await w.call<{ settings: Record<string, unknown> }>(
        101,
        'GET',
        settingsPath
      )
      expect(
        (
          await w.call(101, 'PUT', settingsPath, {
            ...current.body.settings,
            fieldIds
          })
        ).status
      ).equals(200)
    }
    await choose([w.fieldId, harbor])
    const built = await build({ mode: 'full', existing: 'workAround' })
    expect(built.status).equals(201)
    const onHarbor = built.body.options[0].games.filter(
      game => game.fieldId === harbor
    )
    expect(onHarbor.length).greaterThan(0)
    await choose([w.fieldId])
    const recalculated = await build({
      mode: 'partial',
      fromPreviewId: built.body.id,
      option: 0
    })
    expect(recalculated.status).equals(201)
    for (const option of recalculated.body.options)
      expect(option.games.some(game => game.fieldId === harbor)).equals(false)
  })

  it('builds on a field with no date windows open all day, and its games keep no hours warning once published', async () => {
    const { f } = w.fx
    // Field 1 on the venue's hours: the venue, made with none, has no
    // date windows.
    expect(
      (
        await w.call(101, 'PUT', `/venues/${w.venueId}/fields/${w.fieldId}`, {
          windows: null
        })
      ).status
    ).equals(200)
    // Games on Sunday mornings alone, which Field 1's own hours never opened.
    const settingsPath = `/divisions/${f.divisionA}/schedule-settings`
    const current = await w.call<{ settings: Record<string, unknown> }>(
      101,
      'GET',
      settingsPath
    )
    expect(
      (
        await w.call(101, 'PUT', settingsPath, {
          ...current.body.settings,
          windows: [
            {
              from: DIVISION_STARTS_ON,
              hours: [{ weekday: 0, start: '06:00', end: '12:00' }]
            }
          ]
        })
      ).status
    ).equals(200)
    const built = await build({ mode: 'full', existing: 'workAround' })
    expect(built.status, JSON.stringify(built.body)).equals(201)
    const stored = await f.h.db
      .selectFrom('schedule_previews')
      .select('input')
      .where('id', '=', built.body.id)
      .executeTakeFirstOrThrow()
    const snapshot = stored.input as {
      engine: {
        fields: Array<{ id: string; availability: { windows?: unknown } }>
      }
    }
    expect(
      snapshot.engine.fields.find(field => field.id === w.fieldId)?.availability
        .windows
    ).deep.equals(openAllDay())
    const placed = built.body.options[0].games
    expect(placed.length).greaterThan(0)
    for (const game of placed) {
      const day = gameCalendarDay(game.startAt, DIVISION_TIMEZONE)
      expect(game.fieldId, game.key).equals(w.fieldId)
      expect(weekdayOf(day), game.key).equals(0)
      expect(Date.parse(game.endAt), game.key).most(
        wallInstant(day, '12:00', DIVISION_TIMEZONE)
      )
    }
    expect((await publish(built.body.id)).status).equals(200)
    const published = await f.h.db
      .selectFrom('games')
      .select('id')
      .where('schedule_preview_id', '=', built.body.id)
      .execute()
    expect(published).length(placed.length)
    for (const game of published)
      expect(
        await gameFieldWarnings(f.h.db, game.id, f.clock),
        game.id
      ).deep.equals([])
  })

  it('rechecks whole-day division closures when editing and publishing an open preview', async () => {
    const built = await build({ mode: 'full', existing: 'workAround' })
    expect(built.status).equals(201)
    const game = built.body.options[0].games[0]
    const date = gameCalendarDay(game.startAt, DIVISION_TIMEZONE)
    const { name } = built.body.divisions.find(
      division => division.id === game.divisionId
    )!
    const db = w.fx.f.h.db
    await db
      .updateTable('division_schedule_settings')
      .set({ blackouts: [date] })
      .where('division_id', '=', game.divisionId)
      .execute()
    const path = '/schedule-previews/' + built.body.id
    const edit = await w.call(101, 'PUT', path, {
      option: 0,
      rejectedGameKeys: [game.key],
      addedGames: [game]
    })
    expect(edit.status).equals(400)
    expect(JSON.stringify(edit.body)).includes(
      `${name} is closed on this date.`
    )
    const stale = await publish(built.body.id)
    expect(stale.status).equals(409)
    expect(JSON.stringify(stale.body)).includes(
      `${name} is closed on this date.`
    )
    await db
      .updateTable('division_schedule_settings')
      .set({ blackouts: [] })
      .where('division_id', '=', game.divisionId)
      .execute()
    expect((await publish(built.body.id)).status).equals(200)
  })

  it('refuses a game on a day outside the division’s date windows as they are now, when added, kept or published', async () => {
    const built = await build({ mode: 'full', existing: 'workAround' })
    expect(built.status).equals(201)
    const { games } = built.body.options[0]
    const game = games[Math.floor(games.length / 2)]
    const date = gameCalendarDay(game.startAt, DIVISION_TIMEZONE)
    const { name } = built.body.divisions.find(
      division => division.id === game.divisionId
    )!
    const path = `/divisions/${game.divisionId}/schedule-settings`
    const { settings } = (
      await w.call<{ settings: { windows: WindowPeriod[] } }>(101, 'GET', path)
    ).body
    const save = async (windows: WindowPeriod[]): Promise<void> => {
      const saved = await w.call(101, 'PUT', path, { ...settings, windows })
      expect(saved.status, JSON.stringify(saved.body)).equals(200)
    }
    // The day taken out from between two windows, then every window.
    const apart = settings.windows.flatMap(window =>
      window.from > date || window.until! < date
        ? [window]
        : [
            { ...window, until: addDays(date, -1) },
            { ...window, from: addDays(date, 1) }
          ].filter(({ from, until }) => from <= until!)
    )
    for (const windows of [apart, []]) {
      await save(windows)
      const closed = `${name} is closed on this date.`
      const added = await w.call(
        101,
        'PUT',
        `/schedule-previews/${built.body.id}`,
        { option: 0, rejectedGameKeys: [game.key], addedGames: [game] }
      )
      expect(added.status).equals(400)
      expect(JSON.stringify(added.body)).includes(closed)
      const kept = await build({
        mode: 'partial',
        fromPreviewId: built.body.id,
        option: 0
      })
      expect(kept.status).equals(409)
      expect(JSON.stringify(kept.body)).includes(closed)
      const stale = await publish(built.body.id)
      expect(stale.status).equals(409)
      expect(JSON.stringify(stale.body)).includes(closed)
    }
    await save(settings.windows)
    expect((await publish(built.body.id)).status).equals(200)
  })

  it('holds the division, venue and field closures until game publication commits', async () => {
    const { f } = w.fx
    const preview = (await build({ mode: 'full', existing: 'workAround' })).body
    expect(preview.options[0].games.length).greaterThan(0)
    await atomic(f.h.db, async trx => {
      await publishPreview(
        trx,
        { userId: userIdOfGumbo(101), isAdmin: false, scopes: [] },
        preview.id,
        0,
        f.clock
      )
      await f.h.db.transaction().execute(async writer => {
        const setup = await sql<{
          acquired: boolean
        }>`select pg_try_advisory_xact_lock(hashtextextended(${'schedule-setup:' + f.leagueA}, 0)) as acquired`.execute(
          writer
        )
        expect(setup.rows[0].acquired).equals(false)
        for (const [table, id] of [
          ['venues', w.venueId],
          ['venue_fields', w.fieldId]
        ] as const) {
          const editable = await writer
            .selectFrom(table)
            .select('id')
            .where('id', '=', id)
            .forNoKeyUpdate()
            .skipLocked()
            .execute()
          expect(editable, table).deep.equals([])
        }
      })
    })
  })

  it('stores games under its own keys, so a device key naming a later booking collides with nothing, and the booking’s time still blocks', async () => {
    const { f } = w.fx
    const response = await f.h.request(
      'POST',
      `/leagues/${f.leagueA}/schedule-previews/preparations`,
      { supportsRunInput: true, mode: 'full', existing: 'workAround' },
      101
    )
    expect(response.status).equals(201)
    const prepared = asPreparedPreview(await response.json())
    const result = engineResult(await buildSchedule({ input: prepared.input }))
    const game = result.options[0].games[0]
    game.key = 'live_after_prepare'
    // Another league's booking, with the game's home team: its time on the
    // field of a venue the league owns leaves the field free, but the team
    // stays busy.
    await f.h.db
      .insertInto('games')
      .values({
        id: game.key,
        division_id: f.divisionB,
        home_team_id: game.homeTeamId,
        away_team_id: 'tem_account',
        field_id: game.fieldId,
        field_size: game.size,
        status: 'scheduled',
        start_at: new Date(game.startAt),
        end_at: new Date(game.endAt)
      })
      .execute()
    const completed = await f.h.request(
      'PUT',
      `/schedule-previews/${prepared.id}/result`,
      result,
      101
    )
    expect(completed.status, await completed.clone().text()).equals(200)
    const stored = asSchedulePreview(await completed.json())
    expect(stored.options[0].games.some(each => each.key === game.key)).equals(
      false
    )
    // The booking holds the game's time and team, which publishing checks.
    const rejected = await publish(prepared.id)
    expect(rejected.status).equals(409)
    expect(JSON.stringify(rejected.body)).not.includes('identifier now matches')
    expect(
      (
        await f.h.db
          .selectFrom('games')
          .select('status')
          .where('id', '=', game.key)
          .executeTakeFirstOrThrow()
      ).status
    ).equals('scheduled')
    expect(
      (
        await f.h.db
          .selectFrom('schedule_previews')
          .select('status')
          .where('id', '=', prepared.id)
          .executeTakeFirstOrThrow()
      ).status
    ).equals('open')
    await f.h.db
      .updateTable('games')
      .set({ status: 'cancelled' })
      .where('id', '=', game.key)
      .execute()
    expect((await publish(prepared.id)).status).equals(200)
  })

  it('sends a zero-count summary to a division-managed team after clearing its last game', async () => {
    const { f, teams } = w.fx
    await f.h.db
      .updateTable('division_teams')
      .set({ active: false })
      .where('division_id', '=', f.divisionA)
      .where('team_id', '=', teams.Owls)
      .execute()
    const path = `/leagues/${f.leagueA}/schedule-clearings`
    const choice = {
      divisionIds: [f.divisionA],
      games: true,
      practices: false,
      from: '2027-04-10',
      until: '2027-04-10'
    }
    const review = await w.call<{ reviewToken: string }>(
      101,
      'POST',
      path + '?dryRun=1',
      choice
    )
    expect(review.status).equals(200)
    const cleared = await w.call<{ games: { cleared: number } }>(
      101,
      'POST',
      path,
      { ...choice, reviewToken: review.body.reviewToken }
    )
    expect(cleared.status).equals(200)
    expect(cleared.body.games.cleared).greaterThan(0)
    await sendWaiting()
    const notice = await f.h.db
      .selectFrom('notification_events')
      .select('metadata')
      .where('source_type', '=', 'schedulePublished')
      .where(sql<boolean>`metadata->>'teamId' = ${teams.Owls}`)
      .executeTakeFirstOrThrow()
    expect(notice.metadata).deep.includes({
      description: 'Demo Regular: 0 games, 0 practices'
    })
  })

  it('sends a zero-count summary to a team that left the division after clearing its last practice', async () => {
    const { f, teams } = w.fx
    await f.h.db
      .updateTable('games')
      .set({ status: 'cancelled' })
      .where('division_id', '=', f.divisionA)
      .execute()
    await f.h.db
      .updateTable('division_teams')
      .set({ active: false })
      .where('division_id', '=', f.divisionA)
      .where('team_id', '=', teams.Owls)
      .execute()
    await f.h.db
      .insertInto('team_events')
      .values({
        id: 'last_practice',
        team_id: teams.Owls,
        title: 'Practice',
        start_at: new Date('2027-04-10T17:00:00Z'),
        end_at: new Date('2027-04-10T18:00:00Z'),
        timezone: DIVISION_TIMEZONE,
        event_type: 'practice',
        division_id: f.divisionA,
        status: 'scheduled'
      })
      .execute()
    const path = `/leagues/${f.leagueA}/schedule-clearings`
    const choice = {
      divisionIds: [f.divisionA],
      games: false,
      practices: true,
      from: '2027-04-10',
      until: '2027-04-10'
    }
    const review = await w.call<{ reviewToken: string }>(
      101,
      'POST',
      path + '?dryRun=1',
      choice
    )
    expect(review.status).equals(200)
    const cleared = await w.call<{ practices: { deleted: number } }>(
      101,
      'POST',
      path,
      { ...choice, reviewToken: review.body.reviewToken }
    )
    expect(cleared.status).equals(200)
    expect(cleared.body.practices.deleted).equals(1)
    await sendWaiting()
    const notice = await f.h.db
      .selectFrom('notification_events')
      .select('metadata')
      .where('source_type', '=', 'schedulePublished')
      .where(sql<boolean>`metadata->>'teamId' = ${teams.Owls}`)
      .executeTakeFirstOrThrow()
    expect(notice.metadata).deep.includes({
      description: 'Demo Regular: 0 games, 0 practices'
    })
  })

  it('clears a held proposal past its stored expiry and leaves an expired sent one alone', async () => {
    const { f, teams } = w.fx
    const now = f.clock.now().getTime()
    const day = 24 * 60 * 60 * 1000
    for (const held of [true, false])
      await f.h.db
        .insertInto('group_requests')
        .values({
          id: held ? 'old_held' : 'old_sent',
          sender_scope_id: f.divisionA,
          sender_scope_type: 'division',
          sender_id: userIdOfGumbo(101),
          kind: 'game',
          held,
          sent_at: new Date(now - 8 * day),
          expires_at: new Date(now - day),
          terms: {
            proposedGameId: held ? 'held_game' : 'sent_game',
            game: {
              homeTeamId: teams.Hawks,
              awayTeamId: teams.Owls,
              divisionId: f.divisionA,
              fieldId: w.fieldId,
              fieldSize: '50/70',
              status: 'scheduled',
              startAt: '2027-04-10T14:00:00Z',
              endAt: '2027-04-10T15:30:00Z'
            }
          }
        })
        .execute()
    const path = `/leagues/${f.leagueA}/schedule-clearings`
    const choice = {
      divisionIds: [f.divisionA],
      games: true,
      practices: false,
      from: '2027-04-10',
      until: '2027-04-10'
    }
    const review = await w.call<{
      pendingRequests: number
      reviewToken: string
    }>(101, 'POST', path + '?dryRun=1', choice)
    expect(review.status).equals(200)
    expect(review.body.pendingRequests).equals(1)
    const cleared = await w.call(101, 'POST', path, {
      ...choice,
      reviewToken: review.body.reviewToken
    })
    expect(cleared.status).equals(200)
    expect(
      await f.h.db
        .selectFrom('group_requests')
        .select(['id', 'status'])
        .where('id', 'in', ['old_held', 'old_sent'])
        .orderBy('id')
        .execute()
    ).deep.equals([
      { id: 'old_held', status: 'superseded' },
      { id: 'old_sent', status: 'pending' }
    ])
  })

  for (const moving of [false, true]) {
    it(`builds publishable options around external pending proposals (change=${moving})`, async () => {
      const { f, teams } = w.fx
      await f.h.db
        .updateTable('games')
        .set({ status: 'cancelled' })
        .where('division_id', '=', f.divisionA)
        .execute()
      await w.call(101, 'PUT', `/divisions/${f.divisionA}/schedule-settings`, {
        ...DIVISION_A_SETTINGS,
        startsOn: '2027-03-13',
        endsOn: '2027-03-14',
        regularGames: moving ? 2 : 1,
        exhibitionGames: 0,
        maxGamesOnWeekdays: 1,
        maxGamesOnWeekend: moving ? 2 : 1
      })
      const id = 'external_pending_game'
      if (moving)
        await f.h.db
          .insertInto('games')
          .values({
            id,
            division_id: f.divisionA,
            home_team_id: teams.Hawks,
            away_team_id: teams.Owls,
            field_id: w.fieldId,
            field_size: '50/70',
            status: 'scheduled',
            start_at: new Date('2027-03-13T13:00:00Z'),
            end_at: new Date('2027-03-13T14:30:00Z')
          })
          .execute()
      await f.h.db
        .insertInto('group_requests')
        .values({
          id: 'external_pending_request',
          sender_scope_id: f.divisionA,
          sender_scope_type: 'division',
          sender_id: userIdOfGumbo(101),
          kind: 'game',
          sent_at: f.clock.now(),
          expires_at: new Date('2030-01-01'),
          ...(moving ? { game_id: id } : {}),
          terms: {
            ...(moving ? { gameId: id } : { proposedGameId: id }),
            game: {
              homeTeamId: teams.Hawks,
              awayTeamId: teams.Owls,
              divisionId: f.divisionA,
              fieldId: w.fieldId,
              fieldSize: '50/70',
              status: 'scheduled',
              startAt: '2027-03-14T14:00:00Z',
              endAt: '2027-03-14T15:30:00Z'
            }
          }
        })
        .execute()
      await sendWaiting()
      const summary = await f.h.db
        .selectFrom('notification_events')
        .select('metadata')
        .where('source_type', '=', 'schedulePublished')
        .where(sql<boolean>`metadata->>'teamId' = ${teams.Owls}`)
        .executeTakeFirstOrThrow()
      const { description } = summary.metadata as { description: string }
      expect(description.split('\n')).includes(
        'Demo Regular: 1 game (1 awaiting approval), 0 practices, Mar 14'
      )
      if (moving) {
        await f.h.db
          .updateTable('group_requests')
          .set({ terms: sql`jsonb_set(terms, '{game,status}', '"cancelled"')` })
          .where('id', '=', 'external_pending_request')
          .execute()
        await f.h.db
          .deleteFrom('notification_events')
          .where('source_type', '=', 'schedulePublished')
          .execute()
        await sendWaiting()
        const notice = await f.h.db
          .selectFrom('notification_events')
          .select('metadata')
          .where('source_type', '=', 'schedulePublished')
          .where(sql<boolean>`metadata->>'teamId' = ${teams.Owls}`)
          .executeTakeFirstOrThrow()
        expect(
          (notice.metadata as { description: string }).description.split('\n')
        ).includes(
          'Demo Regular: 1 game (1 awaiting approval), 0 practices, Mar 13'
        )
        await f.h.db
          .updateTable('group_requests')
          .set({ terms: sql`jsonb_set(terms, '{game,status}', '"scheduled"')` })
          .where('id', '=', 'external_pending_request')
          .execute()
      }
      const result = await build({ mode: 'full', existing: 'workAround' })
      expect(result.status).equals(201)
      expect(result.body.options.length).greaterThan(0)
      const stored = await f.h.db
        .selectFrom('schedule_previews')
        .select('input')
        .where('id', '=', result.body.id)
        .executeTakeFirstOrThrow()
      const input = stored.input as {
        engine: { weeklyGames: Array<{ teamIds: string[]; start: number }> }
      }
      const holdings = input.engine.weeklyGames.filter(game =>
        game.teamIds.includes(teams.Hawks)
      )
      expect(holdings).length(1)
      expect(holdings[0].start).equals(Date.parse('2027-03-14T14:00:00Z'))
      if (!moving)
        expect(
          result.body.options[0].games.some(game =>
            [game.homeTeamId, game.awayTeamId].some(team =>
              [teams.Hawks, teams.Owls].includes(team)
            )
          )
        ).equals(false)
      expect((await publish(result.body.id)).status).equals(200)
    })
  }

  for (const editPublished of [false, true]) {
    it(`refuses a revoked administrator after acquiring the schedule lock (published edit=${editPublished})`, async () => {
      const { f } = w.fx
      const preview = (await build({ mode: 'full', existing: 'replace' })).body
      const path = `/schedule-previews/${preview.id}`
      const keys = preview.options[0].games.map(g => g.key)
      if (editPublished) expect((await publish(preview.id)).status).equals(200)
      else
        expect(
          (
            await w.call(101, 'PUT', path, {
              option: 0,
              rejectedGameKeys: keys
            })
          ).status
        ).equals(200)
      const games = f.h.db
        .selectFrom('games')
        .select(['id', 'status'])
        .orderBy('id')
      const before = await games.execute()
      await f.h.db
        .insertInto('scope_roles')
        .values({
          id: 'backup_league_admin',
          scope_type: 'league',
          scope_id: f.leagueA,
          role: 'admin',
          user_id: userIdOfGumbo(104)
        })
        .execute()
      let write: Promise<{ status: number }> | undefined
      await f.h.db.transaction().execute(async trx => {
        await lockKeys(trx, ['creation:parent-graph'])
        write = editPublished
          ? w.call(101, 'PUT', path, {
              option: 0,
              rejectedGameKeys: [keys[0]],
              supportsScheduleSend: true
            })
          : publish(preview.id)
        const deadline = Date.now() + 5000
        while (true) {
          const waiting = await sql<{
            waiting: boolean
          }>`select exists(select 1 from pg_stat_activity where datname=current_database() and wait_event='advisory') as waiting`.execute(
            trx
          )
          if (waiting.rows[0].waiting) break
          if (Date.now() >= deadline)
            throw new Error('Scheduler did not wait for the authority change')
          await new Promise(resolve => setTimeout(resolve, 10))
        }
        await trx
          .deleteFrom('scope_roles')
          .where('scope_type', '=', 'league')
          .where('scope_id', '=', f.leagueA)
          .where('role', '=', 'admin')
          .where('user_id', '=', userIdOfGumbo(101))
          .execute()
      })
      expect((await write)?.status).equals(403)
      expect(await games.execute()).deep.equals(before)
    })
  }

  it('rechecks outside-league manager bookings and honors the saved switch', async () => {
    const { f } = w.fx
    const preview = (await build({ mode: 'full', existing: 'workAround' })).body
    const game = preview.options[0].games[0]
    const userId = userIdOfGumbo(104)
    await f.h.db
      .updateTable('users')
      .set({ merged_into: userId })
      .where('id', '=', userIdOfGumbo(106))
      .execute()
    await f.h.db
      .insertInto('scope_roles')
      .values(
        [game.homeTeamId, f.teamB].map(teamId => ({
          id: `role_${teamId}`,
          scope_type: 'team' as const,
          scope_id: teamId,
          role: 'coach' as const,
          user_id: teamId === f.teamB ? userIdOfGumbo(106) : userId,
          is_head_coach: true
        }))
      )
      .execute()
    await f.h.db
      .insertInto('games')
      .values({
        id: 'externalManagerGame',
        home_team_id: f.teamB,
        away_team_id: 'tem_account',
        division_id: f.divisionB,
        start_at: new Date(game.startAt),
        end_at: new Date(game.endAt),
        status: 'scheduled'
      })
      .execute()
    // The alias still carries the designation. Only the current account’s eligibility counts.
    await f.h.db
      .updateTable('users')
      .set({ disabled_at: f.clock.now() })
      .where('id', '=', userId)
      .execute()
    const suspended = (await build({ mode: 'full', existing: 'workAround' }))
      .body
    expect(
      suspended.options[0].games.some(
        next =>
          next.startAt === game.startAt &&
          [next.homeTeamId, next.awayTeamId].includes(game.homeTeamId)
      )
    ).equals(true)
    await f.h.db
      .updateTable('users')
      .set({ disabled_at: null })
      .where('id', '=', userId)
      .execute()
    const edit = await w.call(101, 'PUT', `/schedule-previews/${preview.id}`, {
      option: 0,
      rejectedGameKeys: [game.key],
      addedGames: [game]
    })
    expect(edit.status).equals(400)
    expect(JSON.stringify(edit.body)).includes('Manager/Head Coach')
    const recalculated = await build({
      mode: 'partial',
      fromPreviewId: preview.id,
      option: 0
    })
    expect(recalculated.status).equals(409)
    expect(JSON.stringify(recalculated.body)).includes('Manager/Head Coach')
    const denied = await publish(preview.id)
    expect(denied.status).equals(409)
    expect(JSON.stringify(denied.body)).includes('Manager/Head Coach')
    const rebuilt = (await build({ mode: 'full', existing: 'workAround' })).body
    for (const option of rebuilt.options) {
      for (const next of option.games.filter(g =>
        [g.homeTeamId, g.awayTeamId].includes(game.homeTeamId)
      )) {
        expect(
          Date.parse(next.startAt) < Date.parse(game.endAt) &&
            Date.parse(game.startAt) < Date.parse(next.endAt)
        ).equals(false)
      }
    }
    // The original slot becomes available in the open preview when the
    // outside game is canceled. No league, division or field is shared.
    const addOriginal = async (): Promise<{ status: number; body: unknown }> =>
      await w.call(101, 'PUT', `/schedule-previews/${rebuilt.id}`, {
        option: 0,
        rejectedGameKeys: rebuilt.options[0].games.map(g => g.key),
        addedGames: [game]
      })
    expect((await addOriginal()).status).equals(400)
    await f.h.db
      .updateTable('games')
      .set({ status: 'cancelled' })
      .where('id', '=', 'externalManagerGame')
      .execute()
    expect((await addOriginal()).status).equals(200)
    await f.h.db
      .updateTable('games')
      .set({ status: 'scheduled' })
      .where('id', '=', 'externalManagerGame')
      .execute()
    const path = `/leagues/${f.leagueA}/schedule-setup`
    const old = await w.call<{
      divisionIds: string[]
      fieldIds: string[]
      avoidHeadCoachConflicts: boolean
    }>(101, 'GET', path)
    expect(old.body.avoidHeadCoachConflicts).equals(true)
    const choice = {
      divisionIds: old.body.divisionIds,
      fieldIds: old.body.fieldIds
    }
    const off = await w.call<typeof old.body>(101, 'PUT', path, {
      ...choice,
      avoidHeadCoachConflicts: false
    })
    expect(off.body.avoidHeadCoachConflicts).equals(false)
    expect(
      (await w.call<typeof old.body>(101, 'PUT', path, choice)).body
        .avoidHeadCoachConflicts
    ).equals(false)
    const unchecked = (await build({ mode: 'full', existing: 'workAround' }))
      .body
    expect(
      unchecked.options[0].games.some(
        next =>
          next.startAt === game.startAt &&
          [next.homeTeamId, next.awayTeamId].includes(game.homeTeamId)
      )
    ).equals(true)
    expect((await publish(unchecked.id)).status).equals(200)
  })

  it('avoids conflicts for a replacement team that left the selected division', async () => {
    const { f, teams } = w.fx
    await f.h.db
      .deleteFrom('division_team_parents')
      .where('team_id', '=', teams.Owls)
      .where('division_id', '=', f.divisionA)
      .execute()
    await f.h.db
      .updateTable('teams')
      .set({ league_id: f.leagueA })
      .where('id', '=', teams.Owls)
      .execute()
    await f.h.db
      .updateTable('division_teams')
      .set({ active: false })
      .where('team_id', '=', teams.Owls)
      .where('division_id', '=', f.divisionA)
      .execute()
    const request = {
      mode: 'partial',
      existing: 'replace',
      teamIds: [teams.Owls, teams.Hawks]
    }
    const original = (await build(request)).body.options[0].games[0]
    expect([original.homeTeamId, original.awayTeamId]).includes(teams.Owls)
    const setupPath = `/leagues/${f.leagueA}/schedule-setup`
    await w.call(101, 'PUT', setupPath, { avoidHeadCoachConflicts: false })
    await f.h.db
      .insertInto('games')
      .values({
        id: 'outside_team',
        division_id: f.divisionB,
        home_team_id: teams.Owls,
        away_team_id: 'tem_account',
        start_at: new Date(original.startAt),
        end_at: new Date(original.endAt),
        status: 'scheduled'
      })
      .execute()
    const off = (await build(request)).body
    for (const option of off.options) {
      const replacement = option.games.find(g =>
        [g.homeTeamId, g.awayTeamId].includes(teams.Owls)
      )!
      expect(
        replacement.startAt < original.endAt &&
          original.startAt < replacement.endAt
      ).equals(false)
    }
    await f.h.db
      .updateTable('games')
      .set({ status: 'cancelled' })
      .where('id', '=', 'outside_team')
      .execute()
    await w.call(101, 'PUT', setupPath, { avoidHeadCoachConflicts: true })
    await f.h.db
      .insertInto('scope_roles')
      .values(
        [teams.Owls, f.teamB].map(team => ({
          id: 'partial_' + team,
          scope_type: 'team' as const,
          scope_id: team,
          role: 'coach' as const,
          is_head_coach: true,
          user_id: userIdOfGumbo(104)
        }))
      )
      .execute()
    await f.h.db
      .insertInto('games')
      .values({
        id: 'outside_partial',
        division_id: f.divisionB,
        home_team_id: f.teamB,
        away_team_id: 'tem_account',
        start_at: new Date(original.startAt),
        end_at: new Date(original.endAt),
        status: 'scheduled'
      })
      .execute()
    const next = (await build(request)).body
    for (const option of next.options) {
      const game = option.games.find(g =>
        [g.homeTeamId, g.awayTeamId].includes(teams.Owls)
      )!
      expect(
        game.startAt < original.endAt && original.startAt < game.endAt
      ).equals(false)
    }
    const recalculated = (
      await build({
        mode: 'partial',
        fromPreviewId: next.id,
        option: 0
      })
    ).body
    const kept = recalculated.options[0].games.find(game =>
      [game.homeTeamId, game.awayTeamId].includes(teams.Owls)
    )!
    await f.h.db
      .updateTable('games')
      .set({
        start_at: new Date(kept.startAt),
        end_at: new Date(kept.endAt)
      })
      .where('id', '=', 'outside_partial')
      .execute()
    const denied = await publish(recalculated.id)
    expect(denied.status).equals(409)
    expect(JSON.stringify(denied.body)).includes('Manager/Head Coach')
    await f.h.db
      .updateTable('games')
      .set({ status: 'cancelled' })
      .where('id', '=', 'outside_partial')
      .execute()
    expect((await publish(recalculated.id)).status).equals(200)
  })

  it('keeps an outside manager committed without reserving the old field', async () => {
    const { f } = w.fx
    const request = { mode: 'full', existing: 'workAround' }
    const before = (await build(request)).body
    const game = before.options[0].games[0]
    const unrelated = participants().find(
      team => ![game.homeTeamId, game.awayTeamId].includes(team)
    )!
    const coach = userIdOfGumbo(104)
    await f.h.db
      .insertInto('scope_roles')
      .values(
        [f.teamB, unrelated].map(team => ({
          id: 'moving_' + team,
          scope_type: 'team' as const,
          scope_id: team,
          role: 'coach' as const,
          user_id: coach,
          is_head_coach: true
        }))
      )
      .execute()
    const moved = 'outside_move'
    await f.h.db
      .insertInto('games')
      .values({
        id: moved,
        division_id: f.divisionB,
        home_team_id: f.teamB,
        away_team_id: 'tem_account',
        field_id: game.fieldId,
        field_size: game.size,
        status: 'scheduled',
        start_at: new Date(game.startAt),
        end_at: new Date(game.endAt)
      })
      .execute()
    await f.h.db
      .insertInto('group_requests')
      .values(
        ['2029-03-01', '2029-03-02'].map(day => ({
          id: 'pending_move_' + day,
          sender_scope_id: f.teamB,
          sender_scope_type: 'team' as const,
          kind: 'game' as const,
          sender_id: coach,
          game_id: moved,
          sent_at: f.clock.now(),
          expires_at: new Date('2030-01-01'),
          terms: {
            gameId: moved,
            game: {
              homeTeamId: f.teamB,
              awayTeamId: 'tem_account',
              divisionId: f.divisionB,
              startAt: day + 'T10:00:00Z',
              endAt: day + 'T11:30:00Z',
              status: 'scheduled'
            }
          }
        }))
      )
      .execute()
    const next = (await build(request)).body
    const input = await f.h.db
      .selectFrom('schedule_previews')
      .select('input')
      .where('id', '=', next.id)
      .executeTakeFirstOrThrow()
    const snapshot = input.input as {
      engine: {
        bookings: Array<{
          key: string
          managerOnly?: boolean
          fieldId: string | null
          start: number
        }>
      }
    }
    // League A owns the field, so league B's booking holds only its manager
    // there, not the field.
    expect(
      snapshot.engine.bookings.find(
        b => b.key === moved && b.managerOnly === true
      )
    ).includes({ fieldId: null })
    expect(
      snapshot.engine.bookings.filter(b => b.key === moved).map(b => b.start)
    ).to.have.members([
      Date.parse(game.startAt),
      Date.parse('2029-03-01T10:00:00Z'),
      Date.parse('2029-03-02T10:00:00Z')
    ])
    // Keep only the unrelated matchup at the original time, then publish it.
    const edited = await w.call(101, 'PUT', `/schedule-previews/${next.id}`, {
      option: 0,
      rejectedGameKeys: next.options[0].games.map(g => g.key),
      addedGames: [game]
    })
    expect(edited.status, JSON.stringify(edited.body)).equals(200)
    expect((await publish(next.id)).status).equals(200)
  })

  it('allows only one of two leagues publishing overlapping games for the same manager', async () => {
    const { f } = w.fx
    const first = (await build({ mode: 'full', existing: 'workAround' })).body
    const game = first.options[0].games[0]
    const fieldId = await seedHarborField(w.fx)
    await f.h.db
      .updateTable('venue_fields')
      .set({
        windows: JSON.stringify([
          {
            from: '0001-01-01',
            hours: Array.from({ length: 7 }, (_, weekday) => ({
              weekday,
              start: '00:00',
              end: '23:55'
            }))
          }
        ])
      })
      .where('id', '=', fieldId)
      .execute()
    const made = await w.call<{ id: string }>(102, 'POST', '/teams', {
      name: 'Demo Sparrows',
      locality: demoLocality,
      parent: { kind: 'division', id: f.divisionB },
      idempotencyKey: 'parallel-manager'
    })
    expect(made.status).equals(201)
    await f.h.db
      .insertInto('division_teams')
      .values(
        [f.teamB, made.body.id].map(teamId => ({
          team_id: teamId,
          division_id: f.divisionB,
          active: true
        }))
      )
      .onConflict(oc => oc.columns(['team_id', 'division_id']).doNothing())
      .execute()
    // The Auto-Scheduler schedules only a league with a season.
    await f.h.db
      .insertInto('seasons')
      .values({
        id: 'szn_parallelManager',
        league_id: f.leagueB,
        name: 'Spring',
        starts_on: DIVISION_STARTS_ON,
        ends_on: DIVISION_ENDS_ON,
        timezone: DIVISION_TIMEZONE
      })
      .execute()
    // League B lists League A's field before its division chooses it.
    expect(
      (
        await w.call(102, 'PUT', `/leagues/${f.leagueB}/schedule-setup`, {
          divisionIds: [f.divisionB],
          fieldIds: [fieldId],
          addedFieldIds: [fieldId]
        })
      ).status
    ).equals(200)
    expect(
      (
        await w.call(
          102,
          'PUT',
          `/divisions/${f.divisionB}/schedule-settings`,
          {
            ...DIVISION_A_SETTINGS,
            fieldIds: [fieldId],
            regularGames: 1,
            exhibitionGames: 0
          }
        )
      ).status
    ).equals(200)
    const second = (
      await w.call<SchedulePreview>(
        102,
        'POST',
        `/leagues/${f.leagueB}/schedule-previews/preparations`,
        { supportsRunInput: true, mode: 'full', existing: 'workAround' }
      )
    ).body
    const edit = await w.call(102, 'PUT', `/schedule-previews/${second.id}`, {
      option: 0,
      rejectedGameKeys: second.options[0].games.map(g => g.key),
      addedGames: [
        {
          ...game,
          divisionId: f.divisionB,
          fieldId,
          homeTeamId: f.teamB,
          awayTeamId: made.body.id,
          exhibition: false
        }
      ]
    })
    expect(edit.status, JSON.stringify(edit.body)).equals(200)
    await f.h.db
      .insertInto('scope_roles')
      .values(
        [game.homeTeamId, f.teamB].map(teamId => ({
          id: `coach_${teamId}`,
          user_id: userIdOfGumbo(104),
          scope_id: teamId,
          scope_type: 'team' as const,
          role: 'coach' as const,
          is_head_coach: true
        }))
      )
      .execute()
    const results = await Promise.all([
      publish(first.id),
      publish(second.id, 0, 102)
    ])
    expect(results.map(r => r.status).sort((a, b) => a - b)).deep.equals([
      200, 409
    ])
    expect(JSON.stringify(results.find(r => r.status === 409)?.body)).includes(
      'Manager/Head Coach'
    )
  })

  it('releases a replaced game and its pending change from manager commitments', async () => {
    const { f, teams } = w.fx
    const first = (await build({ mode: 'full', existing: 'replace' })).body
    // A Hawks game against a team other than Visitors, which leaves the
    // division below.
    const game = first.options[0].games.find(
      g =>
        [g.homeTeamId, g.awayTeamId].includes(teams.Hawks) &&
        ![g.homeTeamId, g.awayTeamId].includes(teams.Visitors)
    )!
    const current = await w.call<{
      version: string
      game: Record<string, unknown>
    }>(101, 'GET', `/games/${G1}/scheduling`)
    await f.h.db
      .updateTable('division_teams')
      .set({ active: false })
      .where('team_id', '=', teams.Visitors)
      .where('division_id', '=', f.divisionA)
      .execute()
    const sent = await w.call<{ id: string; status: string }>(
      101,
      'POST',
      '/game-requests',
      {
        sender: { kind: 'division', id: f.divisionA },
        gameId: G1,
        expected: current.body.version,
        game: {
          ...current.body.game,
          homeTeamId: teams.Hawks,
          awayTeamId: teams.Visitors,
          startAt: game.startAt,
          endAt: game.endAt
        },
        idempotencyKey: 'pending-manager-replacement'
      }
    )
    expect(sent.body.status).equals('pending')
    await f.h.db
      .insertInto('scope_roles')
      .values({
        id: 'replacedManager',
        user_id: userIdOfGumbo(104),
        scope_type: 'team',
        scope_id: teams.Hawks,
        role: 'coach',
        is_head_coach: true
      })
      .execute()
    const replacing = (await build({ mode: 'full', existing: 'replace' })).body
    const stored = await f.h.db
      .selectFrom('schedule_previews')
      .select('input')
      .where('id', '=', replacing.id)
      .executeTakeFirstOrThrow()
    const snapshot = stored.input as {
      replaceGameIds: string[]
      engine: { bookings: Array<{ key: string }> }
    }
    expect(snapshot.replaceGameIds).includes(G1)
    expect(
      snapshot.engine.bookings.some(
        booking => booking.key === G1 || booking.key === `pending:${G1}`
      )
    ).equals(false)
    const edit = await w.call(
      101,
      'PUT',
      `/schedule-previews/${replacing.id}`,
      {
        option: 0,
        rejectedGameKeys: replacing.options[0].games.map(g => g.key),
        addedGames: [game]
      }
    )
    expect(edit.status, JSON.stringify(edit.body)).equals(200)
    expect((await publish(replacing.id)).status).equals(200)
    expect(
      (
        await f.h.db
          .selectFrom('group_requests')
          .select('status')
          .where('id', '=', sent.body.id)
          .executeTakeFirstOrThrow()
      ).status
    ).equals('superseded')
  })

  it('asks about existing games, works around them, and publishes every game at once', async () => {
    const asked = await build({ mode: 'full' })
    expect(asked.status).equals(409)
    expect((asked.body as unknown as { details: unknown }).details).deep.equals(
      { existingGames: 2 }
    )
    const built = await build({ mode: 'full', existing: 'workAround' })
    expect(built.status).equals(201)
    const preview = built.body
    expect(preview).include({
      status: 'open',
      existing: 'workAround',
      replacing: 0,
      blocking: null
    })
    expect(preview.options.length).within(1, 3)
    const [best] = preview.options
    // Everyone, the flagged Otters and Herons too, gets the same count of
    // regular games, the fixed G1 and noon game included; none plays an
    // exhibition game.
    for (const id of participants()) {
      const row = best.fairness.find(item => item.teamId === id)!
      expect(row.regularGames, id).equals(4)
    }
    expect(best.games.length).equals(16)
    // No game overlaps the fixed ones on Field 1.
    const fixed = await w.fx.f.h.db
      .selectFrom('games')
      .select(['start_at', 'end_at'])
      .where('field_id', '=', w.fieldId)
      .execute()
    for (const game of best.games)
      for (const held of fixed)
        expect(
          Date.parse(game.startAt) < held.end_at!.getTime() &&
            held.start_at.getTime() < Date.parse(game.endAt),
          game.key
        ).equals(false)
    const published = await publish(preview.id)
    expect(published.status).equals(200)
    expect(published.body).include({ scheduled: 16, awaiting: 0, removed: 0 })
    const requests = await w.fx.f.h.db
      .selectFrom('group_requests')
      .select('id')
      .where('status', '=', 'accepted')
      .where(sql<boolean>`terms->>'schedulePreviewId' = ${preview.id}`)
      .execute()
    expect(requests).length(16)
    const history = await w.call<{ items: Array<{ requestId?: string }> }>(
      101,
      'GET',
      '/me/notifications?history=1'
    )
    expect(history.status).equals(200)
    const seen = new Set(history.body.items.map(item => item.requestId))
    expect(requests.filter(row => seen.has(row.id))).deep.equals([])

    expect(published.body.preview.status).equals('published')
    const games = await w.fx.f.h.db
      .selectFrom('games')
      .select(['status', 'field_id', 'field_size', 'venue'])
      .where('schedule_preview_id', '=', preview.id)
      .execute()
    expect(games.length).equals(16)
    for (const game of games)
      expect(game).deep.equals({
        status: 'scheduled',
        field_id: w.fieldId,
        field_size: '50/70',
        venue: 'Example Park'
      })
    const summaries = async (): Promise<Array<{ metadata: unknown }>> =>
      await w.fx.f.h.db
        .selectFrom('notification_events')
        .select('metadata')
        .where('source_type', '=', 'schedulePublished')
        .execute()
    expect(await summaries()).deep.equals([])
    const send = await w.call(
      101,
      'POST',
      `/leagues/${w.fx.f.leagueA}/schedule-sends`,
      { divisionIds: [w.fx.f.divisionA] }
    )
    expect(send.status).equals(200)
    const notices = await summaries()
    expect(notices).length(9)
    const visitor = notices
      .map(
        n =>
          n.metadata as { teamId: string; description: string; title: string }
      )
      .find(n => n.teamId === w.fx.teams.Visitors)
    expect(visitor?.title).equals('Schedule for Demo Visitors')
    const gamesForVisitor = await w.fx.f.h.db
      .selectFrom('games')
      .select('id')
      .where('division_id', '=', w.fx.f.divisionA)
      .where('status', '!=', 'cancelled')
      .where(eb =>
        eb.or([
          eb('home_team_id', '=', w.fx.teams.Visitors),
          eb('away_team_id', '=', w.fx.teams.Visitors)
        ])
      )
      .execute()
    expect(visitor?.description).includes(
      `Demo Regular: ${gamesForVisitor.length} games, 0 practices`
    )
    // A retry, by another league admin, publishes nothing more.
    const again = await publish(preview.id, 0, 105)
    expect(again.status).equals(200)
    expect(again.body).include({ scheduled: 16, awaiting: 0 })
    expect(
      (
        await w.fx.f.h.db
          .selectFrom('schedule_preview_games')
          .select('game_key')
          .where('preview_id', '=', preview.id)
          .execute()
      ).length
    ).equals(16)
    const read = await w.call<SchedulePreview>(
      101,
      'GET',
      `/schedule-previews/${preview.id}`
    )
    expect(
      read.body.published.every(game => game.state === 'scheduled')
    ).equals(true)
  })

  it('replaces the league’s upcoming games, reusing their time, and they leave the schedules', async () => {
    const built = await build({ mode: 'full', existing: 'replace' })
    expect(built.status).equals(201)
    expect(built.body.replacing).equals(2)
    const best = built.body.options[0]
    expect(best.games.length).equals(18)
    const published = await publish(built.body.id)
    expect(published.body).include({ scheduled: 18, removed: 2 })
    const g1 = await w.fx.f.h.db
      .selectFrom('games')
      .select(['status', 'cancellation_reason'])
      .where('id', '=', G1)
      .executeTakeFirstOrThrow()
    expect(g1).deep.equals({
      status: 'cancelled',
      cancellation_reason: 'rescheduled'
    })
    const owls = await w.call<Array<{ id: string }>>(
      101,
      'GET',
      `/teams/${w.fx.teams.Owls}/games`
    )
    expect(owls.status).equals(200)
    expect(owls.body.map(game => game.id)).not.includes(G1)
    const removed = await w.fx.f.h.db
      .selectFrom('notification_events')
      .select('metadata')
      .where('source_type', '=', 'schedulePublished')
      .execute()
    expect(removed).deep.equals([])
  })

  it('refuses a build whose counted waiting proposal was declined since, and keeps the game listed', async () => {
    const first = await build({ mode: 'full', existing: 'workAround' })
    await w.fx.f.h.db
      .updateTable('division_teams')
      .set({ active: false })
      .where('division_id', '=', w.fx.f.divisionA)
      .where('team_id', '=', w.fx.teams.Visitors)
      .execute()
    expect((await publish(first.body.id)).body.awaiting).equals(4)
    const { h, clock, divisionA } = w.fx.f
    const held = await pendingSchedulerProposals(h.db, [divisionA], clock)
    expect(held).length(4)
    const booked = await occupancy(
      h.db,
      { fieldIds: [w.fieldId], teamIds: [w.fx.teams.Visitors] },
      clock
    )
    for (const game of held) {
      const slot = booked.find(booking => booking.key === game.key)
      expect(slot).deep.includes({
        pending: true,
        fieldId: game.fieldId,
        start: game.start,
        end: game.end
      })
    }
    const next = await build({ mode: 'full', existing: 'workAround' })
    await sendWaiting()
    const waiting = await w.fx.f.h.db
      .selectFrom('schedule_preview_games')
      .select(['request_id', 'game_key'])
      .where('preview_id', '=', first.body.id)
      .where('game_id', 'is', null)
      .executeTakeFirstOrThrow()
    expect(
      (
        await w.call(
          103,
          'POST',
          `/game-requests/${waiting.request_id}/decline`
        )
      ).status
    ).equals(200)
    const refused = await publish(next.body.id)
    expect(refused.status).equals(409)
    expect(
      JSON.stringify((refused.body as unknown as { details: unknown }).details)
    ).includes('counted on was canceled, declined or withdrawn')
    // Still waiting to be placed again.
    const listed = await w.call<{ items: Array<{ gameKey: string }> }>(
      101,
      'GET',
      `/leagues/${w.fx.f.leagueA}/games-to-reschedule`
    )
    expect(listed.body.items.map(item => item.gameKey)).includes(
      waiting.game_key
    )
  })

  it('keeps a game listed after the build listed when a recalculation of that build is published', async () => {
    const first = await build({ mode: 'full', existing: 'workAround' })
    await w.fx.f.h.db
      .updateTable('division_teams')
      .set({ active: false })
      .where('division_id', '=', w.fx.f.divisionA)
      .where('team_id', '=', w.fx.teams.Visitors)
      .execute()
    expect((await publish(first.body.id)).body.awaiting).equals(4)
    await sendWaiting()
    // Replacing the scheduled games, it counts the waiting ones.
    const next = await build({ mode: 'full', existing: 'replace' })
    expect(next.body.options[0].games.length).greaterThan(0)
    const waiting = await w.fx.f.h.db
      .selectFrom('schedule_preview_games')
      .select(['request_id', 'game_key'])
      .where('preview_id', '=', first.body.id)
      .where('game_id', 'is', null)
      .executeTakeFirstOrThrow()
    await w.call(103, 'POST', `/game-requests/${waiting.request_id}/decline`)
    // One game rejected and placed again: nothing places the declined one.
    await w.call(101, 'PUT', `/schedule-previews/${next.body.id}`, {
      option: 0,
      rejectedGameKeys: [next.body.options[0].games[0].key]
    })
    const again = await build({
      mode: 'partial',
      fromPreviewId: next.body.id,
      option: 0
    })
    expect(again.status).equals(201)
    expect((await publish(again.body.id)).status).equals(200)
    const listed = await w.call<{ items: Array<{ gameKey: string }> }>(
      101,
      'GET',
      `/leagues/${w.fx.f.leagueA}/games-to-reschedule`
    )
    expect(listed.body.items.map(item => item.gameKey)).includes(
      waiting.game_key
    )
  })

  it('refuses a second open preview of the league once another is published, naming its waiting games too', async () => {
    const one = await build({ mode: 'full', existing: 'workAround' })
    const two = await build({ mode: 'full', existing: 'workAround' })
    await w.fx.f.h.db
      .updateTable('division_teams')
      .set({ active: false })
      .where('division_id', '=', w.fx.f.divisionA)
      .where('team_id', '=', w.fx.teams.Visitors)
      .execute()
    const published = await publish(one.body.id)
    expect(published.body).include({ scheduled: 12, awaiting: 4 })
    const refused = await publish(two.body.id)
    expect(refused.status).equals(409)
    const stale = (
      refused.body as unknown as {
        details: { stale: Array<{ gameKey: string; problem: string }> }
      }
    ).details.stale
    // The proposals still waiting count as much as the games scheduled.
    expect(
      stale.filter(item => item.problem.startsWith('A game was proposed'))
        .length
    ).equals(4)
  })

  it('holds the time a pending change to a counted game proposes, and publishes', async () => {
    const first = await build({ mode: 'full', existing: 'workAround' })
    expect((await publish(first.body.id)).status).equals(200)
    await w.fx.f.h.db
      .updateTable('division_teams')
      .set({ active: false })
      .where('division_id', '=', w.fx.f.divisionA)
      .where('team_id', '=', w.fx.teams.Visitors)
      .execute()
    const visitors = await w.fx.f.h.db
      .selectFrom('games')
      .select('id')
      .where('schedule_preview_id', '=', first.body.id)
      .where(eb =>
        eb.or([
          eb('home_team_id', '=', w.fx.teams.Visitors),
          eb('away_team_id', '=', w.fx.teams.Visitors)
        ])
      )
      .executeTakeFirstOrThrow()
    const current = await w.call<{
      version: string
      game: { startAt: string; endAt: string }
    }>(101, 'GET', `/games/${visitors.id}/scheduling`)
    // Moved a day later, it waits for the Visitors' admin.
    const later = (at: string): string =>
      new Date(Date.parse(at) + 24 * 60 * 60 * 1000).toISOString()
    const startAt = later(current.body.game.startAt)
    const sent = await w.call<{ status: string }>(
      101,
      'POST',
      '/game-requests',
      {
        sender: { kind: 'division', id: w.fx.f.divisionA },
        gameId: visitors.id,
        expected: current.body.version,
        game: {
          ...current.body.game,
          startAt,
          endAt: later(current.body.game.endAt)
        },
        idempotencyKey: 'pending-change'
      }
    )
    expect(sent.body.status).equals('pending')
    // The pending change reserves both intervals for another team this manager coaches.
    await w.fx.f.h.db
      .insertInto('scope_roles')
      .values(
        [w.fx.teams.Visitors, w.fx.teams.Hawks].map(teamId => ({
          id: `coach_${teamId}`,
          scope_type: 'team' as const,
          scope_id: teamId,
          user_id: userIdOfGumbo(104),
          role: 'coach' as const,
          is_head_coach: true
        }))
      )
      .execute()
    const next = await build({ mode: 'full', existing: 'workAround' })
    expect(next.status).equals(201)
    const stored = await w.fx.f.h.db
      .selectFrom('schedule_previews')
      .select('input')
      .where('id', '=', next.body.id)
      .executeTakeFirstOrThrow()
    const input = stored.input as {
      engine: { bookings: Array<{ key: string; start: number }> }
    }
    expect(
      input.engine.bookings.find(
        booking => booking.key === `pending:${visitors.id}`
      )?.start
    ).equals(Date.parse(startAt))
    expect((await publish(next.body.id)).status).equals(200)
  })

  it('refuses a Replace build once a game it replaces was played, and answers the count it stored', async () => {
    const built = await build({ mode: 'full', existing: 'replace' })
    expect(built.body.replacing).equals(2)
    const played = async (status: 'final' | 'scheduled'): Promise<void> => {
      await w.fx.f.h.db
        .updateTable('games')
        .set({ status })
        .where('id', '=', G1)
        .execute()
    }
    await played('final')
    const refused = await publish(built.body.id)
    expect(refused.status).equals(409)
    expect(
      JSON.stringify((refused.body as unknown as { details: unknown }).details)
    ).includes('A game this preview replaces was played, canceled or moved')
    await played('scheduled')
    const published = await publish(built.body.id)
    expect(published.status).equals(200)
    expect(published.body.removed).equals(2)
    // Asked again, it answers the same.
    expect((await publish(built.body.id)).body.removed).equals(2)
  })

  it('refuses a Replace build once Counts in moved a game it replaces out of its divisions, and leaves the game scheduled', async () => {
    const built = await build({ mode: 'full', existing: 'replace' })
    const stored = await w.fx.f.h.db
      .selectFrom('schedule_previews')
      .select('input')
      .where('id', '=', built.body.id)
      .executeTakeFirstOrThrow()
    expect(
      (stored.input as { replaceGameIds: string[] }).replaceGameIds
    ).includes(G1)
    await w.fx.f.h.db
      .updateTable('games')
      .set({ division_id: w.fx.f.divisionB })
      .where('id', '=', G1)
      .execute()
    const refused = await publish(built.body.id)
    expect(refused.status).equals(409)
    expect(
      (
        refused.body as unknown as {
          details: { stale: Array<{ gameKey: string; problem: string }> }
        }
      ).details.stale
    ).to.deep.include({
      gameKey: G1,
      problem:
        'A game this preview replaces was played, canceled or moved since it was built.'
    })
    const game = await w.fx.f.h.db
      .selectFrom('games')
      .select(['status', 'division_id'])
      .where('id', '=', G1)
      .executeTakeFirstOrThrow()
    expect(game).deep.equals({
      status: 'scheduled',
      division_id: w.fx.f.divisionB
    })
  })

  it('refuses an option whose games’ time has passed since the build', async () => {
    const built = await build({ mode: 'full', existing: 'workAround' })
    const [first] = built.body.options[0].games
    w.fx.f.advance(Date.parse(first.startAt) - Date.now() + 60 * 1000)
    const refused = await publish(built.body.id)
    expect(refused.status).equals(409)
    const stale = (
      refused.body as unknown as {
        details: { stale: Array<{ gameKey: string; problem: string }> }
      }
    ).details.stale
    expect(stale).to.deep.include({
      gameKey: first.key,
      problem: 'This game’s time has passed.'
    })
  })

  it('serializes two publishes of one preview', async () => {
    const built = await build({ mode: 'full', existing: 'workAround' })
    const [one, two] = await Promise.all([
      publish(built.body.id),
      publish(built.body.id, 0, 105)
    ])
    expect([one.status, two.status]).deep.equals([200, 200])
    expect(
      (
        await w.fx.f.h.db
          .selectFrom('games')
          .select('id')
          .where('schedule_preview_id', '=', built.body.id)
          .execute()
      ).length
    ).equals(16)
  })

  it('reads the flagged teams an older preview kept apart: a booking of theirs stops its publication, and a game may be added for them', async () => {
    const { db } = w.fx.f.h
    const built = await build({ mode: 'full', existing: 'workAround' })
    const { input } = await db
      .selectFrom('schedule_previews')
      .select('input')
      .where('id', '=', built.body.id)
      .executeTakeFirstOrThrow()
    const { engine } = input as Snapshot
    const [division] = engine.divisions
    const counted = engine.fixed.flatMap(game => [
      game.homeTeamId,
      game.awayTeamId
    ])
    // A team only the division's list names, stored as it once was.
    const flagged = division.participants.find(id => !counted.includes(id))!
    Object.assign(division, {
      participants: division.participants.filter(id => id !== flagged),
      exhibitionTeams: [flagged]
    })
    await db
      .updateTable('schedule_previews')
      .set({ input: JSON.stringify(input) })
      .where('id', '=', built.body.id)
      .execute()
    const game = built.body.options[0].games.find(each =>
      [each.homeTeamId, each.awayTeamId].includes(flagged)
    )!
    await db
      .insertInto('games')
      .values({
        id: 'gam_elsewhere',
        home_team_id: w.fx.f.teamB,
        away_team_id: flagged,
        start_at: new Date(game.startAt),
        end_at: new Date(game.endAt),
        status: 'scheduled'
      })
      .execute()
    const stale = await publish(built.body.id)
    expect(stale.status).equals(409)
    expect(
      (
        stale.body as unknown as {
          details: { stale: Array<{ gameKey: string; problem: string }> }
        }
      ).details.stale
    ).deep.include({
      gameKey: game.key,
      problem: 'A team already plays at this time.'
    })
    await db.deleteFrom('games').where('id', '=', 'gam_elsewhere').execute()
    const edited = await w.call(
      101,
      'PUT',
      `/schedule-previews/${built.body.id}`,
      { option: 0, rejectedGameKeys: [game.key], addedGames: [game] }
    )
    expect(edited.status, JSON.stringify(edited.body)).equals(200)
    expect((await publish(built.body.id)).status).equals(200)
  })

  it('answers 409 when a field booking, a new game or a merged team changed things since the build', async () => {
    const built = await build({ mode: 'full', existing: 'workAround' })
    const first = built.body.options[0].games[0]
    // Another league's game on the field, at the first game's time.
    await w.fx.f.h.db
      .insertInto('games')
      .values({
        id: 'gam_elsewhere',
        home_team_id: w.fx.f.teamB,
        away_team_id: w.fx.f.standaloneTeam,
        start_at: new Date(first.startAt),
        end_at: new Date(first.endAt),
        status: 'scheduled',
        field_id: w.fieldId,
        field_size: '50/70'
      })
      .execute()
    const stale = await publish(built.body.id)
    expect(stale.status).equals(409)
    expect(
      (
        stale.body as unknown as {
          details: { stale: Array<{ gameKey: string }> }
        }
      ).details.stale.map(item => item.gameKey)
    ).includes(first.key)
    await w.fx.f.h.db
      .deleteFrom('games')
      .where('id', '=', 'gam_elsewhere')
      .execute()
    // A new game in the division.
    await w.fx.f.h.db
      .insertInto('games')
      .values({
        id: 'gam_new',
        home_team_id: w.fx.teams.Foxes,
        away_team_id: w.fx.teams.Rockets,
        division_id: w.fx.f.divisionA,
        start_at: new Date('2027-07-30T12:00:00.000Z'),
        status: 'scheduled'
      })
      .execute()
    expect((await publish(built.body.id)).status).equals(409)
    await w.fx.f.h.db.deleteFrom('games').where('id', '=', 'gam_new').execute()
    // A merged team.
    await w.fx.f.h.db
      .updateTable('teams')
      .set({ merged_into: w.fx.teams.Hawks })
      .where('id', '=', w.fx.teams.Rockets)
      .execute()
    expect((await publish(built.body.id)).status).equals(409)
    await w.fx.f.h.db
      .updateTable('teams')
      .set({ merged_into: null })
      .where('id', '=', w.fx.teams.Rockets)
      .execute()
    expect((await publish(built.body.id)).status).equals(200)
  })

  for (const edit of [true, false]) {
    it(`accepts a game while its preview waits for the graph lock (edit=${edit})`, async () => {
      const { f, teams } = w.fx
      const preview = (await build({ mode: 'full', existing: 'workAround' }))
        .body
      await f.h.db
        .updateTable('division_teams')
        .set({ active: false })
        .where('division_id', '=', f.divisionA)
        .where('team_id', '=', teams.Visitors)
        .execute()
      expect((await publish(preview.id)).status).equals(200)
      await sendWaiting()
      const waiting = await f.h.db
        .selectFrom('schedule_preview_games')
        .select('request_id')
        .where('preview_id', '=', preview.id)
        .where('game_id', 'is', null)
        .executeTakeFirstOrThrow()
      let writer: Promise<{ status: number }> | undefined
      await atomic(f.h.db, async trx => {
        await lockKeys(trx, ['creation:parent-graph'])
        writer = edit
          ? w.call(101, 'PUT', `/schedule-previews/${preview.id}`, {
              option: 0,
              rejectedGameKeys: [],
              addedGames: []
            })
          : publish(preview.id)
        const deadline = Date.now() + 5000
        while (true) {
          const result = await sql<{
            waiting: boolean
          }>`select exists(select 1 from pg_stat_activity where datname=current_database() and wait_event='advisory') as waiting`.execute(
            trx
          )
          if (result.rows[0].waiting) break
          if (Date.now() >= deadline)
            throw new Error('Preview writer did not reach the graph lock')
          await new Promise(resolve => setTimeout(resolve, 10))
        }
        const accepted = await decideGameRequest(
          trx,
          { userId: userIdOfGumbo(103), isAdmin: false, scopes: [] },
          waiting.request_id!,
          'accept',
          f.clock
        )
        expect(accepted.game_id).not.equals(null)
      })
      expect((await writer)?.status).equals(200)
    })
  }

  it('leaves a game waiting when the approval rules say so, and its acceptance links it to the preview', async () => {
    const built = await build({ mode: 'full', existing: 'workAround' })
    // The Visitors stop competing after the build, so their games need
    // their admin's approval.
    await w.fx.f.h.db
      .updateTable('division_teams')
      .set({ active: false })
      .where('division_id', '=', w.fx.f.divisionA)
      .where('team_id', '=', w.fx.teams.Visitors)
      .execute()
    const published = await publish(built.body.id)
    expect(published.status).equals(200)
    expect(published.body.awaiting).equals(4)
    expect(published.body.scheduled).equals(12)
    const waiting = await w.fx.f.h.db
      .selectFrom('schedule_preview_games')
      .select(['request_id', 'game_id', 'game_key'])
      .where('preview_id', '=', built.body.id)
      .where('game_id', 'is', null)
      .execute()
    expect(waiting.length).equals(4)
    const request = await w.fx.f.h.db
      .selectFrom('group_requests')
      .select(['terms', 'status'])
      .where('id', '=', waiting[0].request_id!)
      .executeTakeFirstOrThrow()
    expect(request.status).equals('pending')
    expect(
      (request.terms as { schedulePreviewId?: string }).schedulePreviewId
    ).equals(built.body.id)
    const db = w.fx.f.h.db
    const id = waiting[0].request_id!
    const sideApprovals = db
      .selectFrom('group_request_sides')
      .select(['scope_id', 'approved_by', 'approved_at'])
      .where('request_id', '=', id)
      .orderBy('scope_id')
    const originalApprovals = await sideApprovals.execute()
    const refused = async (
      collection: string,
      requestId: string
    ): Promise<void> => {
      for (const action of ['accept', 'decline', 'withdraw', 'resend']) {
        const sender = action === 'withdraw' || action === 'resend'
        const response = await w.call(
          sender ? 101 : 103,
          'POST',
          `/${collection}/${requestId}/${action}`,
          { idempotencyKey: 'held-game-retry' }
        )
        expect(response.status, `${collection}/${action}`).equals(404)
      }
    }
    await refused('relationship-requests', id)
    await refused('game-requests', id)
    expect(
      await db
        .selectFrom('group_requests')
        .select(['status', 'held'])
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
    ).deep.equals({
      status: 'pending',
      held: true
    })
    expect(await sideApprovals.execute()).deep.equals(originalApprovals)
    await sendWaiting()
    expect(
      await db
        .selectFrom('group_requests')
        .select(['status', 'held'])
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
    ).deep.equals({
      status: 'pending',
      held: false
    })
    await refused('relationship-requests', id)
    // Older game-change records also belong outside the relationship workflow.
    const legacyId = waiting[1].request_id!
    await db
      .updateTable('group_requests')
      .set({ kind: 'gameChange' })
      .where('id', '=', legacyId)
      .execute()
    await refused('relationship-requests', legacyId)
    expect(await sideApprovals.execute()).deep.equals(originalApprovals)
    const accepted = await w.call<{ gameId: string }>(
      103,
      'POST',
      `/game-requests/${id}/accept`
    )
    expect(accepted.status).equals(200)
    const game = await w.fx.f.h.db
      .selectFrom('games')
      .select('schedule_preview_id')
      .where('id', '=', accepted.body.gameId)
      .executeTakeFirstOrThrow()
    expect(game.schedule_preview_id).equals(built.body.id)
    const row = await w.fx.f.h.db
      .selectFrom('schedule_preview_games')
      .select('game_id')
      .where('preview_id', '=', built.body.id)
      .where('game_key', '=', waiting[0].game_key)
      .executeTakeFirstOrThrow()
    expect(row.game_id).equals(accepted.body.gameId)
  })

  it('publishes a build that counted a waiting proposal accepted since', async () => {
    const first = await build({ mode: 'full', existing: 'workAround' })
    await w.fx.f.h.db
      .updateTable('division_teams')
      .set({ active: false })
      .where('division_id', '=', w.fx.f.divisionA)
      .where('team_id', '=', w.fx.teams.Visitors)
      .execute()
    expect((await publish(first.body.id)).body.awaiting).equals(4)
    await sendWaiting()
    // The next build holds the waiting games' places and counts them.
    const next = await build({ mode: 'full', existing: 'workAround' })
    expect(next.status).equals(201)
    const waiting = await w.fx.f.h.db
      .selectFrom('schedule_preview_games')
      .select('request_id')
      .where('preview_id', '=', first.body.id)
      .where('game_id', 'is', null)
      .executeTakeFirstOrThrow()
    expect(
      (await w.call(103, 'POST', `/game-requests/${waiting.request_id}/accept`))
        .status
    ).equals(200)
    // Its game is the one the build counted, not a new one.
    const published = await publish(next.body.id)
    expect(published.status).equals(200)
  })

  it('recalculates a Replace build without placing the replaced games again', async () => {
    const built = await build({ mode: 'full', existing: 'replace' })
    const option = built.body.options[0]
    expect(option.games.length).equals(18)
    const rejected = option.games[0]
    await w.call(101, 'PUT', `/schedule-previews/${built.body.id}`, {
      option: 0,
      rejectedGameKeys: [rejected.key]
    })
    const again = await build({
      mode: 'partial',
      fromPreviewId: built.body.id,
      option: 0
    })
    expect(again.status).equals(201)
    const next = again.body.options[0]
    expect(next.games.length).equals(option.games.length)
    expect(next.games.some(game => game.key.startsWith('replaced:'))).equals(
      false
    )
    for (const id of participants()) {
      const row = next.fairness.find(item => item.teamId === id)!
      expect(row.regularGames, id).equals(4)
    }
    const published = await publish(again.body.id)
    expect(published.body).include({ scheduled: 18, removed: 2 })
  })
})

/**
 * The most queries a publication of the packed league may run, however many
 * of its games it publishes: headroom over the 201 the 338 games run, 212
 * with umpire assignments to recheck (1,236 when each game reread them). They
 * are read and written a statement for many games, so the count follows the
 * league's teams, divisions and fields, not its games. Before, it ran 62,885,
 * as every game's notice and every team's summary read every scheduling
 * candidate's roles again for each group; with each person's roles read once
 * 18,902; and with its teams, divisions and fields read once, 11,880, about 35
 * for each game proposed one at a time.
 */
const PACKED_PUBLISH_QUERIES = 250
/** What the same publication ran before it proposed its games together. */
const PACKED_PUBLISH_QUERIES_ONE_BY_ONE = 11_880
/**
 * The most further queries each further game may cost: none, so a
 * publication of twice the games runs about the same statements.
 */
const PACKED_PUBLISH_QUERIES_PER_GAME = 0.05
/**
 * How long the publication may take: 38 s at first, 1.6 s one game at a
 * time, and about 0.25 s together on a development machine, with room for
 * one running the other integration suites beside it.
 */
const PACKED_PUBLISH_MS = 3_000

describe('packed league publish', function () {
  this.timeout(300000)
  const stamp = `${process.pid}_${Date.now()}`
  const names = {
    whole: `teamstation_packed_publish_${stamp}`,
    half: `teamstation_packed_publish_half_${stamp}`,
    wholeUmpires: `teamstation_packed_publish_umpires_${stamp}`,
    halfUmpires: `teamstation_packed_publish_umpires_half_${stamp}`
  }
  let admin: Pool | undefined
  const dbs: Partial<Record<keyof typeof names, Kysely<Database>>> = {}
  let counting = false
  let queries = 0
  const counted = (name: string): Kysely<Database> =>
    new Kysely<Database>({
      dialect: new PostgresDialect({ pool: makePool(testDatabaseUrlOf(name)) }),
      log: () => {
        if (counting) queries++
      }
    })
  const clock = { now: () => new Date('2026-11-16T08:00:00Z') }
  let actor: { userId: string; isAdmin: boolean; scopes: [] }
  let previewId: string
  let result: ReturnType<typeof engineResult>
  // The league built once, then copied before its preview is completed, so
  // both publications start from the same rows.
  before(async function () {
    admin = new Pool({ connectionString: testDatabaseUrl })
    await createMigratedDatabase(admin, names.whole, migrations)
    const seed = counted(names.whole)
    try {
      for (const [key, value] of Object.entries(NODE_SETTINGS))
        await seed
          .insertInto('system_settings')
          .values({ key, value: value as never })
          .onConflict(oc =>
            oc.column('key').doUpdateSet({ value: value as never })
          )
          .execute()
      const m = await runPackedLeague({
        db: seed,
        mailbox: 'testmailbox@example.test',
        nonce: makeNonce()
      })
      actor = { userId: m.accounts.admin.userId, isAdmin: false, scopes: [] }
      const prepared = await preparePreview(
        seed,
        actor,
        m.ids.league,
        { mode: 'full' },
        clock
      )
      previewId = prepared.id
      result = engineResult(await buildSchedule({ input: prepared.input }))
    } finally {
      await seed.destroy()
    }
    for (const copy of [names.half, names.wholeUmpires])
      await admin.query(`create database "${copy}" template "${names.whole}"`)
    const umpired = counted(names.wholeUmpires)
    try {
      umpires = await seedUmpires(umpired)
    } finally {
      await umpired.destroy()
    }
    await admin.query(
      `create database "${names.halfUmpires}" template "${names.wholeUmpires}"`
    )
    for (const key of Object.keys(names) as Array<keyof typeof names>)
      dbs[key] = counted(names[key])
  })

  /**
   * Two umpires assigned to a game outside the league at the first built
   * game's time: one plays for its home team, so publishing it takes that
   * assignment away, and one plays for nobody, so hers stays.
   */
  const seedUmpires = async (
    db: Kysely<Database>
  ): Promise<{ game: string; playing: string; free: string }> => {
    const first = result.options[0].games[0]
    const team = async (name: string): Promise<string> =>
      (
        await createTeam(
          db,
          { name: `Demo Umpire ${name} ${stamp}`, externalIds: [] },
          { userId: actor.userId, isAdmin: false }
        )
      ).id
    const game = makeId('game')
    await db
      .insertInto('games')
      .values({
        id: game,
        home_team_id: await team('Home'),
        away_team_id: await team('Away'),
        division_id: null,
        start_at: new Date(first.startAt),
        end_at: new Date(first.endAt),
        timezone: 'UTC',
        venue: 'Demo Umpire Park',
        status: 'scheduled'
      })
      .execute()
    const umpire = async (name: string): Promise<string> =>
      await insertUser(db, {
        display_name: `Demo Umpire ${name}`,
        first_name: 'Demo',
        last_name: `Umpire ${name}`
      })
    const playing = await umpire('Playing')
    const free = await umpire('Free')
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: playing,
        team_id: first.homeTeamId,
        role: 'member',
        is_player: true,
        jersey: null,
        joined_at: new Date(),
        granted_by_link_id: null
      })
      .execute()
    for (const [slot, user] of [
      ['plate:1', playing],
      ['base:1', free]
    ] as const)
      await db
        .insertInto('umpire_assignments')
        .values({
          game_id: game,
          slot,
          user_id: user,
          assigned_by: actor.userId,
          credit_team_id: null
        })
        .execute()
    return { game, playing, free }
  }
  let umpires: { game: string; playing: string; free: string }
  after(async function () {
    for (const db of Object.values(dbs)) await db.destroy()
    if (admin != null) {
      for (const name of Object.values(names))
        await dropScratchDatabase(admin, name)
      await admin.end()
    }
  })

  /** Publishes the first `count` of the built games, and what it took. */
  const publishing = async (
    db: Kysely<Database>,
    count: number
  ): Promise<{ queries: number; ms: number }> => {
    const games = result.options[0].games.slice(0, count)
    await completePreview(
      db,
      actor,
      previewId,
      { ...result, options: [{ ...result.options[0], games }] },
      clock
    )
    queries = 0
    counting = true
    const started = performance.now()
    const published = await publishPreview(db, actor, previewId, 0, clock)
    const ms = Math.round(performance.now() - started)
    counting = false
    const assigned = await db
      .selectFrom('umpire_assignments')
      .select('game_id')
      .limit(1)
      .executeTakeFirst()
    console.log(
      `    packed league publish: ${published.scheduled + published.awaiting} games (${published.scheduled} scheduled, ${published.awaiting} awaiting) in ${ms} ms, ${queries} queries${assigned == null ? '' : ', with umpire assignments'}`
    )
    expect(published.scheduled).equals(count)
    expect(published.awaiting).equals(0)
    return { queries, ms }
  }

  it('publishes 338 games, and half of them, in the same bounded number of queries, within seconds', async function () {
    expect(result.options[0].games).lengthOf(338)
    const whole = await publishing(dbs.whole!, 338)
    const half = await publishing(dbs.half!, 169)
    const slope = (whole.queries - half.queries) / (338 - 169)
    console.log(
      `    packed league publish: ${slope.toFixed(3)} further queries for each further game`
    )
    for (const each of [whole, half]) {
      expect(each.queries).below(PACKED_PUBLISH_QUERIES)
      expect(each.ms).below(PACKED_PUBLISH_MS)
    }
    expect(whole.queries).below(PACKED_PUBLISH_QUERIES_ONE_BY_ONE / 40)
    expect(Math.abs(slope)).below(PACKED_PUBLISH_QUERIES_PER_GAME)
  })

  it('publishes them in the same bounded number of queries with umpire assignments, taking away the one a published game overlaps', async function () {
    const whole = await publishing(dbs.wholeUmpires!, 338)
    const half = await publishing(dbs.halfUmpires!, 169)
    const slope = (whole.queries - half.queries) / (338 - 169)
    console.log(
      `    packed league publish: ${slope.toFixed(3)} further queries for each further game, with umpire assignments`
    )
    for (const each of [whole, half]) {
      expect(each.queries).below(PACKED_PUBLISH_QUERIES)
      expect(each.ms).below(PACKED_PUBLISH_MS)
    }
    expect(Math.abs(slope)).below(PACKED_PUBLISH_QUERIES_PER_GAME)
    for (const db of [dbs.wholeUmpires!, dbs.halfUmpires!])
      expect(
        (
          await db
            .selectFrom('umpire_assignments')
            .select('user_id')
            .where('game_id', '=', umpires.game)
            .execute()
        ).map(row => row.user_id)
      ).deep.equals([umpires.free])
  })
})

describe('publishing a run of several leagues', function () {
  this.timeout(300000)
  const stamp = `${process.pid}_${Date.now()}`
  let admin: Pool
  const made: string[] = []
  const open: Array<Kysely<Database>> = []
  before(() => {
    admin = new Pool({ connectionString: testDatabaseUrl })
  })
  afterEach(async () => {
    mock.restoreAll()
    for (const db of open.splice(0)) await db.destroy()
  })
  after(async () => {
    for (const name of made) await dropScratchDatabase(admin, name)
    await admin.end()
  })
  /** A run's world in a database of its own, its preview completed. */
  const world = async (
    label: string,
    options: Parameters<typeof leagueRunWorld>[2]
  ): Promise<LeagueRunWorld & { db: Kysely<Database>; name: string }> => {
    const name = `teamstation_publish_run_${label}_${stamp}`
    made.push(name)
    const w = await leagueRunWorld(admin, name, options)
    const db = openRun(name)
    open.push(db)
    await completePreview(db, w.actor, w.previewId, w.result, w.clock)
    return { ...w, db, name }
  }
  const publishedGames = async (
    db: Kysely<Database>,
    previewId: string
  ): Promise<
    Array<{
      division_id: string | null
      cross_division_id: string | null
      counts_in_both: boolean
      exhibition: boolean
      home_team_id: string
      away_team_id: string
    }>
  > =>
    await db
      .selectFrom('games')
      .select([
        'division_id',
        'cross_division_id',
        'counts_in_both',
        'exhibition',
        'home_team_id',
        'away_team_id'
      ])
      .where('schedule_preview_id', '=', previewId)
      .execute()

  it('files each league’s games in its divisions, and a crossover in its home team’s with its away team’s beside it', async () => {
    for (const { countInBoth, exhibition } of [
      { countInBoth: true, exhibition: false },
      { countInBoth: false, exhibition: true }
    ]) {
      const w = await world(countInBoth ? 'both' : 'one', {
        leagues: ['Westside', 'Eastside'],
        countInBoth,
        exhibition
      })
      const { ids, db } = w
      const locks = mock.method(advisoryLocks, 'lockKeys')
      const published = await publishPreview(
        db,
        w.actor,
        w.previewId,
        0,
        w.clock
      )
      // Every league's calendar is locked at once, in one call.
      expect(
        locks.mock.calls
          .map(call => call.arguments[1])
          .filter(keys => keys.some(key => key.startsWith('schedule-league:')))
      ).deep.equals([
        [
          'creation:parent-graph',
          `schedule-league:${ids.westsideLeague}`,
          `schedule-league:${ids.eastsideLeague}`
        ]
      ])
      locks.mock.restore()
      const games = await publishedGames(db, w.previewId)
      // An administrator of both leagues asks nobody's approval.
      expect(published).includes({ scheduled: games.length, awaiting: 0 })
      const divisionOf = new Map(
        (
          await db
            .selectFrom('division_teams')
            .innerJoin(
              'divisions',
              'divisions.id',
              'division_teams.division_id'
            )
            .select(['division_teams.team_id', 'divisions.id'])
            .where('divisions.season_id', 'in', [
              ids.westsideCurrentSeason,
              ids.eastsideCurrentSeason
            ])
            .execute()
        ).map(row => [row.team_id, row.id])
      )
      const crossovers = games.filter(
        game => divisionOf.get(game.away_team_id) !== game.division_id
      )
      expect(crossovers).length(10)
      for (const game of games) {
        const cross = crossovers.includes(game)
        expect(game.division_id).equals(divisionOf.get(game.home_team_id))
        expect(game).includes({
          cross_division_id: cross
            ? (divisionOf.get(game.away_team_id) ?? '')
            : null,
          counts_in_both: cross && countInBoth,
          exhibition: cross && exhibition
        })
      }
      expect([
        ...new Set(crossovers.map(game => game.division_id))
      ]).to.have.members([ids.westsideCurrentMajors, ids.eastsideCurrentMajors])
    }
  })

  it('refuses a person who no longer administers one of its leagues, and publishes nothing', async () => {
    const w = await world('admin', { leagues: ['Westside', 'Eastside'] })
    await w.db
      .deleteFrom('scope_roles')
      .where('scope_id', '=', w.ids.eastsideLeague)
      .execute()
    const refused = await publishPreview(
      w.db,
      w.actor,
      w.previewId,
      0,
      w.clock
    ).catch((error: unknown) => error)
    expect(refused).includes({
      status: 403,
      message: 'Only an administrator of Eastside a1b2c3d4 can schedule it'
    })
    expect(await publishedGames(w.db, w.previewId)).deep.equals([])
  })

  it('refuses a crossover over its away team’s own division’s weekly maximum', async () => {
    const w = await world('weekly', { leagues: ['Westside', 'Eastside'] })
    const { ids, db } = w
    await db
      .updateTable('division_schedule_settings')
      .set({ max_games_on_weekend: 0 })
      .where('division_id', '=', ids.eastsideCurrentMajors)
      .execute()
    const refused = (await publishPreview(
      db,
      w.actor,
      w.previewId,
      0,
      w.clock
    ).catch((error: unknown) => error)) as {
      status: number
      details: { stale: Array<{ gameKey: string; problem: string }> }
    }
    expect(refused.status).equals(409)
    const problems = new Map(
      JSON.parse(JSON.stringify(refused.details)).stale.map(
        (each: { gameKey: string; problem: string }) => [
          each.gameKey,
          each.problem
        ]
      )
    )
    const { options } = await db
      .selectFrom('schedule_previews')
      .select('options')
      .where('id', '=', w.previewId)
      .executeTakeFirstOrThrow()
    const built = (options as typeof w.result.options)[0].games
    const atWestside = built.filter(
      game =>
        game.divisionId === ids.westsideCurrentMajors && game.groupId != null
    )
    expect(atWestside.length).greaterThan(0)
    for (const game of atWestside)
      expect(problems.get(game.key)).equals(
        'A team has reached its division’s maximum of 0 games on weekend in this week.'
      )
    // Westside's own games are within Westside's maximum.
    for (const game of built)
      if (game.divisionId === ids.westsideCurrentMajors && game.groupId == null)
        expect(problems.has(game.key)).equals(false)
    expect(await publishedGames(db, w.previewId)).deep.equals([])
  })

  it('refuses a crossover on a day its away team’s own division has since closed or left out of its dates', async () => {
    const w = await world('closed', { leagues: ['Westside', 'Eastside'] })
    const { ids, db } = w
    const { options } = await db
      .selectFrom('schedule_previews')
      .select('options')
      .where('id', '=', w.previewId)
      .executeTakeFirstOrThrow()
    const crossover = (options as typeof w.result.options)[0].games.find(
      game =>
        game.divisionId === ids.westsideCurrentMajors && game.groupId != null
    )!
    const day = gameCalendarDay(crossover.startAt, 'America/Los_Angeles')
    const { name } = await db
      .selectFrom('divisions')
      .select('name')
      .where('id', '=', ids.eastsideCurrentMajors)
      .executeTakeFirstOrThrow()
    const was = await db
      .selectFrom('division_schedule_settings')
      .select([
        sql<string>`starts_on::text`.as('starts_on'),
        sql<string>`ends_on::text`.as('ends_on')
      ])
      .where('division_id', '=', ids.eastsideCurrentMajors)
      .executeTakeFirstOrThrow()
    const dayAfter = addDays(day, 1)
    const hours = [{ weekday: weekdayOf(day), start: '08:00', end: '18:00' }]
    const apart = [
      { from: was.starts_on, until: addDays(day, -1), hours },
      { from: dayAfter, until: was.ends_on, hours }
    ].filter(({ from, until }) => from <= until)
    for (const changed of [
      { blackouts: [day] },
      { starts_on: dayAfter, blackouts: [] },
      // Between two of its date windows, and with every window removed.
      { windows: JSON.stringify(apart) },
      { windows: '[]' }
    ]) {
      await db
        .updateTable('division_schedule_settings')
        .set({ ...was, ...changed })
        .where('division_id', '=', ids.eastsideCurrentMajors)
        .execute()
      const refused = (await publishPreview(
        db,
        w.actor,
        w.previewId,
        0,
        w.clock
      ).catch((error: unknown) => error)) as {
        status: number
        details: { stale: Array<{ gameKey: string; problem: string }> }
      }
      expect(refused.status).equals(409)
      expect(
        refused.details.stale.find(each => each.gameKey === crossover.key)
          ?.problem
      ).equals(`${name}, the visiting team’s division, is closed on this date.`)
    }
    expect(await publishedGames(db, w.previewId)).deep.equals([])
  })

  it('takes another league’s games at that league’s own times on a field they share', async () => {
    const saturdays = (start: string, end: string): string =>
      JSON.stringify([
        { from: '2027-03-01', hours: [{ weekday: 6, start, end }] }
      ])
    const w = await world('shared', {
      leagues: ['Westside', 'Eastside'],
      arrange: async (db, ids) => {
        const field = ids.westsideField2
        // Westside's mornings and Eastside's afternoons on Westside's field.
        await db
          .updateTable('league_field_windows')
          .set({ windows: saturdays('09:00', '13:00') })
          .where('league_id', '=', ids.westsideLeague)
          .where('field_id', '=', field)
          .execute()
        await db
          .insertInto('league_field_windows')
          .values({
            league_id: ids.eastsideLeague,
            field_id: field,
            windows: saturdays('13:00', '17:00'),
            blackouts: []
          })
          .execute()
        await db
          .updateTable('division_schedule_settings')
          .set({ field_ids: [field] })
          .where('division_id', 'in', [
            ids.westsideCurrentMinors,
            ids.eastsideCurrentMinors
          ])
          .execute()
        await db
          .updateTable('league_schedule_setups')
          .set({ field_ids: [ids.eastsideField1, ids.eastsideField2, field] })
          .where('league_id', '=', ids.eastsideLeague)
          .execute()
      }
    })
    const { ids, db } = w
    await publishPreview(db, w.actor, w.previewId, 0, w.clock)
    const shared = await db
      .selectFrom('games')
      .select(['division_id', 'start_at'])
      .where('schedule_preview_id', '=', w.previewId)
      .where('field_id', '=', ids.westsideField2)
      .execute()
    const hours = (division: string): number[] =>
      shared
        .filter(game => game.division_id === division)
        .map(game =>
          Number(
            new Intl.DateTimeFormat('en-US', {
              timeZone: 'America/Los_Angeles',
              hour: 'numeric',
              hourCycle: 'h23'
            }).format(game.start_at ?? new Date(0))
          )
        )
    const eastside = hours(ids.eastsideCurrentMinors)
    expect(eastside).length(12)
    expect(Math.min(...eastside)).least(13)
    const westside = [
      ...hours(ids.westsideCurrentMajors),
      ...hours(ids.westsideCurrentMinors)
    ]
    expect(westside.length).least(12)
    expect(Math.max(...westside)).below(13)
  })

  type League = 'westside' | 'eastside' | 'northside'
  type World = Awaited<ReturnType<typeof world>>
  /** These leagues' run, their Majors in one group unless `grouped` is off. */
  const runOf = (
    ids: Record<string, string>,
    leagues: League[],
    grouped = true,
    interleagueGames: number | number[] = 2
  ): PreviewRun => ({
    leagues: leagues.map(league => ({
      leagueId: ids[`${league}League`],
      seasonId: ids[`${league}CurrentSeason`],
      divisionIds: [
        ids[`${league}CurrentMajors`],
        ids[`${league}CurrentMinors`]
      ]
    })),
    groups: grouped
      ? [
          {
            id: 'grp_majors',
            name: 'Majors',
            tint: TEAM_TINTS[0],
            divisionIds: leagues.map(league => ids[`${league}CurrentMajors`]),
            interleagueGames: Object.fromEntries(
              leagues.map((league, index) => [
                ids[`${league}CurrentMajors`],
                typeof interleagueGames === 'number'
                  ? interleagueGames
                  : interleagueGames[index]
              ])
            ),
            exhibition: false
          }
        ]
      : [],
    countInBoth: true
  })
  /** Builds from one league's Auto-Scheduler, and leaves it to publish. */
  const buildPreview = async (
    { db, actor, clock, ids }: World,
    league: League,
    body: Partial<Parameters<typeof preparePreview>[3]>
  ): Promise<SchedulePreview> => {
    const prepared = await preparePreview(
      db,
      actor,
      ids[`${league}League`],
      { mode: 'full', ...body },
      clock
    )
    const result = engineResult(await buildSchedule({ input: prepared.input }))
    return await completePreview(db, actor, prepared.id, result, clock)
  }
  const build = async (
    ...args: Parameters<typeof buildPreview>
  ): Promise<string> => (await buildPreview(...args)).id
  const crossoversOf = async (db: Kysely<Database>): Promise<string[]> =>
    (
      await db
        .selectFrom('games')
        .select('id')
        .where('cross_division_id', 'is not', null)
        .where('status', '=', 'scheduled')
        .orderBy('id')
        .execute()
    ).map(game => game.id)
  /** Fails unless every team of these leagues plays its `# Games` of 4. */
  const allPlayFour = async (
    { db, ids }: World,
    leagues: League[]
  ): Promise<void> => {
    const teams = await db
      .selectFrom('division_teams')
      .select('team_id')
      .where(
        'division_id',
        'in',
        leagues.flatMap(league => [
          ids[`${league}CurrentMajors`],
          ids[`${league}CurrentMinors`]
        ])
      )
      .execute()
    const games = await db
      .selectFrom('games')
      .select(['home_team_id', 'away_team_id'])
      .where('status', '!=', 'cancelled')
      .execute()
    const playing = games.flatMap(game => [
      game.home_team_id,
      game.away_team_id
    ])
    expect(
      teams.map(({ team_id: id }) => playing.filter(team => team === id).length)
    ).deep.equals(teams.map(() => 4))
  }
  /** Rains out one published game of a division, and answers its teams. */
  const rainOut = async (
    db: Kysely<Database>,
    divisionId: string,
    besides: string[] = []
  ): Promise<{ id: string; teams: string[] }> => {
    const games = await db
      .selectFrom('games')
      .select(['id', 'home_team_id', 'away_team_id'])
      .where('division_id', '=', divisionId)
      .where('cross_division_id', 'is', null)
      .where('schedule_preview_id', 'is not', null)
      .where('status', '=', 'scheduled')
      .orderBy('id')
      .execute()
    const game = games.find(
      ({ home_team_id: home, away_team_id: away }) =>
        !besides.includes(home) && !besides.includes(away)
    )!
    await db
      .updateTable('games')
      .set({ status: 'cancelled', cancellation_reason: 'rainout' })
      .where('id', '=', game.id)
      .execute()
    return { id: game.id, teams: [game.home_team_id, game.away_team_id] }
  }
  const listed = async (
    { db, ids, clock }: World,
    league: League
  ): Promise<string[]> =>
    (await gamesToReschedule(db, [ids[`${league}League`]], clock)).map(
      game => game.divisionId
    )

  it('offers a run’s preview to an administrator of every league in it, and to one of its first league alone the newest of that league’s own', async () => {
    const w = await world('latest', { leagues: ['Westside', 'Eastside'] })
    const { ids, db } = w
    const alone = await build(w, 'westside', { existing: 'workAround' })
    await db
      .updateTable('schedule_previews')
      .set({ created_at: new Date('2027-02-01T08:00:00Z') })
      .where('id', '=', alone)
      .execute()
    expect(
      (
        await db
          .selectFrom('schedule_previews')
          .select(['id', 'run_league_ids'])
          .orderBy('created_at')
          .execute()
      ).map(row => [row.id, row.run_league_ids])
    ).deep.equals([
      [alone, null],
      [w.previewId, [ids.westsideLeague, ids.eastsideLeague]]
    ])
    const latest = async (): Promise<string | undefined> =>
      (await latestPreview(db, w.actor, ids.westsideLeague))?.id
    expect(await latest()).equals(w.previewId)
    await db
      .deleteFrom('scope_roles')
      .where('scope_id', '=', ids.eastsideLeague)
      .execute()
    expect(await latest()).equals(alone)
  })

  it('counts the games between two leagues for both when one of them builds alone, whichever it keeps or replaces', async () => {
    const w = await world('alone', { leagues: ['Westside', 'Eastside'] })
    const { ids, db } = w
    await publishPreview(db, w.actor, w.previewId, 0, w.clock)
    const crossovers = await crossoversOf(db)
    expect(crossovers).length(10)
    await allPlayFour(w, ['westside', 'eastside'])
    for (const league of ['eastside', 'westside'] as const)
      for (const existing of ['workAround', 'replace'] as const) {
        // One of its own games to place again; the others count.
        await rainOut(db, ids[`${league}CurrentMajors`])
        const previewId = await build(w, league, { existing })
        const { input } = await db
          .selectFrom('schedule_previews')
          .select('input')
          .where('id', '=', previewId)
          .executeTakeFirstOrThrow()
        // Each is its own division's for the day and week limits.
        const { holdings } = await currentHoldings(
          db,
          ids[`${league}League`],
          input as Snapshot,
          w.clock,
          []
        )
        expect(
          holdings
            .filter(({ key }) => crossovers.includes(key))
            .map(({ divisionId }) => divisionId)
        ).deep.equals(crossovers.map(() => ids[`${league}CurrentMajors`]))
        await publishPreview(db, w.actor, previewId, 0, w.clock)
        // The other league's games are never canceled by this one alone.
        expect(await crossoversOf(db)).deep.equals(crossovers)
        await allPlayFour(w, ['westside', 'eastside'])
      }
  })

  it('replaces or works around the games between two leagues in a run with both, grouped or not', async () => {
    const w = await world('again', { leagues: ['Westside', 'Eastside'] })
    const { ids, db } = w
    await publishPreview(db, w.actor, w.previewId, 0, w.clock)
    const first = await crossoversOf(db)
    for (const run of [
      runOf(ids, ['westside', 'eastside']),
      runOf(ids, ['westside', 'eastside'], false)
    ]) {
      await rainOut(db, ids.eastsideCurrentMajors)
      const around = await build(w, 'westside', { existing: 'workAround', run })
      await publishPreview(db, w.actor, around, 0, w.clock)
      expect(await crossoversOf(db)).deep.equals(first)
      await allPlayFour(w, ['westside', 'eastside'])
    }
    const replacing = await build(w, 'eastside', {
      existing: 'replace',
      run: runOf(ids, ['eastside', 'westside'])
    })
    await publishPreview(db, w.actor, replacing, 0, w.clock)
    const second = await crossoversOf(db)
    expect(second).length(10)
    expect(second.filter(id => first.includes(id))).deep.equals([])
    await allPlayFour(w, ['westside', 'eastside'])
  })

  it('works around published games at another # Interleague with no team over its # Games', async () => {
    const w = await world('interleague', { leagues: ['Westside', 'Eastside'] })
    const { ids, db } = w
    await publishPreview(db, w.actor, w.previewId, 0, w.clock)
    const first = await crossoversOf(db)
    expect(first).length(10)
    const around = async (interleague: number): Promise<SchedulePreview> =>
      await buildPreview(w, 'westside', {
        existing: 'workAround',
        run: runOf(ids, ['westside', 'eastside'], true, interleague)
      })
    // Fewer: the two crossovers a team has leave room for two of its own.
    const full = await around(1)
    expect(full.options[0]).deep.include({ games: [], unmet: [] })
    // A rained out game's teams get one again, and no other team does.
    await rainOut(db, ids.westsideCurrentMajors)
    const again = await around(1)
    expect(again.options[0].games).length(1)
    await publishPreview(db, w.actor, again.id, 0, w.clock)
    await allPlayFour(w, ['westside', 'eastside'])
    // More: no total has room for a third.
    const [more] = (await around(3)).options
    expect(more.games).deep.equals([])
    expect(more.unmet.map(({ cause }) => cause)).deep.equals(
      Array.from(
        { length: 10 },
        () => 'the games already scheduled leave no room for more in its total'
      )
    )
    expect(await crossoversOf(db)).deep.equals(first)
  })

  it('publishes a run whose divisions play different numbers of interleague games, each team its own', async () => {
    // Northside's 5 × 4 is just what the others' 5 × 2 and 5 × 2 come to. It is
    // the one whose Majors have played none of their four games.
    const w = await world('unequal', {
      leagues: ['Westside', 'Eastside', 'Northside'],
      interleague: [2, 2, 4]
    })
    const { ids, db } = w
    await publishPreview(db, w.actor, w.previewId, 0, w.clock)
    expect(await crossoversOf(db)).length(20)
    const played = new Map<string, number>()
    for (const row of await db
      .selectFrom('games')
      .select(['home_team_id', 'away_team_id'])
      .where('cross_division_id', 'is not', null)
      .execute())
      for (const team of [row.home_team_id, row.away_team_id])
        played.set(team, (played.get(team) ?? 0) + 1)
    const numbers = { westside: 2, eastside: 2, northside: 4 }
    for (const [league, games] of Object.entries(numbers)) {
      const teams = await db
        .selectFrom('division_teams')
        .select('team_id')
        .where('division_id', '=', ids[`${league}CurrentMajors`])
        .execute()
      expect(teams).length(5)
      for (const { team_id: id } of teams)
        expect(played.get(id), league).equals(games)
    }
    await allPlayFour(w, ['westside', 'eastside', 'northside'])
  })

  for (const side of ['home', 'away'] as const)
    it(`gives no team more than its # Games once the ${side} team of a published crossover has left its division`, async () => {
      const w = await world(`left_${side}`, {
        leagues: ['Westside', 'Eastside']
      })
      const { ids, db } = w
      await publishPreview(db, w.actor, w.previewId, 0, w.clock)
      const majors = ids.eastsideCurrentMajors
      const game = await db
        .selectFrom('games')
        .select(['home_team_id', 'away_team_id'])
        .where(
          side === 'home' ? 'division_id' : 'cross_division_id',
          '=',
          majors
        )
        .where('cross_division_id', 'is not', null)
        .orderBy('id')
        .executeTakeFirstOrThrow()
      const gone = side === 'home' ? game.home_team_id : game.away_team_id
      const { id: _id, ...team } = await db
        .selectFrom('teams')
        .selectAll()
        .where('id', '=', gone)
        .executeTakeFirstOrThrow()
      const newcomer = makeId('team')
      await db
        .insertInto('teams')
        .values({ ...team, id: newcomer, name: 'Eastside Newcomers' })
        .execute()
      for (const table of ['division_teams', 'division_team_parents'] as const)
        await db
          .updateTable(table)
          .set({ team_id: newcomer })
          .where('team_id', '=', gone)
          .where('division_id', '=', majors)
          .execute()
      const around = await build(w, 'westside', {
        existing: 'workAround',
        run: runOf(ids, ['westside', 'eastside'])
      })
      await publishPreview(db, w.actor, around, 0, w.clock)
      const games = await db
        .selectFrom('games')
        .select(['home_team_id', 'away_team_id'])
        .where('status', '!=', 'cancelled')
        .execute()
      const teams = await db
        .selectFrom('division_teams')
        .select('team_id')
        .where('division_id', 'in', [
          ids.westsideCurrentMajors,
          ids.eastsideCurrentMajors
        ])
        .execute()
      // Its opponent has its 4 with that game, and so has every other team, so
      // no one is left to play the newcomer.
      expect(
        teams.map(({ team_id: id }) => [
          id,
          games.filter(each =>
            [each.home_team_id, each.away_team_id].includes(id)
          ).length
        ])
      ).deep.equals(
        teams.map(({ team_id: id }) => [id, id === newcomer ? 0 : 4])
      )
    })

  it('asks about, and refuses a build made before, games with another league filed in its divisions', async () => {
    const w = await world('since', { leagues: ['Westside', 'Eastside'] })
    const { ids, db } = w
    const early = await build(w, 'eastside', { existing: 'workAround' })
    await publishPreview(db, w.actor, w.previewId, 0, w.clock)
    // What is left of Eastside's is filed in Westside's division.
    await db
      .updateTable('games')
      .set({ status: 'cancelled', cancellation_reason: 'cleared' })
      .where('division_id', 'in', [
        ids.eastsideCurrentMajors,
        ids.eastsideCurrentMinors
      ])
      .execute()
    const theirs = await crossoversOf(db)
    expect(theirs.length).greaterThan(0)
    const refused = async (work: Promise<unknown>): Promise<unknown> =>
      await work.then(
        () => undefined,
        (error: unknown) => error
      )
    expect(await refused(build(w, 'eastside', {}))).deep.include({
      status: 409,
      details: { existingGames: theirs.length }
    })
    const stale = (await refused(
      publishPreview(db, w.actor, early, 0, w.clock)
    )) as { details: { stale: Array<{ gameKey: string; problem: string }> } }
    expect(
      stale.details.stale
        .filter(({ problem }) => problem.startsWith('A game was scheduled'))
        .map(({ gameKey }) => gameKey)
        .sort()
    ).deep.equals(theirs)
  })

  it('settles what every league of the run has to reschedule when it replaces their games, and no other league’s', async () => {
    const w = await world('settles', {
      leagues: ['Eastside', 'Westside', 'Northside']
    })
    const { ids, db } = w
    await publishPreview(db, w.actor, w.previewId, 0, w.clock)
    await rainOut(db, ids.eastsideCurrentMinors)
    await rainOut(db, ids.northsideCurrentMinors)
    // Each in its own league, though Eastside's run published them all.
    expect(await listed(w, 'eastside')).deep.equals([ids.eastsideCurrentMinors])
    expect(await listed(w, 'northside')).deep.equals([
      ids.northsideCurrentMinors
    ])
    expect(await listed(w, 'westside')).deep.equals([])
    // Eastside's list, settled from Westside's Auto-Scheduler.
    const previewId = await build(w, 'westside', {
      existing: 'replace',
      run: runOf(ids, ['westside', 'eastside'])
    })
    await publishPreview(db, w.actor, previewId, 0, w.clock)
    expect(await listed(w, 'eastside')).deep.equals([])
    expect(await listed(w, 'northside')).deep.equals([
      ids.northsideCurrentMinors
    ])
  })

  it('lists and carries only the games to reschedule of the season a build is for', async () => {
    const w = await world('seasons', { leagues: ['Westside', 'Eastside'] })
    const { ids, db } = w
    await publishPreview(db, w.actor, w.previewId, 0, w.clock)
    const now = await rainOut(db, ids.westsideCurrentMinors)
    const past = await rainOut(db, ids.westsideCurrentMajors)
    // As one that the season before published, and never placed again.
    await db
      .updateTable('schedule_preview_games')
      .set({ division_id: ids.westsidePastMajors })
      .where('game_id', '=', past.id)
      .execute()
    const of = async (
      within?: Parameters<typeof gamesToReschedule>[3]
    ): Promise<string[]> =>
      (await gamesToReschedule(db, [ids.westsideLeague], w.clock, within)).map(
        game => game.divisionId
      )
    // An app that names no season reads the league's, as it did.
    expect(await of()).have.members([
      ids.westsideCurrentMinors,
      ids.westsidePastMajors
    ])
    expect(await of({ seasonId: ids.westsideCurrentSeason })).deep.equals([
      ids.westsideCurrentMinors
    ])
    expect(await of({ seasonId: ids.westsidePastSeason })).deep.equals([
      ids.westsidePastMajors
    ])
    expect(await of({ seasonId: null })).deep.equals([])
    const reschedules = async (
      request: Parameters<typeof preparePreview>[3]
    ): Promise<{ listed: number; required: string[] }> => {
      const { id, input } = await preparePreview(
        db,
        w.actor,
        ids.westsideLeague,
        {
          existing: 'replace',
          run: runOf(ids, ['westside'], false),
          ...request
        },
        w.clock
      )
      const stored = await db
        .selectFrom('schedule_previews')
        .select('input')
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
      return {
        listed: (stored.input as { reschedules: unknown[] }).reschedules.length,
        required: (input.required ?? [])
          .filter(({ key }) => !key.startsWith('replaced:'))
          .map(({ divisionId }) => divisionId)
      }
    }
    expect(await reschedules({ mode: 'full' })).deep.equals({
      listed: 1,
      required: []
    })
    expect(
      await reschedules({
        mode: 'partial',
        teamIds: [...now.teams, ...past.teams]
      })
    ).deep.equals({ listed: 1, required: [ids.westsideCurrentMinors] })
  })

  it('places a game between two leagues again as one, though no group joins them any more', async () => {
    const w = await world('ungrouped', { leagues: ['Westside', 'Eastside'] })
    const { ids, db } = w
    await publishPreview(db, w.actor, w.previewId, 0, w.clock)
    const game = await db
      .selectFrom('games')
      .selectAll()
      .where('division_id', '=', ids.westsideCurrentMajors)
      .where('cross_division_id', '=', ids.eastsideCurrentMajors)
      .orderBy('id')
      .executeTakeFirstOrThrow()
    await db
      .updateTable('games')
      .set({ status: 'cancelled', cancellation_reason: 'rainout' })
      .where('id', '=', game.id)
      .execute()
    const previewId = await build(w, 'westside', {
      mode: 'partial',
      existing: 'replace',
      teamIds: [game.home_team_id, game.away_team_id],
      run: runOf(ids, ['westside', 'eastside'], false)
    })
    await publishPreview(db, w.actor, previewId, 0, w.clock)
    const placed = await publishedGames(db, previewId)
    expect(placed.length).greaterThan(0)
    for (const each of placed) {
      expect(each.cross_division_id).not.equals(null)
      expect(each.cross_division_id).not.equals(each.division_id)
      expect(each.counts_in_both).equals(true)
    }
    expect(await listed(w, 'westside')).deep.equals([])
  })

  it('keeps a game between two leagues that no group joins any more off a day its visitors’ division has closed, placed again or published', async () => {
    const w = await world('ungrouped_closed', {
      leagues: ['Westside', 'Eastside']
    })
    const { ids, db } = w
    await publishPreview(db, w.actor, w.previewId, 0, w.clock)
    const game = await db
      .selectFrom('games')
      .select(['id', 'home_team_id', 'away_team_id'])
      .where('division_id', '=', ids.westsideCurrentMajors)
      .where('cross_division_id', '=', ids.eastsideCurrentMajors)
      .orderBy('id')
      .executeTakeFirstOrThrow()
    await db
      .updateTable('games')
      .set({ status: 'cancelled', cancellation_reason: 'rainout' })
      .where('id', '=', game.id)
      .execute()
    const built = await buildPreview(w, 'westside', {
      mode: 'partial',
      existing: 'replace',
      teamIds: [game.home_team_id, game.away_team_id],
      run: runOf(ids, ['westside', 'eastside'], false)
    })
    const dayOf = (each: { startAt: string }): string =>
      gameCalendarDay(each.startAt, 'America/Los_Angeles')
    const placed = built.options[0].games.find(
      each =>
        each.key.startsWith('listed:') &&
        each.divisionId === ids.westsideCurrentMajors
    )!
    const day = dayOf(placed)
    await db
      .updateTable('division_schedule_settings')
      .set({ blackouts: [day] })
      .where('division_id', '=', ids.eastsideCurrentMajors)
      .execute()
    const refused = (await publishPreview(
      db,
      w.actor,
      built.id,
      0,
      w.clock
    ).catch((error: unknown) => error)) as {
      status: number
      details: { stale: Array<{ gameKey: string; problem: string }> }
    }
    expect(refused.status).equals(409)
    expect(
      refused.details.stale.find(each => each.gameKey === placed.key)?.problem
    ).match(/, the visiting team’s division, is closed on this date\.$/)

    // Recalculated, it is placed on a day both divisions play.
    await editPreview(
      db,
      w.actor,
      built.id,
      {
        option: 0,
        rejectedGameKeys: built.options[0].games
          .filter(each => dayOf(each) === day)
          .map(each => each.key),
        addedGames: []
      },
      w.clock,
      true
    )
    const again = await buildPreview(w, 'westside', {
      mode: 'partial',
      fromPreviewId: built.id,
      option: 0
    })
    const moved = again.options[0].games.find(each => each.key === placed.key)!
    expect(moved.awayTeamId).equals(game.away_team_id)
    expect(again.options[0].games.map(dayOf)).not.include(day)
    await publishPreview(db, w.actor, again.id, 0, w.clock)
    expect(
      (await publishedGames(db, again.id)).map(each => each.cross_division_id)
    ).include(ids.eastsideCurrentMajors)
    expect(await listed(w, 'westside')).deep.equals([])
  })

  for (const { label, title, leagues } of [
    {
      label: 'filed_moved',
      title: 'once its visiting team has moved to another division',
      leagues: ['westside', 'eastside'] as League[]
    },
    {
      label: 'filed_outside',
      title: 'once their league is out of the run',
      leagues: ['westside'] as League[]
    }
  ])
    it(`keeps a game between two leagues off the closed days of the visitors’ division it was filed with ${title}, and no other game of that team`, async () => {
      const w = await world(label, { leagues: ['Westside', 'Eastside'] })
      const { ids, db } = w
      await publishPreview(db, w.actor, w.previewId, 0, w.clock)
      // One game a weekend for each team.
      await db
        .updateTable('division_schedule_settings')
        .set({ max_games_on_weekend: 1 })
        .execute()
      const westsideGames = db
        .selectFrom('games')
        .select(['id', 'home_team_id', 'away_team_id'])
        .where('division_id', '=', ids.westsideCurrentMajors)
        .where('schedule_preview_id', '=', w.previewId)
        .orderBy('id')
      const held = await westsideGames
        .where('cross_division_id', '=', ids.eastsideCurrentMajors)
        .executeTakeFirstOrThrow()
      const visitor = held.away_team_id
      const own = await westsideGames
        .where('cross_division_id', 'is', null)
        .executeTakeFirstOrThrow()
      // Where the visitors host one of the two home teams, that game would be
      // placed again too, and take the one day left from the game held here.
      const hosted = (
        await db
          .selectFrom('games')
          .select('id')
          .where('home_team_id', '=', visitor)
          .where('away_team_id', 'in', [held.home_team_id, own.home_team_id])
          .where('status', '=', 'scheduled')
          .execute()
      ).map(game => game.id)
      if (hosted.length > 0) {
        for (const table of [
          'schedule_preview_games',
          'group_requests'
        ] as const)
          await db.deleteFrom(table).where('game_id', 'in', hosted).execute()
        await db.deleteFrom('games').where('id', 'in', hosted).execute()
      }
      // The same visitors at another Westside team, filed with their Minors.
      const file = async (crossDivisionId: string): Promise<void> => {
        await db
          .updateTable('games')
          .set({
            away_team_id: visitor,
            cross_division_id: crossDivisionId,
            counts_in_both: true
          })
          .where('id', '=', own.id)
          .execute()
        await db
          .updateTable('schedule_preview_games')
          .set({ away_team_id: visitor })
          .where('game_id', '=', own.id)
          .execute()
      }
      await file(ids.eastsideCurrentMinors)
      if (leagues.length > 1)
        await db
          .updateTable('division_teams')
          .set({ division_id: ids.eastsideCurrentMinors })
          .where('team_id', '=', visitor)
          .where('division_id', '=', ids.eastsideCurrentMajors)
          .execute()
      await db
        .updateTable('games')
        .set({ status: 'cancelled', cancellation_reason: 'rainout' })
        .where('id', 'in', [held.id, own.id])
        .execute()

      // Their Majors play on one Saturday alone, on which neither team has a
      // game yet.
      const dayOf = (startAt: string | Date): string =>
        gameCalendarDay(new Date(startAt).toISOString(), 'America/Los_Angeles')
      const busy = (
        await db
          .selectFrom('games')
          .select(['start_at', 'home_team_id', 'away_team_id'])
          .where('status', '=', 'scheduled')
          .execute()
      )
        .filter(game =>
          [game.home_team_id, game.away_team_id].some(id =>
            [visitor, held.home_team_id].includes(id)
          )
        )
        .map(game => dayOf(game.start_at))
      const saturdays = Array.from({ length: 8 }, (_, week) =>
        addDays(w.saturday, week * 7)
      )
      const playing = saturdays.filter(day => !busy.includes(day)).at(-1)!
      expect(playing).a('string')
      const closed = saturdays.filter(day => day !== playing)
      const close = async (blackouts: string[]): Promise<void> => {
        await db
          .updateTable('division_schedule_settings')
          .set({ blackouts })
          .where('division_id', '=', ids.eastsideCurrentMajors)
          .execute()
      }
      await close(closed)

      const again = {
        mode: 'partial' as const,
        existing: 'replace' as const,
        teamIds: [held.home_team_id, own.home_team_id, visitor],
        run: runOf(ids, leagues, false)
      }
      if (leagues.length === 1) {
        // Two divisions out of the run are read as one is.
        const queries = async (crossDivisionId: string): Promise<number> => {
          await file(crossDivisionId)
          let count = 0
          const counted = openRun(w.name, () => count++)
          open.push(counted)
          await preparePreview(
            counted,
            w.actor,
            ids.westsideLeague,
            again,
            w.clock
          )
          return count
        }
        const one = await queries(ids.eastsideCurrentMajors)
        const two = await queries(ids.eastsideCurrentMinors)
        console.log(`    placed again: ${one} queries for one, ${two} for two`)
        expect(two).equals(one)
      }
      const built = await buildPreview(w, 'westside', again)
      const keys = new Map(
        (
          await db
            .selectFrom('schedule_preview_games')
            .select(['game_id', 'game_key'])
            .where('preview_id', '=', w.previewId)
            .execute()
        ).map(row => [row.game_id, `listed:${w.previewId}:${row.game_key}`])
      )
      const placed = (game: { id: string }): { key: string; day: string } => {
        const found = built.options[0].games.find(
          each => each.key === keys.get(game.id)
        )!
        expect(found.awayTeamId).equals(visitor)
        return { key: found.key, day: dayOf(found.startAt) }
      }
      const kept = placed(held)
      const free = placed(own)
      console.log(
        `    ${label}: closed ${closed.join(' ')}; filed there ${kept.day}, the team’s other game ${free.day}`
      )
      expect(kept.day).equals(playing)
      expect(closed).include(free.day)

      // Closed after the build, the last day refuses that game alone.
      await close(saturdays)
      const refused = (await publishPreview(
        db,
        w.actor,
        built.id,
        0,
        w.clock
      ).catch((error: unknown) => error)) as {
        status: number
        details: { stale: Array<{ gameKey: string; problem: string }> }
      }
      expect(refused.status).equals(409)
      expect(refused.details.stale.map(each => each.gameKey)).deep.equals([
        kept.key
      ])
      expect(refused.details.stale[0].problem).match(
        /, the visiting team’s division, is closed on this date\.$/
      )
      await close(closed)
      await publishPreview(db, w.actor, built.id, 0, w.clock)
      expect(
        (await publishedGames(db, built.id)).map(each => [
          each.away_team_id,
          each.cross_division_id
        ])
      ).have.deep.members([
        [visitor, ids.eastsideCurrentMajors],
        [visitor, ids.eastsideCurrentMinors]
      ])
    })

  it('lists a published game with the sides it was last given, and places one between two leagues again in both their divisions', async () => {
    const w = await world('swapped', { leagues: ['Westside', 'Eastside'] })
    const { ids, db } = w
    await publishPreview(db, w.actor, w.previewId, 0, w.clock)
    const swapped = async (
      divisionId: string,
      crossDivisionId: string | null
    ): Promise<{ home: string; away: string }> => {
      const game = await db
        .selectFrom('games')
        .selectAll()
        .where('division_id', '=', divisionId)
        .where(
          'cross_division_id',
          crossDivisionId == null ? 'is' : '=',
          crossDivisionId
        )
        .orderBy('id')
        .executeTakeFirstOrThrow()
      await atomic(db, async trx => {
        await lockPlayerEdits(trx)
        await swapGameSides(trx, game.id)
      })
      await db
        .updateTable('games')
        .set({ status: 'cancelled', cancellation_reason: 'rainout' })
        .where('id', '=', game.id)
        .execute()
      return { home: game.away_team_id, away: game.home_team_id }
    }
    // A division's own game changes sides within it.
    const own = await swapped(ids.westsideCurrentMinors, null)
    const [westside] = await gamesToReschedule(
      db,
      [ids.westsideLeague],
      w.clock
    )
    expect(westside).deep.include({
      divisionId: ids.westsideCurrentMinors,
      homeTeamId: own.home,
      awayTeamId: own.away,
      crossover: null
    })
    // A crossover goes to its new home team's division, in the other league.
    const across = await swapped(
      ids.westsideCurrentMajors,
      ids.eastsideCurrentMajors
    )
    expect(await listed(w, 'westside')).deep.equals([ids.westsideCurrentMinors])
    const [eastside] = await gamesToReschedule(
      db,
      [ids.eastsideLeague],
      w.clock
    )
    expect(eastside).deep.include({
      divisionId: ids.eastsideCurrentMajors,
      homeTeamId: across.home,
      awayTeamId: across.away,
      crossover: {
        crossDivisionId: ids.westsideCurrentMajors,
        countsInBoth: true
      }
    })
    const previewId = await build(w, 'eastside', {
      mode: 'partial',
      existing: 'replace',
      teamIds: [across.home, across.away],
      run: runOf(ids, ['eastside', 'westside'])
    })
    await publishPreview(db, w.actor, previewId, 0, w.clock)
    const placed = await publishedGames(db, previewId)
    expect(placed.length).greaterThan(0)
    for (const each of placed)
      expect(each).includes(
        each.home_team_id === across.home
          ? {
              division_id: ids.eastsideCurrentMajors,
              cross_division_id: ids.westsideCurrentMajors,
              counts_in_both: true
            }
          : {
              division_id: ids.westsideCurrentMajors,
              cross_division_id: ids.eastsideCurrentMajors,
              counts_in_both: true
            }
      )
    expect(await listed(w, 'eastside')).deep.equals([])
  })

  it('settles only the games it places again when it recalculates just some teams of another league', async () => {
    const w = await world('partial', { leagues: ['Eastside', 'Westside'] })
    const { ids, db } = w
    await publishPreview(db, w.actor, w.previewId, 0, w.clock)
    const first = await rainOut(db, ids.eastsideCurrentMinors)
    const second = await rainOut(db, ids.eastsideCurrentMinors, first.teams)
    expect(await listed(w, 'eastside')).length(2)
    const previewId = await build(w, 'westside', {
      mode: 'partial',
      existing: 'replace',
      teamIds: first.teams,
      run: runOf(ids, ['westside', 'eastside'])
    })
    await publishPreview(db, w.actor, previewId, 0, w.clock)
    const left = await gamesToReschedule(db, [ids.eastsideLeague], w.clock)
    expect(
      left.map(({ homeTeamId, awayTeamId }) => [homeTeamId, awayTeamId])
    ).deep.equals([second.teams])
  })

  it('marks both divisions of a published game between two leagues as changed when it is rejected', async () => {
    const w = await world('rejected', { leagues: ['Westside', 'Eastside'] })
    const { ids, db } = w
    await publishPreview(db, w.actor, w.previewId, 0, w.clock)
    const { game_key: gameKey } = await db
      .selectFrom('schedule_preview_games')
      .innerJoin('games', 'games.id', 'schedule_preview_games.game_id')
      .select('schedule_preview_games.game_key')
      .where('games.cross_division_id', 'is not', null)
      .executeTakeFirstOrThrow()
    await db.deleteFrom('division_schedule_sends').execute()
    await editPreview(
      db,
      w.actor,
      w.previewId,
      { option: 0, rejectedGameKeys: [gameKey], addedGames: [] },
      w.clock,
      true
    )
    expect(
      (
        await db
          .selectFrom('division_schedule_sends')
          .select('division_id')
          .execute()
      ).map(row => row.division_id)
    ).have.members([ids.westsideCurrentMajors, ids.eastsideCurrentMajors])
  })

  it('publishes three leagues in a number of queries that one league’s games do not add to', async () => {
    const original = `teamstation_publish_run_three_${stamp}`
    const copy = `${original}_doubled`
    made.push(original, copy)
    const w = await leagueRunWorld(admin, original, {
      leagues: ['Westside', 'Eastside', 'Northside']
    })
    await admin.query(`create database "${copy}" template "${original}"`)
    const { ids } = w
    const all = w.result.options[0].games
    const northside = all.filter(
      game => game.divisionId === ids.northsideCurrentMinors
    )
    // Half of Northside's Minors, then all of them: that league's own games
    // doubled, with every other league's the same.
    const kept = new Set(northside.filter((_, n) => n % 2 === 0))
    const half = all.filter(game => !northside.includes(game) || kept.has(game))
    expect(northside.length).equals(kept.size * 2)
    const publishing = async (
      name: string,
      games: typeof all
    ): Promise<number> => {
      let counting = false
      let queries = 0
      const db = openRun(name, () => {
        if (counting) queries++
      })
      open.push(db)
      await completePreview(
        db,
        w.actor,
        w.previewId,
        { ...w.result, options: [{ ...w.result.options[0], games }] },
        w.clock
      )
      counting = true
      const published = await publishPreview(
        db,
        w.actor,
        w.previewId,
        0,
        w.clock
      )
      counting = false
      expect(published).includes({ scheduled: games.length, awaiting: 0 })
      const own = games.filter(
        game => game.divisionId === ids.northsideCurrentMinors
      ).length
      console.log(
        `    three-league publish: ${games.length} games, ${own} of Northside Minors’, in ${queries} queries`
      )
      return queries
    }
    const before = await publishing(original, half)
    expect(await publishing(copy, all)).equals(before)
    expect(before).below(PACKED_PUBLISH_QUERIES)
  })
})
