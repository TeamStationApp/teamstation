import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'

import { asApiKey } from '../../common/apiKeys'
import { userIdOfGumbo } from '../../common/userId'
import { type ApiFixture, apiFixture } from '../../test/apiFixture'
import {
  type CrossDivisionWorld,
  crossDivisionWorld
} from '../../test/crossDivisionWorld'
import { mintUserId } from '../../test/historicalUserIds'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'
import { apiKeyRoutes } from '../routes/apiKeys'
import { graphqlRoutes, MAX_QUERY_LENGTH } from '../routes/graphql'
import { umpireRoutes } from '../routes/umpires'
import { insertUser } from '../users/insertUser'
import { MAX_READS } from './restReader'
import { MAX_DEPTH } from './schema'

/**
 * The GraphQL API on the real REST routes, as `apiFixture`'s people.
 *
 * Alfonso Soriano (201) plays for Demo Hawks; Tim Raines (106) is his
 * guardian; Ichiro (104) coaches the Hawks; Juan Pierre (211) is their
 * songkeeper; Grant Hartwig (207) follows them and belongs to nothing; José
 * Alvarez (105) is a site administrator. Alfonso's line in the Comets' game
 * is for his side alone.
 */
interface Answer {
  status: number
  body: {
    data?: any
    errors?: Array<{
      message: string
      path?: string[]
      extensions?: { status?: number }
    }>
  }
  text: string
}

