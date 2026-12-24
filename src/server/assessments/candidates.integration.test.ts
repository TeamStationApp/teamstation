import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import type { PoolCandidatePage } from '../../common/assessmentEnrollment'
import { userIdOfGumbo } from '../../common/userId'
import {
  actor,
  DEMO_SEASON,
  type GroupFixture,
  groupFixture,
  seasonOfLeagueA
} from '../../test/groupFixtures'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { searchOnce } from '../search/engine'

describe('league pool selection in existing collections', function () {
  this.timeout(60000)
  let f: GroupFixture
  const player = userIdOfGumbo(106)
  const second = userIdOfGumbo(104)
  const out = userIdOfGumbo(102)
  beforeEach(async () => {
    f = await groupFixture()
    await seasonOfLeagueA(f)
    await f.h.db
      .insertInto('division_teams')
      .values({ division_id: f.divisionA, team_id: f.teamA })
      .onConflict(oc => oc.doNothing())
      .execute()
    await f.h.db
      .updateTable('divisions')
      .set({ age_group: '12U' })
      .where('id', '=', f.divisionA)
      .execute()
    for (const [id, userId, teamId] of [
      ['first', player, f.teamA],
      ['second', second, f.teamA],
      ['other', out, f.teamB]
    ]) {
      await f.h.db
        .insertInto('memberships')
        .values({
          id,
          user_id: userId,
          team_id: teamId,
          is_player: true,
          joined_at: new Date('2027-03-01T12:00:00Z')
        })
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
  it('returns matching players with visible history, pages by identity, filters historical divisions and teams, and refuses an unknown filter', async () => {
    expect(
      (await f.h.request('GET', '/users?sourceTeam=' + f.teamA, undefined, 101))
        .status
    ).eq(400)
    const path = '/users?poolRole=player&poolLeague=' + f.leagueA
    const filter =
      path +
      '&sourceTeam=' +
      f.teamA +
      '&sourceDivision=' +
      f.divisionA +
      '&limit=1'
    const first = await get(filter)
    expect(first.items).length(1)
    expect(first.nextCursor).eq(first.items[0].id)
    const next = await get(filter + '&after=' + first.nextCursor!)
    expect(new Set([first.items[0].id, next.items[0].id])).deep.eq(
      new Set([player, second])
    )
    expect(next.nextCursor).eq(null)
    expect(next.items[0].sources[0]).includes('12U')
    expect((await get(path + '&sourceDivision=' + f.divisionB)).items).deep.eq(
      []
    )
    const unknown = await f.h.request(
      'GET',
      path + '&sourceSeason=12U',
      undefined,
      101
    )
    expect(unknown.status).eq(400)
    expect(await unknown.text()).includes('other collection filters')
    expect((await get(path + '&sourceTeam=' + f.teamB)).items).deep.eq([])
    const search = await get(path + '&q=tim')
    expect(search.items.map(row => row.id)).deep.eq([player])
    expect(search.items[0].name.toLowerCase()).includes('tim')
    expect((await f.h.request('GET', path, undefined, 102)).status).eq(403)
  })
  it('offers divisional and direct historical teams and excludes visitors from the prior-team filter', async () => {
    const path = '/teams?poolLeague=' + f.leagueA
    const { db } = f.h
    await db
      .updateTable('teams')
      .set({ league_id: f.leagueA })
      .where('id', '=', f.standaloneTeam)
      .execute()
    await db
      .updateTable('division_teams')
      .set({ active: false })
      .where('division_id', '=', f.divisionA)
      .where('team_id', '=', f.teamA)
      .execute()
    await db
      .insertInto('division_teams')
      .values({ team_id: f.teamB, division_id: f.divisionA })
      .execute()
    const r = await f.h.request('GET', path, undefined, 101)
    expect(r.status).eq(200)
    const choices = (await r.json()) as Array<{ id: string; name: string }>
    expect(choices.map(t => t.id)).to.have.members([f.teamA, f.standaloneTeam])
    const page = await get(
      '/users?poolRole=player&poolLeague=' +
        f.leagueA +
        '&sourceTeam=' +
        f.teamA
    )
    expect(page.items.map(p => p.id)).includes(player)
    expect((await f.h.request('GET', path, undefined, 102)).status).eq(403)
    expect(
      (await f.h.request('GET', path + '&draftLeague=another', undefined, 101))
        .status
    ).eq(400)
  })
  it('continues past an empty historical search page to the later visible result', async () => {
    // The scan pages in `users.id` order, which follows the cluster's
    // collation. Ids whose base-58 digits are all 1–9 sort in numeric order
    // under C and language collations alike, so Cal is the 101st either way.
    const ids: number[] = []
    for (let a = 3; ids.length < 101; a++)
      for (let b = 0; b <= 8; b++)
        for (let c = 0; c <= 8; c++) ids.push(a * 58 * 58 + b * 58 + c)
    const people = ids.slice(0, 101).map((id, n) => ({
      id,
      first_name: n === 100 ? 'Cal' : 'Tim',
      last_name: n === 100 ? 'Ripken' : 'Raines',
      display_name: n === 100 ? 'Cal Ripken' : 'Tim Raines'
    }))
    await insertFixtureUsers(f.h.db, people)
    await f.h.db
      .insertInto('memberships')
      .values(
        people.map(p => ({
          id: 'search-member-' + p.id,
          team_id: f.teamA,
          user_id: userIdOfGumbo(p.id),
          is_player: true,
          joined_at: new Date('2027-03-01T12:00:00Z')
        }))
      )
      .execute()
    const path =
      '/users?poolRole=player&poolLeague=' +
      f.leagueA +
      '&sourceTeam=' +
      f.teamA +
      '&sourceDivision=' +
      f.divisionA +
      '&q=Cal&limit=1&after='
    expect(await get(path + userIdOfGumbo(9999))).deep.eq({
      items: [],
      nextCursor: userIdOfGumbo(ids[99])
    })
    const last = await get(path + userIdOfGumbo(ids[99]))
    expect(last.items.map(p => p.id)).deep.eq([userIdOfGumbo(ids[100])])
    expect(last.nextCursor).eq(null)
  })
  it('credits a prior division only to the players already on the team by its closing day', async () => {
    await f.h.db
      .updateTable('divisions')
      .set({
        // A division of no season, so that the team may play in both.
        season_id: null,
        age_group: '10U',
        starts_on: '2026-02-01',
        ends_on: '2026-05-31',
        timezone: 'America/Los_Angeles'
      })
      .where('id', '=', f.playoffs)
      .execute()
    await f.h.db
      .insertInto('division_teams')
      .values({ division_id: f.playoffs, team_id: f.teamA })
      .execute()
    await f.h.db
      .updateTable('memberships')
      .set({ joined_at: new Date('2026-06-01T05:00:00Z') })
      .where('team_id', '=', f.teamA)
      .where('user_id', '=', second)
      .execute()
    const path = '/users?poolRole=player&poolLeague=' + f.leagueA
    const old = await get(path + '&sourceDivision=' + f.playoffs)
    expect(old.items.map(p => p.id)).deep.eq([second])
    const all = await get(path + '&sourceTeam=' + f.teamA)
    expect(all.items.find(p => p.id === player)?.sources).deep.eq([
      'Demo Hawks · Demo Regular · 12U'
    ])
    expect(all.items.find(p => p.id === second)?.sources).deep.eq([
      'Demo Hawks · Demo Playoffs · 10U',
      'Demo Hawks · Demo Regular · 12U'
    ])
  })
  it('finds and assigns the signing survivor of a retained league or division membership', async () => {
    const signer = userIdOfGumbo(103)
    await f.h.db
      .updateTable('league_members')
      .set({ user_id: second })
      .where('id', '=', 'assessor-membership')
      .execute()
    await f.h.db
      .updateTable('users')
      .set({ merged_into: player })
      .where('id', '=', second)
      .execute()
    await f.h.db
      .updateTable('users')
      .set({ merged_into: signer })
      .where('id', '=', player)
      .execute()
    // A merge moves team places to the survivor; leave none on the merged
    // rows, so no team in the league associates the survivor either.
    await f.h.db
      .deleteFrom('memberships')
      .where('user_id', 'in', [player, second])
      .execute()
    const path = '/users?poolRole=assessor&poolLeague=' + f.leagueA
    // No independent role or team in the target league grants this account access.
    const labels = async (): Promise<string[]> =>
      (await get(path)).items.map(p => p.id)
    expect(await labels()).includes(signer)
    expect(await labels()).not.includes(second)
    await f.h.db
      .deleteFrom('league_members')
      .where('id', '=', 'assessor-membership')
      .execute()
    expect(await labels()).not.includes(signer)
    await f.h.db
      .insertInto('division_members')
      .values({
        id: 'previous-division-member',
        user_id: second,
        division_id: f.divisionA
      })
      .execute()
    expect(await labels()).includes(signer)
    const collection = '/leagues/' + f.leagueA + '/assessments'
    expect(
      (
        await f.h.request(
          'POST',
          collection,
          { id: 'merged-assignment', seasonId: DEMO_SEASON, name: 'Spring' },
          101
        )
      ).status
    ).eq(201)
    expect(
      (
        await f.h.request(
          'PUT',
          collection + '/merged-assignment/assessors/' + signer,
          { version: 0 },
          101
        )
      ).status
    ).eq(200)
    expect(
      (
        await f.h.request(
          'GET',
          collection + '/merged-assignment',
          undefined,
          103
        )
      ).status
    ).eq(200)
  })
  it('answers players and assessors from the same population as the league search', async () => {
    const { db } = f.h
    // A player of a team that visits a division of the league's season plays
    // in that season, so they may be a player and not an assessor; an adult
    // league member on no team may be either.
    await db
      .insertInto('division_teams')
      .values({ division_id: f.divisionA, team_id: f.standaloneTeam })
      .execute()
    await db
      .insertInto('memberships')
      .values({
        id: 'visitor',
        user_id: userIdOfGumbo(105),
        team_id: f.standaloneTeam,
        is_player: true,
        joined_at: new Date('2027-03-01T12:00:00Z')
      })
      .execute()
    const deps = { space: f.h.space, jevBaseUrl: '' }
    // Everybody outside the league is searched for by name too.
    const outside = await db
      .selectFrom('users')
      .select('display_name')
      .where('id', 'in', [out, userIdOfGumbo(105)])
      .execute()
    for (const role of ['player', 'assessor'] as const) {
      const pool = (
        await get(`/users?poolRole=${role}&poolLeague=${f.leagueA}&limit=100`)
      ).items
      const searched = new Set<string>()
      const names = [
        ...pool.map(p => p.name),
        ...outside.map(user => user.display_name)
      ]
      for (const text of names)
        for (const row of (
          await searchOnce(
            db,
            actor(101),
            {
              text,
              location: null,
              mode: 'people',
              forLeague: f.leagueA,
              leagueRole: role
            },
            deps
          )
        ).results)
          if (row.kind === 'person') searched.add(row.userId)
      expect(new Set(pool.map(p => p.id)), role).deep.eq(searched)
      expect(searched.has(userIdOfGumbo(105)), role).eq(role === 'player')
      expect(searched).not.includes(out)
    }
  })
  it('finds eligible sign-in users without a coach role and limits draft teams to one season of the league', async () => {
    const path = '/users?poolRole=assessor&poolLeague=' + f.leagueA
    const people = (await get(path)).items.map(p => p.id)
    expect(people).includes(userIdOfGumbo(103))
    expect(people).not.includes(second)
    expect(people).not.includes(out)
    const teams = '/teams?draftLeague=' + f.leagueA + '&season='
    expect(
      (await get(teams + DEMO_SEASON + '&q=hawk')).items.map(t => t.id)
    ).deep.eq([f.teamA])
    expect(
      (await f.h.request('GET', teams + 'szn_other_league', undefined, 101))
        .status
    ).eq(404)
    expect(
      (await f.h.request('GET', teams + DEMO_SEASON, undefined, 102)).status
    ).eq(403)
    await f.h.db
      .updateTable('division_teams')
      .set({ active: false })
      .where('team_id', '=', f.teamA)
      .where('division_id', '=', f.divisionA)
      .execute()
    expect((await get(teams + DEMO_SEASON)).items).deep.eq([])
  })
})
