import { expect } from 'chai'
import { sql } from 'kysely'
import { afterEach, beforeEach, describe, it } from 'mocha'
import { Client } from 'pg'

import type { GameIntent } from '../../common/gameApprovals'
import type { ClearReview } from '../../common/scheduleClearing'
import type { SchedulePreview } from '../../common/schedulePreviews'
import { userIdOfGumbo } from '../../common/userId'
import { testDatabaseUrlOf } from '../../migrate/testDatabase'
import { DIVISION_A_SETTINGS } from '../../test/autoSchedulerFixture'
import {
  demoLocality,
  type GroupFixture,
  groupFixture
} from '../../test/groupFixtures'
import { recordStatements } from '../../test/pgStatements'
import { type SchedulerWorld, schedulerWorld } from '../../test/schedulerWorld'
import { preparePracticePreview } from '../autoScheduler/practices'
import {
  currentHoldings,
  discardPreparation,
  preparePreview,
  snapshotOf
} from '../autoScheduler/previews'
import { gameVersion, materialGame } from '../schedule/gameApprovals'
import { gameFieldWarnings, refreshFieldWarnings } from './fieldWarnings'
import { collides, occupancy } from './occupancy'

const VENUE = 'ven_games'
const FIELD = 'fld_games'
const SINGLE = 'fld_single'
const ALL_DAY = Array.from({ length: 7 }, (_, weekday) => ({
  weekday,
  start: '00:00',
  end: '24:00'
}))
// 2029-07-07 is a Saturday, in daylight time in New York (UTC-4).
const AT = (hour: number): string =>
  `2029-07-07T${String(hour + 4).padStart(2, '0')}:00:00.000Z`

