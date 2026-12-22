import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { scriptLiteral } from '../../../rigs/pageScript'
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
 * division; and the division's tables follow the same flags, In-Season
 * without the C–A pair's exhibition game and with exhibitions both games.
 *
 * The world's names carry its nonce, and its ids tint every emblem, so the
 * goldens mask both.
 */

const SIZE = { width: 1280, height: 800 }

/** Labels no iPride table draws: its rules have no steals, hit batters, bunts, balks or wild pitches. */
const NO_STEALING = ['SB', 'CS', 'SB%', 'PIK']

/** Team, division, league and person tiles, tinted by the world's new ids. */
const EMBLEMS = [{ css: '[data-testid="emblem"]', every: true }]
/** The world's names, which carry its nonce: marked by `markNames`. */
const NAMES = [{ css: '[data-e2e-mask="name"]', every: true }]
/** What a checkpoint's golden leaves out. */
const MASKED = { mask: [...NAMES, ...EMBLEMS] }

/**
 * The team and division tables keep no golden: their rows sort by plate
 * appearances (pitchers by outs), then by user id, and the world's ids are
 * new each run, so rows tied on PA swap from run to run. Their checks read
 * every row by name instead, with the exact labels and no row missing or
 * extra.
 */
const BATTING_LABELS = [
  'GP',
  'PA',
  'AB',
  'AVG',
  'MBA',
  'OBP',
  'OPS',
  'SLG',
  'H',
  '1B',
  '2B',
  '3B',
  'HR',
  'HRX',
  'RBI',
  'R',
  'BB',
  'SO',
  'K-L',
  'SF',
  'ROE',
  'FC'
]
const PITCHING_LABELS = [
  'IP',
  'GP',
  'GS',
  'BF',
  '#P',
  'S',
  'W',
  'L',
  'SV',
  'SVO',
  'BS',
  'SV%',
  'H',
  'R',
  'ER',
  'BB',
  'SO',
  'K-L',
  'ERA',
  'WHIP',
  'LOB',
  'ILP',
  'BAA'
]
const NIL = '.000'
const NONE = '\u2014'
/** A batter's line: GP, PA and AB, then the rest. */
const batter = (games: number, rest: string[]): string[] => [
  String(games),
  String(games),
  String(games),
  ...rest
]
/** Hitless, with no other figure but the ones `extra` sets (by label). */
const hitless = (games: number, extra: Record<string, string> = {}): string[] =>
  batter(games, [NIL, extra.MBA ?? NIL, NIL, NIL, NIL]).concat(
    BATTING_LABELS.slice(8).map(label => extra[label] ?? '0')
  )
