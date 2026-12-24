import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import type { DraftState } from '../../common/leagueDrafts'
import { userIdOfGumbo } from '../../common/userId'
import {
  actor,
  DEMO_SEASON,
  type GroupFixture,
  groupFixture,
  seasonOfLeagueA
} from '../../test/groupFixtures'
import { readDraftBoard } from './board'
import { changeDraftState, confirmPick } from './turns'

describe('fixed turn league draft reservations', function () {
  this.timeout(90000)
  let f: GroupFixture
  let teams: string[]
  const managers = [103, 104, 106]
  const people = [101, 102, 103, 104, 105, 106].map(userIdOfGumbo)
  let version: number
  interface State {
    version: number
    state: DraftState
  }
  const act = async (
    action: string,
    extra: Record<string, unknown> = {},
    user = 101
  ): Promise<State> => {
    const updated = await changeDraftState(
      f.h.db,
      actor(user),
      f.leagueA,
      'draft-test',
      { action, version, ...extra }
    )
    version = updated.version
    return updated
  }
  const pick = async (
    team: number,
    player: number,
    pickId: string,
    user = managers[team],
    extra: Record<string, unknown> = {}
  ): Promise<State> => {
    const updated = await confirmPick(
      f.h.db,
      actor(user),
      f.leagueA,
      'draft-test',
      {
        version,
        teamId: teams[team],
        playerId: people[player],
        pickId,
        ...extra
      }
    )
    version = updated.version
    return updated
  }
  const fails = async (p: Promise<unknown>, code: string): Promise<void> => {
    const error: unknown = await p.then(
      () => null,
      (error: unknown) => error
    )
    expect(error).to.have.property('code', code)
  }
  beforeEach(async () => {
    f = await groupFixture()
    await seasonOfLeagueA(f)
    teams = [f.teamA, 'draft-foxes', 'draft-owls']
    version = 0
    await f.h.db
      .insertInto('league_drafts')
      .values({
        id: 'draft-test',
        league_id: f.leagueA,
        season_id: DEMO_SEASON,
        name: 'Spring',
        pick_order: 'round_robin'
      })
      .execute()
    for (const [i, t] of teams.entries()) {
      if (i > 0)
        await f.h.db
          .insertInto('teams')
          .values({
            id: t,
            name: t,
            league_id: f.leagueA,
            created_from: 'manual',
            kind: 'full'
          })
          .execute()
      await f.h.db
        .insertInto('division_teams')
        .values({ division_id: f.divisionA, team_id: t })
        .onConflict(oc => oc.doNothing())
        .execute()
      await f.h.db
        .insertInto('division_team_parents')
        .values({ division_id: f.divisionA, team_id: t })
        .onConflict(oc => oc.doNothing())
        .execute()
      await f.h.db
        .insertInto('scope_roles')
        .values({
          id: 'grant-draft-' + i,
          user_id: userIdOfGumbo(managers[i]),
          scope_id: t,
          scope_type: 'team',
          role: 'coach',
          is_head_coach: true
        })
        .execute()
      await f.h.db
        .insertInto('draft_teams')
        .values({ draft_id: 'draft-test', team_id: t, position: i })
        .execute()
    }
    for (const p of people)
      await f.h.db
        .insertInto('draft_players')
        .values({ draft_id: 'draft-test', user_id: p })
        .execute()
    await f.h.db
      .insertInto('season_players')
      .values(people.map(p => ({ season_id: DEMO_SEASON, user_id: p })))
      .execute()
  })
  afterEach(async () => {
    await f?.h.close()
  })
  it('serializes racing confirmations, honors current designation, and repeats the fixed order without team limits', async () => {
    await fails(act('start', {}, 103), 'forbidden')
    await act('start')
    await fails(pick(1, 1, 'not-turn'), 'conflict')
    await fails(pick(0, 1, 'not-manager', 101), 'forbidden')
    const raced = await Promise.allSettled([
      pick(0, 0, 'pick-a'),
      pick(0, 1, 'pick-b')
    ])
    expect(raced.filter(r => r.status === 'fulfilled')).length(1)
    expect(raced.filter(r => r.status === 'rejected')).length(1)
    const used = await f.h.db
      .selectFrom('draft_picks')
      .selectAll()
      .where('draft_id', '=', 'draft-test')
      .executeTakeFirstOrThrow()
    const first = people.indexOf(used.player_id)
    const left = people.map((_, i) => i).filter(i => i !== first)
    await pick(0, first, used.id)
    await fails(pick(1, first, 'already-picked'), 'conflict')
    await act('pause')
    await fails(pick(1, left[0], 'paused'), 'conflict')
    await act('resume')
    await f.h.db
      .updateTable('scope_roles')
      .set({ is_head_coach: false })
      .where('id', '=', 'grant-draft-1')
      .execute()
    await fails(pick(1, left[0], 'revoked'), 'forbidden')
    await pick(1, left[0], 'proxy', 101, { proxy: true })
    await fails(act('undo', { pickId: used.id }), 'conflict')
    await act('undo', { pickId: 'proxy' })
    await pick(1, left[0], 'replacement', 101, { proxy: true })
    await pick(2, left[1], 'third')
    await pick(0, left[2], 'fourth')
    await pick(1, left[3], 'fifth', 101, { proxy: true })
    expect((await pick(2, left[4], 'sixth')).state).eq('finished')
    const rows = await f.h.db
      .selectFrom('draft_picks')
      .select(['turn', 'team_id'])
      .where('draft_id', '=', 'draft-test')
      .where('undone_at', 'is', null)
      .orderBy('turn')
      .execute()
    expect(rows.map(p => p.team_id)).deep.eq([...teams, ...teams])
    expect((await act('undo', { pickId: 'sixth' })).state).eq('paused')
    expect((await act('finish')).state).eq('finished')
  })
  it('runs snake rounds from the last team back to the first, including after undo at the turn', async () => {
    await f.h.db
      .updateTable('league_drafts')
      .set({ pick_order: 'snake' })
      .where('id', '=', 'draft-test')
      .execute()
    const next = async (): Promise<string | null> =>
      (await readDraftBoard(f.h.db, actor(101), f.leagueA, 'draft-test'))
        .nextTeamId
    await act('start')
    await pick(0, 0, 'first')
    await pick(1, 1, 'second')
    await pick(2, 2, 'third')
    expect(await next()).eq(teams[2])
    await fails(pick(0, 3, 'round-robin-turn'), 'conflict')
    await pick(2, 3, 'fourth')
    await act('undo', { pickId: 'fourth' })
    expect(await next()).eq(teams[2])
    await fails(pick(1, 3, 'skipped-turn'), 'conflict')
    await pick(2, 3, 'fourth-again')
    await pick(1, 4, 'fifth')
    expect(await next()).eq(teams[0])
    expect((await pick(0, 5, 'sixth')).state).eq('finished')
    const rows = await f.h.db
      .selectFrom('draft_picks')
      .select('team_id')
      .where('draft_id', '=', 'draft-test')
      .where('undone_at', 'is', null)
      .orderBy('turn')
      .execute()
    expect(rows.map(p => p.team_id)).deep.eq([
      ...teams,
      ...[...teams].reverse()
    ])
  })
  it('revalidates identities at confirmation, reflects unavailable rows on refresh and ends on the last eligible person', async () => {
    await act('start')
    const update = async (
      index: number,
      values: {
        disabled_at?: Date | null
        deleted_at?: Date
        merged_into?: string
      }
    ): Promise<void> => {
      await f.h.db
        .updateTable('users')
        .set(values)
        .where('id', '=', people[index])
        .execute()
    }
    const read = async (): Promise<string[] | undefined> =>
      (await readDraftBoard(f.h.db, actor(103), f.leagueA, 'draft-test'))
        .unavailablePlayerIds
    await update(1, { disabled_at: new Date() })
    await update(4, { disabled_at: new Date(), deleted_at: new Date() })
    await fails(pick(0, 1, 'disabled'), 'conflict')
    await fails(pick(0, 4, 'deleted'), 'conflict')
    expect(await read()).to.have.members([people[1], people[4]])
    await update(1, { disabled_at: null })
    await pick(0, 1, 'first')
    // The first pick now resolves to another row already in this pool.
    await update(1, { merged_into: people[0] })
    await fails(pick(1, 0, 'alias'), 'conflict')
    expect(await read()).to.have.members([people[4]])
    const refreshed = await readDraftBoard(
      f.h.db,
      actor(103),
      f.leagueA,
      'draft-test'
    )
    expect(refreshed.players.map(player => player.userId)).not.includes(
      people[1]
    )
    expect(refreshed.picks[0]).includes({
      playerId: people[0],
      originalPlayerId: people[1]
    })
    await pick(0, 1, 'first')
    await pick(1, 2, 'second')
    await pick(2, 3, 'third')
    expect((await pick(0, 5, 'last')).state).eq('finished')
  })
  it('requires a proxy when the designated coach cannot sign in', async () => {
    const userId = userIdOfGumbo(managers[2])
    const setAccount = async (
      loginEnabled: boolean,
      disabledAt: Date | null
    ): Promise<void> => {
      await f.h.db
        .updateTable('users')
        .set({ login_enabled: loginEnabled, disabled_at: disabledAt })
        .where('id', '=', userId)
        .execute()
    }
    await setAccount(false, null)
    await fails(act('start'), 'conflict')
    await setAccount(true, new Date())
    await fails(act('start'), 'conflict')
    await f.h.db
      .updateTable('draft_teams')
      .set({ allow_proxy: true })
      .where('draft_id', '=', 'draft-test')
      .where('team_id', '=', teams[2])
      .execute()
    expect((await act('start')).state).eq('live')
    await pick(0, 0, 'first')
    await pick(1, 1, 'second')
    await fails(pick(2, 2, 'suspended-coach'), 'unauthorized')
    await pick(2, 2, 'proxy-for-suspended-coach', 101, { proxy: true })
  })
  it('requires explicit proxy for a missing coach and allows a partial last round or an early finish', async () => {
    await f.h.db
      .updateTable('scope_roles')
      .set({ is_head_coach: false })
      .where('id', '=', 'grant-draft-2')
      .execute()
    await fails(act('start'), 'conflict')
    await f.h.db
      .updateTable('draft_teams')
      .set({ allow_proxy: true })
      .where('draft_id', '=', 'draft-test')
      .where('team_id', '=', teams[2])
      .execute()
    await f.h.db
      .deleteFrom('draft_players')
      .where('draft_id', '=', 'draft-test')
      .where('user_id', 'in', people.slice(4))
      .execute()
    await act('start')
    await pick(0, 0, 'first')
    await pick(1, 1, 'second')
    await pick(2, 2, 'third', 101, { proxy: true })
    expect((await pick(0, 3, 'partial-last')).state).eq('finished')
  })
})