describe('games on registry fields', function () {
  this.timeout(120000)
  let f: GroupFixture
  let teamC: string
  const request = async <T = any>(
    method: string,
    path: string,
    body?: unknown,
    user = 101,
    status?: number
  ): Promise<T> => {
    const response = await f.h.request(method, path, body, user)
    const text = await response.text()
    if (status != null) expect(response.status, text).equals(status)
    else expect(response.ok, `${method} ${path}: ${text}`).equals(true)
    return (text === '' ? undefined : JSON.parse(text)) as T
  }
  const intent = (overrides: Partial<GameIntent> = {}): GameIntent => ({
    homeTeamId: f.teamA,
    awayTeamId: teamC,
    divisionId: f.divisionA,
    startAt: AT(10),
    endAt: AT(12),
    venue: 'Typed Venue',
    outsideTournament: null,
    status: 'scheduled',
    ...overrides
  })
  let key = 0
  const propose = async (
    game: Partial<GameIntent>,
    extra: Record<string, unknown> = {},
    user = 101,
    status?: number
  ): Promise<any> =>
    await request(
      'POST',
      '/game-requests',
      {
        sender: { kind: 'division', id: f.divisionA },
        game: intent(game),
        idempotencyKey: `fields-${++key}`,
        ...extra
      },
      user,
      status
    )
  const gameRow = async (id: string): Promise<any> =>
    await f.h.db
      .selectFrom('games')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirstOrThrow()
  const scheduling = async (id: string): Promise<any> =>
    await request('GET', `/games/${id}/scheduling`)
  const change = async (
    id: string,
    game: Partial<GameIntent>,
    status?: number
  ): Promise<any> => {
    const current = await scheduling(id)
    return await request(
      'POST',
      '/game-requests',
      {
        sender: { kind: 'team', id: f.teamA },
        gameId: id,
        expected: current.version,
        game: { ...current.game, ...game },
        idempotencyKey: `fields-${++key}`
      },
      101,
      status
    )
  }
  const warningKinds = async (id: string): Promise<string[]> =>
    (await gameFieldWarnings(f.h.db, id, f.clock)).map(w => w.kind).sort()

  beforeEach(async () => {
    f = await groupFixture()
    const created = await request('POST', '/teams', {
      name: 'Demo Comets',
      idempotencyKey: 'fields-team-c',
      locality: demoLocality,
      parent: { kind: 'division', id: f.divisionA }
    })
    teamC = created.id
    for (const id of [f.teamA, teamC])
      await f.h.db
        .insertInto('division_teams')
        .values({ division_id: f.divisionA, team_id: id, active: true })
        .onConflict(oc => oc.columns(['division_id', 'team_id']).doNothing())
        .execute()
    await f.h.db
      .insertInto('venues')
      .values({
        id: VENUE,
        google_place_id: 'place-games',
        name: 'Example Park',
        address: '1 Example Way, Demo City',
        latitude: 40.02,
        longitude: -75.22,
        timezone: 'America/New_York',
        size_switch_minutes: 30,
        default_windows: JSON.stringify([
          { from: '0001-01-01', hours: ALL_DAY }
        ]),
        default_hours: JSON.stringify(ALL_DAY)
      })
      .execute()
    await f.h.db
      .insertInto('venue_fields')
      .values([
        {
          id: FIELD,
          venue_id: VENUE,
          name: 'Field 1',
          sizes: ['46/60', '50/70'],
          pin_latitude: 40.021,
          pin_longitude: -75.221
        },
        { id: SINGLE, venue_id: VENUE, name: 'Field 2', sizes: ['60/90'] }
      ])
      .execute()
    // Example Park belongs to leagueA, so 101 may edit its fields.
    await f.h.db
      .insertInto('venue_claims')
      .values({
        id: 'vcl_games',
        venue_id: VENUE,
        league_id: f.leagueA,
        kind: 'claim',
        requested_by: (
          await f.h.db
            .selectFrom('users')
            .select('id')
            .where('is_admin', '=', true)
            .executeTakeFirstOrThrow()
        ).id,
        status: 'approved',
        requested_at: new Date(),
        approves_at: new Date(Date.now() + 1000),
        decided_at: new Date()
      })
      .execute()
  })
  afterEach(async () => {
    await f?.h.close()
  })

  it('links a game to a field, taking its venue, address and pin, and checks a field it sets', async () => {
    const sent = await propose({ fieldId: FIELD, fieldSize: '50/70' })
    expect(sent.status).equals('accepted')
    const row = await gameRow(sent.gameId)
    expect(row).include({
      field_id: FIELD,
      field_size: '50/70',
      venue: 'Example Park',
      address: '1 Example Way, Demo City',
      latitude: 40.021,
      longitude: -75.221
    })
    // A field with one size takes it when none is chosen.
    const single = await propose({
      fieldId: SINGLE,
      startAt: AT(14),
      endAt: AT(16)
    })
    expect((await gameRow(single.gameId)).field_size).equals('60/90')
    for (const [game, message] of [
      [{ fieldId: FIELD }, 'Choose the size'],
      [{ fieldId: FIELD, fieldSize: '60/90' }, 'cannot be set up as 60/90'],
      [{ fieldId: 'fld_missing', fieldSize: '50/70' }, 'still in the registry'],
      [{ fieldId: null, fieldSize: '50/70' }, 'needs a field'],
      [{ fieldId: FIELD, fieldSize: '70/100' }, 'Choose a field size'],
      [{ fieldId: 7 as unknown as string }, 'Choose a field']
    ] as const) {
      const refused = await propose(game, {}, 101, 400)
      expect(refused.message, JSON.stringify(game)).includes(message)
    }
  })

  it('keeps a field-less game’s version, and versions and returns a field', async () => {
    const plain = await propose({})
    const row = await gameRow(plain.gameId)
    const material = materialGame(row)
    expect(Object.keys(material)).not.includes('fieldId')
    expect((await scheduling(plain.gameId)).field).equals(null)
    const linked = await change(plain.gameId, {
      fieldId: FIELD,
      fieldSize: '46/60'
    })
    expect(linked.status).equals('accepted')
    const read = await scheduling(plain.gameId)
    expect(read.game).include({ fieldId: FIELD, fieldSize: '46/60' })
    expect(read.field).deep.equals({
      venueId: VENUE,
      venueName: 'Example Park',
      fieldId: FIELD,
      fieldName: 'Field 1',
      size: '46/60',
      address: '1 Example Way, Demo City',
      byVenue: false
    })
    expect(read.version).not.equals(gameVersion(material))
  })

  it('keeps the field when an edit leaves it out, clears it on null, and edits a game whose field was deleted', async () => {
    const sent = await propose({ fieldId: FIELD, fieldSize: '50/70' })
    const id = sent.gameId as string
    const current = await scheduling(id)
    const { fieldId, fieldSize, ...withoutField } = current.game
    expect([fieldId, fieldSize]).deep.equals([FIELD, '50/70'])
    await request('POST', '/game-requests', {
      sender: { kind: 'team', id: f.teamA },
      gameId: id,
      expected: current.version,
      game: { ...withoutField, notes: 'Bring water' },
      idempotencyKey: `fields-${++key}`
    })
    expect(await gameRow(id)).include({ field_id: FIELD, notes: 'Bring water' })
    // Left out, the field is kept, and so is the place it gives the game:
    // another venue or address sent with it does not move the game.
    const kept = await scheduling(id)
    const { fieldId: _keptField, fieldSize: _keptSize, ...keptGame } = kept.game
    await request('POST', '/game-requests', {
      sender: { kind: 'team', id: f.teamA },
      gameId: id,
      expected: kept.version,
      game: {
        ...keptGame,
        venue: 'Somewhere Else',
        address: '9 Elsewhere Road',
        latitude: 41,
        longitude: -74
      },
      idempotencyKey: `fields-${++key}`
    })
    expect(await gameRow(id)).include({
      field_id: FIELD,
      venue: 'Example Park',
      address: '1 Example Way, Demo City',
      latitude: 40.021,
      longitude: -75.221
    })
    await request('DELETE', `/venues/${VENUE}/fields/${FIELD}`)
    expect(await warningKinds(id)).deep.equals(['fieldDeleted'])
    // Still editable on its deleted field.
    await change(id, { startAt: AT(11), endAt: AT(13) })
    expect((await gameRow(id)).start_at.toISOString()).equals(AT(11))
    await change(id, { fieldId: null, fieldSize: null })
    expect(await gameRow(id)).include({ field_id: null, field_size: null })
    expect(await warningKinds(id)).deep.equals([])
  })

  it('warns of overlaps, of the size switch time and of hours, only on upcoming games, and tells both teams once', async () => {
    const first = (await propose({ fieldId: FIELD, fieldSize: '50/70' }))
      .gameId as string
    // Back to back at noon in another size: the 30-minute switch collides.
    const second = (
      await propose({
        fieldId: FIELD,
        fieldSize: '46/60',
        startAt: AT(12),
        endAt: AT(14)
      })
    ).gameId as string
    expect(await warningKinds(first)).deep.equals(['conflict'])
    const [warning] = await gameFieldWarnings(f.h.db, second, f.clock)
    expect(warning.message).includes('too close to this one to change')
    const notices = await f.h.db
      .selectFrom('notification_events')
      .selectAll()
      .where('source_type', '=', 'fieldWarning')
      .execute()
    expect(notices).length(2)
    expect((notices[0].metadata as any).gameId).not.equals(undefined)
    // Refreshing again tells nobody anything new.
    await refreshFieldWarnings(f.h.db, [FIELD], f.clock)
    expect(
      await f.h.db
        .selectFrom('notification_events')
        .select('id')
        .where('source_type', '=', 'fieldWarning')
        .execute()
    ).length(2)
    // The same size touches without colliding.
    await change(second, { fieldSize: '50/70' })
    expect(await warningKinds(first)).deep.equals([])
    expect(await warningKinds(second)).deep.equals([])
    // Hours that no longer cover the game.
    await request('PUT', `/venues/${VENUE}/fields/${FIELD}`, {
      hours: [{ weekday: 6, start: '08:00', end: '11:00' }]
    })
    expect(await warningKinds(first)).deep.equals(['outsideAvailability'])
    const outside = await f.h.db
      .selectFrom('notification_events')
      .selectAll()
      .where('source_type', '=', 'fieldWarning')
      .execute()
    expect(outside.map(n => (n.metadata as any).kind)).includes(
      'outsideAvailability'
    )
    // A completed game, or a cancelled one, has none.
    await f.h.db
      .updateTable('games')
      .set({ status: 'final' })
      .where('id', '=', first)
      .execute()
    expect(await warningKinds(first)).deep.equals([])
    expect(await gameFieldWarnings(f.h.db, 'gam_missing', f.clock)).deep.equals(
      []
    )
  })

  it('opens a field with no windows or hours at a venue made with none all day, so a 7:00 AM game has no hours warning', async () => {
    // Made as a claim on a Google place makes a venue: no hours, no windows.
    await f.h.db
      .insertInto('venues')
      .values({
        id: 'ven_open',
        google_place_id: 'place-open',
        name: 'Demo Meadow',
        address: '2 Example Way, Demo City',
        latitude: 40.03,
        longitude: -75.23,
        timezone: 'America/New_York'
      })
      .execute()
    await f.h.db
      .insertInto('venue_fields')
      .values({
        id: 'fld_open',
        venue_id: 'ven_open',
        name: 'Field 1',
        sizes: ['50/70']
      })
      .execute()
    await f.h.db
      .insertInto('venue_claims')
      .values({
        id: 'vcl_open',
        venue_id: 'ven_open',
        league_id: f.leagueA,
        kind: 'claim',
        requested_by: (
          await f.h.db
            .selectFrom('users')
            .select('id')
            .where('is_admin', '=', true)
            .executeTakeFirstOrThrow()
        ).id,
        status: 'approved',
        requested_at: new Date(),
        approves_at: new Date(Date.now() + 1000),
        decided_at: new Date()
      })
      .execute()
    expect(
      await f.h.db
        .selectFrom('venues')
        .select(['default_windows', 'default_hours'])
        .where('id', '=', 'ven_open')
        .executeTakeFirstOrThrow()
    ).deep.equals({ default_windows: [], default_hours: [] })
    const game = (
      await propose({
        fieldId: 'fld_open',
        fieldSize: '50/70',
        startAt: AT(7),
        endAt: AT(9)
      })
    ).gameId as string
    expect(await warningKinds(game)).deep.equals([])
    // A window with every day off closes it.
    await request('PUT', '/venues/ven_open', {
      defaultWindows: [{ from: '0001-01-01', hours: [] }]
    })
    expect(await warningKinds(game)).deep.equals(['outsideAvailability'])
    // An empty week, as an older app saves one, opens it again.
    await request('PUT', '/venues/ven_open', { defaultHours: [] })
    expect(await warningKinds(game)).deep.equals([])
  })

  it('warns when the field can no longer be set up in the game’s size, and tells both teams', async () => {
    const id = (await propose({ fieldId: FIELD, fieldSize: '50/70' }))
      .gameId as string
    expect(await warningKinds(id)).deep.equals([])
    await request('PUT', `/venues/${VENUE}/fields/${FIELD}`, {
      sizes: ['46/60']
    })
    expect(await warningKinds(id)).deep.equals(['sizeRemoved'])
    const [warning] = await gameFieldWarnings(f.h.db, id, f.clock)
    expect(warning.message).equals(
      'Field 1 at Example Park can no longer be set up as 50/70. Choose another field or size for this game.'
    )
    const notices = await f.h.db
      .selectFrom('notification_events')
      .selectAll()
      .where('source_type', '=', 'fieldWarning')
      .execute()
    expect(notices.map(n => (n.metadata as any).kind)).deep.equals([
      'sizeRemoved'
    ])
    await request(
      'PUT',
      `/venues/${VENUE}/fields/${FIELD}`,
      { sizes: [] },
      101,
      409
    )
    expect(await warningKinds(id)).deep.equals(['sizeRemoved'])
    // Set up in that size again, the warning clears.
    await request('PUT', `/venues/${VENUE}/fields/${FIELD}`, {
      sizes: ['46/60', '50/70']
    })
    expect(await warningKinds(id)).deep.equals([])
  })

  it('links a game in T-ball, a size apart from 46/60, and names it when the field drops it', async () => {
    // Field 1 is 46/60 and 50/70: T-ball is not one of its sizes.
    const refused = await propose(
      { fieldId: FIELD, fieldSize: 'T-ball' },
      {},
      101,
      400
    )
    expect(refused.message).includes('cannot be set up as T-ball')
    await request('PUT', `/venues/${VENUE}/fields/${FIELD}`, {
      sizes: ['T-ball', '46/60']
    })
    const id = (await propose({ fieldId: FIELD, fieldSize: 'T-ball' }))
      .gameId as string
    expect((await scheduling(id)).field).include({ size: 'T-ball' })
    expect(await warningKinds(id)).deep.equals([])
    await request('PUT', `/venues/${VENUE}/fields/${FIELD}`, {
      sizes: ['46/60']
    })
    const [warning] = await gameFieldWarnings(f.h.db, id, f.clock)
    expect(warning.message).equals(
      'Field 1 at Example Park can no longer be set up as T-ball. Choose another field or size for this game.'
    )
  })

  it('forgets a told warning once its game is played, looking only at upcoming games otherwise', async () => {
    const id = (await propose({ fieldId: FIELD, fieldSize: '50/70' }))
      .gameId as string
    await request('PUT', `/venues/${VENUE}/fields/${FIELD}`, {
      sizes: ['46/60']
    })
    const told = async (): Promise<string[]> =>
      (
        await f.h.db
          .selectFrom('game_field_warnings')
          .select('kind')
          .where('game_id', '=', id)
          .execute()
      ).map(row => row.kind)
    expect(await told()).deep.equals(['sizeRemoved'])
    await f.h.db
      .updateTable('games')
      .set({ status: 'final' })
      .where('id', '=', id)
      .execute()
    await refreshFieldWarnings(f.h.db, [FIELD], f.clock)
    expect(await told()).deep.equals([])
  })

  it('moves an upcoming game with its venue’s new name and its field’s new pin', async () => {
    const id = (await propose({ fieldId: FIELD, fieldSize: '50/70' }))
      .gameId as string
    expect(await gameRow(id)).include({
      venue: 'Example Park',
      latitude: 40.021,
      longitude: -75.221
    })
    await request('PUT', `/venues/${VENUE}`, { name: 'Example Fields' })
    expect((await gameRow(id)).venue).equals('Example Fields')
    await request('PUT', `/venues/${VENUE}/fields/${FIELD}`, {
      pin: { latitude: 40.023, longitude: -75.224 }
    })
    expect(await gameRow(id)).include({ latitude: 40.023, longitude: -75.224 })
    // A game already played keeps where it was played.
    await f.h.db
      .updateTable('games')
      .set({ status: 'final' })
      .where('id', '=', id)
      .execute()
    await request('PUT', `/venues/${VENUE}`, { name: 'Example Grounds' })
    expect((await gameRow(id)).venue).equals('Example Fields')
  })

  it('leaves out bookings that ended before the instant asked from', async () => {
    const id = (await propose({ fieldId: FIELD, fieldSize: '50/70' }))
      .gameId as string
    await f.h.db
      .updateTable('games')
      .set({ end_at: null })
      .where('id', '=', id)
      .execute()
    const keys = async (from: string): Promise<string[]> =>
      (
        await occupancy(
          f.h.db,
          { fieldIds: [FIELD], from: new Date(from) },
          f.clock
        )
      ).map(booking => booking.key)
    // It starts at 10 and, with no end, runs the default three hours.
    expect(await keys(AT(9))).deep.equals([id])
    expect(await keys(AT(12))).deep.equals([id])
    expect(await keys(AT(14))).deep.equals([])
  })

  it('reserves the current and proposed fields for unrelated practices until a move is decided', async () => {
    const original = await propose({
      fieldId: FIELD,
      fieldSize: '50/70',
      awayTeamId: f.teamB
    })
    const accepted = await request(
      'POST',
      `/game-requests/${original.id}/accept`,
      {},
      102
    )
    const move = await change(accepted.gameId, {
      fieldId: SINGLE,
      fieldSize: '60/90'
    })
    expect(move.status).equals('pending')
    const reservations = async (
      fieldIds: string[]
    ): Promise<Array<string | null>> =>
      (
        await occupancy(
          f.h.db,
          { fieldIds, includePendingMoves: true },
          f.clock
        )
      ).map(game => game.fieldId)
    expect(await reservations([FIELD])).deep.equals([FIELD])
    expect(await reservations([FIELD, SINGLE])).to.have.members([FIELD, SINGLE])
    await request('POST', `/game-requests/${move.id}/decline`, {}, 102)
    expect(await reservations([FIELD, SINGLE])).deep.equals([FIELD])
  })

  for (const state of ['accepted', 'pending'] as const)
    it(`sends a visitor one empty summary after its only ${state} game is cleared`, async () => {
      const proposed = await propose({ awayTeamId: f.teamB })
      if (state === 'accepted') {
        const accepted = await request(
          'POST',
          `/game-requests/${proposed.id}/accept`,
          {},
          102
        )
        expect(accepted.status).equals('accepted')
      } else expect(proposed.status).equals('pending')
      const send = async (divisionId: string): Promise<void> => {
        await request('POST', `/leagues/${f.leagueA}/schedule-sends`, {
          divisionIds: [divisionId]
        })
      }
      const notices = async (): Promise<
        Array<{ metadata: unknown; recorded_recipients: string[] }>
      > =>
        await f.h.db
          .selectFrom('notification_events')
          .select(['metadata', 'recorded_recipients'])
          .where('source_type', '=', 'schedulePublished')
          .where(sql<boolean>`metadata->>'teamId' = ${f.teamB}`)
          .orderBy('created_at')
          .execute()
      await send(f.divisionA)
      const first = await notices()
      expect(first).length(1)
      if (state === 'pending')
        expect(first[0].metadata).deep.includes({
          description:
            'Demo Regular: 1 game (1 awaiting approval), 0 practices, Jul 7'
        })
      const path = `/leagues/${f.leagueA}/schedule-clearings`
      const selection = {
        divisionIds: [f.divisionA],
        games: true,
        practices: false,
        from: '2029-07-07',
        until: '2029-07-07'
      }
      const review = await request<ClearReview>(
        'POST',
        path + '?dryRun=1',
        selection
      )
      expect(review.games).deep.equals({
        cleared: state === 'accepted' ? 1 : 0,
        kept: 0
      })
      expect(review.pendingRequests).equals(state === 'pending' ? 1 : 0)
      await request('POST', path, {
        ...selection,
        reviewToken: review.reviewToken
      })
      await send(f.playoffs)
      expect(await notices()).length(1)
      await send(f.divisionA)
      const sent = await notices()
      expect(sent).length(2)
      expect(sent[1].metadata).deep.includes({
        description: 'Demo Regular: 0 games, 0 practices'
      })
      expect(sent[1].recorded_recipients).includes(userIdOfGumbo(102))
      await send(f.divisionA)
      expect(await notices()).deep.equals(sent)
    })

  it('silently forgets a cleared move’s warning and notifies again when the same game is proposed there', async () => {
    // The comparison starts the previous day and the original game starts
    // the following day. Only the move is inside this clearing's calendar day.
    const comparison = await propose({
      fieldId: FIELD,
      fieldSize: '50/70',
      timezone: 'UTC',
      startAt: '2029-07-06T23:00:00Z',
      endAt: '2029-07-07T01:00:00Z'
    })
    const original = await propose({
      fieldId: SINGLE,
      fieldSize: '60/90',
      awayTeamId: f.teamB,
      timezone: 'UTC',
      startAt: '2029-07-08T15:00:00Z',
      endAt: '2029-07-08T17:00:00Z'
    })
    const accepted = await request(
      'POST',
      `/game-requests/${original.id}/accept`,
      {},
      102
    )
    const destination = {
      fieldId: FIELD,
      fieldSize: '50/70' as const,
      startAt: '2029-07-07T00:15:00Z',
      endAt: '2029-07-07T02:00:00Z'
    }
    const move = await change(accepted.gameId, destination)
    expect(move.status).equals('pending')
    const recorded = async (): Promise<Array<{ other_ref: string }>> =>
      await f.h.db
        .selectFrom('game_field_warnings')
        .select('other_ref')
        .where('game_id', '=', comparison.gameId)
        .where('kind', '=', 'conflict')
        .execute()
    const notices = async (): Promise<Array<{ id: string }>> =>
      await f.h.db
        .selectFrom('notification_events')
        .select('id')
        .where('source_type', '=', 'fieldWarning')
        .execute()
    expect(await recorded()).deep.equals([{ other_ref: accepted.gameId }])
    const first = await notices()
    const path = `/leagues/${f.leagueA}/schedule-clearings`
    const selection = {
      divisionIds: [f.divisionA],
      games: true,
      practices: false,
      from: '2029-07-07',
      until: '2029-07-07'
    }
    const review = await request<ClearReview>(
      'POST',
      path + '?dryRun=1',
      selection
    )
    expect(review.games).deep.equals({ cleared: 0, kept: 0 })
    expect(review.pendingRequests).equals(1)
    await request('POST', path, {
      ...selection,
      reviewToken: review.reviewToken
    })
    expect(await recorded()).deep.equals([])
    expect(await notices()).deep.equals(first)
    expect((await gameRow(accepted.gameId)).status).equals('scheduled')
    expect((await change(accepted.gameId, destination)).status).equals(
      'pending'
    )
    expect(await recorded()).deep.equals([{ other_ref: accepted.gameId }])
    expect(await notices()).length(first.length + 1)
  })

  it('counts a pending proposal on the field, and forgets warnings that clear so they are told again', async () => {
    const first = (await propose({ fieldId: FIELD, fieldSize: '50/70' }))
      .gameId as string
    // A game with leagueB's team waits for its consent and holds the field.
    const pending = await propose({
      fieldId: FIELD,
      fieldSize: '50/70',
      awayTeamId: f.teamB
    })
    expect(pending.status).equals('pending')
    const held = await occupancy(f.h.db, { fieldIds: [FIELD] }, f.clock)
    expect(
      held.map(b => b.pending).sort((a, b) => Number(a) - Number(b))
    ).deep.equals([false, true])
    expect(await warningKinds(first)).deep.equals(['conflict'])
    await request('POST', `/game-requests/${pending.id}/decline`, {}, 102)
    expect(await warningKinds(first)).deep.equals([])
    expect(
      await f.h.db.selectFrom('game_field_warnings').select('game_id').execute()
    ).deep.equals([])
    const again = await propose({
      fieldId: FIELD,
      fieldSize: '50/70',
      awayTeamId: f.teamB
    })
    await request('POST', `/game-requests/${again.id}/withdraw`, {})
    expect(await warningKinds(first)).deep.equals([])
    expect(
      await f.h.db
        .selectFrom('notification_events')
        .select('id')
        .where('source_type', '=', 'fieldWarning')
        .execute()
    ).length(2)
    // A team's withdrawal ends its game's warnings, and its rival's.
    const rival = (await propose({ fieldId: FIELD, fieldSize: '50/70' }))
      .gameId as string
    expect(await warningKinds(first)).deep.equals(['conflict'])
    await request(`POST`, `/games/${rival}/withdrawals`, { teamId: f.teamA })
    expect(await warningKinds(first)).deep.equals([])
    expect(
      collides(
        { start: 0, end: 10, size: null },
        { start: 10, end: 20, size: '50/70' },
        5
      )
    ).equals(false)
  })

  it('refuses an address on a field-linked game’s info, and looks again when its end moves', async () => {
    const first = (await propose({ fieldId: FIELD, fieldSize: '50/70' }))
      .gameId as string
    const second = (
      await propose({
        fieldId: FIELD,
        fieldSize: '50/70',
        startAt: AT(13),
        endAt: AT(15)
      })
    ).gameId as string
    const refused = await request(
      'PUT',
      `/events/${first}/info`,
      { address: 'Elsewhere' },
      101,
      400
    )
    expect(refused.message).includes('Clear the field')
    await request('PUT', `/events/${first}/info`, { endAt: AT(14) })
    expect(await warningKinds(second)).deep.equals(['conflict'])
    const info = await request('GET', `/events/${second}/info`)
    expect(info.fieldWarnings).deep.equals([
      {
        kind: 'conflict',
        message:
          'Another game is booked on Field 1 at Example Park at the same time.'
      }
    ])
    // A game with no field still takes an address.
    const plain = (await propose({ startAt: AT(18), endAt: AT(20) }))
      .gameId as string
    await request('PUT', `/events/${plain}/info`, { address: '9 Demo Road' })
    expect((await gameRow(plain)).address).equals('9 Demo Road')
    expect(
      (await request('GET', `/events/${plain}/info`)).fieldWarnings
    ).deep.equals([])
  })

  it('keeps a batch-scheduled game on its field’s venue, and looks again when the batch moves it', async () => {
    const row = {
      opponent: { teamId: teamC },
      side: 'home',
      divisionId: f.divisionA,
      startAt: AT(10),
      externalId: { system: 'otherLeague', id: 'field-batch-1' }
    }
    const made = await request('POST', `/teams/${f.teamA}/games`, {
      games: [row]
    })
    const id = made.results[0].gameId as string
    await f.h.db
      .updateTable('games')
      .set({ field_id: FIELD, field_size: '50/70', venue: 'Example Park' })
      .where('id', '=', id)
      .execute()
    const other = (
      await propose({
        fieldId: FIELD,
        fieldSize: '50/70',
        startAt: AT(14),
        endAt: AT(16)
      })
    ).gameId as string
    const venue = await request('POST', `/teams/${f.teamA}/games`, {
      games: [{ ...row, venue: 'Somewhere Else' }]
    })
    expect(venue.results[0].result).equals('error')
    expect(venue.results[0].error.message).includes('Clear the field')
    const moved = await request('POST', `/teams/${f.teamA}/games`, {
      games: [{ ...row, startAt: AT(13) }]
    })
    expect(moved.results[0].result).equals('updated')
    expect(await warningKinds(other)).deep.equals(['conflict'])
    // Had the Auto-Scheduler published it, a batch cancellation tells the
    // league's admins, and a rescheduled game can't be brought back.
    await f.h.db
      .insertInto('schedule_previews')
      .values({
        id: 'spv_batch',
        league_id: f.leagueA,
        created_by: userIdOfGumbo(101),
        mode: 'full',
        input: '{}'
      })
      .execute()
    await f.h.db
      .updateTable('games')
      .set({ schedule_preview_id: 'spv_batch' })
      .where('id', '=', id)
      .execute()
    const cancelled = await request('POST', `/teams/${f.teamA}/games`, {
      games: [{ ...row, startAt: AT(13), status: 'cancelled' }]
    })
    expect(cancelled.results[0].status).equals('cancelled')
    const notices = await f.h.db
      .selectFrom('notification_events')
      .select(['metadata', 'recorded_recipients'])
      .where('source_type', '=', 'scheduleNeedsAttention')
      .execute()
    expect(notices.length).equals(1)
    expect(notices[0].metadata).include({
      leagueId: f.leagueA,
      previewId: 'spv_batch'
    })
    expect(notices[0].recorded_recipients).include(userIdOfGumbo(101))
    await f.h.db
      .updateTable('games')
      .set({ cancellation_reason: 'rescheduled' })
      .where('id', '=', id)
      .execute()
    const restored = await request('POST', `/teams/${f.teamA}/games`, {
      games: [{ ...row, startAt: AT(13), status: 'scheduled' }]
    })
    expect(restored.results[0].result).equals('error')
    expect(restored.results[0].error.message).equals(
      'A withdrawn game cannot be restored'
    )
  })
  it('names the field a game is on in its info, at the field’s pin, and none on a game without one', async () => {
    const onField = (await propose({ fieldId: FIELD, fieldSize: '50/70' }))
      .gameId as string
    const info = await request('GET', `/events/${onField}/info`)
    expect(info).include({
      venue: 'Example Park',
      address: '1 Example Way, Demo City'
    })
    expect(info.field).deep.equals({
      id: FIELD,
      name: 'Field 1',
      size: '50/70',
      latitude: 40.021,
      longitude: -75.221,
      byVenue: false
    })
    // Field 2 has no pin: it is at the venue's point.
    const single = (
      await propose({ fieldId: SINGLE, startAt: AT(14), endAt: AT(16) })
    ).gameId as string
    expect((await request('GET', `/events/${single}/info`)).field).deep.equals({
      id: SINGLE,
      name: 'Field 2',
      size: '60/90',
      latitude: 40.02,
      longitude: -75.22,
      byVenue: false
    })
    const plain = (await propose({ startAt: AT(18), endAt: AT(20) }))
      .gameId as string
    expect(await request('GET', `/events/${plain}/info`)).not.property('field')
  })

  describe('a venue’s owners’ bookings first on its fields', () => {
    const GROUNDS = 'ven_grounds'
    const DIAMOND = 'fld_grounds'
    /** Saturdays 8:00 AM to 6:00 PM: the field's own times. */
    const SATURDAYS = [
      {
        from: '0001-01-01',
        hours: [{ weekday: 6, start: '08:00', end: '18:00' }]
      }
    ]
    /** The same Saturdays widened to 9:00 PM. */
    const WIDENED = [
      {
        from: '0001-01-01',
        hours: [{ weekday: 6, start: '08:00', end: '21:00' }]
      }
    ]
    let teamD: string
    beforeEach(async () => {
      const created = await request(
        'POST',
        '/teams',
        {
          name: 'Demo Herons',
          idempotencyKey: 'fields-team-d',
          locality: demoLocality,
          parent: { kind: 'division', id: f.divisionB }
        },
        102
      )
      teamD = created.id
      for (const id of [f.teamB, teamD])
        await f.h.db
          .insertInto('division_teams')
          .values({ division_id: f.divisionB, team_id: id, active: true })
          .onConflict(oc => oc.columns(['division_id', 'team_id']).doNothing())
          .execute()
      // Demo Grounds: in the registry, claimed by nobody yet.
      await f.h.db
        .insertInto('venues')
        .values({
          id: GROUNDS,
          google_place_id: 'place-grounds',
          name: 'Demo Grounds',
          address: '3 Example Way, Demo City',
          latitude: 40.04,
          longitude: -75.24,
          timezone: 'America/New_York',
          default_windows: JSON.stringify(SATURDAYS),
          default_hours: JSON.stringify(SATURDAYS[0].hours)
        })
        .execute()
      await f.h.db
        .insertInto('venue_fields')
        .values({
          id: DIAMOND,
          venue_id: GROUNDS,
          name: 'Field 1',
          sizes: ['50/70']
        })
        .execute()
    })
    /** A game of leagueB's division between its two teams, as its admin. */
    const proposeB = async (game: Partial<GameIntent>): Promise<any> =>
      await request(
        'POST',
        '/game-requests',
        {
          sender: { kind: 'division', id: f.divisionB },
          game: intent({
            homeTeamId: f.teamB,
            awayTeamId: teamD,
            divisionId: f.divisionB,
            fieldId: DIAMOND,
            fieldSize: '50/70',
            ...game
          }),
          idempotencyKey: `fields-${++key}`
        },
        102
      )
    const onGrounds = async (game: Partial<GameIntent> = {}): Promise<string> =>
      (await propose({ fieldId: DIAMOND, fieldSize: '50/70', ...game }))
        .gameId as string
    /** A game's stored warnings. */
    const told = async (
      id: string
    ): Promise<
      Array<{ kind: string; other_ref: string; other_later: boolean }>
    > =>
      await f.h.db
        .selectFrom('game_field_warnings')
        .select(['kind', 'other_ref', 'other_later'])
        .where('game_id', '=', id)
        .orderBy('kind')
        .orderBy('other_ref')
        .execute()
    /** The field-warning notices sent about a game. */
    const noticesOf = async (id: string): Promise<unknown[]> =>
      await f.h.db
        .selectFrom('notification_events')
        .select('id')
        .where('source_type', '=', 'fieldWarning')
        .where(sql<boolean>`metadata->>'gameId' = ${id}`)
        .execute()
    const claimOf = async (league: string): Promise<string> =>
      (
        await f.h.db
          .selectFrom('venue_claims')
          .select('id')
          .where('venue_id', '=', GROUNDS)
          .where('league_id', '=', league)
          .executeTakeFirstOrThrow()
      ).id
    /** leagueA's claim on the grounds, approved by a site administrator. */
    const ownedByA = async (): Promise<void> => {
      await request('POST', `/venues/${GROUNDS}/claims`, {
        leagueId: f.leagueA
      })
      await request(
        'POST',
        `/venues/${GROUNDS}/claims/${await claimOf(f.leagueA)}/decisions`,
        { decision: 'approve' },
        105
      )
    }
    const copyPath = (league: string): string =>
      `/leagues/${league}/fields/${DIAMOND}/league-hours`
    const rowOf = async (league: string): Promise<unknown> =>
      (
        await f.h.db
          .selectFrom('league_field_windows')
          .select('windows')
          .where('league_id', '=', league)
          .where('field_id', '=', DIAMOND)
          .executeTakeFirst()
      )?.windows

    it('books each league’s game over the other’s until a claim gives one priority, following each claim write', async () => {
      const a = await onGrounds()
      const b = (await proposeB({})).gameId as string
      const each = async (): Promise<unknown[]> => [
        (await told(a)).map(row => [row.kind, row.other_ref]),
        (await told(b)).map(row => [row.kind, row.other_ref])
      ]
      // No league owns the venue: each league's game is booked over the other's.
      const both = [[['bookedOver', b]], [['bookedOver', a]]]
      expect(await each()).deep.equals(both)
      // A first claim still waiting gives no priority.
      await request('POST', `/venues/${GROUNDS}/claims`, {
        leagueId: f.leagueA
      })
      expect(await each()).deep.equals(both)
      // Approved, the owner's game is booked over nothing; the other's still is.
      await request(
        'POST',
        `/venues/${GROUNDS}/claims/${await claimOf(f.leagueA)}/decisions`,
        { decision: 'approve' },
        105
      )
      // The owner's warning is kept, silent, with its order.
      expect(await each()).deep.equals(both)
      expect(await gameFieldWarnings(f.h.db, a, f.clock)).deep.equals([])
      expect(
        (await gameFieldWarnings(f.h.db, b, f.clock)).map(w => w.message)
      ).deep.equals([
        'Booked over Demo League A’s game: no free time was left.'
      ])
      // The claim ended, the former owner's game is booked over again,
      // worded as before: B's game was proposed onto it.
      await request(
        'DELETE',
        `/venues/${GROUNDS}/claims/${await claimOf(f.leagueA)}`
      )
      expect(await each()).deep.equals(both)
      expect(
        (await gameFieldWarnings(f.h.db, a, f.clock)).map(w => w.message)
      ).deep.equals(['Demo League B booked a game over this one.'])
    })

    it('stores the owners’ times once for a league that does not own the field, keeps them as the owners change theirs, and refuses a caller outside the league', async () => {
      await ownedByA()
      const answers = await Promise.all([
        request('POST', copyPath(f.leagueB), undefined, 102),
        request('POST', copyPath(f.leagueB), undefined, 102)
      ])
      expect(
        answers
          .map(answer => answer.stored as boolean)
          .sort((x, y) => Number(x) - Number(y))
      ).deep.equals([false, true])
      for (const answer of answers)
        expect(answer).deep.include({
          fieldId: DIAMOND,
          windows: SATURDAYS,
          blackouts: [],
          timedBlackouts: [],
          usesFieldTimes: false
        })
      expect(
        await f.h.db
          .selectFrom('league_field_windows')
          .select('league_id')
          .where('field_id', '=', DIAMOND)
          .execute()
      ).deep.equals([{ league_id: f.leagueB }])
      // The owners narrow their Saturdays: the copy is the league's own.
      await request('PUT', `/venues/${GROUNDS}/fields/${DIAMOND}`, {
        hours: [{ weekday: 6, start: '09:00', end: '12:00' }]
      })
      expect(await rowOf(f.leagueB)).deep.equals(SATURDAYS)
      expect(
        await request('POST', copyPath(f.leagueB), undefined, 102)
      ).deep.include({ windows: SATURDAYS, stored: false })
      await request('POST', copyPath(f.leagueB), undefined, 103, 403)
      // The owner keeps the field's times: nothing is stored for it.
      expect(await request('POST', copyPath(f.leagueA))).deep.equals({
        fieldId: DIAMOND,
        windows: null,
        blackouts: [],
        timedBlackouts: [],
        stored: false,
        usesFieldTimes: true
      })
      expect(await rowOf(f.leagueA)).equals(undefined)
    })

    it('says an owner’s later proposal booked a game over another league’s, and a co-owner’s overlap is a conflict', async () => {
      await ownedByA()
      const b = (await proposeB({})).gameId as string
      // leagueA's game waits for leagueB's team to agree.
      const pending = await propose({
        fieldId: DIAMOND,
        fieldSize: '50/70',
        awayTeamId: f.teamB
      })
      expect(pending.status).equals('pending')
      expect(
        (await told(b)).map(row => [row.kind, row.other_later])
      ).deep.equals([['bookedOver', true]])
      const info = await request('GET', `/events/${b}/info`, undefined, 102)
      expect(info.fieldWarnings).deep.equals([
        {
          kind: 'conflict',
          message: 'Demo League A booked a game over this one.'
        }
      ])
      const notices = (await noticesOf(b)).length
      expect(notices).equals(1)
      // leagueB co-owns the grounds: the overlap is a conflict, told before.
      await f.h.db
        .insertInto('venue_claims')
        .values({
          id: 'vcl_groundsB',
          venue_id: GROUNDS,
          league_id: f.leagueB,
          kind: 'coOwner',
          requested_by: userIdOfGumbo(102),
          status: 'approved',
          requested_at: new Date(),
          approves_at: new Date(Date.now() + 1000),
          decided_at: new Date()
        })
        .execute()
      await refreshFieldWarnings(f.h.db, [DIAMOND], f.clock)
      expect((await told(b)).map(row => row.kind)).deep.equals(['conflict'])
      expect(await noticesOf(b)).length(notices)
    })

    it('reads a widened copy as narrowing once its league co-owns the venue, its game’s warning changing kind with no notice', async () => {
      await ownedByA()
      await request('POST', copyPath(f.leagueB), undefined, 102)
      await request(
        'PUT',
        `/leagues/${f.leagueB}/fields/${DIAMOND}/league-hours`,
        {
          windows: WIDENED,
          blackouts: [],
          timedBlackouts: [],
          usesFieldTimes: false
        },
        102
      )
      const late = (await proposeB({ startAt: AT(19), endAt: AT(20) }))
        .gameId as string
      expect(await told(late)).deep.equals([
        { kind: 'outsideOwnerTimes', other_ref: '', other_later: false }
      ])
      expect(
        (await gameFieldWarnings(f.h.db, late, f.clock)).map(w => w.message)
      ).deep.equals([
        'Outside Demo League A’s times for Field 1 at Demo Grounds.'
      ])
      expect(await noticesOf(late)).length(1)
      // A save opened while it kept the field's times is refused now.
      await request(
        'PUT',
        `/leagues/${f.leagueB}/fields/${DIAMOND}/league-hours`,
        {
          windows: WIDENED,
          blackouts: [],
          timedBlackouts: [],
          usesFieldTimes: true
        },
        102,
        409
      )
      await request(
        'POST',
        `/venues/${GROUNDS}/claims`,
        { leagueId: f.leagueB },
        102
      )
      await request(
        'POST',
        `/venues/${GROUNDS}/claims/${await claimOf(f.leagueB)}/decisions`,
        { decision: 'approve' }
      )
      expect(await rowOf(f.leagueB)).deep.equals(WIDENED)
      expect(await told(late)).deep.equals([
        { kind: 'outsideAvailability', other_ref: '', other_later: false }
      ])
      expect(await noticesOf(late)).length(1)
    })

    it('reads a league’s widened copy as narrowing once it files a venue’s first claim, telling its game’s staff once', async () => {
      // No league owns the grounds: a league's copy is its own times.
      expect(
        await request('POST', copyPath(f.leagueB), undefined, 102)
      ).deep.include({
        windows: SATURDAYS,
        stored: true,
        usesFieldTimes: false
      })
      await request(
        'PUT',
        `/leagues/${f.leagueB}/fields/${DIAMOND}/league-hours`,
        { windows: WIDENED, blackouts: [], timedBlackouts: [] },
        102
      )
      const late = (await proposeB({ startAt: AT(19), endAt: AT(20) }))
        .gameId as string
      expect(await told(late)).deep.equals([])
      await request(
        'POST',
        `/venues/${GROUNDS}/claims`,
        { leagueId: f.leagueB },
        102
      )
      expect(await rowOf(f.leagueB)).deep.equals(WIDENED)
      expect((await told(late)).map(row => row.kind)).deep.equals([
        'outsideAvailability'
      ])
      expect(await noticesOf(late)).length(1)
      await refreshFieldWarnings(f.h.db, [DIAMOND], f.clock)
      expect(await noticesOf(late)).length(1)
    })

    it('saves a league’s times behind a claim write holding the venue, holding none of the league’s keys while it waits', async () => {
      // A claim's end holds the venue's key, then takes the league's setup
      // key to list its chosen fields: a save that held the league's keys
      // while it waited for the venue's would deadlock with it.
      await ownedByA()
      await request('POST', copyPath(f.leagueB), undefined, 102)
      const name = String(
        (
          await sql<{
            name: string
          }>`select current_database() as name`.execute(f.h.db)
        ).rows[0].name
      )
      const holder = new Client({ connectionString: testDatabaseUrlOf(name) })
      const prober = new Client({ connectionString: testDatabaseUrlOf(name) })
      await holder.connect()
      await prober.connect()
      try {
        await holder.query('begin')
        await holder.query(
          'select pg_advisory_xact_lock(hashtextextended($1, 0))',
          [`venue:${GROUNDS}`]
        )
        const save = request(
          'PUT',
          `/leagues/${f.leagueB}/fields/${DIAMOND}/league-hours`,
          {
            windows: WIDENED,
            blackouts: [],
            timedBlackouts: [],
            usesFieldTimes: false
          },
          102
        )
        save.catch(() => undefined)
        const waits = async (): Promise<boolean> =>
          (
            await prober.query<{ waiting: boolean }>(
              `select exists(select 1 from pg_locks
                where locktype = 'advisory' and not granted
                  and database = (select oid from pg_database where datname = current_database())
                  and ((classid::bigint << 32) | objid::bigint) = hashtextextended($1, 0)
              ) as waiting`,
              [`venue:${GROUNDS}`]
            )
          ).rows[0].waiting
        const deadline = Date.now() + 10000
        while (!(await waits())) {
          if (Date.now() > deadline)
            throw new Error('The save never waited for the venue’s key')
          await new Promise(resolve => setTimeout(resolve, 20))
        }
        await prober.query('begin')
        for (const key of [
          `schedule-league:${f.leagueB}`,
          `schedule-setup:${f.leagueB}`
        ])
          expect(
            (
              await prober.query<{ free: boolean }>(
                'select pg_try_advisory_xact_lock(hashtextextended($1, 0)) as free',
                [key]
              )
            ).rows[0].free,
            key
          ).equals(true)
        await prober.query('rollback')
        await holder.query('commit')
        await save
        expect(await rowOf(f.leagueB)).deep.equals(WIDENED)
      } finally {
        await holder.end()
        await prober.end()
      }
    })

    it('refreshes the warnings of 5 games booked over and of 50 in as many statements, probing the told warnings by game', async () => {
      await ownedByA()
      const db = f.h.db
      /** leagueB's teams, made once. */
      const teams: string[] = []
      for (let i = 0; i < 20; i++) {
        const id = `tem_groundsB${i}`
        await db
          .insertInto('teams')
          .values({ id, name: `Demo Grounds ${i}` })
          .execute()
        await db
          .insertInto('division_teams')
          .values({ division_id: f.divisionB, team_id: id, active: true })
          .execute()
        teams.push(id)
      }
      let field = 0
      /**
       * `count` of leagueB's games among `teamCount` of its teams on a field
       * of their own, each with leagueA's game over it, and the statements
       * leagueA's publish's refresh of them sends.
       */
      const sent = async (
        count: number,
        teamCount: number,
        mode: 'record' | 'notify'
      ): Promise<number> => {
        const fieldId = `fld_groundsCount${++field}`
        await db
          .insertInto('venue_fields')
          .values({
            id: fieldId,
            venue_id: GROUNDS,
            name: `Field ${field + 1}`,
            sizes: ['50/70']
          })
          .execute()
        const ownGames: string[] = []
        for (let i = 0; i < count; i++) {
          const start = new Date(Date.parse(AT(9)) + i * 7 * 86400000)
          const end = new Date(+start + 2 * 3600000)
          for (const [id, division, home, away] of [
            [
              `gam_groundsB${field}_${i}`,
              f.divisionB,
              teams[(2 * i) % teamCount],
              teams[(2 * i + 1) % teamCount]
            ],
            [`gam_groundsA${field}_${i}`, f.divisionA, f.teamA, teamC]
          ])
            await db
              .insertInto('games')
              .values({
                id,
                home_team_id: home,
                away_team_id: away,
                division_id: division,
                start_at: start,
                end_at: end,
                timezone: 'America/New_York',
                venue: 'Demo Grounds',
                status: 'scheduled',
                field_id: fieldId,
                field_size: '50/70'
              })
              .execute()
          ownGames.push(`gam_groundsA${field}_${i}`)
        }
        const { sent } = await recordStatements(async () => {
          await refreshFieldWarnings(
            db,
            [fieldId],
            f.clock,
            ownGames,
            mode,
            mode === 'record' ? f.leagueA : null
          )
        })
        const stored = await db
          .selectFrom('game_field_warnings')
          .innerJoin('games', 'games.id', 'game_field_warnings.game_id')
          .select(['game_field_warnings.kind', 'games.division_id'])
          .where('games.field_id', '=', fieldId)
          .execute()
        expect(stored).length(count)
        for (const row of stored)
          expect([row.kind, row.division_id]).deep.equals([
            'bookedOver',
            f.divisionB
          ])
        return sent.length
      }
      for (const mode of ['record', 'notify'] as const)
        expect(await sent(50, 20, mode), mode).equals(await sent(5, 2, mode))
      // Other fields' games holding 5,000 told warnings.
      await sql`insert into games (id, home_team_id, away_team_id, division_id, start_at, end_at, timezone, status, field_id, field_size)
        select 'gam_groundsBulk' || i, ${f.teamA}, ${teamC}, ${f.divisionA},
          ${AT(9)}::timestamptz - make_interval(days => i), ${AT(11)}::timestamptz - make_interval(days => i),
          'America/New_York', 'scheduled', ${FIELD}, '50/70'
        from generate_series(1, 5000) as i`.execute(db)
      await sql`insert into game_field_warnings (game_id, kind, other_ref)
        select 'gam_groundsBulk' || i, 'conflict', 'gam_groundsBulk0'
        from generate_series(1, 5000) as i`.execute(db)
      await sql`analyze games, game_field_warnings`.execute(db)
      const refreshed = `fld_groundsCount${field + 1}`
      await sent(5, 2, 'notify')
      const { sent: statements } = await recordStatements(async () => {
        await refreshFieldWarnings(db, [refreshed], f.clock)
      })
      const read = statements.find(statement =>
        statement.text.includes('from "game_field_warnings" as "w"')
      )
      expect(read, 'the refresh’s games read').not.equals(undefined)
      const name = String(
        (
          await sql<{
            name: string
          }>`select current_database() as name`.execute(db)
        ).rows[0].name
      )
      const client = new Client({ connectionString: testDatabaseUrlOf(name) })
      await client.connect()
      try {
        const plan = (
          await client.query(`explain ${read!.text}`, [...read!.values])
        ).rows
          .map(row => String(row['QUERY PLAN']))
          .join('\n')
        expect(plan).includes('Index Cond: (game_id = games.id)')
        expect(plan).not.includes('hashed SubPlan')
      } finally {
        await client.end()
      }
    })
  })
})