/** The Hosts C batters, on the team's page and the division's. */
const HOSTS_BATTING = {
  Alonso: hitless(2),
  Ohtani: hitless(2, { MBA: '.500', ROE: '1' }),
  Lindor: hitless(2, { SO: '1' }),
  Nimmo: hitless(1)
}
/** A pitcher's line, with no decisions or saves. */
const pitcher = (head: string[], tail: string[]): string[] => [
  ...head,
  NONE,
  NONE,
  NONE,
  NONE,
  NONE,
  NONE,
  ...tail
]
const SENGA = pitcher(
  ['1.0', '1', '1', '3', '6', '6'],
  ['0', '0', '0', '0', '3', '3', '0.00', '0.00', '0', '0', NIL]
)
const OHTANI = pitcher(
  ['0.1', '1', '1', '2', '2', '2'],
  ['1', '1', '1', '0', '0', '0', '21.00', '3.00', '0', '0', '.500']
)
const JUDGE = pitcher(
  ['1.0', '1', '1', '4', '7', '6'],
  ['0', '0', '0', '0', '1', '0', '0.00', '0.00', '1', '1', NIL]
)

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
  exclusive: true,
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
      // A fault under proof waits for the world and the sign-in: both go
      // over the API, and only the stats pages must catch it.
      const fault = ctx.fault
      const setFault = ctx.stack.setFault
      if (fault != null && setFault != null) await setFault(null)
      const world = await builtWorld(ctx)
      const session = await signedInBrowser(ctx, SIZE, 'reader')
      if (fault != null && setFault != null) await setFault(fault)
      try {
        await boxScore(ctx, world, session)
        await teamLine(ctx, world, session)
        await teamTables(ctx, world, session)
        await playerSplit(ctx, world, session)
        await divisionTables(ctx, world, session)
      } finally {
        await session.close()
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

type Session = Awaited<ReturnType<typeof signedInBrowser>>

/**
 * Opens `route`, waits for `text`, checks the page's tables, and marks the
 * names that carry the world's `nonce` for the goldens to mask.
 */
async function tablesAt(
  ctx: HarnessContext,
  session: Session,
  route: string | null,
  text: string,
  checks: TableCheck[],
  nonce: string
): Promise<unknown> {
  if (route != null) await session.m.openLink({ link: origin(ctx) + route })
  await session.m.assertVisible({ text, timeout: 30000 })
  const result = await session.m.evalBrowserScript({
    script: tablesScript(checks)
  })
  await markNames(session, nonce)
  return result
}

/**
 * `tablesAt` on the page as it stands, read again for up to 10 s while the
 * tables it changed cross-fade in, until they pass.
 */
async function tablesSettled(
  ctx: HarnessContext,
  session: Session,
  text: string,
  checks: TableCheck[],
  nonce: string
): Promise<unknown> {
  for (let tries = 1; ; tries++) {
    try {
      return await tablesAt(ctx, session, null, text, checks, nonce)
    } catch (error) {
      if (tries >= 10) throw error
      await new Promise(resolve => setTimeout(resolve, 1000))
    }
  }
}

/** Marks every element whose own text holds the world's nonce. */
async function markNames(session: Session, nonce: string): Promise<void> {
  await session.m.evalBrowserScript({
    script: `const nonce = ${scriptLiteral(nonce)}
      for (const node of document.querySelectorAll('body *'))
        if (Array.from(node.childNodes).some(child =>
          child.nodeType === 3 && String(child.textContent).includes(nonce)))
          node.setAttribute('data-e2e-mask', 'name')`
  })
}

/**
 * Scrolls the table heading `heading` (as `Pitching — Hosts C`) to the
 * middle of the window, so the checkpoint's frame holds the table the step
 * checked.
 */
async function showHeading(session: Session, heading: string): Promise<void> {
  await session.m.evalBrowserScript({
    script: `
      const head = [...document.querySelectorAll('div, span')]
        .find(node => (node.textContent || '').trim() === ${JSON.stringify(heading)});
      if (!head) throw Error('No heading ' + ${JSON.stringify(heading)});
      head.scrollIntoView({ block: 'center' });
      return 'PASS';
    `
  })
}

/**
 * Scrolls the page's pitching table (the one whose figures draw ILP) to the
 * middle of the window, so the checkpoint's frame holds it.
 */
async function showPitching(session: Session): Promise<void> {
  await session.m.evalBrowserScript({
    script: `
      const head = [...document.querySelectorAll('[data-testid="frozen-figures"]')]
        .find(figures => (figures.textContent || '').includes('ILP'));
      if (!head) throw Error('No pitching table');
      head.scrollIntoView({ block: 'center' });
      return 'PASS';
    `
  })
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
    ],
    world.world.nonce
  )
  await showHeading(session, 'Pitching — Hosts C')
  await ctx.checkpoint(
    'box-score',
    {
      expect: [{ text: '.*Pitching — Visitors C.*' }],
      golden: MASKED,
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
      ],
      world.world.nonce
    )
    await showHeading(session, 'Pitching — Hosts C')
    await ctx.checkpoint(
      'box-score-team-line',
      {
        expect: [{ text: '.*Team.*' }],
        golden: MASKED,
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
        lacks: [...NO_STEALING, 'HBP', 'SAC'],
        labels: BATTING_LABELS,
        rows: HOSTS_BATTING
      },
      {
        withLabel: 'IP',
        has: ['ILP'],
        lacks: ['BK', 'WP', 'PIK', 'CS', 'SB', 'HBP'],
        labels: PITCHING_LABELS,
        rows: { Senga: SENGA, Ohtani: OHTANI },
        // 1 earned run over a third of an inning, times 7; times 6 is 18.00.
        cells: [{ row: pitcher.shortName, column: 'ERA', value: '21.00' }]
      }
    ],
    world.world.nonce
  )
  await ctx.checkpoint(
    'team-batting',
    {
      expect: [{ text: '.*MBA.*' }],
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
  await showPitching(session)
  await ctx.checkpoint(
    'team-pitching',
    {
      expect: [{ text: '.*ILP.*' }],
      golden: MASKED,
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
    ],
    world.world.nonce
  )
  await ctx.checkpoint(
    'player-split',
    {
      expect: [{ text: '.*Opponent division.*' }],
      golden: MASKED,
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
  // The tab opens In-Season: the C–A pair makes cVsA an exhibition, as a
  // flagged one is, so Hosts C's batters have played cVsC alone.
  const inSeason = await tablesAt(
    ctx,
    session,
    `/divisions/${world.divisionC}?tab=stats`,
    '.*Batting.*|.*BATTING.*',
    [
      {
        withLabel: 'PA',
        cells: ['Alonso', 'Ohtani', 'Lindor', 'Nimmo'].flatMap(row =>
          ['GP', 'PA', 'AB'].map(column => ({ row, column, value: '1' }))
        )
      }
    ],
    world.world.nonce
  )
  tablesPassed(inSeason, 'the In-Season division batting')
  // With exhibitions, both games.
  await session.m.tapOn({ text: 'Include Exhibitions' })
  const result = await tablesSettled(
    ctx,
    session,
    '.*Batting.*|.*BATTING.*',
    [
      {
        withLabel: 'PA',
        has: ['MBA'],
        lacks: ['SB'],
        labels: BATTING_LABELS,
        rows: {
          ...HOSTS_BATTING,
          Altuve: hitless(1, { HRX: '1' }),
          Judge: batter(1, [
            '1.000',
            '1.000',
            '1.000',
            '5.000',
            '4.000'
          ]).concat(
            BATTING_LABELS.slice(8).map(label =>
              ['H', 'HR', 'RBI', 'R'].includes(label) ? '1' : '0'
            )
          )
        }
      },
      {
        withLabel: 'IP',
        has: ['ILP'],
        lacks: ['BK'],
        labels: PITCHING_LABELS,
        rows: { Judge: JUDGE, Senga: SENGA, Ohtani: OHTANI }
      }
    ],
    world.world.nonce
  )
  await ctx.checkpoint(
    'division-stats',
    {
      expect: [{ text: '.*MBA.*' }],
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
  // The division's pitching table, below the batting key: ILP and no BK.
  await showPitching(session)
  await ctx.checkpoint(
    'division-pitching',
    {
      expect: [{ text: '.*ILP.*' }],
      readBack: async () => {
        tablesPassed(result, 'the division pitching')
      }
    },
    session.m
  )
}
