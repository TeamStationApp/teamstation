import { expect } from 'chai'

import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import {
  DESKTOP,
  origin,
  PHONE,
  signedInBrowser
} from '../../../rigs/people/statsKeys'
import {
  lbfpScript,
  passed,
  type PitchingPage,
  type ShownFigure,
  statsViewScript
} from '../../../rigs/people/statsKeysLogic'

/**
 * The home starter of the world's finished game, and his pitch count at the
 * first pitch to the last batter he faced, counted by hand from the plays
 * (`replayActions`): 12 pitches in the 1st (5, 3, 2 and 2 to a batter), 9 in
 * the 2nd (1, 2, 1, 3 and 2), 3 and 1 to the first two of the 3rd, which is
 * 25, so his last batter's first pitch was his 26th, of 28.
 */
const STARTER = { name: 'Tyler Glasnow', figure: '26' }

const SIZES = [
  [DESKTOP, 'desktop'],
  [PHONE, 'phone']
] as const

/**
 * The Comets' game (`seedScoringPosition`), by hand: Ruth singled and walked,
 * both with a runner on second, seeing 3 pitches and 4, both quality at-bats.
 * He pitched three innings, two of them three strikeouts in 9 pitches. With a
 * runner in scoring position he faced four batters over 11 pitches, the one
 * whose at-bat saw second stolen included, but not the pitch before the steal.
 */
const figuresOf = (row: string): ShownFigure[] => [
  { table: 'batting-stats', row, label: 'QAB', figure: '2' },
  { table: 'batting-stats', row, label: 'PS', figure: '7' },
  { table: 'batting-risp', row, label: 'PA', figure: '2' },
  { table: 'batting-risp', row, label: 'RBI', figure: '1' },
  { table: 'pitching-stats', row, label: '<13', figure: '2' },
  { table: 'pitching-stats', row, label: '123INN', figure: '2' },
  { table: 'pitching-risp', row, label: '#P', figure: '11' },
  { table: 'pitching-risp', row, label: 'BAA', figure: '.250' }
]

/**
 * The advanced view of a team's and a player's batting and pitching, which
 * the pill beside either title switches for both, and the pitch count at the
 * last batter faced (LBFP) in a game's box and on a player's own game rows,
 * and in no table that adds games up. All as the `stats-tables` world's
 * reader reads them, at a desktop's width and a phone's.
 */
