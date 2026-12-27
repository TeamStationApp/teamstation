import { expect } from 'chai'
import { sql } from 'kysely'
import { afterEach, beforeEach, describe, it } from 'mocha'

import type { GameIntent } from '../../common/gameApprovals'
import { makeId } from '../../common/ids'
import { OPEN_SIDE_NAME } from '../../common/openSides'
import type { ClearReview } from '../../common/scheduleClearing'
import { userIdOfGumbo } from '../../common/userId'
import {
  actor,
  type GroupFixture,
  groupFixture
} from '../../test/groupFixtures'
import { clearSchedule } from '../autoScheduler/clear'
import { completionNotice } from '../notifications/completionNotice'
import { titleAndDescription } from '../notifications/requestInformation'
import {
  HOST_REPLACES,
  requireImmediateGameConsent,
  SIDE_CLEARED,
  withdrawFromGame
} from './gameApprovals'
import { pendingSchedule } from './pendingProjection'

/**
 * A proposal may leave a side open (`null`), and a later edit may give it a
 * team. In the fixture, 103 administers Demo Visitors (no division) and 102
 * Demo Eagles; 106 is made an administrator of Demo Regular with no team
 * role, and the two teams are its active members where a case says so.
 */
describe('scheduling a game with an open side', function () {
  this.timeout(120000)
  let f: GroupFixture
  beforeEach(async () => {
    f = await groupFixture()
    // As every open-sides suite: the division's roles reach its teams through
    // `division_team_parents`.
    await f.h.db
      .insertInto('system_settings')
      .values({ key: 'creation.hierarchyReady', value: true })
      .onConflict(oc => oc.column('key').doUpdateSet({ value: true }))
      .execute()
    await f.h.db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userIdOfGumbo(106),
        scope_type: 'division',
        scope_id: f.divisionA,
        role: 'admin'
      })
      .execute()
  })
  afterEach(async () => {
    await f?.h.close()
  })

  let keys = 0
  const intent = (
    homeTeamId: string | null,
    awayTeamId: string | null,
    divisionId: string | null = null
  ): GameIntent => ({
    homeTeamId,
    awayTeamId,
    divisionId,
    startAt: '2027-04-10T19:00:00.000Z',
    status: 'scheduled',
    venue: null,
    outsideTournament: null
  })
  const propose = async (
    user: number,
    sender: { kind: 'team' | 'division'; id: string },
    game: GameIntent,
    edit: { gameId: string; expected: string } | undefined = undefined
  ): Promise<Response> =>
    await f.h.request(
      'POST',
      '/game-requests',
      { sender, game, idempotencyKey: `open-sides-${++keys}`, ...edit },
      user
    )
  const sent = async (
    response: Response
  ): Promise<{ id: string; status: string; gameId: string | null }> => {
    const text = await response.text()
    expect(response.status, text).equals(201)
    return JSON.parse(text)
  }
  const refusal = async (
    response: Response,
    status: number
  ): Promise<string> => {
    const text = await response.text()
    expect(response.status, text).equals(status)
    return (
      (JSON.parse(text) as { message?: string; error?: string }).message ?? text
    )
  }
  const gameRow = async (id: string): Promise<any> =>
    await f.h.db
      .selectFrom('games')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirstOrThrow()
  const teamCount = async (): Promise<number> =>
    (await f.h.db.selectFrom('teams').select('id').execute()).length
  const scheduling = async (gameId: string, user: number): Promise<any> => {
    const response = await f.h.request(
      'GET',
      `/games/${gameId}/scheduling`,
      undefined,
      user
    )
    expect(response.status).equals(200)
    return await response.json()
  }
  const members = async (...teamIds: string[]): Promise<void> => {
    await f.h.db
      .insertInto('division_teams')
      .values(
        teamIds.map(teamId => ({
          team_id: teamId,
          division_id: f.divisionA,
          active: true
        }))
      )
      .execute()
  }
  const sidesOf = async (requestId: string): Promise<any[]> =>
    await f.h.db
      .selectFrom('group_request_sides')
      .select(['scope_type', 'scope_id', 'approved_by'])
      .where('request_id', '=', requestId)
      .execute()
  const insertGame = async (
    home: string | null,
    away: string | null,
    divisionId: string | null = null
  ): Promise<string> => {
    const id = makeId('game')
    await f.h.db
      .insertInto('games')
      .values({
        id,
        home_team_id: home,
        away_team_id: away,
        division_id: divisionId,
        start_at: new Date('2027-04-12T19:00:00.000Z'),
        timezone: 'UTC'
      })
      .execute()
    return id
  }
  /** The team page's game: Demo Visitors at home, the opponent open. */
  const teamPageGame = async (): Promise<string> => {
    const answer = await sent(
      await propose(
        103,
        { kind: 'team', id: f.standaloneTeam },
        intent(f.standaloneTeam, null)
      )
    )
    expect(answer.status).equals('accepted')
    return answer.gameId!
  }

  it('accepts a team page’s game with the opponent open at once, and creates no team', async () => {
    const before = await teamCount()
    const gameId = await teamPageGame()
    const row = await gameRow(gameId)
    expect([row.home_team_id, row.away_team_id]).deep.equals([
      f.standaloneTeam,
      null
    ])
    expect(await teamCount()).equals(before)
    // Its scheduling answer names the open side as every answer does.
    const state = await scheduling(gameId, 103)
    expect(state.game).deep.include({
      homeTeamId: f.standaloneTeam,
      awayTeamId: ''
    })
    expect(state).deep.include({ canPropose: true })
  })

  it('refuses a team page’s game whose own side is open, and one with both open', async () => {
    await refusal(
      await propose(
        103,
        { kind: 'team', id: f.standaloneTeam },
        intent(null, f.teamB)
      ),
      403
    )
    expect(
      await refusal(
        await propose(
          103,
          { kind: 'team', id: f.standaloneTeam },
          intent(null, null)
        ),
        400
      )
    ).includes('Choose at least one team, or send the game from its division')
    expect(await f.h.db.selectFrom('games').select('id').execute()).lengthOf(0)
  })

  it('asks only the named team of a division page’s game with one side open', async () => {
    const answer = await sent(
      await propose(
        106,
        { kind: 'division', id: f.divisionA },
        intent(f.teamB, null, f.divisionA)
      )
    )
    expect(answer.status).equals('pending')
    expect((await sidesOf(answer.id)).map(side => side.scope_id)).deep.equals([
      f.teamB
    ])
    // Pending, it is shown on the division's and the team's lists with TBD.
    const listed = await f.h.request(
      'GET',
      `/game-requests?scopeKind=division&scopeId=${f.divisionA}`,
      undefined,
      106
    )
    const rows = (await listed.json()) as any[]
    expect(rows[0].game).deep.include({ homeTeamId: f.teamB, awayTeamId: '' })
    const pending = await pendingSchedule(f.h.db, actor(102), new Date(), {
      teamId: f.teamB
    })
    expect(pending[0]).deep.include({
      homeTeamId: f.teamB,
      awayTeamId: '',
      awayTeamName: OPEN_SIDE_NAME,
      awayTeamExternal: true,
      awayLogoPath: null,
      affectedTeamIds: [f.teamB]
    })
    // The request's words name the open side TBD.
    const request = await f.h.db
      .selectFrom('group_requests')
      .selectAll()
      .where('id', '=', answer.id)
      .executeTakeFirstOrThrow()
    const words = await titleAndDescription(f.h.db, request)
    expect(words.title).includes(`${OPEN_SIDE_NAME} invited to game`)
    expect(await completionNotice(f.h.db, request.terms as never)).includes(
      `vs ${OPEN_SIDE_NAME}`
    )
    // The named team approves, and the game is published.
    const accepted = await f.h.request(
      'POST',
      `/game-requests/${answer.id}/accept`,
      {},
      102
    )
    expect(accepted.status).equals(200)
    const published = (await accepted.json()) as {
      status: string
      gameId: string
    }
    expect(published.status).equals('accepted')
    expect((await gameRow(published.gameId)).away_team_id).equals(null)
  })

  it('lets the division approve for an active member of a game with one side open', async () => {
    await members(f.standaloneTeam)
    const answer = await sent(
      await propose(
        106,
        { kind: 'division', id: f.divisionA },
        intent(null, f.standaloneTeam, f.divisionA)
      )
    )
    expect(answer.status).equals('accepted')
    const row = await gameRow(answer.gameId!)
    expect([row.home_team_id, row.away_team_id]).deep.equals([
      null,
      f.standaloneTeam
    ])
  })

  it('accepts a division’s game with both sides open on its own authority, and lets the division assign it', async () => {
    const before = await teamCount()
    const answer = await sent(
      await propose(
        106,
        { kind: 'division', id: f.divisionA },
        intent(null, null, f.divisionA)
      )
    )
    expect(answer.status).equals('accepted')
    expect(await sidesOf(answer.id)).deep.equals([])
    const gameId = answer.gameId!
    expect(await teamCount()).equals(before)
    // 106 administers neither side's team, and may still change it.
    const state = await scheduling(gameId, 106)
    expect(state.game).deep.include({ homeTeamId: '', awayTeamId: '' })
    expect(state).deep.include({
      canPropose: true,
      withdrawTeamIds: [],
      administeredTeamIds: []
    })
    await members(f.standaloneTeam)
    const assigned = await sent(
      await propose(
        106,
        { kind: 'division', id: f.divisionA },
        intent(f.standaloneTeam, null, f.divisionA),
        { gameId, expected: state.version }
      )
    )
    expect(assigned).deep.include({ status: 'accepted', gameId })
    const row = await gameRow(gameId)
    expect([row.home_team_id, row.away_team_id]).deep.equals([
      f.standaloneTeam,
      null
    ])
    expect((await scheduling(gameId, 106)).version).not.equals(state.version)
  })

  it('refuses a division administrator the scheduling of a named game of teams he does not administer', async () => {
    const gameId = await insertGame(f.teamB, f.standaloneTeam, f.divisionA)
    const response = await f.h.request(
      'GET',
      `/games/${gameId}/scheduling`,
      undefined,
      106
    )
    expect(response.status).equals(403)
  })

  it('assigns a team to the open side by an edit: same game, that team’s consent, published on approval', async () => {
    const gameId = await teamPageGame()
    const state = await scheduling(gameId, 103)
    const answer = await sent(
      await propose(
        103,
        { kind: 'team', id: f.standaloneTeam },
        intent(f.standaloneTeam, f.teamB),
        { gameId, expected: state.version }
      )
    )
    expect(answer).deep.include({ status: 'pending', gameId })
    const sides = await sidesOf(answer.id)
    const approved = new Map(
      sides.map(side => [side.scope_id, side.approved_by != null])
    )
    expect(Object.fromEntries(approved)).deep.equals({
      [f.standaloneTeam]: true,
      [f.teamB]: false
    })
    // Until Demo Eagles approves, the side stays open.
    expect((await gameRow(gameId)).away_team_id).equals(null)
    const accepted = await f.h.request(
      'POST',
      `/game-requests/${answer.id}/accept`,
      {},
      102
    )
    expect(accepted.status).equals(200)
    expect(await accepted.json()).deep.include({ status: 'accepted', gameId })
    const row = await gameRow(gameId)
    expect([row.home_team_id, row.away_team_id]).deep.equals([
      f.standaloneTeam,
      f.teamB
    ])
    const after = await scheduling(gameId, 103)
    expect(after.version).not.equals(state.version)
    expect(after.game.awayTeamId).equals(f.teamB)
  })

  it('asks a team of another division as any other, when a division names it for its open side, and makes no crossover', async () => {
    await members(f.standaloneTeam)
    await f.h.db
      .insertInto('division_teams')
      .values({ team_id: f.teamB, division_id: f.divisionB, active: true })
      .execute()
    const gameId = await insertGame(f.standaloneTeam, null, f.divisionA)
    const { version } = await scheduling(gameId, 106)
    const answer = await sent(
      await propose(
        106,
        { kind: 'division', id: f.divisionA },
        intent(f.standaloneTeam, f.teamB, f.divisionA),
        { gameId, expected: version }
      )
    )
    // The division speaks for a game of its own members alone.
    expect(answer).deep.include({ status: 'pending', gameId })
    expect(
      Object.fromEntries(
        (await sidesOf(answer.id)).map(side => [
          side.scope_id,
          side.approved_by != null
        ])
      )
    ).deep.equals({ [f.standaloneTeam]: false, [f.teamB]: false })
    for (const user of [102, 103])
      expect(
        (
          await f.h.request(
            'POST',
            `/game-requests/${answer.id}/accept`,
            {},
            user
          )
        ).status
      ).equals(200)
    expect(await gameRow(gameId)).deep.include({
      home_team_id: f.standaloneTeam,
      away_team_id: f.teamB,
      division_id: f.divisionA,
      cross_division_id: null,
      counts_in_both: false
    })
  })

  it('refuses to open a side of a crossover, which keeps both its divisions', async () => {
    const gameId = await insertGame(f.standaloneTeam, f.teamB, f.divisionA)
    await f.h.db
      .updateTable('games')
      .set({ cross_division_id: f.divisionB, counts_in_both: true })
      .where('id', '=', gameId)
      .execute()
    const { version } = await scheduling(gameId, 103)
    expect(
      await refusal(
        await propose(
          103,
          { kind: 'team', id: f.standaloneTeam },
          intent(f.standaloneTeam, null, f.divisionA),
          { gameId, expected: version }
        ),
        409
      )
    ).equals(SIDE_CLEARED)
    expect(await gameRow(gameId)).deep.include({
      away_team_id: f.teamB,
      cross_division_id: f.divisionB,
      counts_in_both: true
    })
  })

  it('refuses a host the replacing of a named team, a member of the division or not', async () => {
    // The host of a game with an open side administers neither team.
    const oneOpen: Array<[string | null, string | null]> = [
      [f.teamB, null],
      [null, f.teamB]
    ]
    for (const sides of oneOpen) {
      const gameId = await insertGame(sides[0], sides[1], f.divisionA)
      const before = await gameRow(gameId)
      const { version } = await scheduling(gameId, 106)
      const replaced = sides.map(id => (id == null ? null : f.standaloneTeam))
      const both = sides.map(id => (id == null ? f.teamA : f.standaloneTeam))
      for (const [home, away] of [replaced, both])
        expect(
          await refusal(
            await propose(
              106,
              { kind: 'division', id: f.divisionA },
              intent(home, away, f.divisionA),
              { gameId, expected: version }
            ),
            403
          )
        ).equals(HOST_REPLACES)
      expect(await gameRow(gameId)).deep.equals(before)
    }
    await members(f.teamB, f.standaloneTeam)
    const gameId = await insertGame(f.teamB, null, f.divisionA)
    const { version } = await scheduling(gameId, 106)
    await refusal(
      await propose(
        106,
        { kind: 'division', id: f.divisionA },
        intent(f.standaloneTeam, null, f.divisionA),
        { gameId, expected: version }
      ),
      403
    )
    expect((await gameRow(gameId)).status).equals('scheduled')
  })

  it('lets a host cancel a game with both sides open, on the division’s authority', async () => {
    const gameId = await insertGame(null, null, f.divisionA)
    const { version } = await scheduling(gameId, 106)
    const answer = await sent(
      await propose(
        106,
        { kind: 'division', id: f.divisionA },
        {
          ...intent(null, null, f.divisionA),
          startAt: '2027-04-12T19:00:00.000Z',
          status: 'cancelled'
        },
        { gameId, expected: version }
      )
    )
    expect(answer).deep.include({ status: 'accepted', gameId })
    expect((await gameRow(gameId)).status).equals('cancelled')
  })

  it('lists a waiting proposal with both sides open', async () => {
    const answer = await sent(
      await propose(
        106,
        { kind: 'division', id: f.divisionA },
        intent(f.teamB, null, f.divisionA)
      )
    )
    expect(answer.status).equals('pending')
    await f.h.db
      .updateTable('group_requests')
      .set({
        terms: sql`jsonb_set(terms, '{game,homeTeamId}', 'null'::jsonb)`
      })
      .where('id', '=', answer.id)
      .execute()
    const [pending] = await pendingSchedule(f.h.db, actor(106), new Date(), {
      divisionIds: [f.divisionA]
    })
    expect(pending).deep.include({
      homeTeamId: '',
      homeTeamName: OPEN_SIDE_NAME,
      awayTeamId: '',
      awayTeamName: OPEN_SIDE_NAME
    })
  })

  it('refuses an edit that clears a named side', async () => {
    const gameId = await insertGame(f.standaloneTeam, f.teamB)
    const state = await scheduling(gameId, 103)
    expect(
      await refusal(
        await propose(
          103,
          { kind: 'team', id: f.standaloneTeam },
          intent(f.standaloneTeam, null),
          { gameId, expected: state.version }
        ),
        409
      )
    ).includes(SIDE_CLEARED)
  })

  it('refuses to assign the open side once the game is under way', async () => {
    const gameId = await teamPageGame()
    const state = await scheduling(gameId, 103)
    await f.h.db
      .updateTable('games')
      .set({ status: 'inProgress' })
      .where('id', '=', gameId)
      .execute()
    expect(
      await refusal(
        await propose(
          103,
          { kind: 'team', id: f.standaloneTeam },
          intent(f.standaloneTeam, f.teamB),
          { gameId, expected: state.version }
        ),
        409
      )
    ).includes('Keep played games on their original teams')
  })

  it('says a withdrawn game stays on the team’s schedule while a side is open, and on both teams’ when none is', async () => {
    const open = await teamPageGame()
    const named = await insertGame(f.standaloneTeam, f.teamB)
    for (const [gameId, schedules] of [
      [open, "the team's schedule"],
      [named, "both teams' schedules"]
    ]) {
      await withdrawFromGame(f.h.db, actor(103), gameId, f.standaloneTeam)
      const { metadata } = await f.h.db
        .selectFrom('notification_events')
        .select('metadata')
        .where('source_type', '=', 'gameWithdrawal')
        .where('source_id', '=', gameId)
        .executeTakeFirstOrThrow()
      expect((metadata as { description: string }).description).equals(
        `The game remains on ${schedules} as canceled due to withdrawal. Scores, results and history are preserved.`
      )
    }
  })

  it('swaps a game with an open side: the named team and the open side exchange', async () => {
    const gameId = await teamPageGame()
    const state = await scheduling(gameId, 103)
    const answer = await sent(
      await propose(
        103,
        { kind: 'team', id: f.standaloneTeam },
        intent(null, f.standaloneTeam),
        { gameId, expected: state.version }
      )
    )
    expect(answer).deep.include({ status: 'accepted', gameId })
    const row = await gameRow(gameId)
    expect([row.home_team_id, row.away_team_id]).deep.equals([
      null,
      f.standaloneTeam
    ])
  })

  it('refuses a scorekeeper the swap of a game with an open side, and swaps a named game for him at once', async () => {
    // 104 keeps the score of Demo Visitors and may not schedule it.
    await f.h.db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userIdOfGumbo(104),
        scope_type: 'team',
        scope_id: f.standaloneTeam,
        role: 'scorekeeper'
      })
      .execute()
    const sender = { kind: 'team' as const, id: f.standaloneTeam }
    const openGame = await teamPageGame()
    const before = await gameRow(openGame)
    const open = await scheduling(openGame, 104)
    await refusal(
      await propose(104, sender, intent(null, f.standaloneTeam), {
        gameId: openGame,
        expected: open.version
      }),
      403
    )
    expect(await gameRow(openGame)).deep.equals(before)
    // Its administrator's swap is accepted.
    const swapped = await sent(
      await propose(103, sender, intent(null, f.standaloneTeam), {
        gameId: openGame,
        expected: open.version
      })
    )
    expect(swapped).deep.include({ status: 'accepted', gameId: openGame })
    expect((await gameRow(openGame)).home_team_id).equals(null)
    // The same scorekeeper's swap of a game with both teams named.
    const named = await insertGame(f.standaloneTeam, f.teamB)
    const state = await scheduling(named, 104)
    expect(state.canSwap).equals(true)
    const answer = await sent(
      await propose(
        104,
        sender,
        {
          ...intent(f.teamB, f.standaloneTeam),
          startAt: '2027-04-12T19:00:00.000Z'
        },
        { gameId: named, expected: state.version }
      )
    )
    expect(answer).deep.include({ status: 'accepted', gameId: named })
    const row = await gameRow(named)
    expect([row.home_team_id, row.away_team_id]).deep.equals([
      f.teamB,
      f.standaloneTeam
    ])
  })

  it('asks the batch route only for the named sides it cannot speak for', async () => {
    await requireImmediateGameConsent(f.h.db, actor(103), [
      intent(f.standaloneTeam, null)
    ])
    let refused: unknown
    try {
      await requireImmediateGameConsent(f.h.db, actor(103), [
        intent(null, f.teamB)
      ])
    } catch (error) {
      refused = error
    }
    expect(String((refused as Error)?.message)).includes(
      'Additional approval is required'
    )
  })

  it('clears a division’s both-open game and a waiting proposal with an open side, owing a summary to the named team only', async () => {
    const both = await insertGame(null, null, f.divisionA)
    // Demo Visitors is no team of the division, so its administrator is asked.
    const waiting = await sent(
      await propose(
        106,
        { kind: 'division', id: f.divisionA },
        {
          ...intent(f.standaloneTeam, null, f.divisionA),
          startAt: '2027-04-12T19:00:00.000Z',
          timezone: 'UTC'
        }
      )
    )
    expect(waiting.status).equals('pending')
    const clear = async (token?: string): Promise<ClearReview> =>
      await clearSchedule(
        f.h.db,
        actor(101),
        f.leagueA,
        {
          divisionIds: [f.divisionA],
          from: '2027-04-12',
          until: '2027-04-12',
          games: true,
          practices: false
        },
        token,
        f.clock
      )
    const review = await clear()
    expect(review.games).deep.equals({ cleared: 1, kept: 0 })
    expect(review.pendingRequests).equals(1)
    await clear(review.reviewToken)
    expect(await gameRow(both)).deep.include({
      status: 'cancelled',
      cancellation_reason: 'cleared'
    })
    const request = await f.h.db
      .selectFrom('group_requests')
      .select('status')
      .where('id', '=', waiting.id)
      .executeTakeFirstOrThrow()
    expect(request.status).equals('superseded')
    expect(
      await f.h.db
        .selectFrom('pending_schedule_summary_teams')
        .select(['division_id', 'team_id'])
        .execute()
    ).deep.equals([{ division_id: f.divisionA, team_id: f.standaloneTeam }])
  })
})
