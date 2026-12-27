import { expect } from 'chai'

import { makeId } from '../../../../src/common/ids'
import type { FixtureManifest } from '../../../core/fixtures'
import { pageFor, REQUEST_HOLD_GAP } from '../../../core/masonGap'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { waitForCss } from '../../../core/webReads'
import {
  filmed,
  motion,
  motionClean,
  type Session,
  session
} from '../../../rigs/motionSession'
import {
  api,
  labelCss,
  pageHolds,
  pageText,
  sqlRows,
  tapLabel,
  tapText,
  topText
} from '../../../rigs/schedule/divisionStages'
import {
  behindLoaded,
  built,
  divisionOf,
  type LeagueKey,
  leagueOf,
  majorsGroup,
  saveRun,
  schedulerPath,
  visit,
  WORLD,
  type World
} from '../../../rigs/schedule/runWorld'
import { tapUncovered } from '../../../rigs/schedule/schedulerSteps'

/**
 * A run of Westside and Eastside published, on the `run-leagues` world: their
 * Majors in one group, and their Minors in another whose games are
 * exhibitions.
 *
 * - `publish-and-standings`: a crossover is on both divisions' schedules and
 *   counts in both standings and stats, an exhibition only with exhibitions,
 *   and neither division takes in the other's teams; the pill of the
 *   Standings and Stats tabs; and one Send for both leagues.
 * - `clear-keeps-other-league`: an administrator of Eastside alone clears
 *   Eastside and leaves its games with Westside; one of both clears those too.
 */

const SIZE = { width: 1280, height: 900 }

const LEAGUES: LeagueKey[] = ['westside', 'eastside']

/** The app's button draws its spinner in its words' place while it is busy. */
const SPINNERS = ['Review clearing', 'Send notifications']

/** The segmented pill slides its fill with Reduce Motion on too, everywhere. */
const PILL = ['segmented-pill-fill']

/** Each team's games, and how many of them are its group's. */
const TOTAL = 4
const GROUPED = 2

/** Westside's admin, on the run once it is built and published. */
async function published(ctx: HarnessContext): Promise<{
  s: Session
  world: FixtureManifest
  previewId: string
}> {
  const world = await ctx.fixture(WORLD)
  const s = await session(ctx, 'admin', SIZE)
  await sqlRows(
    ctx,
    'update division_schedule_settings set regular_games = $1 where division_id = any($2::text[])',
    [
      TOTAL,
      LEAGUES.flatMap(key => [
        divisionOf(world, key, 'Majors'),
        divisionOf(world, key, 'Minors')
      ])
    ]
  )
  const minors = LEAGUES.map(key => divisionOf(world, key, 'Minors'))
  await saveRun(
    s,
    world,
    ['eastside'],
    [
      majorsGroup(world, LEAGUES, GROUPED),
      {
        ...majorsGroup(world, LEAGUES, GROUPED),
        id: 'grp_minors',
        name: 'Minors',
        tint: '#15803D',
        divisionIds: minors,
        interleagueGames: Object.fromEntries(minors.map(id => [id, GROUPED])),
        exhibition: true
      }
    ]
  )
  await visit(s, schedulerPath(world))
  const { id, options } = await built(s)
  await tapText(s.web, 'Publish this option')
  await pageHolds(s.web, `${options[0].games.length} games scheduled`, 60_000)
  return { s, world, previewId: id }
}

interface Crossover {
  id: string
  home: string
  away: string
  /** The home team's division, and the away team's. */
  division: string
  cross: string
}

/** The published games between two divisions, those of one group's. */
async function crossovers(
  ctx: HarnessContext,
  previewId: string,
  exhibition: boolean
): Promise<Crossover[]> {
  return (
    await sqlRows(
      ctx,
      `select id, home_team_id, away_team_id, division_id, cross_division_id
         from games
        where schedule_preview_id = $1 and cross_division_id is not null
          and counts_in_both and exhibition = $2
        order by start_at, id`,
      [previewId, exhibition]
    )
  ).map(row => ({
    id: String(row.id),
    home: String(row.home_team_id),
    away: String(row.away_team_id),
    division: String(row.division_id),
    cross: String(row.cross_division_id)
  }))
}

