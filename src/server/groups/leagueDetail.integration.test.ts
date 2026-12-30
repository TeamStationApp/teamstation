import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'

import { asGroupDetail } from '../../common/publicGroups'
import { type GroupFixture, groupFixture } from '../../test/groupFixtures'

describe('a league page lists its divisions, its teams and where they play', function () {
  this.timeout(60000)
  let f: GroupFixture
  before(async () => {
    f = await groupFixture()
  })
  after(async () => {
    await f?.h.close()
  })
  it('names the league divisions each team is in and the placeholders it keeps', async () => {
    await f.h.db
      .insertInto('division_teams')
      .values({ team_id: f.teamA, division_id: f.playoffs })
      .execute()
    // A competitor from another league plays in this league's division too,
    // and its own league is not this one's business.
    await f.h.db
      .insertInto('division_teams')
      .values({ team_id: f.teamB, division_id: f.divisionA })
      .execute()
    await f.h.db
      .insertInto('teams')
      .values({
        id: 'tem_kept_demo',
        name: 'Demo Placeholder',
        kind: 'external',
        custodian_type: 'league',
        custodian_id: f.leagueA
      })
      .execute()
    const response = await f.h.request(
      'GET',
      `/leagues/${f.leagueA}`,
      undefined,
      101
    )
    expect(response.status).equals(200)
    const detail = asGroupDetail(await response.json())
    expect(detail.children.map(child => child.id)).includes(f.teamA)
    expect(detail.children.map(child => child.id)).not.includes(f.teamB)
    expect(detail.keptTeams.map(team => team.id)).deep.equals(['tem_kept_demo'])
    expect(
      detail.teamDivisions.find(row => row.teamId === f.teamA)?.divisionIds
    ).deep.equals([f.divisionA, f.playoffs].sort())
    expect(detail.teamDivisions.some(row => row.teamId === f.teamB)).equals(
      false
    )
    expect(
      detail.teamDivisions.some(row => row.teamId === 'tem_kept_demo')
    ).equals(false)
  })
  it('says the day each team it lists was made, placeholders too', async () => {
    await f.h.db
      .updateTable('teams')
      .set({ created_at: '2026-02-03T23:30:00Z' })
      .where('id', '=', f.teamA)
      .execute()
    await f.h.db
      .updateTable('teams')
      .set({ created_at: '2025-12-31T00:10:00Z' })
      .where('id', '=', 'tem_kept_demo')
      .execute()
    const detail = asGroupDetail(
      await (
        await f.h.request('GET', `/leagues/${f.leagueA}`, undefined, null)
      ).json()
    )
    const days = new Map(
      detail.teamsCreated.map(row => [row.teamId, row.createdOn])
    )
    expect(days.get(f.teamA)).equals('2026-02-03')
    expect(days.get('tem_kept_demo')).equals('2025-12-31')
    expect([...days.keys()].sort()).deep.equals(
      [...detail.children, ...detail.keptTeams]
        .filter(one => one.kind === 'team')
        .map(one => one.id)
        .sort()
    )
  })
  it('counts every team that plays in each of its divisions, another league’s too', async () => {
    const counts = async (): Promise<Record<string, number>> =>
      Object.fromEntries(
        asGroupDetail(
          await (
            await f.h.request('GET', `/leagues/${f.leagueA}`, undefined, null)
          ).json()
        ).divisionTeams!.map(row => [row.divisionId, row.teams])
      )
    const before = (await counts())[f.playoffs] ?? 0
    const visiting = { team_id: f.teamB, division_id: f.playoffs }
    await f.h.db.insertInto('division_teams').values(visiting).execute()
    expect((await counts())[f.playoffs]).equals(before + 1)
    // One that has left is not counted.
    await f.h.db
      .updateTable('division_teams')
      .set({ active: false })
      .where('team_id', '=', visiting.team_id)
      .where('division_id', '=', visiting.division_id)
      .execute()
    expect((await counts())[f.playoffs] ?? 0).equals(before)
    await f.h.db
      .deleteFrom('division_teams')
      .where('team_id', '=', visiting.team_id)
      .where('division_id', '=', visiting.division_id)
      .execute()
  })
  it("carries each of its divisions' seasons, for the chips that name them", async () => {
    // Made in no season, a league division carries none.
    const before = asGroupDetail(
      await (
        await f.h.request('GET', `/leagues/${f.leagueA}`, undefined, null)
      ).json()
    )
    for (const child of before.children.filter(one => one.kind === 'division'))
      expect(child.season, child.id).equals(null)
    // League A's administrators put Demo Regular and Demo Playoffs in one
    // season.
    const season = 'szn_league_spring'
    await f.h.db
      .insertInto('seasons')
      .values({
        id: season,
        league_id: f.leagueA,
        name: 'Spring 2027',
        starts_on: '2027-03-01',
        ends_on: '2027-05-31',
        timezone: 'UTC'
      })
      .execute()
    // The Hawks play in one division of a season: Demo Regular, not both.
    await f.h.db
      .updateTable('division_teams')
      .set({ active: false })
      .where('team_id', '=', f.teamA)
      .where('division_id', '=', f.playoffs)
      .execute()
    await f.h.db
      .updateTable('divisions')
      .set({ season_id: season })
      .where('id', 'in', [f.divisionA, f.playoffs])
      .execute()
    const detail = asGroupDetail(
      await (
        await f.h.request('GET', `/leagues/${f.leagueA}`, undefined, null)
      ).json()
    )
    expect(detail.group).deep.include({ season: null, datesOverridden: false })
    const divisions = detail.children
      .filter(child => child.kind === 'division')
      .map(child => [child.id, child.season, child.datesOverridden])
    // In the league's order: their dates, then their names.
    expect(divisions).deep.equals([
      [f.playoffs, { id: season, name: 'Spring 2027' }, false],
      [f.divisionA, { id: season, name: 'Spring 2027' }, false]
    ])
    for (const team of detail.children.filter(child => child.kind === 'team'))
      expect(team).deep.include({ season: null, datesOverridden: false })
  })
  it('leaves division and team detail without league-only lists', async () => {
    for (const path of [`/divisions/${f.divisionA}`, `/teams/${f.teamA}`]) {
      const detail = asGroupDetail(
        await (await f.h.request('GET', path, undefined, 101)).json()
      )
      expect(detail.keptTeams, path).deep.equals([])
      expect(detail.teamDivisions, path).deep.equals([])
      expect(detail.teamsCreated, path).deep.equals([])
    }
  })
})