describe('the GraphQL API', function () {
  this.timeout(120000)

  let f: ApiFixture
  let origin = ''
  const alfonso = userIdOfGumbo(201)

  before(async function () {
    f = await apiFixture(undefined, undefined, (app, { db }) => {
      app.use('/api/v1', apiKeyRoutes(db, { sessionSecret: 'graphql-test' }))
      app.use('/api/v1', graphqlRoutes({ db, origin: () => origin }))
      app.use('/api/v1', umpireRoutes(db))
    })
    origin = f.h.origin
    // Demo League A manages umpires: Ichiro (104) has saved weekday
    // evenings, Tim Raines (106) nothing, and Ichiro umpires the first game.
    await f.h.db
      .updateTable('leagues')
      .set({ umpire_management: true })
      .where('id', '=', f.leagueA)
      .execute()
    await f.h.db
      .insertInto('umpire_levels')
      .values({
        id: 'ulv_gql',
        league_id: f.leagueA,
        name: 'majors',
        position: 0
      })
      .execute()
    await f.h.db
      .insertInto('league_umpires')
      .values(
        [104, 106].map(person => ({
          league_id: f.leagueA,
          user_id: userIdOfGumbo(person),
          granted_by: userIdOfGumbo(101)
        }))
      )
      .execute()
    await f.h.db
      .insertInto('umpire_availability')
      .values({
        user_id: userIdOfGumbo(104),
        league_id: f.leagueA,
        levels: ['ulv_gql'],
        days: [0, 1, 2, 3, 4],
        from_time: '17:00',
        to_time: '22:00',
        timezone: 'America/Los_Angeles'
      })
      .execute()
    await f.h.db
      .insertInto('umpire_assignments')
      .values({
        game_id: f.games[0].id,
        slot: 'uty_plate:1',
        user_id: userIdOfGumbo(104),
        assigned_by: userIdOfGumbo(101)
      })
      .execute()
    await f.h.db
      .updateTable('games')
      .set({
        notes: 'Bring the blue jerseys',
        arrival_time_delta: 45,
        linescore: JSON.stringify({
          away: {
            runs: [0, 1, 2],
            r: 3,
            h: 7,
            e: 1,
            bb: 3,
            k: 5,
            hr: 1,
            hbp: 2
          },
          home: {
            runs: [2, 0, 4],
            r: 6,
            h: 8,
            e: 0,
            bb: 2,
            k: 4,
            hr: 1,
            hbp: 0
          }
        })
      })
      .where('id', '=', f.games[0].id)
      .execute()
    // The Hawks' other game kept its innings, and the home side made no play
    // in the bottom of the second: its runs skip that half.
    await f.h.db
      .updateTable('games')
      .set({
        linescore: JSON.stringify({
          away: {
            runs: [1, 0, 2],
            r: 3,
            h: 5,
            e: 0,
            bb: 1,
            k: 2,
            hr: 0,
            hbp: 0
          },
          home: { runs: [0, 1], r: 1, h: 3, e: 1, bb: 0, k: 4, hr: 0, hbp: 0 },
          innings: [
            { num: 1, away: { runs: 1 }, home: { runs: 0 } },
            { num: 2, away: { runs: 0 }, home: {} },
            { num: 3, away: { runs: 2 }, home: { runs: 1 } }
          ]
        })
      })
      .where('id', '=', f.games[1].id)
      .execute()
  })

  after(async function () {
    await f?.h.close()
  })

  const ask = async (
    who: number | string | null,
    query: string,
    variables?: Record<string, unknown>
  ): Promise<Answer> => {
    const response = await f.h.request(
      'POST',
      '/graphql',
      { query, ...(variables == null ? {} : { variables }) },
      who
    )
    const text = await response.text()
    return { status: response.status, body: JSON.parse(text), text }
  }

  const ROSTER = `query ($team: ID!) {
    team(id: $team) { roster { section player { id name fullName } } }
  }`

  describe('names', function () {
    const alfonsoOf = (
      answer: Answer
    ): { name: string; fullName: string | null } =>
      answer.body.data.team.roster.find(
        (entry: { player: { id: string } }) => entry.player.id === alfonso
      ).player

    for (const [who, person] of [
      ['a follower', 207],
      ['a songkeeper', 211]
    ] as const)
      it(`gives ${who} the short name, and the stored full name nowhere`, async function () {
        const answer = await ask(person, ROSTER, { team: f.teamA })
        expect(answer.status).equals(200)
        expect(alfonsoOf(answer)).deep.equals({
          id: alfonso,
          name: 'Alfonso S',
          fullName: null
        })
        expect(answer.text).not.includes('Soriano')
      })

    for (const [who, person] of [
      ['a coach of his team', 104],
      ['his guardian', 106],
      ['a site administrator', 105]
    ] as const)
      it(`gives ${who} the full name, as his name too`, async function () {
        const answer = await ask(person, ROSTER, { team: f.teamA })
        expect(alfonsoOf(answer)).deep.include({
          name: 'Alfonso Soriano',
          fullName: 'Alfonso Soriano'
        })
      })

    it('reads one player as the player route gives them, and not where it refuses', async function () {
      const query = `{ player(id: "${alfonso}") { id name fullName teams { team { id name } jersey } } }`
      const songkeeper = await ask(211, query)
      expect(songkeeper.body.data.player).deep.include({
        id: alfonso,
        name: 'Alfonso S',
        fullName: null
      })
      expect(songkeeper.body.data.player.teams[0]).deep.equals({
        team: { id: f.teamA, name: 'Demo Hawks' },
        jersey: '7'
      })
      expect(songkeeper.text).not.includes('Soriano')
      // The player route keeps a player's page from somebody outside his
      // teams, so the query does too.
      const follower = await ask(207, query)
      expect(follower.body.data.player).equals(null)
      expect(follower.body.errors?.[0].extensions?.status).equals(404)
    })
  })

  describe('teams', function () {
    it('gives the team fields the team routes give, and keeps a member’s figures from a non-member', async function () {
      const query = `query ($team: ID!) {
        team(id: $team) { id name timezone canViewPrivate nonMemberView batting { player { name } h } }
      }`
      const outside = await ask(207, query, { team: f.teamA })
      expect(outside.body.data.team).deep.include({
        id: f.teamA,
        name: 'Demo Hawks',
        canViewPrivate: false,
        nonMemberView: true,
        batting: null
      })
      expect(
        outside.body.errors?.map(({ message, path, extensions }) => ({
          message,
          path,
          extensions
        }))
      ).deep.equals([
        {
          message: 'You need to be a member of one of the teams to see this.',
          path: ['team', 'batting'],
          extensions: { status: 403 }
        }
      ])
      const inside = await ask(104, query, { team: f.teamA })
      expect(inside.body.errors).equals(undefined)
      expect(inside.body.data.team).deep.include({
        canViewPrivate: true,
        nonMemberView: false
      })
      expect(
        inside.body.data.team.batting
          .map((line: { h: number }) => line.h)
          .sort()
      ).deep.equals([2, 4])
    })

    it('gives a short name and a year only where a listing carried them, and says so', async function () {
      const answer = await ask(
        101,
        `{ team(id: "${f.teamA}") { shortName } divisions { id year } division(id: "${f.divisionA}") { year }
           shortName: __type(name: "Team") { fields { name description } }
           year: __type(name: "Division") { fields { name description } } }`
      )
      expect(answer.body.data.team.shortName).equals(null)
      expect(answer.body.data.division.year).equals(null)
      const listed = answer.body.data.divisions.find(
        (division: { id: string }) => division.id === f.divisionA
      )
      expect(listed.year).to.be.a('number')
      const described = (type: string, field: string): string =>
        answer.body.data[type].fields.find(
          (each: { name: string }) => each.name === field
        ).description
      expect(described('shortName', 'shortName')).includes('listing')
      expect(described('year', 'year')).includes('listing')
    })

    it('lists the caller’s teams as GET /teams does', async function () {
      const answer = await ask(
        104,
        '{ teams { id name record { wins losses } } }'
      )
      expect(
        answer.body.data.teams.map((team: { id: string }) => team.id)
      ).includes(f.teamA)
      const listed = (await (
        await f.h.request('GET', '/teams', undefined, 104)
      ).json()) as Array<{ id: string }>
      expect(
        answer.body.data.teams.map((team: { id: string }) => team.id)
      ).deep.equals(listed.map(team => team.id))
    })
  })

  describe('games', function () {
    const GAME = `query ($game: ID!) {
      game(id: $game) {
        id nonMemberView notes arrivalTimeDelta ingestMessage scoringOwner
        homeScore awayScore homeTeam { name } awayTeam { name }
        lineScore { home { runs r h e } away { runs r h } }
        boxScore { batting { player { name } ab h avg } pitching { player { name } ip era } }
      }
    }`

    it('gives a non-member the non-member view: runs, and none of the private fields or player lines', async function () {
      const answer = await ask(207, GAME, { game: f.games[0].id })
      const game = answer.body.data.game
      expect(game).deep.include({
        nonMemberView: true,
        notes: null,
        arrivalTimeDelta: null,
        ingestMessage: null,
        scoringOwner: null,
        homeScore: 6,
        awayScore: 3,
        boxScore: null
      })
      expect(game.lineScore.home).deep.equals({
        runs: [2, 0, 4],
        r: 6,
        h: null,
        e: null
      })
      expect(answer.body.errors?.map(error => error.path)).deep.equals([
        ['game', 'boxScore']
      ])
      expect(answer.body.errors?.[0].extensions?.status).equals(403)
      expect(answer.text).not.includes('Bring the blue jerseys')
    })

    it('gives a member of a side the full detail, with the box score’s player lines', async function () {
      const answer = await ask(104, GAME, { game: f.games[0].id })
      expect(answer.body.errors).equals(undefined)
      const game = answer.body.data.game
      expect(game).deep.include({
        nonMemberView: false,
        notes: 'Bring the blue jerseys',
        arrivalTimeDelta: 45
      })
      expect(game.lineScore.home.h).equals(8)
      // The Hawks' coach reads his players in full, as the box score names
      // them to him.
      expect(game.boxScore.batting).deep.include({
        player: { name: 'Alfonso Soriano' },
        ab: 4,
        h: 3,
        avg: 0.75
      })
      expect(game.boxScore.pitching).deep.equals([
        { player: { name: 'Ben Chapman' }, ip: '6.0', era: 2 }
      ])
    })

    const INNINGS = `query ($game: ID!) {
      game(id: $game) {
        nonMemberView
        lineScore {
          home { runs r h }
          innings { num away { runs } home { runs } }
        }
      }
    }`
    const PLACED = [
      { num: 1, away: { runs: 1 }, home: { runs: 0 } },
      { num: 2, away: { runs: 0 }, home: { runs: null } },
      { num: 3, away: { runs: 2 }, home: { runs: 1 } }
    ]

    it('places each run in its inning, a half with no plays as null', async function () {
      const answer = await ask(104, INNINGS, { game: f.games[1].id })
      expect(answer.body.errors).equals(undefined)
      const line = answer.body.data.game.lineScore
      // runs alone would put the home side's run in the second.
      expect(line.home.runs).deep.equals([0, 1])
      expect(line.innings).deep.equals(PLACED)
    })

    it('gives a non-member the innings’ numbers and runs, and no other totals', async function () {
      const answer = await ask(207, INNINGS, { game: f.games[1].id })
      const game = answer.body.data.game
      expect(game.nonMemberView).equals(true)
      expect(game.lineScore.innings).deep.equals(PLACED)
      expect(game.lineScore.home).deep.equals({ runs: [0, 1], r: 1, h: null })
    })

    it('answers null innings for a line score stored without them', async function () {
      const answer = await ask(104, INNINGS, { game: f.games[0].id })
      expect(answer.body.errors).equals(undefined)
      expect(answer.body.data.game.lineScore.innings).equals(null)
      expect(answer.body.data.game.lineScore.home.runs).deep.equals([2, 0, 4])
    })

    it('reads a team’s games, each as the game route gives it', async function () {
      const answer = await ask(
        207,
        `query ($team: ID!) { team(id: $team) { games { id nonMemberView notes } } }`,
        { team: f.teamA }
      )
      expect(answer.body.data.team.games).to.have.length(2)
      for (const game of answer.body.data.team.games)
        expect(game).deep.include({ nonMemberView: true, notes: null })
    })

    it('answers a forfeited game’s official scores by game(id) and by a team’s games alike, and an ordinary game’s played ones', async function () {
      const [forfeited, other] = f.games
      // Played 6–3 with the Hawks at home, then forfeited by the Hawks: 0–7.
      await f.h.db
        .updateTable('games')
        .set({
          official_result: 'forfeit',
          forfeiting_team_id: f.teamA,
          official_home_score: 0,
          official_away_score: 7
        })
        .where('id', '=', forfeited.id)
        .execute()
      try {
        for (const who of [207, 104]) {
          const scoresOf = async (
            gameId: string
          ): Promise<Record<string, unknown>> =>
            (
              await ask(
                who,
                `query ($game: ID!) { game(id: $game) { status homeScore awayScore } }`,
                { game: gameId }
              )
            ).body.data.game
          expect(await scoresOf(forfeited.id), String(who)).deep.equals({
            status: 'final',
            homeScore: 0,
            awayScore: 7
          })
          expect(await scoresOf(other.id), String(who)).deep.equals({
            status: 'final',
            homeScore: 2,
            awayScore: 5
          })
          const listed = await ask(
            who,
            `query ($team: ID!) { team(id: $team) { games { id status homeScore awayScore } } }`,
            { team: f.teamA }
          )
          expect(listed.body.errors, String(who)).equals(undefined)
          const games = listed.body.data.team.games as Array<{ id: string }>
          expect(
            games.find(game => game.id === forfeited.id),
            String(who)
          ).deep.equals({
            id: forfeited.id,
            status: 'final',
            homeScore: 0,
            awayScore: 7
          })
          expect(
            games.find(game => game.id === other.id),
            String(who)
          ).deep.equals({
            id: other.id,
            status: 'final',
            homeScore: 2,
            awayScore: 5
          })
        }
      } finally {
        await f.h.db
          .updateTable('games')
          .set({
            official_result: null,
            forfeiting_team_id: null,
            official_home_score: null,
            official_away_score: null
          })
          .where('id', '=', forfeited.id)
          .execute()
      }
    })
  })

  describe('divisions', function () {
    it('reads a division’s teams, standings and lines as the division routes give them, and a game’s division', async function () {
      const answer = await ask(
        101,
        `query ($division: ID!, $game: ID!, $team: ID!) {
          division(id: $division) {
            teams { id name }
            standings { team { id name } wins losses ties }
            batting { name h }
            pitching { name outs }
          }
          game(id: $game) { division { id name } }
          team(id: $team) { pitching(divisionId: $division) { name outs } }
        }`,
        { division: f.divisionA, game: f.games[0].id, team: f.teamA }
      )
      expect(answer.body.errors).equals(undefined)
      const { division, game, team } = answer.body.data
      const rest = async <T>(path: string): Promise<T> =>
        (await (await f.h.request('GET', path, undefined, 101)).json()) as T
      interface Line {
        shortName: string
        h: number
        outs: number
      }
      const teams = await rest<Array<{ id: string; name: string }>>(
        `/divisions/${f.divisionA}/teams`
      )
      expect(division.teams).deep.equals(
        teams.map(row => ({ id: row.id, name: row.name }))
      )
      const standings = await rest<
        Array<{
          teamId: string
          teamName: string
          w: number
          l: number
          t: number
        }>
      >(`/divisions/${f.divisionA}/standings`)
      expect(division.standings).to.have.length.above(0)
      expect(division.standings).deep.equals(
        standings.map(row => ({
          team: { id: row.teamId, name: row.teamName },
          wins: row.w,
          losses: row.l,
          ties: row.t
        }))
      )
      const stats = await rest<{ batting: Line[]; pitching: Line[] }>(
        `/divisions/${f.divisionA}/stats`
      )
      expect(division.batting).deep.equals(
        stats.batting.map(line => ({ name: line.shortName, h: line.h }))
      )
      expect(division.pitching).deep.equals(
        stats.pitching.map(line => ({ name: line.shortName, outs: line.outs }))
      )
      const detail = await rest<{ group: { name: string } }>(
        `/divisions/${f.divisionA}`
      )
      expect(game.division).deep.equals({
        id: f.divisionA,
        name: detail.group.name
      })
      const pitching = await rest<Line[]>(
        `/teams/${f.teamA}/stats?kind=pitching&divisionId=${f.divisionA}`
      )
      expect(team.pitching).to.have.length.above(0)
      expect(team.pitching).deep.equals(
        pitching.map(line => ({ name: line.shortName, outs: line.outs }))
      )
    })
  })

  describe('stat lines', function () {
    const LINES = `query ($game: ID!) {
      game(id: $game) { statLines { player { id } batting { h hr } pitching { k } } }
    }`

    it('returns no line for a game the caller cannot open, and every line to a site administrator', async function () {
      const coach = await ask(104, LINES, { game: f.cometsGame })
      expect(coach.body.data.game.statLines).equals(null)
      expect(coach.body.errors?.[0].extensions?.status).equals(403)
      expect(coach.text).not.includes(alfonso)
      const admin = await ask(105, LINES, { game: f.cometsGame })
      expect(admin.body.errors).equals(undefined)
      expect(admin.body.data.game.statLines).deep.equals([
        { player: { id: alfonso }, batting: { h: 2, hr: 1 }, pitching: null }
      ])
    })

    it('puts batting and pitching on one line a player', async function () {
      const answer = await ask(104, LINES, { game: f.games[0].id })
      const ben = answer.body.data.game.statLines.find(
        (line: { player: { id: string } }) =>
          line.player.id === userIdOfGumbo(202)
      )
      expect(ben).deep.equals({
        player: { id: userIdOfGumbo(202) },
        batting: { h: 0, hr: 0 },
        pitching: { k: 7 }
      })
    })

    it('gives a withdrawn line its placeholder and no player', async function () {
      const { db } = f.h
      const game = f.games[0].id
      const row = await db
        .selectFrom('games')
        .select(['home_team_id', 'away_team_id'])
        .where('id', '=', game)
        .executeTakeFirstOrThrow()
      await db
        .insertInto('group_requests')
        .values({
          id: 'grq_graphql_withdrawn',
          kind: 'playerAdd',
          sender_id: userIdOfGumbo(202),
          sender_scope_type: 'team',
          sender_scope_id: row.home_team_id,
          terms: '{}',
          status: 'declined',
          sent_at: new Date(0),
          expires_at: new Date(1)
        })
        .execute()
      const lines = `query ($game: ID!) {
        game(id: $game) {
          statLines { player { id } batting { name h } pitching { name k } }
        }
      }`
      await db
        .insertInto('game_withdrawn_players')
        .values({
          game_id: game,
          user_id: userIdOfGumbo(202),
          side: 'home',
          request_id: 'grq_graphql_withdrawn',
          label: 'HWKS A'
        })
        .execute()
      try {
        const answer = await ask(104, lines, { game })
        expect(answer.body.errors).equals(undefined)
        const gone = answer.body.data.game.statLines.filter(
          (line: { player: unknown }) => line.player == null
        )
        expect(gone).has.length(1)
        expect(gone[0].pitching).deep.equals({ name: 'HWKS A', k: 7 })
        // Their own figures leave the game out.
        const own = `{ stats(perspective: PITCHING, filter: { playerId: "${userIdOfGumbo(202)}" }) { pa k } }`
        const figures = (await ask(104, own)).body.data.stats
        expect(figures.map((row: { k: number }) => row.k)).not.includes(7)
        // By player too, with the withdrawal held on the row they merged into.
        const kept = await insertUser(db, {
          display_name: 'Kept Row',
          password_hash: null,
          login_enabled: false,
          is_admin: false
        })
        await db
          .updateTable('game_withdrawn_players')
          .set({ user_id: kept })
          .where('game_id', '=', game)
          .execute()
        await db
          .updateTable('users')
          .set({ merged_into: kept })
          .where('id', '=', userIdOfGumbo(202))
          .execute()
        try {
          const grouped = `{ stats(perspective: PITCHING, groupBy: [PLAYER]) { k } }`
          const rows = (await ask(105, grouped)).body.data.stats
          expect(rows.map((row: { k: number }) => row.k)).not.includes(7)
        } finally {
          await db
            .updateTable('users')
            .set({ merged_into: null })
            .where('id', '=', userIdOfGumbo(202))
            .execute()
        }
      } finally {
        await db
          .deleteFrom('group_requests')
          .where('id', '=', 'grq_graphql_withdrawn')
          .execute()
      }
    })

    it('counts a player’s games over the lines the caller may see', async function () {
      const query = `{ player(id: "${alfonso}") { stats { games batting { h hr avg } } } }`
      expect((await ask(104, query)).body.data.player.stats).deep.include({
        games: 2
      })
      expect((await ask(105, query)).body.data.player.stats).deep.equals({
        games: 3,
        batting: { h: 6, hr: 2, avg: 0.545 }
      })
    })
  })

  describe('stats from the database', function () {
    const STATS = `query ($filter: StatsFilter, $groupBy: [StatsGroup!], $perspective: StatsPerspective!, $orderBy: StatsOrder, $limit: Int) {
      stats(filter: $filter, groupBy: $groupBy, perspective: $perspective, orderBy: $orderBy, limit: $limit) {
        player { id name } team { id name } opponent { id name } division { id name }
        side outs runners firstPitch games pa ab h hr k rbi avg slg ops kRate
        firstPitchKnown firstPitchStrikeRate firstPitchBallRate whip ip outsMade
        pitches pitchedPa pitchesPerPa
      }
    }`
    const stats = async (
      who: number | string,
      variables: Record<string, unknown>
    ): Promise<Answer> =>
      await ask(who, STATS, { perspective: 'BATTING', ...variables })

    it('counts only the games the caller may open, and every game for a site administrator', async function () {
      const filter = { playerId: alfonso }
      const coach = await stats(104, { filter })
      expect(coach.body.errors).equals(undefined)
      expect(coach.body.data.stats).to.have.length(1)
      expect(coach.body.data.stats[0]).deep.include({
        games: 1,
        pa: 4,
        ab: 4,
        h: 3,
        hr: 1,
        avg: 0.75
      })
      const admin = await stats(105, { filter })
      expect(admin.body.data.stats[0]).deep.include({
        games: 2,
        pa: 7,
        h: 5,
        hr: 2
      })
      // His guardian sees every game of his, as on his stats page.
      const guardian = await stats(106, { filter })
      expect(guardian.body.data.stats[0]).deep.include({ games: 2, pa: 7 })
      // Nobody outside his teams sees a line of his.
      expect((await stats(207, { filter })).body.data.stats).deep.equals([])
    })

    it('splits by outs, by runners and by the first pitch', async function () {
      const filter = { playerId: alfonso }
      const byOuts = await stats(105, { filter, groupBy: ['OUTS'] })
      const outs = Object.fromEntries(
        (
          byOuts.body.data.stats as Array<{
            outs: number
            pa: number
            h: number
          }>
        ).map(line => [line.outs, [line.pa, line.h]])
      )
      expect(outs).deep.equals({ 0: [3, 2], 1: [2, 1], 2: [2, 2] })
      const risp = await stats(105, {
        filter: { ...filter, runners: 'SCORING_POSITION' }
      })
      expect(risp.body.data.stats[0]).deep.include({ pa: 2, h: 2, avg: 1 })
      const byRunners = await stats(105, { filter, groupBy: ['RUNNERS'] })
      expect(
        (byRunners.body.data.stats as Array<{ runners: string; pa: number }>)
          .map(line => `${line.runners}:${line.pa}`)
          .sort()
      ).deep.equals(['empty:4', 'first:1', 'scoringPosition:2'])
      const twoOuts = await stats(105, { filter: { ...filter, outs: [2] } })
      expect(twoOuts.body.data.stats[0]).deep.include({ pa: 2, h: 2, hr: 1 })
      const firstBall = await stats(105, {
        filter: { ...filter, firstPitch: 'BALL' }
      })
      expect(firstBall.body.data.stats[0]).deep.include({ pa: 3, h: 2, k: 1 })
    })

    it('splits by home and away, by opponent, by division and by dates', async function () {
      const filter = { playerId: alfonso }
      const byOpponent = await stats(105, {
        filter,
        groupBy: ['OPPONENT'],
        orderBy: 'PA'
      })
      expect(
        (
          byOpponent.body.data.stats as Array<{
            opponent: { id: string; name: string }
            pa: number
          }>
        ).map(line => [line.opponent.name, line.pa])
      ).deep.equals([
        ['Demo Eagles', 4],
        ['Demo Rookies', 3]
      ])
      const home = await stats(105, { filter: { ...filter, side: 'HOME' } })
      expect(home.body.data.stats[0]).deep.include({ pa: 7 })
      expect(
        (await stats(105, { filter: { ...filter, side: 'AWAY' } })).body.data
          .stats
      ).deep.equals([])
      const since = await stats(105, {
        filter: { ...filter, from: '2026-09-10T00:00:00Z' }
      })
      expect(since.body.data.stats[0]).deep.include({ pa: 4, games: 1 })
      const byDivision = await stats(105, { filter, groupBy: ['DIVISION'] })
      expect(
        (byDivision.body.data.stats as Array<{ division: { id: string } }>)
          .map(line => line.division.id)
          .sort()
      ).deep.equals([f.playoffs, f.divisionA].sort())
      const team = await stats(105, {
        filter: { teamId: f.teamA },
        groupBy: ['PLAYER', 'TEAM']
      })
      expect(
        (
          team.body.data.stats as Array<{
            player: { id: string; name: string }
            team: { id: string; name: string }
            pa: number
            rbi: number
          }>
        ).map(line => [line.player.name, line.team.name, line.pa, line.rbi])
      ).deep.equals([
        // The site administrator reads every player in full.
        ['Alfonso Soriano', 'Demo Hawks', 4, 2],
        // Drew Ellis's only line is a run batted in pinch-hitting.
        ['Drew Ellis', 'Demo Hawks', 0, 1]
      ])
      // A team's, an opponent's and a member's figures by division count
      // each line where the site administrator's whole read counts it.
      type ByDivision = Array<{
        team: { id: string } | null
        opponent: { id: string } | null
        division: { id: string } | null
        pa: number
      }>
      const lines = async (
        who: number,
        variables: Record<string, unknown>
      ): Promise<ByDivision> => {
        const answer = await stats(who, variables)
        expect(answer.body.errors).equals(undefined)
        return answer.body.data.stats as ByDivision
      }
      const counted = (rows: ByDivision): string[] =>
        rows.map(row => `${row.division?.id} ${row.pa}`).sort()
      const everyTeam = await lines(105, { groupBy: ['TEAM', 'DIVISION'] })
      expect(everyTeam).length.greaterThan(0)
      expect(
        counted(
          await lines(105, {
            filter: { teamId: f.teamA },
            groupBy: ['DIVISION']
          })
        )
      ).deep.equals(counted(everyTeam.filter(row => row.team?.id === f.teamA)))
      const everyOpponent = await lines(105, {
        groupBy: ['OPPONENT', 'DIVISION']
      })
      expect(
        counted(
          await lines(105, {
            filter: { opponentId: f.teamA },
            groupBy: ['DIVISION']
          })
        )
      ).deep.equals(
        counted(everyOpponent.filter(row => row.opponent?.id === f.teamA))
      )
      const sum = (rows: ByDivision): number =>
        rows.reduce((total, row) => total + row.pa, 0)
      const member = await lines(104, { groupBy: ['DIVISION'] })
      expect(sum(member)).equals(sum(await lines(104, {})))
      // A date alone would be UTC midnight, not the caller's: a time with
      // its offset is required.
      for (const from of ['yesterday', '2026-09-10', '2026-09-10T00:00:00']) {
        const bad = await stats(105, { filter: { from } })
        expect(bad.body.errors?.[0], from).deep.include({
          message:
            'from must be an ISO 8601 time with its offset, as 2026-05-01T00:00:00-07:00'
        })
      }
      const local = await stats(105, {
        filter: { ...filter, from: '2026-09-09T17:00:00-07:00' }
      })
      expect(local.body.data.stats[0]).deep.include({ pa: 4, games: 1 })
      const outs = await stats(105, { filter: { outs: [100000] } })
      expect(outs.body.errors?.[0]).deep.include({
        message: 'outs must be 0, 1 or 2'
      })
    })

    it('gives a pitcher how often he starts a batter with a strike, or a ball', async function () {
      const ben = await stats(104, {
        perspective: 'PITCHING',
        filter: { playerId: userIdOfGumbo(202) },
        groupBy: ['PLAYER']
      })
      expect(ben.body.errors).equals(undefined)
      expect(ben.body.data.stats[0]).deep.include({
        // His coach reads him in full.
        player: { id: userIdOfGumbo(202), name: 'Ben Chapman' },
        pa: 3,
        k: 2,
        outsMade: 3,
        ip: '1.0',
        // He threw the first pitch of two of them, and 8 pitches to his 3
        // batters.
        firstPitchKnown: 2,
        firstPitchStrikeRate: 0.5,
        firstPitchBallRate: 0.5,
        kRate: 0.667,
        pitches: 8,
        pitchedPa: 3,
        pitchesPerPa: 2.667
      })
      // His pitches go by the outs as each was thrown, and stay together by
      // the first pitch they followed.
      const pitching = {
        perspective: 'PITCHING',
        filter: { playerId: userIdOfGumbo(202) }
      }
      const byOuts = await stats(104, { ...pitching, groupBy: ['OUTS'] })
      expect(
        (
          byOuts.body.data.stats as Array<{
            outs: number
            pa: number
            pitches: number
          }>
        )
          .map(line => [line.outs, line.pa, line.pitches])
          .sort(([a], [b]) => a - b)
      ).deep.equals([
        [0, 1, 3],
        [1, 1, 3],
        [2, 1, 2]
      ])
      const ball = await stats(104, {
        ...pitching,
        filter: { ...pitching.filter, firstPitch: 'BALL' }
      })
      expect(ball.body.data.stats[0]).deep.include({
        pa: 1,
        pitches: 3,
        firstPitchKnown: 1,
        firstPitchBallRate: 1
      })
      const byFirst = await stats(104, {
        ...pitching,
        groupBy: ['FIRST_PITCH']
      })
      expect(
        (
          byFirst.body.data.stats as Array<{
            firstPitch: string | null
            pitches: number
          }>
        )
          .map(line => `${String(line.firstPitch)}:${line.pitches}`)
          .sort()
      ).deep.equals(['ball:3', 'null:2', 'strike:3'])
      // A reliever who only picked a runner off still has his line: his out.
      const relief = await stats(104, {
        perspective: 'PITCHING',
        filter: { teamId: f.teamA },
        groupBy: ['PLAYER']
      })
      expect(
        (
          relief.body.data.stats as Array<{
            player: { name: string }
            pa: number
            outsMade: number
            ip: string
          }>
        ).map(line => [line.player.name, line.pa, line.outsMade, line.ip])
      ).deep.equals([
        ['Ben Chapman', 3, 3, '1.0'],
        ['Cody Decker', 0, 1, '0.1']
      ])
      // A songkeeper of the team reads the same lines short.
      const songkeeper = await stats(211, {
        perspective: 'PITCHING',
        filter: { teamId: f.teamA },
        groupBy: ['PLAYER']
      })
      expect(
        (songkeeper.body.data.stats as Array<{ player: { name: string } }>).map(
          line => line.player.name
        )
      ).deep.equals(['Ben C', 'Cody D'])
      expect(songkeeper.text).not.includes('Chapman')
    })

    it('orders, limits, and keeps to its bounds', async function () {
      const leaders = await stats(105, {
        groupBy: ['PLAYER'],
        orderBy: 'HR',
        limit: 1
      })
      expect(leaders.body.data.stats).to.have.length(1)
      expect(leaders.body.data.stats[0].player.id).equals(alfonso)
      // Without an order, the most plate appearances first, the same way
      // every time.
      const byGame = await stats(105, { groupBy: ['GAME', 'PLAYER'] })
      const again = await stats(105, { groupBy: ['GAME', 'PLAYER'] })
      expect(byGame.body.data.stats).deep.equals(again.body.data.stats)
      const pas = (byGame.body.data.stats as Array<{ pa: number }>).map(
        line => line.pa
      )
      expect(pas).deep.equals([...pas].sort((a, b) => b - a))
      expect((await ask(105, '{ stats(limit: null) { pa } }')).status).equals(
        400
      )
      // Not split by player, a count is ordered and cut in SQL.
      const top = await stats(105, {
        groupBy: ['GAME', 'OUTS'],
        orderBy: 'PA',
        limit: 2
      })
      expect(
        (top.body.data.stats as Array<{ pa: number }>).map(line => line.pa)
      ).deep.equals([3, 2])
      expect(
        (await stats(105, { filter: { firstPitch: 'OTHER' } })).body.data.stats
      ).deep.equals([])
      const aliased = await ask(
        105,
        `{ ${['a', 'b', 'c', 'd'].map(alias => `${alias}: stats { pa }`).join(' ')} }`
      )
      expect(aliased.status).equals(400)
      expect(aliased.body.errors?.[0].message).equals(
        'A query may ask for stats at most 3 times'
      )
      // A pinch hitter's run batted in on another's strikeout is his.
      const drew = await stats(104, {
        filter: { playerId: userIdOfGumbo(204) }
      })
      expect(drew.body.data.stats[0]).deep.include({ pa: 0, rbi: 1 })
      const tooMany = await stats(105, { limit: 5000 })
      expect(tooMany.body.errors?.[0].message).equals('limit is 1 to 1000')
    })

    it('needs game events read on an API key', async function () {
      const made = async (permissions: string[]): Promise<string> => {
        await f.h.resetLimits()
        const response = await f.h.request(
          'POST',
          '/me/api-keys',
          { name: 'Stats', permissions },
          105
        )
        return asApiKey(await response.json()).secret ?? ''
      }
      const refused = await stats(await made(['team:read']), {
        filter: { playerId: alfonso }
      })
      expect(refused.body.errors?.[0]).deep.include({
        message: 'This API key cannot do that',
        extensions: { status: 403 }
      })
      const allowed = await stats(await made(['gameEvents:read']), {
        filter: { playerId: alfonso }
      })
      expect(allowed.body.data.stats[0]).deep.include({ pa: 7 })
    })

    describe('in a game between teams of two divisions', function () {
      // Gus bats for c1 of division C: twice in the C-vs-B game filed in B,
      // once in the B-vs-C game filed in C.
      const gus = mintUserId(() => false)
      let world: CrossDivisionWorld
      const gusFilter = (
        more: Record<string, unknown>
      ): Record<string, unknown> => ({
        playerId: userIdOfGumbo(gus.userId),
        ...more
      })

      before(async function () {
        const db = f.h.db
        world = await crossDivisionWorld(db, 'gql')
        await insertFixtureUsers(db, {
          id: gus.userId,
          legacyId: gus.legacyId,
          display_name: 'Gus Cross'
        })
        const { games, teams } = world
        await db
          .insertInto('plate_appearances')
          .values(
            (
              [
                [games.cbInB, 0, teams.b1, 1],
                [games.cbInB, 1, teams.b1, 0],
                [games.bcInC, 0, teams.b1, 1]
              ] as Array<[string, number, string, number]>
            ).map(([gameId, atBatIndex, pitchingTeamId, h]) => ({
              id: `pla_xd_${gameId}_${atBatIndex}`,
              game_id: gameId,
              at_bat_index: atBatIndex,
              inning: 1,
              half_inning: 'top' as const,
              batter_gumbo_id: gus.userId,
              pitcher_gumbo_id: null,
              batting_team_id: teams.c1,
              pitching_team_id: pitchingTeamId,
              is_pa: true,
              ab: 1,
              h,
              singles: h
            }))
          )
          .execute()
      })

      it('counts the game filed in B under C, the division his team counts it in', async function () {
        const inC = await stats(105, {
          filter: gusFilter({ divisionId: world.c })
        })
        expect(inC.body.errors).equals(undefined)
        expect(inC.body.data.stats).to.have.length(1)
        expect(inC.body.data.stats[0]).deep.include({ games: 2, pa: 3, h: 2 })
        const inB = await stats(105, {
          filter: gusFilter({ divisionId: world.b })
        })
        expect(inB.body.data.stats).deep.equals([])
      })

      it('groups his lines under the division they count in, by its name', async function () {
        const byDivision = await stats(105, {
          filter: gusFilter({}),
          groupBy: ['DIVISION']
        })
        expect(byDivision.body.errors).equals(undefined)
        expect(
          (
            byDivision.body.data.stats as Array<{
              division: { id: string; name: string }
              games: number
              pa: number
            }>
          ).map(line => [line.division.id, line.division.name, line.games])
        ).deep.equals([[world.c, 'Division C', 2]])
      })

      it('keeps his team’s game filed in the division a filter names with the team', async function () {
        const answer = await stats(105, {
          filter: gusFilter({ teamId: world.teams.c1, divisionId: world.b })
        })
        expect(answer.body.errors).equals(undefined)
        expect(answer.body.data.stats[0]).deep.include({ games: 1, pa: 2 })
      })
    })
  })

  describe('umpires', function () {
    const UMPIRES = `query ($league: ID!, $day: Int, $time: String, $level: ID, $strict: Boolean, $availableAt: String, $durationMinutes: Int) {
      umpires(leagueId: $league, day: $day, time: $time, level: $level, strict: $strict, availableAt: $availableAt, durationMinutes: $durationMinutes) {
        people { id name umpireAvailability { levels days from to timezone } }
        matchedAt { timezone weekday date time }
      }
    }`
    const restList = async (
      query = ''
    ): Promise<{
      people: Array<Record<string, unknown>>
      matchedAt?: unknown[]
    }> =>
      (await (
        await f.h.request(
          'GET',
          `/leagues/${f.leagueA}/umpires${query}`,
          undefined,
          101
        )
      ).json()) as {
        people: Array<Record<string, unknown>>
        matchedAt?: unknown[]
      }
    const rest = async (query = ''): Promise<unknown[]> =>
      (await restList(query)).people.map(
        ({ id, name, umpireAvailability }) => ({
          id,
          name,
          umpireAvailability
        })
      )

    it('lists a league’s umpires as the REST list does, filtered the same way', async function () {
      const all = await ask(101, UMPIRES, { league: f.leagueA })
      expect(all.body.errors).equals(undefined)
      expect(all.body.data.umpires.people).deep.equals(await rest())
      // matchedAt comes only with availableAt.
      expect(all.body.data.umpires.matchedAt).equals(null)
      expect(
        all.body.data.umpires.people.map((one: { id: string }) => one.id).sort()
      ).deep.equals([userIdOfGumbo(104), userIdOfGumbo(106)].sort())
      const monday = await ask(101, UMPIRES, {
        league: f.leagueA,
        day: 0,
        time: '18:00',
        strict: true
      })
      expect(monday.body.data.umpires.people).deep.equals(
        await rest('?day=0&time=18:00&strict=true')
      )
      expect(
        monday.body.data.umpires.people.map((one: { id: string }) => one.id)
      ).deep.equals([userIdOfGumbo(104)])
      const saturday = await ask(101, UMPIRES, {
        league: f.leagueA,
        availableAt: '2027-04-18T01:30:00Z',
        durationMinutes: 60,
        level: 'ulv_gql'
      })
      expect(
        saturday.body.data.umpires.people.map((one: { id: string }) => one.id)
      ).deep.equals([userIdOfGumbo(106)])
      // The day the start was matched on, as the REST answer gives it.
      const matched = (
        await restList(
          '?availableAt=2027-04-18T01:30:00Z&durationMinutes=60&level=ulv_gql'
        )
      ).matchedAt
      expect(matched).length.greaterThan(0)
      expect(saturday.body.data.umpires.matchedAt).deep.equals(matched)
    })

    it('says day and time are read in each umpire’s zone, and availableAt is for a game', async function () {
      const answer = await ask(
        101,
        '{ __type(name: "Query") { fields { name description args { name description } } } }'
      )
      const field = (
        answer.body.data.__type.fields as Array<{
          name: string
          description: string
          args: Array<{ name: string; description: string | null }>
        }>
      ).find(one => one.name === 'umpires')!
      expect(field.description).includes('For a game, pass availableAt')
      expect(field.description).includes('own saved zone')
      for (const name of ['day', 'time'])
        expect(field.args.find(arg => arg.name === name)?.description).includes(
          'own saved zone'
        )
    })

    it('reads an umpire’s commitments as the REST route does', async function () {
      const game = await f.h.db
        .selectFrom('games')
        .select('start_at')
        .where('id', '=', f.games[0].id)
        .executeTakeFirstOrThrow()
      const start = new Date(game.start_at)
      const from = new Date(start.getTime() - 86400000).toISOString()
      const to = new Date(start.getTime() + 86400000).toISOString()
      const answer = await ask(
        101,
        `query ($league: ID!, $user: ID!, $from: String!, $to: String!) {
          umpireCommitments(leagueId: $league, userId: $user, from: $from, to: $to) {
            gameId leagueId startAt endAt home away role slot
          }
        }`,
        { league: f.leagueA, user: userIdOfGumbo(104), from, to }
      )
      expect(answer.body.errors).equals(undefined)
      const viaRest = (await (
        await f.h.request(
          'GET',
          `/leagues/${f.leagueA}/umpires/${userIdOfGumbo(104)}/commitments?from=${from}&to=${to}`,
          undefined,
          101
        )
      ).json()) as { commitments: Array<Record<string, unknown>> }
      expect(answer.body.data.umpireCommitments).deep.equals(
        viaRest.commitments.map(one => ({ slot: null, ...one }))
      )
      expect(answer.body.data.umpireCommitments).deep.include({
        gameId: f.games[0].id,
        leagueId: f.leagueA,
        startAt: viaRest.commitments[0].startAt,
        endAt: viaRest.commitments[0].endAt,
        home: viaRest.commitments[0].home,
        away: viaRest.commitments[0].away,
        role: 'umpire',
        slot: 'uty_plate:1'
      })
    })

    it('gives a caller who is no league administrator null, with an error', async function () {
      const answer = await ask(
        104,
        `query ($league: ID!, $user: ID!) {
          umpires(leagueId: $league) { people { id } }
          umpireCommitments(leagueId: $league, userId: $user, from: "2027-04-01T00:00:00Z", to: "2027-04-02T00:00:00Z") { gameId }
        }`,
        { league: f.leagueA, user: userIdOfGumbo(104) }
      )
      expect(answer.body.data).deep.equals({
        umpires: null,
        umpireCommitments: null
      })
      // The two fields resolve together, so their errors come in either order.
      expect(
        answer.body.errors?.map(error => [
          error.path?.[0],
          error.extensions?.status
        ])
      ).to.have.deep.members([
        ['umpires', 403],
        ['umpireCommitments', 403]
      ])
    })
  })

  describe('what it cannot do', function () {
    it('has no mutation, and refuses one', async function () {
      const schema = await ask(
        207,
        '{ __schema { mutationType { name } subscriptionType { name } } }'
      )
      expect(schema.body.data.__schema).deep.equals({
        mutationType: null,
        subscriptionType: null
      })
      const write = await ask(207, 'mutation { teams { id } }')
      expect(write.status).equals(400)
    })

    it('has no account, session, token, settings or stats builder type or field', async function () {
      const answer = await ask(
        207,
        '{ __schema { types { name fields { name } } } }'
      )
      const names = (
        answer.body.data.__schema.types as Array<{
          name: string
          fields: Array<{ name: string }> | null
        }>
      )
        .filter(type => !type.name.startsWith('__'))
        .flatMap(type => [
          type.name,
          ...(type.fields ?? []).map(field => `${type.name}.${field.name}`)
        ])
      expect(
        names.filter(name =>
          /account|session|token|setting|builder|email|password|\.stats?$/i.test(
            name
          )
        )
      ).deep.equals(['Query.stats', 'Player.stats'])
      const asked = await ask(207, '{ account { id } }')
      expect(asked.status).equals(400)
    })

    it('writes no audit row', async function () {
      await ask(104, '{ teams { id } }')
      await new Promise(resolve => setTimeout(resolve, 100))
      const rows = await f.h.db
        .selectFrom('audit_log')
        .select('id')
        .where('path', '=', '/api/v1/graphql')
        .execute()
      expect(rows).deep.equals([])
    })

    it('refuses a query that is too long, too deep or reads too much, and one that does not parse', async function () {
      const long = await ask(
        207,
        `{ teams { id } }${' '.repeat(MAX_QUERY_LENGTH)}`
      )
      expect(long.status).equals(400)
      const tooDeep = await ask(
        207,
        `{ division(id: "${f.divisionA}") { teams { games { homeTeam { games { awayTeam { games { homeTeam { games { awayTeam { games { id } } } } } } } } } } } }`
      )
      expect(tooDeep.status).equals(400)
      expect(tooDeep.body.errors?.[0].message).includes(`${MAX_DEPTH} levels`)
      // Fragments count where they are spread, and a fragment spread inside
      // itself is counted once.
      const throughFragments = await ask(
        207,
        `fragment Side on Team { games { homeTeam { games { awayTeam { games { homeTeam { games { awayTeam { id } } } } } } } } }
        { division(id: "${f.divisionA}") { teams { ...Side ... on Team { id } } } }`
      )
      expect(throughFragments.status).equals(400)
      expect(throughFragments.body.errors?.[0].message).includes('levels')
      // A chain of fragments, each spreading the next twice, is measured in
      // the time of its length, not of two to its length.
      const chain = Array.from(
        { length: 25 },
        (_, i) =>
          `fragment F${i} on Query { divisions { id } ${i < 24 ? `...F${i + 1} ...F${i + 1}` : ''} }`
      ).join(' ')
      const started = Date.now()
      const doubled = await ask(207, `query { ...F0 } ${chain}`)
      expect(doubled.status).equals(400)
      expect(doubled.body.errors?.[0].message).includes('fields. Ask for less')
      expect(Date.now() - started).lessThan(2000)
      const wide = await ask(
        207,
        `{ ${Array.from(
          { length: MAX_READS + 1 },
          (_, i) => `p${i}: player(id: "${userIdOfGumbo(1000 + i)}") { id }`
        ).join(' ')} }`
      )
      expect(
        wide.body.errors?.some(error => error.message.includes('Ask for less'))
      ).equals(true)
      expect((await ask(207, '{ teams { id ')).status).equals(400)
      // A dot is no id: a URL would read another route with it.
      for (const dots of ['.', '..']) {
        const odd = await ask(207, `{ team(id: "${dots}") { name } }`)
        expect(odd.body.data.team).equals(null)
        expect(odd.body.errors?.[0]).deep.include({
          message: `${dots} is not an id`
        })
      }
      expect((await ask(null, '{ teams { id } }')).status).equals(401)
    })
  })

  describe('with an API key', function () {
    it('reads a player’s name and full name with game events read', async function () {
      const made = await f.h.request(
        'POST',
        '/me/api-keys',
        { name: 'Roster reader', permissions: ['gameEvents:read'] },
        104
      )
      const key = asApiKey(await made.json()).secret ?? ''
      const answer = await ask(
        key,
        `{ player(id: "${alfonso}") { name fullName } }`
      )
      expect(answer.body.errors).equals(undefined)
      // The key reads as its person, his coach, does.
      expect(answer.body.data.player).deep.equals({
        name: 'Alfonso Soriano',
        fullName: 'Alfonso Soriano'
      })
    })

    it('reads each field only with that field’s family', async function () {
      const made = await f.h.request(
        'POST',
        '/me/api-keys',
        { name: 'Team reader', permissions: ['team:read'] },
        104
      )
      const key = asApiKey(await made.json()).secret ?? ''
      const answer = await ask(
        key,
        `query ($team: ID!) { team(id: $team) { name games { id } } }`,
        { team: f.teamA }
      )
      expect(answer.body.data.team.name).equals('Demo Hawks')
      expect(answer.body.data.team.games).equals(null)
      expect(answer.body.errors?.[0]).deep.include({
        message: 'This API key cannot do that',
        path: ['team', 'games'],
        extensions: { status: 403 }
      })
    })
  })
})
