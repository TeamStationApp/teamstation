import { expect } from 'chai'

import { checkMotion, type MotionReport } from '../../../core/motion'
import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { origin, signedInBrowser } from '../../../rigs/people/statsKeys'
import { passed } from '../../../rigs/people/statsKeysLogic'
import { stackSql } from '../../../rigs/platform/offlineSpec'
import {
  cGameActions,
  crossGameActions,
  scoreGame,
  type StatsWorld,
  statsWorld,
  type TableCheck,
  tablesScript
} from './statsGame'

/**
 * Stats by the game's rules, in a browser, as the `softball-game` world's
 * reader (a member of Hosts C) reads them: two iPride C games scored over
 * the API, one against Division C and one against Division A. The box score
 * draws ILP and no HBP, P-V's illegal pitch and P-H's one out of an
 * inning-ending over-limit home run; a Team line draws under the pitchers;
 * the team's tables draw MBA, HRX and ILP and not the stealing columns, with
 * P-H's ERA over seven innings; the leadoff's page splits by opponent
 * division; and the division's tables follow the same flags.
 */

const SIZE = { width: 1280, height: 800 }

/** Labels no iPride table draws: its rules have no steals, hit batters, bunts, balks or wild pitches. */
const NO_STEALING = ['SB', 'CS', 'SB%', 'PIK']