/** Ends a game two days ago, six to two, with a batter's line for each side. */
async function played(
  ctx: HarnessContext,
  { accounts }: FixtureManifest,
  game: string,
  lines: Array<{ role: string; team: string }>
): Promise<void> {
  await sqlRows(
    ctx,
    `update games
        set status = 'final', home_score = 6, away_score = 2,
            start_at = now() - interval '2 days',
            end_at = now() - interval '46 hours'
      where id = $1`,
    [game]
  )
  for (const { role, team } of lines) {
    // An account scores under an id of its own, given with its first line.
    await sqlRows(
      ctx,
      `insert into gumbo_ids (gumbo_id, user_id)
       select coalesce(max(gumbo_id), 0) + 1, $1 from gumbo_ids
       on conflict (user_id) do nothing`,
      [accounts[role].userId]
    )
    await sqlRows(
      ctx,
      `insert into game_player_stats
         (id, game_id, gumbo_id, team_id, pa, ab, h, singles, pitch_bf, pitch_outs, pitch_k)
       values ($1, $2, (select gumbo_id from gumbo_ids where user_id = $3),
               $4, 4, 3, 2, 2, 5, 3, 2)`,
      [makeId('gamePlayerStats'), game, accounts[role].userId, team]
    )
  }
}

interface Standing {
  teamId: string
  teamName: string
  w: number
  l: number
}

const standingsOf = async (
  s: Session,
  division: string,
  includeExhibitions: boolean
): Promise<Standing[]> =>
  await api<Standing[]>(
    s.web,
    'GET',
    `/divisions/${division}/standings?includeExhibitions=${includeExhibitions}`
  )

const decided = (rows: Standing[], team: string): number => {
  const row = rows.find(each => each.teamId === team)
  return row === undefined ? 0 : row.w + row.l
}

/** Presses the tab's pill, and waits for the games it chose to be counted. */
async function counted(
  s: Session,
  pill: 'In-Season' | 'Include Exhibitions',
  shown: string
): Promise<void> {
  await tapText(s.web, pill)
  await pageHolds(s.web, shown)
}

/** The pill on both tabs of a division: the tables cross-fade as each lands. */
async function selectorSwitched(s: Session, division: string): Promise<void> {
  const { web } = s
  await visit(s, `/divisions/${division}?tab=standings`)
  await pageHolds(web, 'In-Season')
  await pageHolds(web, '6 teams')
  await behindLoaded(s)
  await web.m.waitForAnimationToEnd()
  const all = await standingsOf(s, division, true)
  const top = Math.max(...all.map(row => row.w + row.l))
  expect(top).equals(2)
  await motion(
    s,
    'standings with exhibitions',
    async () => {
      await counted(s, 'Include Exhibitions', '2–0')
    },
    PILL
  )
  await motion(
    s,
    'standings of the season',
    async () => {
      await tapText(web, 'In-Season')
      await web.web.waitFor(
        () => !String(document.body.innerText).includes('2–0'),
        { timeout: 10_000 }
      )
    },
    PILL
  )
  await tapText(web, 'Stats')
  await pageHolds(web, '1 players')
  await web.m.waitForAnimationToEnd()
  await motion(
    s,
    'stats with exhibitions',
    async () => {
      await counted(s, 'Include Exhibitions', '2 players')
    },
    PILL
  )
  await motion(
    s,
    'stats of the season',
    async () => {
      await counted(s, 'In-Season', '1 players')
    },
    PILL
  )
}

/** Whether the Send sheet's row of a division is ticked. */
async function ticked(s: Session, label: string): Promise<boolean> {
  return await s.web.web.evaluate(
    (css: string) =>
      document.querySelector(css)!.getAttribute('aria-checked') === 'true',
    `[data-testid="schedule-send-sheet"] ${labelCss(label)}`
  )
}

const SEND_FAILED = 'The notifications could not be sent. Try again.'

/**
 * The Send sheet of the run: a division unticked and ticked again, then a
 * Send that fails and is tried again. The second try is held while its
 * error line leaves, then let through with `sent`, or failed like the first.
 */
