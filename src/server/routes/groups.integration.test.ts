import { expect } from 'chai'
import { sql } from 'kysely'
import { after, before, beforeEach, describe, it } from 'mocha'
import { Client } from 'pg'

import { BASEBALL_GAME_RULES } from '../../common/gameRules/forGame'
import { makeId } from '../../common/ids'
import { asGroupDetail, type GroupDetail } from '../../common/publicGroups'
import { testDatabaseUrlOf } from '../../migrate/testDatabase'
import { type GroupFixture, groupFixture } from '../../test/groupFixtures'
import { SCREEN_SCOPES_CHANNEL } from '../socket/syncRevision'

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
  /**
   * The division's season. A league division is in none until an admin adds
   * it to one, so one is made for it, on its own dates, when it has none.
   */
  const seasonOf = async (divisionId: string): Promise<string> => {
    const division = await f.h.db
      .selectFrom('divisions')
      .select([
        'season_id',
        'league_id',
        'name',
        'starts_on',
        'ends_on',
        'timezone'
      ])
      .where('id', '=', divisionId)
      .executeTakeFirstOrThrow()
    if (division.season_id != null) return division.season_id
    const season = makeId('season')
    await f.h.db
      .insertInto('seasons')
      .values({
        id: season,
        league_id: division.league_id!,
        name: `${division.name} season`,
        starts_on: division.starts_on,
        ends_on: division.ends_on,
        timezone: division.timezone
      })
      .execute()
    await f.h.db
      .updateTable('divisions')
      .set({ season_id: season })
      .where('id', '=', divisionId)
      .execute()
    return season
  }

  let listener: Client | undefined
  const heard: Array<Record<string, unknown>> = []
  /** The games the commits since the last call noted, heard out and then forgotten. */
  const notedGames = async (): Promise<string[]> => {
    const mark = makeId('game')
    await sql`select pg_notify(${SCREEN_SCOPES_CHANNEL}, ${JSON.stringify({ mark })})`.execute(
      f.h.db
    )
    while (!heard.some(payload => payload.mark === mark))
      await new Promise(resolve => setTimeout(resolve, 10))
    const noted = heard
      .map(payload => payload.gameId)
      .filter((id): id is string => typeof id === 'string')
    heard.length = 0
    return [...new Set(noted)].sort()
  }

  before(async function () {
    f = await groupFixture()
    const { rows } = await sql<{
      name: string
    }>`select current_database() as name`.execute(f.h.db)
    listener = new Client({ connectionString: testDatabaseUrlOf(rows[0].name) })
    await listener.connect()
    listener.on('notification', notice => {
      if (notice.payload != null)
        heard.push(JSON.parse(notice.payload) as Record<string, unknown>)
    })
    await listener.query(`listen ${SCREEN_SCOPES_CHANNEL}`)
  })
  after(async function () {
    await listener?.end()
    await f.h.close()
  })
  beforeEach(async function () {
    for (const table of ['leagues', 'seasons', 'divisions', 'teams'] as const)
      await f.h.db.updateTable(table).set({ game_rules: null }).execute()
  })

  it('stores a league’s, a division’s and a team’s rules exactly as sent, and clears them with null', async function () {
    for (const [kind, table, id] of [
      ['league', 'leagues', f.leagueA],
      ['division', 'divisions', f.divisionA],
      ['team', 'teams', f.teamA]
    ] as const) {
      const answer = await put(kind, id, {
        gameRules: { preset: 'ipride.C', overrides: { homeRunLimit: 2 } }
      })
      expect(answer.status, kind).equals(200)
      expect(await stored(table, id), kind).deep.equals({
        preset: 'ipride.C',
        overrides: { homeRunLimit: 2 }
      })
      // A bad preset, switch or value, or a game's choices, is refused
      // naming it, and nothing the request sent is stored.
      for (const [gameRules, message] of [
        [{ preset: 'cricket' }, 'gameRules.preset is not a preset'],
        [
          { preset: 'ipride.A', overrides: { stealing: 'sometimes' } },
          'gameRules.overrides.stealing is not valid'
        ],
        [
          { overrides: { fielders: 12 } },
          'gameRules.overrides.fielders is not valid'
        ],
        [
          { overrides: { unknown: 1 } },
          'gameRules.overrides.unknown is not a switch'
        ],
        [
          { preset: 'ipride.A', choices: { homeRuns: 'lower' } },
          'gameRules.choices is not a field here'
        ]
      ] as const) {
        const refused = await put(kind, id, {
          name: 'Demo Renamed',
          gameRules
        })
        expect(refused.status, `${kind} ${JSON.stringify(gameRules)}`).equals(
          400
        )
        expect(((await refused.json()) as { message: string }).message).equals(
          message
        )
        expect(await stored(table, id), kind).deep.equals({
          preset: 'ipride.C',
          overrides: { homeRunLimit: 2 }
        })
      }
      // Neither field is none set here.
      expect((await put(kind, id, { gameRules: {} })).status).equals(200)
      expect(await stored(table, id), kind).equals(null)
      await put(kind, id, { gameRules: { preset: 'ipride.A' } })
      expect(await stored(table, id), kind).deep.equals({ preset: 'ipride.A' })
      expect((await put(kind, id, { gameRules: null })).status).equals(200)
      expect(await stored(table, id), kind).equals(null)
    }
    // The refused renames stored nothing either.
    expect((await detail('team', f.teamA)).group.name).not.equals(
      'Demo Renamed'
    )
  })

  /** This many hours from the fixture's now. */
  const hoursFromNow = (hours: number): Date =>
    new Date(f.clock.now().getTime() + hours * 60 * 60 * 1000)
  /** A game of these teams starting at `startAt`, locked when `locked`. */
  const game = async (
    home: string,
    away: string,
    divisionId: string | null,
    startAt: Date,
    locked = false
  ): Promise<string> => {
    const id = makeId('game')
    const now = f.clock.now()
    await f.h.db
      .insertInto('games')
      .values({
        id,
        home_team_id: home,
        away_team_id: away,
        division_id: divisionId,
        start_at: startAt,
        updated_at: now,
        ...(locked
          ? {
              locked_rules: JSON.stringify(BASEBALL_GAME_RULES),
              locked_at: now
            }
          : {})
      })
      .execute()
    return id
  }

  it('tells the unlocked games around now below a level whose rules change', async function () {
    // The Hawks play for Demo Regular.
    await f.h.db
      .insertInto('division_teams')
      .values({ division_id: f.divisionA, team_id: f.teamA, active: true })
      .execute()
    const games: string[] = []
    try {
      // Filed in no division, its home side the division's member.
      const member = await game(f.teamA, f.teamB, null, hoursFromNow(2))
      // Filed in the division, neither team its member.
      const filed = await game(
        f.teamB,
        f.standaloneTeam,
        f.divisionA,
        hoursFromNow(-30)
      )
      // Started, so locked: its rules no longer follow the division's.
      const locked = await game(
        f.teamA,
        f.teamB,
        f.divisionA,
        hoursFromNow(-1),
        true
      )
      // Nobody has it open yet.
      const nextWeek = await game(
        f.teamA,
        f.teamB,
        f.divisionA,
        hoursFromNow(24 * 7)
      )
      games.push(member, filed, locked, nextWeek)
      await notedGames()

      expect(
        (
          await put('division', f.divisionA, {
            gameRules: { preset: 'ipride.C' }
          })
        ).status
      ).equals(200)
      expect(await notedGames()).deep.equals([member, filed].sort())
      // The same rules again change nothing a game is served.
      await put('division', f.divisionA, { gameRules: { preset: 'ipride.C' } })
      expect(await notedGames()).deep.equals([])
      // A refused write tells nobody.
      await put('division', f.divisionA, { gameRules: { preset: 'cricket' } })
      expect(await notedGames()).deep.equals([])

      const league = await put('league', f.leagueA, {
        gameRules: { overrides: { stealing: false } }
      })
      expect(league.status).equals(200)
      const byLeague = await notedGames()
      expect(byLeague).to.include.members([member, filed])
      expect(byLeague).not.to.include.members([locked])
      expect(byLeague).not.to.include.members([nextWeek])

      await put('team', f.teamA, { gameRules: { overrides: { fielders: 10 } } })
      expect(await notedGames()).deep.equals([member])
    } finally {
      await f.h.db.deleteFrom('games').where('id', 'in', games).execute()
      await f.h.db
        .deleteFrom('division_teams')
        .where('team_id', '=', f.teamA)
        .execute()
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

  it('tells the unlocked games around now of a division moved to another season or out of its season, and of a team that joins or leaves a division', async function () {
    const { season_id: seasonBefore } = await f.h.db
      .selectFrom('divisions')
      .select('season_id')
      .where('id', '=', f.playoffs)
      .executeTakeFirstOrThrow()
    const fall = makeId('season')
    await f.h.db
      .insertInto('seasons')
      .values({
        id: fall,
        league_id: f.leagueA,
        name: 'Demo Fall',
        starts_on: '2027-09-01',
        ends_on: '2027-11-30',
        timezone: 'UTC'
      })
      .execute()
    const games: string[] = []
    try {
      // Filed in Demo Playoffs, whose season, and so its rules, move.
      const filed = await game(
        f.teamB,
        f.standaloneTeam,
        f.playoffs,
        hoursFromNow(2)
      )
      const started = await game(
        f.teamB,
        f.standaloneTeam,
        f.playoffs,
        hoursFromNow(-1),
        true
      )
      // The Hawks', filed in no division: its home side resolves through
      // the division the Hawks play for.
      const hawks = await game(f.teamA, f.teamB, null, hoursFromNow(-2))
      const hawksStarted = await game(
        f.teamA,
        f.teamB,
        null,
        hoursFromNow(-1),
        true
      )
      games.push(filed, started, hawks, hawksStarted)
      await notedGames()

      expect(
        (await put('division', f.playoffs, { seasonId: fall })).status
      ).equals(200)
      expect(await notedGames()).deep.equals([filed])
      // Moving it to the season it is in moves nothing.
      expect(
        (await put('division', f.playoffs, { seasonId: fall })).status
      ).equals(200)
      expect(await notedGames()).deep.equals([])
      // Taken out of its season, it resolves without the season's rules;
      // taking it out again moves nothing.
      expect(
        (await put('division', f.playoffs, { seasonId: null })).status
      ).equals(200)
      expect(await notedGames()).deep.equals([filed])
      expect(
        (await put('division', f.playoffs, { seasonId: null })).status
      ).equals(200)
      expect(await notedGames()).deep.equals([])

      // The Hawks join Demo Regular: Babe Ruth administers both, and
      // confirms both sides.
      const joined = await f.h.request(
        'POST',
        '/relationship-requests',
        {
          kind: 'participation',
          teamId: f.teamA,
          divisionId: f.divisionA,
          sender: { kind: 'division', id: f.divisionA },
          confirmBoth: true,
          idempotencyKey: `join-${makeId('audit')}`
        },
        101
      )
      expect(joined.status).equals(201)
      expect(((await joined.json()) as { status: string }).status).equals(
        'accepted'
      )
      expect(await notedGames()).deep.equals([hawks])

      // And leave it.
      const left = await f.h.request(
        'DELETE',
        `/divisions/${f.divisionA}/memberships/${f.teamA}`,
        undefined,
        101
      )
      expect(left.status).equals(200)
      expect(await notedGames()).deep.equals([hawks])
    } finally {
      await f.h.db.deleteFrom('games').where('id', 'in', games).execute()
      await f.h.db
        .deleteFrom('division_teams')
        .where('team_id', '=', f.teamA)
        .execute()
      await f.h.db
        .updateTable('divisions')
        .set({ season_id: seasonBefore })
        .where('id', '=', f.playoffs)
        .execute()
      await f.h.db.deleteFrom('seasons').where('id', '=', fall).execute()
    }
  })
})