export default defineHarness({
  id: 'scoring/softball-rules/stats-columns',
  title:
    "Box score, team, player and division stats follow each game's locked rules: ILP, HRX, MBA, the ERA basis, the Team line and the opponent-division split",
  kind: 'e2e',
  covers: [
    'src/server/stats/**',
    'src/server/stats.ts',
    'src/server/statsBuilder/builder.ts',
    'src/common/statFlags.ts',
    'src/app/screens/statColumns.ts',
    'src/app/screens/StatsKey.tsx',
    'src/app/screens/BoxScore.tsx',
    'src/app/screens/PlayerStatsTable.tsx',
    'src/app/screens/DivisionPresentation.tsx'
  ],
  stack: 'isolated',
  fixtures: ['softball-game'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: ['wrong-data', 'api-500'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'ipride-box-and-team': async ctx => {
      const world = await builtWorld(ctx)
      const session = await signedInBrowser(ctx, SIZE, 'reader')
      try {
        await boxScore(ctx, world, session)
        await teamLine(ctx, world, session)
        await teamTables(ctx, world, session)
        await playerSplit(ctx, world, session)
        await divisionTables(ctx, world, session)
      } finally {
        await session.close()
      }
    },
    'ipride-tabs-move': async ctx => {
      const world = await builtWorld(ctx)
      for (const reducedMotion of [false, true]) {
        const session = await ctx.browser(SIZE, { reducedMotion })
        try {
          await session.m.openLink({ link: `${origin(ctx)}/sign-in` })
          await ctx.signIn('reader', session.m)
          const entered = new Set<string>()
          for (const step of motionSteps(world)) {
            await session.m.openLink({ link: origin(ctx) + step.route })
            await session.m.assertVisible({ text: step.tab, timeout: 30000 })
            const report = await checkMotion(
              session.page,
              `${step.label}${reducedMotion ? '-reduced' : ''}`,
              async () => {
                await session.m.tapOn({ text: step.tab, timeout: 15000 })
                await session.m.assertVisible({
                  text: step.shown,
                  timeout: 30000
                })
              },
              { dir: ctx.artifact('motion'), reducedMotion, entered }
            )
            expect(report.changed, `${report.label} changed`).equals(true)
            expect(
              flagsOf(report),
              `${report.label} (${report.report})`
            ).to.deep.equal([])
          }
        } finally {
          await session.close()
        }
      }
    }
  }
})

/**
 * The world's two iPride C games scored over the API, each with its stats
 * built.
 */
async function builtWorld(ctx: HarnessContext): Promise<StatsWorld> {
  const world = await statsWorld(ctx)
  await scoreGame(world, world.cGame, cGameActions(world))
  await scoreGame(world, world.crossGame, crossGameActions(world))
  for (const game of [world.cGame, world.crossGame])
    await eventually(
      async () => {
        const box = await world.call(
          'reader',
          'GET',
          `/games/${game}/box-score`
        )
        expect(box.status, 'the box score read').equals(200)
        expect(box.body.stats?.status, `${game} built`).equals('built')
      },
      60000,
      500
    )
  return world
}

/**
 * The state changes of the plan's UI changes table, each a tab that opens a
 * table M11 changed (its columns, key and Team line by the game's rules):
 * the box score, the team's, the player's (with the opponent-division table)
 * and the division's stats.
 */
function motionSteps(
  world: StatsWorld
): Array<{ label: string; route: string; tab: string; shown: string }> {
  return [
    {
      label: 'box-score-tab',
      route: `/games/${world.cGame}`,
      tab: 'Box score',
      shown: '.*Totals.*'
    },
    {
      label: 'team-stats-tab',
      route: `/teams/${world.hostsC}`,
      tab: 'Stats',
      shown: '.*BATTING.*|.*Batting.*'
    },
    {
      label: 'player-stats-tab',
      route: `/players/${world.hostsLeadoff}`,
      tab: 'Stats',
      shown: '.*Opponent division.*'
    },
    {
      label: 'division-stats-tab',
      route: `/divisions/${world.divisionC}`,
      tab: 'Stats',
      shown: '.*Batting.*|.*BATTING.*'
    }
  ]
}

/** A report's flags, each as its kind and what it names. */
const flagsOf = (report: MotionReport): string[] =>
  report.flags.map(flag => flag.detail)

type Session = Awaited<ReturnType<typeof signedInBrowser>>

/** Opens `route`, waits for `text`, and checks the page's tables. */
async function tablesAt(
  ctx: HarnessContext,
  session: Session,
  route: string,
  text: string,
  checks: TableCheck[]
): Promise<unknown> {
  await session.m.openLink({ link: origin(ctx) + route })
  await session.m.assertVisible({ text, timeout: 30000 })
  return await session.m.evalBrowserScript({ script: tablesScript(checks) })
}

const tablesPassed = (result: unknown, what: string): void => {
  expect(passed(result), `${what}: ${JSON.stringify(result)}`).equals(true)
}

async function boxScore(
  ctx: HarnessContext,
  world: StatsWorld,
  session: Session
): Promise<void> {
  const result = await tablesAt(
    ctx,
    session,
    `/games/${world.cGame}?tab=boxScore`,
    '.*Totals.*',
    [
      {
        heading: 'Pitching — Visitors C',
        has: ['ILP'],
        lacks: ['HBP'],
        // P-V, the one pitcher: the illegal pitch.
        cells: [{ row: 1, column: 'ILP', value: '1' }]
      },
      {
        heading: 'Pitching — Hosts C',
        has: ['ILP'],
        lacks: ['HBP'],
        // P-H's one out: the two the limit added are nobody's.
        cells: [{ row: 1, column: 'IP', value: '0.1' }]
      },
      { heading: 'Batting — Hosts C', lacks: ['HBP'] },
      { heading: 'Batting — Visitors C', lacks: ['HBP'] }
    ]
  )
  await ctx.checkpoint(
    'box-score',
    {
      expect: [{ text: '.*Pitching — Visitors C.*' }],
      golden: {},
      readBack: async () => {
        tablesPassed(result, 'the box score')
        const box = await world.call(
          'reader',
          'GET',
          `/games/${world.cGame}/box-score`
        )
        expect(box.body.statFlags, 'the box score flags').deep.include({
          illegalPitch: true,
          hitBatter: false
        })
        expect(box.body.teamLines, 'no Team line yet').deep.equals([])
      }
    },
    session.m
  )
}

async function teamLine(
  ctx: HarnessContext,
  world: StatsWorld,
  session: Session
): Promise<void> {
  // No play of the base charges a run to the team: the row is data.
  await stackSql(
    ctx,
    `insert into game_team_stats (game_id, team_id, pitch_r, pitch_er, extra)
    values ($1, $2, 1, 1, '{"autoOuts":0}'::jsonb)`,
    [world.cGame, world.hostsC]
  )
  try {
    const result = await tablesAt(
      ctx,
      session,
      `/games/${world.cGame}?tab=boxScore`,
      '.*Team.*',
      [
        {
          heading: 'Pitching — Hosts C',
          plainRows: ['Team'],
          cells: [
            { row: 'Team', column: 'R', value: '1' },
            { row: 'Team', column: 'ER', value: '1' },
            { row: 'Team', column: 'IP', value: '—' },
            { row: 'Team', column: 'H', value: '—' },
            { row: 'Team', column: 'ILP', value: '—' },
            // P-H's 1 and 1, and the Team line's.
            { row: 'Totals', column: 'R', value: '2' },
            { row: 'Totals', column: 'ER', value: '2' }
          ]
        }
      ]
    )
    await ctx.checkpoint(
      'box-score-team-line',
      {
        expect: [{ text: '.*Team.*' }],
        golden: {},
        readBack: async () => {
          tablesPassed(result, 'the Team line')
          const box = await world.call(
            'reader',
            'GET',
            `/games/${world.cGame}/box-score`
          )
          expect(box.body.teamLines, 'the Team line').deep.equals([
            { teamId: world.hostsC, r: 1, er: 1, autoOuts: 0 }
          ])
        }
      },
      session.m
    )
  } finally {
    await stackSql(
      ctx,
      'delete from game_team_stats where game_id = $1 and team_id = $2',
      [world.cGame, world.hostsC]
    )
  }
  const box = await world.call(
    'reader',
    'GET',
    `/games/${world.cGame}/box-score`
  )
  expect(box.body.teamLines, 'the Team line removed').deep.equals([])
}

async function teamTables(
  ctx: HarnessContext,
  world: StatsWorld,
  session: Session
): Promise<void> {
  const batting = await world.call(
    'reader',
    'GET',
    `/teams/${world.hostsC}/stats?withFlags=true`
  )
  expect(batting.status, 'the team batting read').equals(200)
  const pitching = await world.call(
    'reader',
    'GET',
    `/teams/${world.hostsC}/stats?kind=pitching&withFlags=true`
  )
  expect(pitching.status, 'the team pitching read').equals(200)
  const leadoff = batting.body.lines.find(
    (line: { userId: string }) => line.userId === world.hostsLeadoff
  )
  expect(leadoff, "the leadoff's line").not.equals(undefined)
  // P-H is the leadoff, who pitched cGame alone.
  const pitcher = pitching.body.lines.find(
    (line: { userId: string }) => line.userId === world.hostsLeadoff
  )
  expect(pitcher, "P-H's line").not.equals(undefined)
  const result = await tablesAt(
    ctx,
    session,
    `/teams/${world.hostsC}?tab=stats`,
    '.*BATTING.*|.*Batting.*',
    [
      {
        withLabel: 'PA',
        has: ['MBA', 'ROE', 'HRX'],
        lacks: [...NO_STEALING, 'HBP', 'SAC']
      },
      {
        withLabel: 'IP',
        has: ['ILP'],
        lacks: ['BK', 'WP', 'PIK', 'CS', 'SB', 'HBP'],
        // 1 earned run over a third of an inning, times 7; times 6 is 18.00.
        cells: [{ row: pitcher.shortName, column: 'ERA', value: '21.00' }]
      }
    ]
  )
  await ctx.checkpoint(
    'team-batting',
    {
      expect: [{ text: '.*MBA.*' }],
      golden: {},
      readBack: async () => {
        tablesPassed(result, 'the team tables')
        expect(batting.body.statFlags.mba, 'the team flags').equals(true)
        // (0 hits + 1 reach on error) over 2 at-bats.
        expect(leadoff.rates.mba, "the leadoff's MBA").equals(0.5)
        const second = batting.body.lines.filter(
          (line: { k: number }) => line.k === 1
        )
        expect(second, 'the foul-out struck out').length.at.least(1)
      }
    },
    session.m
  )
  await session.m.evalBrowserScript({
    script: `
      const head = [...document.querySelectorAll('[data-testid="frozen-figures"]')]
        .find(figures => (figures.textContent || '').includes('ILP'));
      if (!head) throw Error('No pitching table');
      head.scrollIntoView({ block: 'center' });
      return 'PASS';
    `
  })
  await ctx.checkpoint(
    'team-pitching',
    {
      expect: [{ text: '.*ILP.*' }],
      golden: {},
      readBack: async () => {
        expect(pitcher.rates.era, "P-H's ERA").equals(21)
        expect(pitching.body.statFlags.balk, 'no balks').equals(false)
      }
    },
    session.m
  )
}

async function playerSplit(
  ctx: HarnessContext,
  world: StatsWorld,
  session: Session
): Promise<void> {
  const result = await tablesAt(
    ctx,
    session,
    `/players/${world.hostsLeadoff}?tab=stats`,
    '.*Opponent division.*',
    [
      { withLabel: 'PA', has: ['MBA'] },
      {
        namesHead: 'Opponent division',
        cells: [
          { row: 'vs A', column: 'AB', value: '1' },
          { row: 'vs A', column: 'H', value: '0' },
          { row: 'vs A', column: 'ROE', value: '0' },
          { row: 'vs A', column: 'MBA', value: '.000' },
          { row: 'vs C', column: 'AB', value: '1' },
          { row: 'vs C', column: 'H', value: '0' },
          { row: 'vs C', column: 'ROE', value: '1' },
          { row: 'vs C', column: 'MBA', value: '1.000' }
        ]
      }
    ]
  )
  await ctx.checkpoint(
    'player-split',
    {
      expect: [{ text: '.*Opponent division.*' }],
      golden: {},
      readBack: async () => {
        tablesPassed(result, 'the player page')
        const stats = await world.call(
          'reader',
          'GET',
          `/players/${world.hostsLeadoff}/stats`
        )
        expect(
          stats.body.byOpponentDivision?.map(
            (entry: {
              class: string
              ab: number
              roe: number
              mba: number
            }) => [entry.class, entry.ab, entry.roe, entry.mba]
          ),
          'the split by opponent division'
        ).deep.equals([
          ['A', 1, 0, 0],
          ['C', 1, 1, 1]
        ])
      }
    },
    session.m
  )
}

async function divisionTables(
  ctx: HarnessContext,
  world: StatsWorld,
  session: Session
): Promise<void> {
  const result = await tablesAt(
    ctx,
    session,
    `/divisions/${world.divisionC}?tab=stats`,
    '.*Batting.*|.*BATTING.*',
    [
      { withLabel: 'PA', has: ['MBA'], lacks: ['SB'] },
      { withLabel: 'IP', has: ['ILP'], lacks: ['BK'] }
    ]
  )
  await ctx.checkpoint(
    'division-stats',
    {
      expect: [{ text: '.*MBA.*' }],
      golden: {},
      readBack: async () => {
        tablesPassed(result, 'the division tables')
        const stats = await world.call(
          'reader',
          'GET',
          `/divisions/${world.divisionC}/stats`
        )
        expect(stats.status, 'the division stats read').equals(200)
        expect(stats.body.statFlags, 'the division flags').deep.include({
          mba: true,
          illegalPitch: true,
          stealing: false
        })
      }
    },
    session.m
  )
}