async function sendTried(
  s: Session,
  world: World,
  sent: boolean
): Promise<void> {
  const { web } = s
  const page = pageFor(web, REQUEST_HOLD_GAP)
  await visit(s, schedulerPath(world))
  await pageHolds(web, 'Changes not sent')
  await behindLoaded(s)
  await tapText(web, 'Send notifications…')
  const eastside = `Majors · Eastside ${world.nonce}`
  await waitForCss(web, '[data-testid="schedule-send-sheet"]')
  for (const league of ['Westside', 'Eastside'])
    for (const name of ['Majors', 'Minors'])
      expect(
        await ticked(s, `${name} · ${league} ${world.nonce}`),
        `${name} of ${league}`
      ).equals(true)
  await web.m.waitForAnimationToEnd()
  const row = `[data-testid="schedule-send-sheet"] ${labelCss(eastside)}`
  for (const [label, wanted] of [
    ['a division unticked', false],
    ['a division ticked', true]
  ] as const)
    await motion(s, label, async () => {
      await tapUncovered(web.m, row)
      expect(await ticked(s, eastside)).equals(wanted)
    })
  type Asked = Parameters<Parameters<typeof page.on<'request'>>[1]>[0]
  const held: Asked[] = []
  let holding = false
  const fail = async (request: Asked): Promise<void> => {
    await request.respond({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ code: 'unavailable', message: SEND_FAILED })
    })
  }
  const intercept = (request: Asked): void => {
    if (!request.url().endsWith('/schedule-sends'))
      request.continue().catch(() => undefined)
    else if (holding) held.push(request)
    else fail(request).catch(() => undefined)
  }
  await page.setRequestInterception(true)
  page.on('request', intercept)
  try {
    await motion(
      s,
      'a send failed',
      async () => {
        await tapLabel(web, 'Send divisional notifications')
        await pageHolds(web, SEND_FAILED)
      },
      SPINNERS
    )
    holding = true
    await motion(
      s,
      'sent again',
      async () => {
        await tapLabel(web, 'Send divisional notifications')
        await web.web.waitFor(
          (words: string) => !String(document.body.innerText).includes(words),
          { timeout: 10_000 },
          SEND_FAILED
        )
      },
      SPINNERS,
      // The button turns its spinner while the send is out.
      { settleMs: 1500 }
    )
    for (const request of held)
      if (sent) await request.continue()
      else await fail(request)
    await pageHolds(web, sent ? 'Schedule notifications sent.' : SEND_FAILED)
  } finally {
    page.off('request', intercept)
    await page.setRequestInterception(false)
  }
}

