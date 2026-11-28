import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { makeId } from '../../common/ids'
import type { Notification } from '../../common/notifications'
import { userIdOfGumbo } from '../../common/userId'
import {
  DEMO_SEASON,
  type GroupFixture,
  groupFixture,
  seasonOfLeagueA
} from '../../test/groupFixtures'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { closeInto } from '../admin/people'
import type { PlacementReview } from './publication'

describe('reviewed draft publication through the league API', function () {
  this.timeout(100000)
  let f: GroupFixture
  const id = 'placement-draft'
  let path: string
  const picked = [101, 106]
  const post = async (
    suffix: string,
    body: unknown = {},
    by = 101
  ): ReturnType<GroupFixture['h']['request']> =>
    await f.h.request('POST', path + suffix, body, by)
  async function review(
    section: 'publication' | 'announcements'
  ): Promise<PlacementReview> {
    const res = await post('/' + section + '/preview')
    const data = await res.json()
    expect(res.status, JSON.stringify(data)).eq(200)
    return data as PlacementReview
  }
  const members = async (
    team: string,
    player: string
  ): Promise<Array<{ id: string }>> =>
    await f.h.db
      .selectFrom('memberships')
      .select('id')
      .where('team_id', '=', team)
      .where('user_id', '=', player)
      .where('is_player', '=', true)
      .execute()
  const information = async (user: number): Promise<Notification[]> => {
    const resp = await f.h.request(
      'GET',
      '/me/notifications?history=1',
      undefined,
      user
    )
    expect(resp.status).eq(200)
    return ((await resp.json()) as { items: Notification[] }).items.filter(
      n => n.type === 'draftPlacement'
    )
  }
  beforeEach(async () => {
    f = await groupFixture()
    await seasonOfLeagueA(f)
    await f.h.db
      .insertInto('division_teams')
      .values({ team_id: f.teamA, division_id: f.divisionA })
      .onConflict(oc => oc.doNothing())
      .execute()
    await f.h.db
      .insertInto('division_team_parents')
      .values({ team_id: f.teamA, division_id: f.divisionA })
      .onConflict(oc => oc.doNothing())
      .execute()
    path = '/leagues/' + f.leagueA + '/drafts/' + id
    await f.h.db
      .insertInto('league_drafts')
      .values({
        id,
        league_id: f.leagueA,
        season_id: DEMO_SEASON,
        state: 'setup',
        name: 'Spring draft'
      })
      .execute()
    await f.h.db
      .insertInto('draft_teams')
      .values({ draft_id: id, team_id: f.teamA, position: 0 })
      .execute()
    const added = await f.h.request(
      'PATCH',
      path,
      {
        version: 0,
        action: 'addPlayer',
        name: { firstName: 'Hank', lastName: 'Aaron' }
      },
      101
    )
    expect(added.status).eq(200)
    const manual = await f.h.db
      .selectFrom('draft_players')
      .select('user_id')
      .where('draft_id', '=', id)
      .executeTakeFirstOrThrow()
    for (const user of [...picked, 104])
      await f.h.db
        .insertInto('draft_players')
        .values({ draft_id: id, user_id: userIdOfGumbo(user) })
        .execute()
    await f.h.db
      .insertInto('season_players')
      .values(
        [...picked, 104].map(user => ({
          season_id: DEMO_SEASON,
          user_id: userIdOfGumbo(user)
        }))
      )
      .execute()
    const people = [...picked.map(userIdOfGumbo), manual.user_id]
    for (const [index, user] of people.entries())
      await f.h.db
        .insertInto('draft_picks')
        .values({
          draft_id: id,
          id: 'pick' + index,
          player_id: user,
          team_id: f.teamA,
          turn: index + 1,
          actor_id: userIdOfGumbo(101),
          proxy: true
        })
        .execute()
    await f.h.db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        team_id: f.teamA,
        user_id: userIdOfGumbo(101),
        is_player: true
      })
      .onConflict(oc =>
        oc.columns(['team_id', 'user_id']).doUpdateSet({ is_player: true })
      )
      .execute()
    await f.h.db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        team_id: f.teamB,
        user_id: userIdOfGumbo(106),
        is_player: true
      })
      .execute()
    await f.h.db
      .updateTable('league_drafts')
      .set({ state: 'finished' })
      .where('id', '=', id)
      .execute()
  })
  afterEach(async () => {
    await f?.h.close()
  })

  it('previews the pending request or direct add using the same approvers as publication', async () => {
    const child = userIdOfGumbo(106)
    const parent = userIdOfGumbo(101)
    await f.h.db
      .insertInto('user_links')
      .values({
        id: makeId('userLink'),
        user_id: parent,
        related_user_id: child,
        kind: 'guardian',
        can_manage: true
      })
      .execute()
    const request = {
      kind: 'playerAdd' as const,
      sender_id: parent,
      sender_scope_type: 'team' as const,
      sender_scope_id: f.teamA,
      terms: JSON.stringify({ userId: child, mode: 'roster' }),
      sent_at: new Date(),
      expires_at: new Date(Date.now() + 3600000),
      initiating_team_id: f.teamA
    }
    await f.h.db
      .insertInto('group_requests')
      .values([
        { ...request, id: 'prior-decline', status: 'declined' },
        { ...request, id: 'existing-pending', status: 'pending' }
      ])
      .execute()
    expect(
      (await review('publication')).rows.find(row => row.playerId === child)
        ?.status
    ).eq('approval')
    await f.h.db
      .updateTable('group_requests')
      .set({ status: 'superseded' })
      .where('id', '=', 'existing-pending')
      .execute()
    const direct = await review('publication')
    expect(direct.rows.find(row => row.playerId === child)?.status).eq('add')
    expect((await post('/publication/commit', direct)).status).eq(200)
    expect(await members(f.teamA, child)).length(1)
  })
  it('names the player and receiving team during review when the player is playing against that team', async () => {
    const checked = await review('publication')
    await f.h.db
      .insertInto('games')
      .values({
        id: 'competing-fixture',
        home_team_id: f.teamA,
        away_team_id: f.teamB,
        start_at: new Date(),
        status: 'inProgress'
      })
      .execute()
    const refused = await post('/publication/preview')
    expect(refused.status).eq(409)
    const problem = await refused.json()
    expect(problem.message).includes('plays for the other team')
    expect(problem.message).includes(checked.rows[1].teamName)
    expect(problem.details).includes({ gameId: 'competing-fixture' })
    expect((await post('/publication/commit', checked)).status).eq(409)
    expect(await members(f.teamA, checked.rows[1].playerId)).length(0)
  })
  it('publishes to a team that has a game whose opponent is TBD', async () => {
    await f.h.db
      .insertInto('games')
      .values({
        id: 'open-fixture',
        home_team_id: null,
        away_team_id: f.teamA,
        start_at: new Date()
      })
      .execute()
    const checked = await review('publication')
    const added = checked.rows.find(row => row.status === 'add')
    expect((await post('/publication/commit', checked)).status).eq(200)
    expect(await members(f.teamA, added!.playerId)).length(1)
  })

  it('reviews and publishes once, keeps approval separate, and delivers only explicitly reviewed family announcements', async () => {
    expect((await post('/publication/preview', {}, 103)).status).eq(403)
    expect((await post('/announcements/preview')).status).eq(409)
    const checked = await review('publication')
    expect(checked.unpicked).eq(1)
    expect(checked.rows.map(row => row.status)).deep.eq([
      'existing',
      'approval',
      'add'
    ])
    expect(await members(f.teamA, checked.rows[2].playerId)).length(0)
    expect(
      (
        await post('/publication/commit', {
          version: checked.version,
          token: 'unreviewed'
        })
      ).status
    ).eq(409)
    for (let attempt = 0; attempt < 2; attempt++)
      expect((await post('/publication/commit', checked)).status).eq(200)
    expect(await members(f.teamA, checked.rows[2].playerId)).length(1)
    expect(await members(f.teamA, userIdOfGumbo(106))).length(0)
    expect(await members(f.teamB, userIdOfGumbo(106))).length(1)
    const placements = await f.h.db
      .selectFrom('draft_placements')
      .selectAll()
      .where('draft_id', '=', id)
      .orderBy('pick_id')
      .execute()
    expect(placements.map(p => p.outcome)).deep.eq([
      'existing',
      'pending',
      'added'
    ])
    expect(await information(101)).length(0)
    const announce = await review('announcements')
    expect(announce.rows.map(r => r.pickId)).deep.eq(['pick0', 'pick2'])
    expect(announce.rows[0].recipients.map(r => r.id)).deep.eq([
      userIdOfGumbo(101)
    ])
    const approved = await f.h.request(
      'POST',
      '/relationship-requests/' + placements[1].request_id + '/accept',
      {},
      106
    )
    expect(approved.status, JSON.stringify(await approved.json())).eq(200)
    expect((await post('/announcements/send', announce)).status).eq(409)
    const refreshed = await review('announcements')
    expect(refreshed.rows.map(r => r.pickId)).deep.eq([
      'pick0',
      'pick1',
      'pick2'
    ])
    for (let i = 0; i < 2; i++)
      expect((await post('/announcements/send', refreshed)).status).eq(200)
    const received = await information(106)
    expect(received).length(1)
    expect(received[0].description).to.match(/Tim.*Demo Hawks/)
    expect(await information(103)).length(0)
    const sent = await review('announcements')
    expect(sent.rows.every(r => r.recipients.every(p => p.sent))).eq(true)
  })

  it('refuses a detached roster between preview and publication and refuses to preview one whose division left the season', async () => {
    const before = await review('publication')
    await f.h.db
      .updateTable('division_teams')
      .set({ active: false })
      .where('team_id', '=', f.teamA)
      .where('division_id', '=', f.divisionA)
      .execute()
    expect((await post('/publication/commit', before)).status).eq(409)
    expect(await members(f.teamA, before.rows[2].playerId)).length(0)
    await f.h.db
      .deleteFrom('division_team_parents')
      .where('division_id', '=', f.divisionA)
      .execute()
    await f.h.db
      .updateTable('divisions')
      .set({ league_id: f.leagueB, season_id: null })
      .where('id', '=', f.divisionA)
      .execute()
    expect((await post('/publication/preview')).status).eq(409)
  })
  it('carries this league’s pool provenance across a merge into an otherwise unrelated player-only identity', async () => {
    const kept = userIdOfGumbo(727)
    await insertFixtureUsers(f.h.db, {
      id: 727,
      display_name: 'Hank Aaron',
      login_enabled: false
    })
    const manual = (await review('publication')).rows[2].playerId
    await closeInto(f.h.db, manual, kept)
    // A record in a different league cannot authorize this placement.
    await f.h.db
      .updateTable('league_pool_identities')
      .set({ league_id: f.leagueB })
      .where('user_id', '=', manual)
      .execute()
    expect((await post('/publication/preview')).status).eq(409)
    await f.h.db
      .updateTable('league_pool_identities')
      .set({ league_id: f.leagueA })
      .where('user_id', '=', manual)
      .execute()
    const current = await review('publication')
    expect(current.rows[2]).deep.include({ playerId: kept, status: 'add' })
    expect(current.rows[1].status).eq('approval')
    expect((await post('/publication/commit', current)).status).eq(200)
    expect(await members(f.teamA, kept)).length(1)
    expect(await members(f.teamA, manual)).length(0)
  })

  it('requires review of prepublication picks that merged after preview', async () => {
    const checked = await review('publication')
    await f.h.db
      .updateTable('users')
      .set({ merged_into: userIdOfGumbo(101) })
      .where('id', '=', userIdOfGumbo(106))
      .execute()
    expect((await post('/publication/commit', checked)).status).eq(409)
    expect((await post('/publication/preview')).status).eq(409)
    expect(
      await f.h.db
        .selectFrom('draft_placements')
        .select('pick_id')
        .where('draft_id', '=', id)
        .execute()
    ).deep.eq([])
  })
  it('deduplicates effective placements and prior deliveries after a postpublication merge and still reaches other families', async () => {
    const checked = await review('publication')
    expect((await post('/publication/commit', checked)).status).eq(200)
    const initial = await review('announcements')
    expect((await post('/announcements/send', initial)).status).eq(200)
    await f.h.db
      .updateTable('users')
      .set({ merged_into: userIdOfGumbo(101) })
      .where('id', '=', userIdOfGumbo(106))
      .execute()
    const manual = checked.rows[2].playerId
    await f.h.db
      .insertInto('user_links')
      .values({
        id: 'placement-guardian',
        kind: 'guardian',
        can_manage: true,
        user_id: userIdOfGumbo(104),
        related_user_id: manual
      })
      .execute()
    const merged = await review('announcements')
    expect(merged.rows.map(row => row.pickId)).deep.eq(['pick0', 'pick2'])
    expect(merged.unpicked).eq(1)
    expect(
      merged.rows[0].recipients.find(r => r.id === userIdOfGumbo(101))?.sent
    ).eq(true)
    expect((await post('/announcements/send', merged)).status).eq(200)
    expect(await information(101)).length(1)
    const after = await information(104)
    expect(after).length(1)
    expect(after[0].description).contains('Hank Aaron')
    await f.h.db
      .updateTable('users')
      .set({ first_name: 'Rod', last_name: 'Carew', display_name: 'Rod Carew' })
      .where('id', '=', manual)
      .execute()
    expect((await information(104))[0].description).contains('Rod Carew')
    await f.h.db
      .deleteFrom('user_links')
      .where('id', '=', 'placement-guardian')
      .execute()
    await f.h.db
      .updateTable('leagues')
      .set({ player_name_privacy: 'firstLastInitial' })
      .where('id', '=', f.leagueA)
      .execute()
    expect((await information(104))[0].description).not.contains('Carew')
    await f.h.db
      .updateTable('users')
      .set({ disabled_at: new Date(), deleted_at: new Date() })
      .where('id', '=', manual)
      .execute()
    expect((await information(104))[0].description).eq(
      'A player joins Demo Hawks.'
    )
  })
  it('rechecks effective rosters when the administrator confirms a preview', async () => {
    const reviewed = await review('publication')
    await f.h.db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        team_id: f.teamA,
        user_id: userIdOfGumbo(106),
        is_player: true
      })
      .execute()
    expect((await post('/publication/commit', reviewed)).status).eq(409)
    expect(await members(f.teamA, reviewed.rows[2].playerId)).length(0)
    const now = await review('publication')
    expect(now.rows[1].status).eq('existing')
    expect((await post('/publication/commit', now)).status).eq(200)
  })
})
