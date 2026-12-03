import { expect } from 'chai'
import { after, before, beforeEach, describe, it } from 'mocha'

import { makeId } from '../../common/ids'
import { asGroupDetail, type GroupDetail } from '../../common/publicGroups'
import { type GroupFixture, groupFixture } from '../../test/groupFixtures'

/**
 * Game Rules on a league, a division and a team, through
 * `PUT /groups/:kind/:id` and the group reads, on `groupFixture`: Babe Ruth
 * (101) administers Demo League A, its Demo Regular and the Demo Hawks;
 * Ichiro (104) administers none of them.
 */
describe('Game Rules on leagues, divisions and teams', function () {
  this.timeout(60000)
  let f: GroupFixture

  const put = async (
    kind: 'league' | 'division' | 'team',
    id: string,
    body: unknown,
    userId = 101
  ): Promise<Response> =>
    await f.h.request('PUT', `/groups/${kind}/${id}`, body, userId)
  const raw = async (
    kind: 'league' | 'division' | 'team',
    id: string,
    userId = 101
  ): Promise<Record<string, unknown>> => {
    const answer = await f.h.request(
      'GET',
      `/${kind === 'league' ? 'leagues' : kind === 'division' ? 'divisions' : 'teams'}/${id}`,
      undefined,
      userId
    )
    expect(answer.status).equals(200)
    return (await answer.json()) as Record<string, unknown>
  }
  const detail = async (
    kind: 'league' | 'division' | 'team',
    id: string,
    userId = 101
  ): Promise<GroupDetail> => asGroupDetail(await raw(kind, id, userId))
  const stored = async (
    table: 'leagues' | 'divisions' | 'teams',
    id: string
  ): Promise<unknown> =>
    (
      await f.h.db
        .selectFrom(table)
        .select('game_rules')
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
    ).game_rules
  const seasonOf = async (divisionId: string): Promise<string> =>
    (
      await f.h.db
        .selectFrom('divisions')
        .select('season_id')
        .where('id', '=', divisionId)
        .executeTakeFirstOrThrow()
    ).season_id!

  before(async function () {
    f = await groupFixture()
  })
  after(async function () {
    await f.h.close()
  })
  beforeEach(async function () {
    for (const table of ['leagues', 'seasons', 'divisions', 'teams'] as const)
      await f.h.db.updateTable(table).set({ game_rules: null }).execute()
  })

  it('stores a league’s, a division’s and a team’s rules, cleaned, and clears them with null', async function () {
    for (const [kind, table, id] of [
      ['league', 'leagues', f.leagueA],
      ['division', 'divisions', f.divisionA],
      ['team', 'teams', f.teamA]
    ] as const) {
      const answer = await put(kind, id, {
        gameRules: {
          preset: 'ipride.C',
          overrides: { homeRunLimit: 2, stealing: 'sometimes', unknown: 1 },
          choices: { homeRuns: 'lower' }
        }
      })
      expect(answer.status, kind).equals(200)
      // A bad switch and the choices, which belong to a game, are dropped.
      expect(await stored(table, id), kind).deep.equals({
        preset: 'ipride.C',
        overrides: { homeRunLimit: 2 }
      })
      // An unknown preset and a bad override clean to nothing: none set.
      expect(
        (
          await put(kind, id, {
            gameRules: { preset: 'cricket', overrides: { fielders: 12 } }
          })
        ).status
      ).equals(200)
      expect(await stored(table, id), kind).equals(null)
      await put(kind, id, { gameRules: { preset: 'ipride.A' } })
      expect(await stored(table, id), kind).deep.equals({ preset: 'ipride.A' })
      expect((await put(kind, id, { gameRules: null })).status).equals(200)
      expect(await stored(table, id), kind).equals(null)
    }
  })

  it('refuses a non-administrator’s rules', async function () {
    for (const [kind, id] of [
      ['league', f.leagueA],
      ['division', f.divisionA],
      ['team', f.teamA]
    ] as const)
      expect(
        (await put(kind, id, { gameRules: { preset: 'ipride.C' } }, 104))
          .status,
        kind
      ).equals(403)
    expect(await stored('leagues', f.leagueA)).equals(null)
    expect(await stored('divisions', f.divisionA)).equals(null)
    expect(await stored('teams', f.teamA)).equals(null)
  })

  it('serves every reader the rules a group resolves to, with where each switch came from', async function () {
    await put('league', f.leagueA, { gameRules: { preset: 'ipride.C' } })
    await f.h.db
      .updateTable('seasons')
      .set({
        game_rules: JSON.stringify({ overrides: { stealing: true } })
      })
      .where('id', '=', await seasonOf(f.divisionA))
      .execute()
    await put('division', f.divisionA, {
      gameRules: { overrides: { homeRunLimit: 2 } }
    })

    const league = await detail('league', f.leagueA, 104)
    expect(league.resolvedGameRules?.presetId).equals('ipride.C')
    expect(league.resolvedGameRules?.source.homeRunLimit).deep.equals({
      level: 'league',
      kind: 'preset'
    })

    // League, then season, then division.
    const division = await detail('division', f.divisionA, 104)
    const served = division.resolvedGameRules!
    expect(served.presetId).equals('ipride.C')
    expect(served.rules.homeRunLimit).equals(2)
    expect(served.rules.stealing).equals(true)
    expect(served.source.homeRunLimit).deep.equals({
      level: 'division',
      kind: 'override'
    })
    expect(served.source.stealing).deep.equals({
      level: 'season',
      kind: 'override'
    })
    expect(served.source.twoStrikeFoul).deep.equals({
      level: 'league',
      kind: 'preset'
    })
    expect(served.summary).contains('HR limit 2')
    // Only an administrator is sent what the level stores.
    expect(division.canManage).equals(false)
    expect(
      Object.hasOwn(await raw('division', f.divisionA, 104), 'gameRules')
    ).equals(false)

    // A division that sets nothing, in a league that sets nothing: Baseball.
    const other = await detail('division', f.divisionB, 104)
    expect(other.resolvedGameRules?.presetId).equals('baseball')
    expect(other.resolvedGameRules?.source.homeRunLimit).deep.equals({
      level: null,
      kind: 'default'
    })
  })

  it('resolves a team through its active division that starts latest, else its league', async function () {
    // A team in no division follows its league, when it has one.
    const { league_id: leagueBefore } = await f.h.db
      .selectFrom('teams')
      .select('league_id')
      .where('id', '=', f.teamA)
      .executeTakeFirstOrThrow()
    await f.h.db
      .updateTable('teams')
      .set({ league_id: f.leagueA })
      .where('id', '=', f.teamA)
      .execute()
    await put('league', f.leagueA, { gameRules: { preset: 'ipride.E' } })
    expect(
      (await detail('team', f.teamA, 104)).resolvedGameRules?.presetId
    ).equals('ipride.E')

    // In two divisions of two seasons: the one that starts latest.
    const later = makeId('division')
    await f.h.db
      .insertInto('divisions')
      .values({
        id: later,
        league_id: f.leagueA,
        name: 'Demo Later',
        year: 2028,
        starts_on: '2028-03-01',
        ends_on: '2028-05-31'
      })
      .execute()
    await f.h.db
      .insertInto('division_teams')
      .values([
        { division_id: f.divisionA, team_id: f.teamA, active: true },
        { division_id: later, team_id: f.teamA, active: true }
      ])
      .execute()
    try {
      await put('division', f.divisionA, { gameRules: { preset: 'ipride.A' } })
      await put('division', later, { gameRules: { preset: 'ipride.C' } })
      await put('team', f.teamA, { gameRules: { overrides: { fielders: 11 } } })
      const team = (await detail('team', f.teamA, 104)).resolvedGameRules!
      expect(team.presetId).equals('ipride.C')
      expect(team.source.twoStrikeFoul).deep.equals({
        level: 'division',
        kind: 'preset'
      })
      expect(team.rules.fielders).equals(11)
      expect(team.source.fielders).deep.equals({
        level: 'team',
        kind: 'override'
      })
      // Once it leaves that division, the other is its own.
      await f.h.db
        .updateTable('division_teams')
        .set({ active: false })
        .where('division_id', '=', later)
        .execute()
      expect(
        (await detail('team', f.teamA, 104)).resolvedGameRules?.presetId
      ).equals('ipride.A')
    } finally {
      await f.h.db
        .deleteFrom('division_teams')
        .where('team_id', '=', f.teamA)
        .execute()
      await f.h.db.deleteFrom('divisions').where('id', '=', later).execute()
      if (leagueBefore !== f.leagueA)
        await f.h.db
          .updateTable('teams')
          .set({ league_id: leagueBefore })
          .where('id', '=', f.teamA)
          .execute()
    }
  })

  it('sends an administrator what each level stores, and null when it stores nothing', async function () {
    await put('league', f.leagueA, { gameRules: { preset: 'ipride.C' } })
    await put('team', f.teamA, {
      gameRules: { overrides: { homeRunLimit: null } }
    })
    expect((await detail('league', f.leagueA)).gameRules).deep.equals({
      preset: 'ipride.C'
    })
    expect((await detail('division', f.divisionA)).gameRules).equals(null)
    const team = await detail('team', f.teamA)
    expect(team.canManage).equals(true)
    // A null lifts an inherited limit, so it is kept.
    expect(team.gameRules).deep.equals({ overrides: { homeRunLimit: null } })
    expect(team.resolvedGameRules?.rules.homeRunLimit).equals(null)
  })
})
