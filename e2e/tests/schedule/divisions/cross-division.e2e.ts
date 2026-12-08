import { expect } from 'chai'

import { makeId } from '../../../../src/common/ids'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  apiAs,
  contains,
  divisionOf,
  holding,
  pageText,
  rows,
  signedIn,
  tap,
  visit,
  WORLD
} from './divisionWeb'

/**
 * A game between teams of two divisions of one season is on both divisions'
 * schedules and counts in each team's own division (`listed-both-sides`, E3),
 * on the `division-refinements` world, in a browser at 1280×800, as its
 * `admin`:
 *
 * - Demo Playoffs joins Demo Regular's season, and Demo Wolves moves from
 *   Demo Regular to Demo Playoffs, so Demo Regular is C and Demo Playoffs B.
 * - A C-vs-B game, Demo Comets at home to Demo Wolves, is filed in B and is
 *   final (3–9), with a line for the child, who plays for Demo Comets.
 * - C's schedule lists it, as B's does; the child's line in it counts in C's
 *   stats; C's standings leave it out (Demo Comets stay 2–0).
 */

const SIZE = { width: 1280, height: 800 }

const DAY_MS = 86_400_000

async function listedBothSides(ctx: HarnessContext): Promise<void> {
  const s = await divisionOf(ctx)
  const { ids } = s
  const c = ids.division
  const b = ids.playoffs
  const wolves = `Demo Wolves ${s.world.nonce}`
  const child = s.world.accounts.child.userId

  /** The child's batting line in C's stats, as the Stats tab reads it. */
  const childLine = async (): Promise<Record<string, any> | undefined> => {
    const stats = await apiAs(
      ctx,
      s.world,
      'admin',
      'GET',
      `/divisions/${c}/stats`
    )
    expect(stats.status).equals(200)
    return (stats.body.batting as Array<Record<string, any>>).find(
      line => line.userId === child
    )
  }
  /** A team's row of C's standings. */
  const standingRow = async (
    teamId: string
  ): Promise<Record<string, any> | undefined> => {
    const standings = await apiAs(
      ctx,
      s.world,
      'admin',
      'GET',
      `/divisions/${c}/standings?includeExhibitions=false`
    )
    expect(standings.status).equals(200)
    return (standings.body as Array<Record<string, any>>).find(
      row => row.teamId === teamId
    )
  }
  /** Whether `division`'s schedule lists `gameId`. */
  const listed = async (division: string, gameId: string): Promise<boolean> => {
    const events = await apiAs(
      ctx,
      s.world,
      'admin',
      'GET',
      `/events?division=${division}`
    )
    expect(events.status).equals(200)
    return JSON.stringify(events.body).includes(gameId)
  }

  // Before: the child's division line is the world's one game.
  const first = await childLine()
  expect(first, "the world's child's batting line").not.equals(undefined)
  expect(first).includes({ pa: 4, ab: 3, h: 2 })
  // The name the Stats tab shows the admin for the child.
  const shortName = first!.shortName as string
  const before = await standingRow(ids.Comets)
  expect(before, "Demo Comets' standings row").not.equals(undefined)
  expect(before).includes({ w: 2, l: 0 })

  // C and B share Demo Regular's season; Demo Wolves plays in B.
  await rows(
    ctx,
    `update divisions set season_id =
       (select season_id from divisions where id = $1) where id = $2`,
    [c, b]
  )
  await rows(
    ctx,
    `update division_teams set active = false
      where division_id = $1 and team_id = $2`,
    [c, ids.Wolves]
  )
  await rows(
    ctx,
    `insert into division_teams (division_id, team_id, active)
     values ($1, $2, true)`,
    [b, ids.Wolves]
  )
  // C manages Demo Wolves in the world, which keeps a team in its standings:
  // B manages it now.
  await rows(
    ctx,
    `update division_team_parents set division_id = $1
      where division_id = $2 and team_id = $3`,
    [b, c, ids.Wolves]
  )
  // The C-vs-B game, filed in B, final three days before the world's
  // seeding day, with the child's line for Comets.
  const gameId = makeId('game')
  const startAt = new Date(
    Date.parse(`${ids.referenceDay}T18:00:00Z`) - 3 * DAY_MS
  )
  await rows(
    ctx,
    `insert into games (id, home_team_id, away_team_id, division_id, start_at,
                        venue, status, home_score, away_score, exhibition, timezone)
     values ($1, $2, $3, $4, $5, 'Demo Field', 'final', 3, 9, false, 'UTC')`,
    [gameId, ids.Comets, ids.Wolves, b, startAt]
  )
  await rows(
    ctx,
    `insert into game_player_stats (id, game_id, gumbo_id, team_id, pa, ab, h, singles)
     values ($1, $2, (select gumbo_id from gumbo_ids where user_id = $3 limit 1),
             $4, 3, 3, 1, 1)`,
    [makeId('gamePlayerStats'), gameId, child, ids.Comets]
  )

  const web = await signedIn(ctx, 'admin', SIZE)

  // C's schedule lists the game filed in B.
  await visit(ctx, web, `/divisions/${c}?tab=schedule`)
  await tap(web, 'All', 'tab')
  await ctx.checkpoint('c-schedule-lists-b-game', {
    expect: [{ text: holding(wolves) }],
    readBack: async () => {
      expect(await listed(c, gameId)).equals(true)
      expect(await listed(b, gameId)).equals(true)
    }
  })
  await web.m.takeScreenshot(ctx.artifact('cross-division-schedule-after.png'))

  // The child's line in it counts in C's stats.
  await tap(web, 'Stats', 'tab')
  await contains(web, shortName)
  await ctx.checkpoint('c-stats-include-b-game', {
    expect: [{ text: holding(shortName) }],
    readBack: async () => {
      expect(await childLine()).includes({ pa: 7, ab: 6, h: 3 })
      const player = await apiAs(
        ctx,
        s.world,
        'admin',
        'GET',
        `/players/${child}/stats?divisionId=${c}`
      )
      expect(player.status).equals(200)
      expect(player.body.games).equals(2)
      expect(player.body.batting).includes({ pa: 7, ab: 6, h: 3 })
    }
  })

  // C's standings leave it out: Demo Comets stay 2–0, and B's team is not there.
  await tap(web, 'Standings', 'tab')
  await contains(web, s.names.Comets)
  await ctx.checkpoint('c-standings-leave-out-b-game', {
    expect: [{ text: holding(s.names.Comets) }],
    readBack: async () => {
      expect(await standingRow(ids.Comets)).deep.equals(before)
      expect(await standingRow(ids.Wolves)).equals(undefined)
      expect(await pageText(web)).not.includes(wolves)
    }
  })
}

export default defineHarness({
  id: 'schedule/divisions/cross-division',
  title:
    "A game between teams of two divisions of one season is on both divisions' schedules and counts in each team's own division's stats, not its standings, on the web",
  kind: 'e2e',
  covers: [
    'src/server/seasons/crossDivision.ts',
    'src/server/stats/rows.ts',
    'src/server/routes/stats.ts',
    'src/server/routes/divisions.ts',
    'src/server/groups/publicSummary.ts'
  ],
  stack: 'isolated',
  fixtures: [WORLD],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 10,
  guards: [],
  faults: ['api-500', 'wrong-data', 'hidden-element', 'blank-screen'],
  manual: false,
  scenarios: {
    'listed-both-sides': listedBothSides
  }
})
