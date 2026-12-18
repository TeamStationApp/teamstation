import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { userIdOfGumbo } from '../../common/userId'
import {
  type CrossDivisionWorld,
  crossDivisionWorld
} from '../../test/crossDivisionWorld'
import { type GroupFixture, groupFixture } from '../../test/groupFixtures'
import { mintUserId } from '../../test/historicalUserIds'
import { insertFixtureUsers } from '../../test/insertFixtureUsers'

describe('game-bounded historical box-score averages', function () {
  this.timeout(60000)
  let f: GroupFixture
  beforeEach(async () => {
    f = await groupFixture()
    await f.h.db
      .insertInto('memberships')
      .values({
        id: 'mem_demo_game_viewer',
        team_id: f.teamA,
        user_id: userIdOfGumbo(106),
        role: 'member'
      })
      .execute()
  })
  afterEach(async () => {
    await f?.h.close()
  })
  for (const mode of ['outside', 'division'] as const) {
    it(`keeps unrelated opponent hits private in an approved ${mode} game, while authorized averages remain complete`, async () => {
      const sent = await f.h.request(
        'POST',
        '/game-requests',
        {
          sender: {
            kind: mode === 'outside' ? 'team' : 'division',
            id: mode === 'outside' ? f.teamA : f.divisionA
          },
          game: {
            homeTeamId: f.teamA,
            awayTeamId: f.teamB,
            divisionId: mode === 'outside' ? null : f.divisionA,
            startAt: '2027-03-20T19:00:00.000Z',
            venue: null,
            outsideTournament: null,
            status: 'scheduled'
          },
          idempotencyKey: 'demo-shared-box-' + mode
        },
        101
      )
      expect(sent.status).equals(201)
      const { id } = (await sent.json()) as { id: string }
      const accepted = await f.h.request(
        'POST',
        `/game-requests/${id}/accept`,
        {},
        102
      )
      expect(accepted.status).equals(200)
      const { gameId } = (await accepted.json()) as { gameId: string }
      await f.h.db
        .insertInto('games')
        .values({
          id: 'gam_demo_private_average',
          home_team_id: f.teamB,
          away_team_id: f.standaloneTeam,
          division_id: mode === 'outside' ? f.divisionB : f.divisionA,
          start_at: new Date('2027-03-19T19:00:00Z'),
          status: 'final'
        })
        .execute()
      await f.h.db
        .insertInto('game_player_stats')
        .values([
          {
            id: 'gps_demo_shared_average',
            game_id: gameId,
            team_id: f.teamB,
            gumbo_id: 104,
            pa: 1,
            ab: 1,
            h: 0
          },
          {
            id: 'gps_demo_private_average',
            game_id: 'gam_demo_private_average',
            team_id: f.teamB,
            gumbo_id: 104,
            pa: 1,
            ab: 1,
            h: 1
          }
        ])
        .execute()
      // Not a member of either side of that game: its box score is kept for
      // members.
      expect(
        (
          await f.h.request(
            'GET',
            '/games/gam_demo_private_average/box-score',
            undefined,
            106
          )
        ).status
      ).equals(403)
      const average = async (userId: number): Promise<number | null> => {
        const response = await f.h.request(
          'GET',
          `/games/${gameId}/box-score`,
          undefined,
          userId
        )
        expect(response.status).equals(200)
        const body = (await response.json()) as {
          batting: Array<{
            userId: number
            h: number
            divisionAvg: number | null
          }>
        }
        expect(body.batting[0]).includes({ userId: userIdOfGumbo(104), h: 0 })
        return body.batting[0].divisionAvg
      }
      expect(await average(106)).equals(0)
      expect(await average(102)).equals(0.5)
      expect(await average(105)).equals(0.5)
      await f.h.db
        .updateTable('game_player_stats')
        .set({ h: 0 })
        .where('id', '=', 'gps_demo_private_average')
        .execute()
      expect(await average(106)).equals(0)
      expect(await average(102)).equals(0)
      expect(await average(105)).equals(0)
    })
  }

  describe('in a game between teams of two divisions', function () {
    // A batter of c1, one of b1, one who played for c1 and then for b1, and
    // one of the external team x.
    const cBatter = mintUserId(() => false)
    const bBatter = mintUserId(() => false)
    const switcher = mintUserId(() => false)
    const xBatter = mintUserId(() => false)
    const ccInC = 'gam_xd_ccinc'
    let world: CrossDivisionWorld

    beforeEach(async () => {
      const db = f.h.db
      world = await crossDivisionWorld(db, 'avg')
      const { games, teams } = world
      await insertFixtureUsers(
        db,
        [cBatter, bBatter, switcher, xBatter].map((user, at) => ({
          id: user.userId,
          legacyId: user.legacyId,
          display_name: `Cross Batter ${at}`
        }))
      )
      // c1 against c2, filed in C, after the others of the season.
      await db
        .insertInto('games')
        .values({
          id: ccInC,
          home_team_id: teams.c1,
          away_team_id: teams.c2,
          division_id: world.c,
          start_at: new Date('2027-04-15T17:00:00Z'),
          status: 'final'
        })
        .execute()
      const line = (
        gameId: string,
        team: string,
        user: number,
        ab: number,
        h: number
      ): Record<string, unknown> => ({
        id: `gps_${gameId}_${user}`,
        game_id: gameId,
        team_id: team,
        gumbo_id: user,
        pa: ab,
        ab,
        h
      })
      await db
        .insertInto('game_player_stats')
        .values([
          line(games.bcInC, teams.c1, cBatter.userId, 4, 2),
          line(games.cxInC, teams.c1, cBatter.userId, 1, 1),
          line(games.cbInB, teams.c1, cBatter.userId, 4, 1),
          line(ccInC, teams.c1, cBatter.userId, 1, 1),
          line(games.bcInC, teams.b1, bBatter.userId, 2, 2),
          line(games.cbInB, teams.b1, bBatter.userId, 2, 0),
          line(games.bcInC, teams.c1, switcher.userId, 2, 2),
          line(games.cbInB, teams.b1, switcher.userId, 2, 0),
          line(games.cxInC, teams.x, xBatter.userId, 1, 0)
        ] as never)
        .execute()
    })

    /** Each batter's average to date in `gameId`'s box score, as 105 reads it. */
    const averages = async (
      gameId: string
    ): Promise<Map<string, number | null>> => {
      const response = await f.h.request(
        'GET',
        `/games/${gameId}/box-score`,
        undefined,
        105
      )
      expect(response.status).equals(200)
      const body = (await response.json()) as {
        batting: Array<{ userId: string; divisionAvg: number | null }>
      }
      return new Map(body.batting.map(line => [line.userId, line.divisionAvg]))
    }

    it('gives each side’s batter his own division’s average to date', async () => {
      const read = await averages(world.games.cbInB)
      // C's lines to date: 4 hits in 9 at-bats, the game filed in B too.
      expect(read.get(userIdOfGumbo(cBatter.userId))).equals(4 / 9)
      // B's: 2 in 4.
      expect(read.get(userIdOfGumbo(bBatter.userId))).equals(0.5)
      // His line here is b1's, so B's alone: not his C line before it.
      expect(read.get(userIdOfGumbo(switcher.userId))).equals(0)
    })

    it('names the division each line counts in, and the Player screen it opens there agrees with its average', async () => {
      // A last game of the season, c1 at b1 filed in B: each batter's line
      // counts in his own team's division, so c1's in C.
      const lastInB = 'gam_xd_lastinb'
      await f.h.db
        .insertInto('games')
        .values({
          id: lastInB,
          home_team_id: world.teams.b1,
          away_team_id: world.teams.c1,
          division_id: world.b,
          start_at: new Date('2027-04-20T17:00:00Z'),
          status: 'final'
        })
        .execute()
      await f.h.db
        .insertInto('game_player_stats')
        .values([
          {
            id: `gps_${lastInB}_c`,
            game_id: lastInB,
            team_id: world.teams.c1,
            gumbo_id: cBatter.userId,
            pa: 2,
            ab: 2,
            h: 1
          },
          {
            id: `gps_${lastInB}_b`,
            game_id: lastInB,
            team_id: world.teams.b1,
            gumbo_id: bBatter.userId,
            pa: 1,
            ab: 1,
            h: 1
          }
        ] as never)
        .execute()
      const response = await f.h.request(
        'GET',
        `/games/${lastInB}/box-score`,
        undefined,
        105
      )
      expect(response.status).equals(200)
      const box = (await response.json()) as {
        batting: Array<{
          userId: string
          teamId: string
          divisionAvg: number | null
          countedDivisionId: string | null
        }>
        pitching: Array<{ countedDivisionId: string | null }>
      }
      const lineOf = (batter: {
        userId: number
      }): (typeof box.batting)[number] => {
        const found = box.batting.find(
          line => line.userId === userIdOfGumbo(batter.userId)
        )
        expect(found).not.equals(undefined)
        return found!
      }
      const c = lineOf(cBatter)
      const b = lineOf(bBatter)
      expect(c.countedDivisionId).equals(world.c)
      expect(b.countedDivisionId).equals(world.b)
      // C's lines to the end: 6 hits in 12 at-bats; B's: 3 in 5.
      expect(c.divisionAvg).equals(6 / 12)
      expect(b.divisionAvg).equals(3 / 5)

      // The Player screen the box score opens asks for the line's division,
      // read by the site admin who read the box score.
      const playerAvg = async (
        batter: { userId: number },
        divisionId: string,
        teamId?: string
      ): Promise<number | undefined> => {
        const team = teamId == null ? '' : `&teamId=${teamId}`
        const read = await f.h.request(
          'GET',
          `/players/${userIdOfGumbo(batter.userId)}/stats?divisionId=${divisionId}${team}`,
          undefined,
          105
        )
        expect(read.status).equals(200)
        const stats = (await read.json()) as {
          batting: { ab: number; h: number } | null
        }
        return stats.batting == null
          ? undefined
          : stats.batting.h / stats.batting.ab
      }
      expect(await playerAvg(cBatter, world.c)).equals(c.divisionAvg)
      expect(await playerAvg(bBatter, world.b)).equals(b.divisionAvg)
      // The game's own division and the side's team, which the box score
      // used to open, read only c1's games filed in B: 2 hits in 6, not the
      // .500 beside it.
      expect(await playerAvg(cBatter, world.b, world.teams.c1)).equals(2 / 6)

      // c1's Team screen reads its stats in the division its newest game
      // counts in for it, C, though that game is filed in B. The world's
      // later game in another season's division goes before it here.
      await f.h.db
        .updateTable('games')
        .set({ start_at: new Date('2027-04-01T17:00:00Z') })
        .where('id', '=', world.games.cdInD)
        .execute()
      const schedule = await f.h.request(
        'GET',
        `/teams/${world.teams.c1}/games?paged=1&when=all`,
        undefined,
        105
      )
      expect(schedule.status).equals(200)
      const page = (await schedule.json()) as {
        counts: { newestDivisionId: string | null } | null
      }
      expect(page.counts?.newestDivisionId).equals(world.c)
    })

    it('reads one division for a game between two of its teams, and for one against an external team', async () => {
      const inC = await averages(ccInC)
      expect(inC.get(userIdOfGumbo(cBatter.userId))).equals(5 / 10)
      const external = await averages(world.games.cxInC)
      expect(external.get(userIdOfGumbo(cBatter.userId))).equals(3 / 5)
      expect(external.get(userIdOfGumbo(xBatter.userId))).equals(0)
    })
  })
})