async function publishAndStandings(ctx: HarnessContext): Promise<void> {
  const { s, world, previewId } = await published(ctx)
  const { web } = s
  const majors = LEAGUES.map(key => divisionOf(world, key, 'Majors'))
  const minors = LEAGUES.map(key => divisionOf(world, key, 'Minors'))
  const counting = await crossovers(ctx, previewId, false)
  const exhibitions = await crossovers(ctx, previewId, true)
  // Ten Majors and twelve Minors teams, of two such games each.
  expect(counting).length(10)
  expect(exhibitions).length(12)
  for (const [games, divisions] of [
    [counting, majors],
    [exhibitions, minors]
  ] as const)
    for (const { division, cross } of games)
      expect([division, cross].sort()).deep.equals([...divisions].sort())

  // One of each is played, and a game of Eastside's Minors own.
  const [game] = counting
  const before = new Map<string, Standing[]>()
  for (const division of [...majors, ...minors])
    before.set(division, await standingsOf(s, division, false))
  await played(ctx, world, game.id, [
    { role: 'admin', team: game.home },
    { role: 'southsideAdmin', team: game.away }
  ])
  // The exhibition's home team wins twice with exhibitions, once without.
  const friendly = exhibitions.find(({ division }) => division === minors[1])!
  await played(ctx, world, friendly.id, [
    { role: 'southsideAdmin', team: friendly.home }
  ])
  const [own] = await sqlRows(
    ctx,
    `select id from games where schedule_preview_id = $1 and division_id = $2
        and cross_division_id is null and home_team_id = $3 limit 1`,
    [previewId, minors[1], friendly.home]
  )
  await played(ctx, world, String(own.id), [
    { role: 'admin', team: friendly.home }
  ])

  await ctx.checkpoint('counted-in-both', {
    readBack: async () => {
      for (const { id, division, cross } of [game, friendly])
        for (const each of [division, cross])
          expect(
            JSON.stringify(
              await api(web, 'GET', `/events?division=${each}`)
            ).includes(id),
            `${id} on ${each}`
          ).equals(true)
      for (const [division, team] of [
        [game.division, game.home],
        [game.cross, game.away]
      ])
        expect(decided(await standingsOf(s, division, false), team)).equals(
          decided(before.get(division)!, team) + 1
        )
      const [visitors, team] = [friendly.cross, friendly.away]
      expect(decided(await standingsOf(s, visitors, false), team)).equals(0)
      expect(decided(await standingsOf(s, visitors, true), team)).equals(1)
    }
  })

  // Neither division takes in the other's teams, wherever they are listed.
  const names = new Map(
    (
      await sqlRows(ctx, 'select id, name from teams where id = any($1)', [
        [game.home, game.away]
      ])
    ).map(row => [String(row.id), String(row.name)])
  )
  for (const [index, league] of (['Westside', 'Eastside'] as const).entries()) {
    const other = index === 0 ? 'Eastside' : 'Westside'
    const rows = await standingsOf(s, majors[index], true)
    expect(rows).length(5)
    for (const row of rows) expect(row.teamName).includes(`${league} `)
    await visit(s, `/divisions/${majors[index]}?tab=standings`)
    await pageHolds(web, '5 teams')
    await pageHolds(web, `${league} Hawks`)
    const text = await topText(web)
    expect(text).matches(/TEAMS\s+5\b/i)
    expect(text).not.includes(`${other} `)
    await web.m.waitForAnimationToEnd()
    if (index === 1)
      await web.m.takeScreenshot(ctx.artifact('standings-after.png'))
    await tapText(web, 'Stats')
    // The batters of both teams, each in the division it plays in.
    await pageHolds(web, '1 players')
    await web.m.waitForAnimationToEnd()
    if (index === 1)
      await web.m.takeScreenshot(ctx.artifact('division-stats-after.png'))
    await tapText(web, 'Teams')
    await pageHolds(web, `${league} Hawks`)
    expect(await topText(web)).not.includes(`${other} `)
    await tapText(web, 'Schedule')
    await pageHolds(web, names.get(game.home)!)
    await pageHolds(web, names.get(game.away)!)
  }

  const sessions = [
    // `sendTried` answers their sends itself.
    await session(ctx, 'admin', SIZE, false, false, true),
    await session(ctx, 'admin', SIZE, true, false, true)
  ]
  for (const each of sessions) {
    if (!each.reduced)
      await filmed(each, 'standings-selector.mp4', async () => {
        await selectorSwitched(each, minors[1])
      })
    await selectorSwitched(each, minors[1])
  }

  for (const each of sessions) {
    if (!each.reduced)
      await filmed(each, 'send-sheet-error.mp4', async () => {
        await sendTried(each, world, false)
      })
    await sendTried(each, world, each.reduced)
  }
  await visit(s, schedulerPath(world))
  await pageHolds(web, 'Send notifications…')
  await pageHolds(web, 'Clear games and practices…')
  expect(await pageText(web)).not.includes('Changes not sent')
  const hawks = world.ids.eastsideTeamHawks
  const [{ n, crossed }] = await sqlRows(
    ctx,
    `select count(*)::int as n, count(cross_division_id)::int as crossed
       from games
      where status <> 'cancelled' and $1 in (home_team_id, away_team_id)
        and $2 in (division_id, cross_division_id)`,
    [hawks, majors[1]]
  )
  const notices = await sqlRows(
    ctx,
    `select metadata->>'description' as description from notification_events
      where source_type = 'schedulePublished' and metadata->>'teamId' = $1`,
    [hawks]
  )
  expect(notices).length(1)
  // One line, of its own division, its games in the group counted.
  const said = String(notices[0].description)
  expect(said.split('\n'), said).length(1)
  expect(said).includes(`Majors: ${String(n)} games`)
  expect([n, crossed]).deep.equals([TOTAL, GROUPED])
  for (const each of sessions) motionClean(each)
}

/** Eastside's Auto-Scheduler, in the season it is scheduled in. */
const eastsideScheduler = (world: World): string =>
  `/groups/league/${encodeURIComponent(leagueOf(world, 'eastside'))}/scheduler?seasonId=${world.ids.eastsideCurrentSeason}`

async function openClearing(s: Session, world: World): Promise<void> {
  await visit(s, eastsideScheduler(world))
  await pageHolds(s.web, 'Clear games and practices…')
  await behindLoaded(s)
  await tapText(s.web, 'Clear games and practices…')
  await waitForCss(s.web, '[data-testid="schedule-clear-sheet"]')
  await s.web.m.waitForAnimationToEnd()
}

/** The sheet's Dates and its review, opened and closed again. */
async function sheetSwapped(s: Session, world: World): Promise<void> {
  const { web } = s
  await openClearing(s, world)
  await motion(s, 'dates opened', async () => {
    await tapLabel(web, 'Clear date range')
    await waitForCss(web, labelCss('Next month'))
  })
  await motion(s, 'dates closed', async () => {
    await tapText(web, 'Cancel')
    await waitForCss(web, labelCss('Clear date range'))
  })
  await motion(
    s,
    'reviewed',
    async () => {
      await tapText(web, 'Review clearing')
      await pageHolds(web, 'Games to clear')
    },
    SPINNERS
  )
  await motion(s, 'edited again', async () => {
    await tapText(web, 'Edit selection')
    await waitForCss(web, labelCss('Clear date range'))
  })
}