export default defineHarness({
  id: 'people/stats/advanced',
  title:
    'One pill switches batting and pitching to advanced figures and back, and only single games show the pitch count at the last batter faced',
  kind: 'e2e',
  covers: [
    'src/app/screens/BoxScore.tsx',
    'src/app/screens/GameScreen.tsx',
    'src/app/screens/useGameBox.ts',
    'src/app/screens/PlayerStatsTable.tsx',
    'src/app/screens/PlayerScreen.tsx',
    'src/app/screens/TeamScreen.tsx',
    'src/app/screens/TeamStatsTab.tsx',
    'src/app/screens/statsView.ts',
    'src/app/components/HeaderPill.tsx',
    'src/app/screens/DivisionPresentation.tsx',
    'src/app/screens/StatsKey.tsx',
    'src/app/screens/statColumns.ts',
    'src/common/advancedStats.ts',
    'src/server/stats.ts',
    'src/server/stats/playerSplits.ts',
    'src/server/routes/stats.ts'
  ],
  stack: 'isolated',
  fixtures: ['stats-tables'],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: ['api-500', 'api-hang', 'api-garbage', 'wrong-data'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'team-toggle': async ctx => {
      const world = await ctx.fixture('stats-tables')
      for (const [size, suffix] of SIZES) {
        const session = await signedInBrowser(ctx, size, 'reader')
        const { m } = session
        const scrolls = size === PHONE
        try {
          await m.openLink({
            link: `${origin(ctx)}/teams/${world.ids.rispTeam}?tab=stats`
          })
          await m.assertVisible({ text: '.*BATTING.*', timeout: 30000 })
          await readView(ctx, session, `team-simple-${suffix}`, 'simple')
          await m.tapOn({ id: 'batting-stats-view' })
          await readView(
            ctx,
            session,
            `team-advanced-${suffix}`,
            'advanced',
            figuresOf('Babe Ruth'),
            scrolls
          )
          await m.tapOn({ id: 'pitching-stats-view' })
          await readView(ctx, session, `team-back-${suffix}`, 'simple')
        } finally {
          await session.close()
        }
      }
    },
    'player-toggle': async ctx => {
      const world = await ctx.fixture('stats-tables')
      for (const [size, suffix] of SIZES) {
        const session = await signedInBrowser(ctx, size, 'reader')
        const { m } = session
        const scrolls = size === PHONE
        try {
          await m.openLink({
            link: `${origin(ctx)}/players/${world.ids.twoWay}?tab=stats`
          })
          await m.assertVisible({ text: '.*Batting.*', timeout: 30000 })
          await readView(ctx, session, `player-simple-${suffix}`, 'simple')
          await m.tapOn({ id: 'pitching-stats-view' })
          await readView(
            ctx,
            session,
            `player-advanced-${suffix}`,
            'advanced',
            figuresOf('Comets'),
            scrolls
          )
          // Another filter, a row a game now, stays in the view chosen.
          await openFilter(session)
          await m.tapOn({ text: 'Autumn 2026' })
          await m.tapOn({ text: 'Show these' })
          await readView(
            ctx,
            session,
            `player-games-advanced-${suffix}`,
            'advanced',
            figuresOf('Otters'),
            scrolls
          )
          await m.tapOn({ id: 'batting-stats-view' })
          await readView(ctx, session, `player-back-${suffix}`, 'simple')
        } finally {
          await session.close()
        }
      }
    },
    'pitch-count': async ctx => {
      const world = await ctx.fixture('stats-tables')
      for (const [size, suffix] of SIZES) {
        const session = await signedInBrowser(ctx, size, 'reader')
        try {
          const { m } = session
          await m.openLink({
            link: `${origin(ctx)}/games/${world.ids.boxScoreGame}?tab=boxScore`
          })
          await m.assertVisible({ text: '.*Totals.*', timeout: 30000 })
          await readLbfp(ctx, session, `box-lbfp-${suffix}`, 'box', STARTER)

          // His name there opens his page on that game's division, a row a
          // game.
          await m.tapOn({ text: STARTER.name })
          await m.assertVisible({ text: '.*Filter.*', timeout: 30000 })
          await readLbfp(ctx, session, `player-games-${suffix}`, 'player', {
            name: '',
            figure: STARTER.figure
          })
          const narrowed = await session.m.evalBrowserScript({
            script: `return new URLSearchParams(location.search).get('division')`
          })
          expect(JSON.stringify(narrowed)).includes(world.ids.division)

          await openFilter(session)
          await m.tapOn({ text: 'Career' })
          await m.tapOn({ text: 'Show these' })
          await readLbfp(ctx, session, `player-career-${suffix}`, 'player')
          await openFilter(session)
          await m.tapOn({ text: 'Replay Division' })
          await m.tapOn({ text: 'Show these' })
          await readLbfp(
            ctx,
            session,
            `player-games-again-${suffix}`,
            'player',
            {
              name: '',
              figure: STARTER.figure
            }
          )

          await m.openLink({
            link: `${origin(ctx)}/teams/${world.ids.homeTeam}?tab=stats`
          })
          await m.assertVisible({ text: '.*Batting.*', timeout: 30000 })
          await readLbfp(ctx, session, `team-${suffix}`, 'group')
          await m.openLink({
            link: `${origin(ctx)}/divisions/${world.ids.division}?tab=stats`
          })
          await m.assertVisible({ text: '.*BATTING.*', timeout: 30000 })
          await readLbfp(ctx, session, `division-${suffix}`, 'group')
        } finally {
          await session.close()
        }
      }
    }
  }
})

/**
 * Opens the filter's dialog. The page was left scrolled to a key, so its
 * button is first brought clear of what floats over the page's foot.
 */
async function openFilter({ m }: WebSession): Promise<void> {
  await m.evalBrowserScript({
    script: `
      document.querySelector('[aria-label="Filter stats"]').scrollIntoView({ block: 'center', behavior: 'instant' });
      return 'PASS';
    `
  })
  await m.tapOn({ text: 'Filter stats' })
}

/**
 * Reads both sections' view (`statsViewScript`) once they settle, then brings
 * Batting's pill clear for the checkpoint and the next tap.
 */
async function readView(
  ctx: HarnessContext,
  session: WebSession,
  id: string,
  view: 'simple' | 'advanced',
  figures: ShownFigure[] = [],
  scrolls = false
): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 1500))
  const result = await session.m.evalBrowserScript({
    script: statsViewScript(view, figures, scrolls)
  })
  await ctx.checkpoint(
    id,
    {
      expect: [{ text: view === 'simple' ? 'Advanced' : 'Simple' }],
      readBack: async () => {
        expect(passed(result), `${id}: ${JSON.stringify(result)}`).equals(true)
      }
    },
    session.m
  )
}

/** Reads the page's pitching tables and key (`lbfpScript`) once they settle. */
async function readLbfp(
  ctx: HarnessContext,
  session: WebSession,
  id: string,
  page: PitchingPage,
  row?: { name: string; figure: string }
): Promise<void> {
  // What came or went has faded or eased by then.
  await new Promise(resolve => setTimeout(resolve, 1500))
  const result = await session.m.evalBrowserScript({
    script: lbfpScript(page, row)
  })
  await ctx.checkpoint(
    id,
    {
      expect: [{ text: '.*LBFP.*|.*#P.*' }],
      readBack: async () => {
        expect(passed(result), `${id}: ${JSON.stringify(result)}`).equals(true)
      }
    },
    session.m
  )
}
