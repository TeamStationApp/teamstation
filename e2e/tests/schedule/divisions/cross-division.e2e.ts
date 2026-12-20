import { expect } from 'chai'

import { makeId } from '../../../../src/common/ids'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  apiAs,
  contains,
  type Division,
  divisionOf,
  holding,
  pageText,
  pathMatches,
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
 * - The league's admin makes a season (`POST /seasons`) and moves Demo
 *   Regular and Demo Playoffs into it (`PUT /groups/division/:id`), and Demo
 *   Wolves moves from Demo Regular to Demo Playoffs, so Demo Regular is C and
 *   Demo Playoffs B.
 * - A C-vs-B game, Demo Comets at home to Demo Wolves, is filed in B and is
 *   final (3–9), with a line for the child, who plays for Demo Comets.
 * - C's schedule lists it, as B's does; the child's line in it counts in C's
 *   stats; C's standings leave it out (Demo Comets stay 2–0).
 *
 * `box-score-player-agree`, the same game (baseball and softball alike): its
 * box score gives the child's line C's average to date, .500, and his name
 * opens his Player screen on C, whose average is the same .500. The game's
 * own division and Comets, which it used to open, read .333.
 */

const SIZE = { width: 1280, height: 800 }

const DAY_MS = 86_400_000

/** E3's world, with the C-vs-B game filed in B and the child's line in it. */
interface CrossDivisionGame {
  s: Division
  c: string
  b: string
  gameId: string
  child: string
  wolves: string
  /** The name the Stats tab shows the admin for the child. */
  shortName: string
  childLine: () => Promise<Record<string, any> | undefined>
  /** Demo Comets' row of C's standings before the game. */
  before: Record<string, any> | undefined
  standingRow: (teamId: string) => Promise<Record<string, any> | undefined>
  listed: (division: string, gameId: string) => Promise<boolean>
}

async function crossDivisionGame(
  ctx: HarnessContext
): Promise<CrossDivisionGame> {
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

  // The league's admin makes a season on C's dates and moves C and B into
  // it, as counts-in does: a league division is made in no season.
  const [dates] = await rows(
    ctx,
    `select to_char(starts_on, 'YYYY-MM-DD') as "startsOn",
            to_char(ends_on, 'YYYY-MM-DD') as "endsOn", timezone
       from divisions where id = $1`,
    [c]
  )
  const season = await apiAs(ctx, s.world, 'admin', 'POST', '/seasons', {
    leagueId: ids.league,
    name: `Cross division ${s.world.nonce}`,
    startsOn: dates.startsOn,
    endsOn: dates.endsOn,
    timezone: dates.timezone,
    idempotencyKey: `cross-division-season-${s.world.nonce}`
  })
  expect(season.status, 'the season is made').equals(201)
  for (const division of [c, b]) {
    const joined = await apiAs(
      ctx,
      s.world,
      'admin',
      'PUT',
      `/groups/division/${division}`,
      { seasonId: season.body.id }
    )
    expect(joined.status, 'the division joins the season').equals(200)
  }
  // Demo Wolves plays in B.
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
  return {
    s,
    c,
    b,
    gameId,
    child,
    wolves,
    shortName,
    childLine,
    before,
    standingRow,
    listed
  }
}

async function listedBothSides(ctx: HarnessContext): Promise<void> {
  const {
    s,
    c,
    b,
    gameId,
    child,
    wolves,
    shortName,
    childLine,
    before,
    standingRow,
    listed
  } = await crossDivisionGame(ctx)
  const { ids } = s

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

async function boxScorePlayerAgree(ctx: HarnessContext): Promise<void> {
  const { s, c, b, gameId, child, shortName } = await crossDivisionGame(ctx)
  /** The child's line in the game's box score, as the admin reads it. */
  const boxLine = async (): Promise<Record<string, any> | undefined> => {
    const box = await apiAs(
      ctx,
      s.world,
      'admin',
      'GET',
      `/games/${gameId}/box-score`
    )
    expect(box.status).equals(200)
    return (box.body.batting as Array<Record<string, any>>).find(
      line => line.userId === child
    )
  }
  /** The child's average on his Player screen under `query`. */
  const playerAvg = async (query: string): Promise<number> => {
    const player = await apiAs(
      ctx,
      s.world,
      'admin',
      'GET',
      `/players/${child}/stats?${query}`
    )
    expect(player.status).equals(200)
    const { ab, h } = player.body.batting as { ab: number; h: number }
    return h / ab
  }

  const web = await signedIn(ctx, 'admin', SIZE)
  await visit(ctx, web, `/games/${gameId}?tab=boxScore`)
  await contains(web, shortName)
  // Its world line and this one, both C's: 3 hits in 6 at-bats.
  await ctx.checkpoint('box-score-division-average', {
    expect: [{ text: holding(shortName) }, { text: holding('.500') }],
    readBack: async () => {
      const line = await boxLine()
      expect(line, "the child's box score line").not.equals(undefined)
      expect(line).includes({ countedDivisionId: c, divisionAvg: 0.5 })
    }
  })
  await web.m.takeScreenshot(ctx.artifact('box-score-after.png'))

  await tap(web, shortName)
  await pathMatches(web, new RegExp(`^/players/${child}$`))
  await contains(web, '.500')
  await ctx.checkpoint('player-average-agrees', {
    expect: [{ text: holding('.500') }],
    readBack: async () => {
      const search = new URLSearchParams(
        await web.page.evaluate(() => location.search)
      )
      expect(search.get('division')).equals(c)
      expect(search.get('team')).equals(null)
      expect(await playerAvg(`divisionId=${c}`)).equals(
        (await boxLine())?.divisionAvg
      )
      // What the box score used to open: the game's division, B, and
      // Comets, a third of the child's at-bats there.
      expect(await playerAvg(`divisionId=${b}&teamId=${s.ids.Comets}`)).equals(
        1 / 3
      )
    }
  })
  await web.m.takeScreenshot(ctx.artifact('player-after.png'))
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
    'src/server/groups/publicSummary.ts',
    'src/server/routes/teams.ts',
    'src/app/screens/BoxScore.tsx'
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
    'listed-both-sides': listedBothSides,
    'box-score-player-agree': boxScorePlayerAgree
  }
})