/** Clears what the review lists: the sheet goes once it is done. */
async function confirmed(s: Session): Promise<void> {
  await tapLabel(s.web, 'Confirm clearing')
  await s.web.web.waitFor(
    () =>
      document.querySelector('[data-testid="schedule-clear-review"]') === null,
    { timeout: 30_000 }
  )
}

async function clearKeepsOtherLeague(ctx: HarnessContext): Promise<void> {
  const { s: both, world, previewId } = await published(ctx)
  const eastside = [
    divisionOf(world, 'eastside', 'Majors'),
    divisionOf(world, 'eastside', 'Minors')
  ]
  const crossed = [
    ...(await crossovers(ctx, previewId, false)),
    ...(await crossovers(ctx, previewId, true))
  ].map(({ id }) => id)
  await sqlRows(
    ctx,
    `insert into scope_roles (id, user_id, scope_type, scope_id, role, granted_by, granted_at)
     values ($1, $2, 'league', $3, 'admin', $4, now())`,
    [
      makeId('scopeRole'),
      world.accounts.southsideAdmin.userId,
      leagueOf(world, 'eastside'),
      world.accounts.admin.userId
    ]
  )
  /** The published games still to be played: Eastside's own, and crossovers. */
  const standing = async (): Promise<{ own: number; crossed: number }> => {
    const [row] = await sqlRows(
      ctx,
      `select count(*) filter (where division_id = any($2::text[]) and cross_division_id is null)::int as own,
              count(*) filter (where id = any($3::text[]))::int as crossed
         from games where schedule_preview_id = $1 and status = 'scheduled'`,
      [previewId, eastside, crossed]
    )
    return { own: Number(row.own), crossed: Number(row.crossed) }
  }
  const planned = await standing()
  expect(planned.crossed).equals(22)
  expect(planned.own).greaterThan(0)

  const sessions = [
    await session(ctx, 'southsideAdmin', SIZE),
    await session(ctx, 'southsideAdmin', SIZE, true)
  ]
  for (const each of sessions) {
    if (!each.reduced)
      await filmed(each, 'clear-sheet-swaps.mp4', async () => {
        await sheetSwapped(each, world)
      })
    await sheetSwapped(each, world)
  }

  // Eastside's administrator clears its own games and leaves the others.
  const [one] = sessions
  await tapText(one.web, 'Review clearing')
  await pageHolds(one.web, 'Interleague games left')
  await one.web.m.waitForAnimationToEnd()
  await ctx.checkpoint('interleague-left', {
    readBack: async () => {
      const review = await one.web.web.evaluate(
        () =>
          document.querySelector<HTMLElement>(
            '[data-testid="schedule-clear-review"]'
          )!.innerText
      )
      expect(review).matches(new RegExp(`Games to clear\\s+${planned.own}\\b`))
      expect(review).includes(`You are not an admin of Westside ${world.nonce}`)
      expect(review).matches(/Interleague games left[\s\S]*\b22\b/)
    }
  })
  await one.web.m.takeScreenshot(ctx.artifact('clear-keeps-crossovers.png'))
  await confirmed(one)
  expect(await standing()).deep.equals({ own: 0, crossed: 22 })

  // An administrator of both clears those as well, with nothing left.
  await openClearing(both, world)
  await tapText(both.web, 'Review clearing')
  await pageHolds(both.web, 'Games to clear')
  expect(await pageText(both.web)).not.includes('Interleague games left')
  await confirmed(both)
  expect(await standing()).deep.equals({ own: 0, crossed: 0 })
  for (const each of sessions) motionClean(each)
}

export default defineHarness({
  id: 'schedule/auto-scheduler/cross-league-publish',
  title:
    'A schedule of several leagues is published, counted, sent and cleared in each of them',
  kind: 'e2e',
  covers: [
    'src/app/screens/DivisionPresentation.tsx',
    'src/app/screens/ScheduleClearSheet.tsx',
    'src/app/screens/ScheduleSendSheet.tsx',
    'src/server/autoScheduler/clear.ts',
    'src/server/autoScheduler/publish.ts',
    'src/server/autoScheduler/send.ts',
    'src/server/seasons/crossDivision.ts',
    'src/server/stats/divisionTeams.ts',
    'src/server/stats/rows.ts'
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
  minutes: 12,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'publish-and-standings': publishAndStandings,
    'clear-keeps-other-league': clearKeepsOtherLeague
  }
})