describe('an owner’s and another league’s builds on one field', function () {
  this.timeout(600000)
  let w: SchedulerWorld | undefined
  afterEach(async () => {
    await w?.close()
    w = undefined
  })
  const actor = { userId: userIdOfGumbo(101), isAdmin: false, scopes: [] }
  /** 10:00 AM in New York on a Saturday in April, daylight time. */
  const TEN = (date: string): string => `${date}T14:00:00.000Z`
  const NOON_THIRTY = (date: string): string => `${date}T15:30:00.000Z`
  let leagueC = ''
  let divisionC = ''
  /**
   * The scheduler world, with leagueB's division holding the Owls, who play in
   * both leagues, and Demo League C, whose division holds two teams of its own.
   * The Visitors no longer compete, so every game leagueA builds is its own.
   */
  const world = async (): Promise<SchedulerWorld> => {
    w = await schedulerWorld()
    const { f, teams } = w.fx
    const db = f.h.db
    await db
      .insertInto('division_teams')
      .values({ division_id: f.divisionB, team_id: teams.Owls, active: true })
      .execute()
    await db
      .updateTable('division_teams')
      .set({ active: false })
      .where('division_id', '=', f.divisionA)
      .where('team_id', '=', teams.Visitors)
      .execute()
    leagueC = 'lea_ownersFirstC'
    divisionC = 'sea_ownersFirstC'
    await sql`insert into leagues (id, name) values (${leagueC}, 'Demo League C')`.execute(
      db
    )
    await sql`insert into divisions (id, league_id, name, year, starts_on, ends_on)
      values (${divisionC}, ${leagueC}, 'Demo Spring', 2027, '2027-03-01', '2027-07-31')`.execute(
      db
    )
    for (const team of ['tem_ownersFirstC1', 'tem_ownersFirstC2']) {
      await db
        .insertInto('teams')
        .values({ id: team, name: `Demo ${team.slice(-2)}` })
        .execute()
      await db
        .insertInto('division_teams')
        .values({ division_id: divisionC, team_id: team, active: true })
        .execute()
    }
    return w
  }
  /** A game of another league on Field 1, written as its league wrote it. */
  const otherGame = async (
    id: string,
    division: string,
    home: string,
    away: string,
    date: string
  ): Promise<string> => {
    await w!.fx.f.h.db
      .insertInto('games')
      .values({
        id,
        home_team_id: home,
        away_team_id: away,
        division_id: division,
        start_at: new Date(TEN(date)),
        end_at: new Date(NOON_THIRTY(date)),
        timezone: 'America/New_York',
        status: 'scheduled',
        field_id: w!.fieldId,
        field_size: '50/70'
      })
      .execute()
    return id
  }
  const coOwnedByC = async (): Promise<void> => {
    await w!.fx.f.h.db
      .insertInto('venue_claims')
      .values({
        id: 'vcl_ownersFirstC',
        venue_id: w!.venueId,
        league_id: leagueC,
        kind: 'coOwner',
        requested_by: userIdOfGumbo(105),
        status: 'approved',
        requested_at: new Date(),
        approves_at: new Date(Date.now() + 1000),
        decided_at: new Date()
      })
      .execute()
  }
  /** divisionA's Saturdays from `startsOn` to `endsOn`, `start` to `end`. */
  const saturdays = async (
    startsOn: string,
    endsOn: string,
    start: string,
    end: string
  ): Promise<void> => {
    const set = await w!.call(
      101,
      'PUT',
      `/divisions/${w!.fx.f.divisionA}/schedule-settings`,
      {
        ...DIVISION_A_SETTINGS,
        startsOn,
        endsOn,
        windows: [{ from: startsOn, hours: [{ weekday: 6, start, end }] }],
        fieldIds: [w!.fieldId]
      }
    )
    expect(set.status, JSON.stringify(set.body)).lessThan(300)
  }
  const build = async (): Promise<SchedulePreview> => {
    const built = await w!.call<SchedulePreview>(
      101,
      'POST',
      `/leagues/${w!.fx.f.leagueA}/schedule-previews/preparations`,
      { supportsRunInput: true, mode: 'full', existing: 'workAround' }
    )
    expect(built.status, JSON.stringify(built.body)).equals(201)
    return built.body
  }
  const publish = async (
    preview: SchedulePreview
  ): Promise<{ status: number; body: unknown }> =>
    await w!.call(
      101,
      'POST',
      `/schedule-previews/${preview.id}/publications`,
      {
        option: 0,
        supportsScheduleSend: true
      }
    )
  /** The built games overlapping 10:00 to 11:30 AM on `date`. */
  const at = (
    preview: SchedulePreview,
    date: string
  ): SchedulePreview['options'][number]['games'] =>
    preview.options[0].games.filter(
      game =>
        game.fieldId === w!.fieldId &&
        Date.parse(game.startAt) < Date.parse(NOON_THIRTY(date)) &&
        Date.parse(TEN(date)) < Date.parse(game.endAt)
    )
  const told = async (
    id: string
  ): Promise<
    Array<{ kind: string; other_ref: string; other_later: boolean }>
  > =>
    await w!.fx.f.h.db
      .selectFrom('game_field_warnings')
      .select(['kind', 'other_ref', 'other_later'])
      .where('game_id', '=', id)
      .execute()
  const noticesOf = async (ids: string[]): Promise<unknown[]> =>
    ids.length === 0
      ? []
      : await w!.fx.f.h.db
          .selectFrom('notification_events')
          .select('id')
          .where('source_type', '=', 'fieldWarning')
          .where(sql<string>`metadata->>'gameId'`, 'in', ids)
          .execute()
  /** leagueA's published games on Field 1 at 10:00 AM on `date`. */
  const publishedAt = async (date: string): Promise<string[]> =>
    (
      await w!.fx.f.h.db
        .selectFrom('games')
        .select('id')
        .where('division_id', '=', w!.fx.f.divisionA)
        .where('field_id', '=', w!.fieldId)
        .where('start_at', '=', new Date(TEN(date)))
        .execute()
    ).map(row => row.id)

  it('places the owner’s game over another league’s but never a co-owner’s or a shared team’s, refuses a publish over a co-owner’s, and tells the other league once', async () => {
    const { f, teams } = (await world()).fx
    // Two Saturday hours: leagueB's game, with the Owls, in the first;
    // co-owner leagueC's in the second.
    const b = await otherGame(
      'gam_ownersFirstB',
      f.divisionB,
      teams.Owls,
      f.teamB,
      '2027-04-17'
    )
    await coOwnedByC()
    await otherGame(
      'gam_ownersFirstC',
      divisionC,
      'tem_ownersFirstC1',
      'tem_ownersFirstC2',
      '2027-04-24'
    )
    await saturdays('2027-04-17', '2027-04-24', '10:00', '11:30')
    const built = await build()
    const over = at(built, '2027-04-17')
    expect(over).length(1)
    expect([over[0].homeTeamId, over[0].awayTeamId]).not.include(teams.Owls)
    expect(at(built, '2027-04-24')).deep.equals([])
    // A co-owner's game booked into that hour since: the publish is refused.
    const late = await otherGame(
      'gam_ownersFirstLateC',
      divisionC,
      'tem_ownersFirstC1',
      'tem_ownersFirstC2',
      '2027-04-17'
    )
    expect((await publish(built)).status).equals(409)
    await f.h.db.deleteFrom('games').where('id', '=', late).execute()
    const published = await publish(built)
    expect(published.status, JSON.stringify(published.body)).lessThan(300)
    const own = await publishedAt('2027-04-17')
    expect(own).length(1)
    expect(await told(own[0])).deep.equals([])
    expect(await told(b)).deep.equals([
      { kind: 'bookedOver', other_ref: own[0], other_later: true }
    ])
    const info = await w!.call<{ fieldWarnings: unknown[] }>(
      102,
      'GET',
      `/events/${b}/info`
    )
    expect(info.body.fieldWarnings).deep.equals([
      {
        kind: 'conflict',
        message: 'Demo League A booked a game over this one.'
      }
    ])
    // leagueB's staff are told once; nobody is told of leagueA's game.
    expect(await noticesOf([b])).length(1)
    expect(await noticesOf(own)).length(0)
    await refreshFieldWarnings(f.h.db, [w!.fieldId], f.clock)
    expect(await noticesOf([b])).length(1)
  })

  it('builds a league that does not own the field around the owners’ games while free time remains, over one when none does, and publishes it', async () => {
    const { f } = (await world()).fx
    // leagueA leaves Example Park; leagueC owns it.
    const claim = (
      await f.h.db
        .selectFrom('venue_claims')
        .select('id')
        .where('venue_id', '=', w!.venueId)
        .where('league_id', '=', f.leagueA)
        .executeTakeFirstOrThrow()
    ).id
    const left = await w!.call(
      101,
      'DELETE',
      `/venues/${w!.venueId}/claims/${claim}`
    )
    expect(left.status, JSON.stringify(left.body)).lessThan(300)
    await coOwnedByC()
    const c = await otherGame(
      'gam_ownersFirstC',
      divisionC,
      'tem_ownersFirstC1',
      'tem_ownersFirstC2',
      '2027-04-17'
    )
    // leagueA's copy of the owners' times, its Saturdays widened to 9:00 PM.
    const copy = await w!.call<{
      windows: Array<{
        hours: Array<{ weekday: number; start: string; end: string }>
      }>
      blackouts: string[]
      timedBlackouts: unknown[]
      stored: boolean
    }>(101, 'POST', `/leagues/${f.leagueA}/fields/${w!.fieldId}/league-hours`)
    expect(copy.body.stored).equals(true)
    const widened = await w!.call(
      101,
      'PUT',
      `/leagues/${f.leagueA}/fields/${w!.fieldId}/league-hours`,
      {
        windows: copy.body.windows.map(window => ({
          ...window,
          hours: window.hours.map(hours =>
            hours.weekday === 6 ? { ...hours, end: '21:00' } : hours
          )
        })),
        blackouts: copy.body.blackouts,
        timedBlackouts: copy.body.timedBlackouts,
        usesFieldTimes: false
      }
    )
    expect(widened.status, JSON.stringify(widened.body)).lessThan(300)
    // Every Saturday from April 17: free time is left for every game.
    await saturdays('2027-04-17', '2027-07-31', '08:00', '18:00')
    expect(at(await build(), '2027-04-17')).deep.equals([])
    // One Saturday hour, the owners': none is left. The build gives every
    // team the same count, and the one game that raises it, between the two
    // teams G1 and the second game leave out, goes over leagueC's.
    await saturdays('2027-04-17', '2027-04-17', '10:00', '11:30')
    const built = await build()
    expect(at(built, '2027-04-17')).length(1)
    const published = await publish(built)
    expect(published.status, JSON.stringify(published.body)).lessThan(300)
    const own = await publishedAt('2027-04-17')
    expect(own).length(1)
    expect(await told(own[0])).deep.equals([
      { kind: 'bookedOver', other_ref: c, other_later: false }
    ])
    expect(
      (await gameFieldWarnings(f.h.db, own[0], f.clock)).map(w => w.message)
    ).deep.equals(['Booked over Demo League C’s game: no free time was left.'])
    expect(await told(c)).deep.equals([])
  })

  it('reads other leagues’ bookings for a build, its publish’s recheck and a practice build in as many statements on 6 fields of 3 venues as on 2 of 1', async () => {
    const { f } = (await world()).fx
    const db = f.h.db
    const ALL_DAY = Array.from({ length: 7 }, (_, weekday) => ({
      weekday,
      start: '00:00',
      end: '24:00'
    }))
    let fields: string[] = []
    let games = 0
    /** `venues` more venues of two fields each, and leagueB's games on them. */
    const grow = async (venues: number, total: number): Promise<void> => {
      for (let v = 0; v < venues; v++) {
        const venue = `ven_ownersFirstCount${fields.length}`
        await db
          .insertInto('venues')
          .values({
            id: venue,
            google_place_id: `place-${venue}`,
            name: `Demo Lot ${fields.length}`,
            latitude: 40.06,
            longitude: -75.26,
            timezone: 'America/New_York',
            default_windows: JSON.stringify([
              { from: '0001-01-01', hours: ALL_DAY }
            ]),
            default_hours: JSON.stringify(ALL_DAY)
          })
          .execute()
        for (const n of [1, 2]) {
          const id = `${venue.replace('ven_', 'fld_')}_${n}`
          await db
            .insertInto('venue_fields')
            .values({
              id,
              venue_id: venue,
              name: `Field ${n}`,
              sizes: ['50/70']
            })
            .execute()
          fields = [...fields, id]
        }
      }
      for (; games < total; games++) {
        const start = new Date(Date.parse(TEN('2027-04-17')) + games * 86400000)
        await db
          .insertInto('games')
          .values({
            id: `gam_ownersFirstCount${games}`,
            home_team_id: f.teamB,
            away_team_id: w!.fx.teams.Owls,
            division_id: f.divisionB,
            start_at: start,
            end_at: new Date(+start + 90 * 60000),
            timezone: 'America/New_York',
            status: 'scheduled',
            field_id: fields[games % fields.length],
            field_size: '50/70'
          })
          .execute()
      }
      const setup = await w!.call(
        101,
        'PUT',
        `/leagues/${f.leagueA}/schedule-setup`,
        { divisionIds: [f.divisionA], fieldIds: fields }
      )
      expect(setup.status, JSON.stringify(setup.body)).lessThan(300)
      const settings = await w!.call(
        101,
        'PUT',
        `/divisions/${f.divisionA}/schedule-settings`,
        { ...DIVISION_A_SETTINGS, fieldIds: fields }
      )
      expect(settings.status, JSON.stringify(settings.body)).lessThan(300)
      await db
        .insertInto('division_practice_settings')
        .values({
          division_id: f.divisionA,
          field_ids: fields,
          blocks: JSON.stringify([
            {
              from: '2027-04-12',
              until: '2027-04-25',
              hours: ALL_DAY.map(day => ({
                ...day,
                start: '16:00',
                end: '19:00'
              })),
              weekdayPractices: 1,
              weekendPractices: 0,
              practiceMinutes: 90,
              sameSlot: true,
              shareTeams: 0
            }
          ]),
          blackouts: []
        })
        .onConflict(oc =>
          oc.column('division_id').doUpdateSet({ field_ids: fields })
        )
        .execute()
    }
    /** The statements of a build's reads, its publish's recheck's, and a practice build's. */
    const counts = async (): Promise<number[]> => {
      const prepared = await recordStatements(
        async () =>
          await preparePreview(
            db,
            actor,
            f.leagueA,
            { mode: 'full', existing: 'workAround' },
            f.clock
          )
      )
      const row = await db
        .selectFrom('schedule_previews')
        .selectAll()
        .where('id', '=', prepared.result.id)
        .executeTakeFirstOrThrow()
      const recheck = await recordStatements(
        async () =>
          await currentHoldings(db, f.leagueA, snapshotOf(row), f.clock, [])
      )
      await discardPreparation(db, actor, prepared.result.id)
      const practices = await recordStatements(
        async () =>
          await preparePracticePreview(
            db,
            actor,
            f.leagueA,
            [f.divisionA],
            f.clock
          )
      )
      return [prepared.sent.length, recheck.sent.length, practices.sent.length]
    }
    await grow(1, 5)
    const few = await counts()
    await grow(2, 50)
    expect(fields).length(6)
    expect(await counts()).deep.equals(few)
  })
})
