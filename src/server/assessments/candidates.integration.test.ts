import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import type { PoolCandidatePage } from '../../common/assessmentEnrollment'
import { userIdOfGumbo } from '../../common/userId'
import { type GroupFixture, groupFixture } from '../../test/groupFixtures'

describe('league pool selection in existing collections', function () {
  this.timeout(60000)
  let f: GroupFixture
  const player = userIdOfGumbo(106)
  const second = userIdOfGumbo(104)
  const out = userIdOfGumbo(102)
  beforeEach(async () => {
    f = await groupFixture()
    await f.h.db
      .insertInto('season_teams')
      .values({ season_id: f.seasonA, team_id: f.teamA })
      .onConflict(oc => oc.doNothing())
      .execute()
    await f.h.db
      .updateTable('seasons')
      .set({ age_group: '12U' })
      .where('id', '=', f.seasonA)
      .execute()
    for (const [id, userId, teamId] of [
      ['first', player, f.teamA],
      ['second', second, f.teamA],
      ['other', out, f.teamB]
    ]) {
      await f.h.db
        .insertInto('memberships')
        .values({ id, user_id: userId, team_id: teamId, is_player: true })
        .onConflict(oc => oc.doNothing())
        .execute()
    }
    await f.h.db
      .updateTable('users')
      .set({ login_enabled: false })
      .where('id', '=', second)
      .execute()
    await f.h.db
      .insertInto('league_members')
      .values({
        id: 'assessor-membership',
        league_id: f.leagueA,
        user_id: userIdOfGumbo(103)
      })
      .execute()
  })
  afterEach(async () => {
    await f?.h.close()
  })
  const get = async (path: string): Promise<PoolCandidatePage> => {
    const r = await f.h.request('GET', path, undefined, 101)
    const text = await r.text()
    expect(r.status, text).eq(200)
    return JSON.parse(text) as PoolCandidatePage
  }
  it('returns matching players with visible history, pages by identity, and filters historical divisions, seasons and teams', async () => {
    expect(
      (await f.h.request('GET', '/users?sourceTeam=' + f.teamA, undefined, 101))
        .status
    ).eq(400)
    const path = '/users?poolRole=player&poolLeague=' + f.leagueA
    const filter =
      path +
      '&sourceTeam=' +
      f.teamA +
      '&sourceSeason=' +
      f.seasonA +
      '&sourceDivision=12U&limit=1'
    const first = await get(filter)
    expect(first.items).length(1)
    expect(first.nextCursor).eq(first.items[0].id)
    const next = await get(filter + '&after=' + first.nextCursor!)
    expect(new Set([first.items[0].id, next.items[0].id])).deep.eq(
      new Set([player, second])
    )
    expect(next.nextCursor).eq(null)
    expect(next.items[0].sources[0]).includes('12U')
    expect((await get(path + '&sourceSeason=' + f.seasonB)).items).deep.eq([])
    expect((await get(path + '&sourceDivision=16U')).items).deep.eq([])
    expect((await get(path + '&sourceTeam=' + f.teamB)).items).deep.eq([])
    const search = await get(path + '&q=tim')
    expect(search.items.map(row => row.id)).deep.eq([player])
    expect(search.items[0].name.toLowerCase()).includes('tim')
    expect((await f.h.request('GET', path, undefined, 102)).status).eq(403)
  })
  it('finds eligible sign-in users without a coach role and limits draft teams to one league season', async () => {
    const path = '/users?poolRole=assessor&poolLeague=' + f.leagueA
    const people = (await get(path)).items.map(p => p.id)
    expect(people).includes(userIdOfGumbo(103))
    expect(people).not.includes(second)
    expect(people).not.includes(out)
    const teams = '/teams?draftLeague=' + f.leagueA + '&season='
    expect(
      (await get(teams + f.seasonA + '&q=hawk')).items.map(t => t.id)
    ).deep.eq([f.teamA])
    expect(
      (await f.h.request('GET', teams + f.seasonB, undefined, 101)).status
    ).eq(404)
    expect(
      (await f.h.request('GET', teams + f.seasonA, undefined, 102)).status
    ).eq(403)
    await f.h.db
      .updateTable('season_teams')
      .set({ active: false })
      .where('team_id', '=', f.teamA)
      .where('season_id', '=', f.seasonA)
      .execute()
    expect((await get(teams + f.seasonA)).items).deep.eq([])
  })
})
