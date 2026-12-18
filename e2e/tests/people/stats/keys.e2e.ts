import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  checkBoxKey,
  DESKTOP,
  origin,
  PHONE,
  signedInBrowser
} from '../../../rigs/people/statsKeys'
import { pageKeysScript, passed } from '../../../rigs/people/statsKeysLogic'

/**
 * The stats keys in a browser, as the `stats-tables` world's reader (a site
 * administrator who coaches the Valley Pines) reads them: a division's, a
 * team's and a player's batting and pitching keys at a desktop's width and
 * a phone's, and the one key at the foot of a game's box score and of the
 * coach's, each defining what its tables draw, with each pitching table's
 * #P and S totals the sum of its pitchers' rows. The replay's box score key
 * draws a 3D field beside it, so it is `people/stats/replay-key`.
 */
export default defineHarness({
  id: 'people/stats/keys',
  title:
    'The division, team, player and box score pages define every column their tables draw',
  kind: 'e2e',
  covers: [
    'src/app/screens/StatsKey.tsx',
    'src/app/screens/BoxScore.tsx',
    'src/app/screens/CoachGameScreen.tsx',
    'src/app/screens/TeamScreen.tsx',
    'src/app/screens/DivisionPresentation.tsx',
    'src/app/screens/PlayerStatsTable.tsx',
    'src/app/components/FrozenNameTable.tsx',
    'src/app/screens/statColumns.ts'
  ],
  stack: 'isolated',
  fixtures: ['stats-tables'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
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
    'division-team-player-keys': async ctx => {
      const world = await ctx.fixture('stats-tables')
      for (const [size, suffix] of [
        [DESKTOP, 'desktop'],
        [PHONE, 'phone']
      ] as const) {
        const session = await signedInBrowser(ctx, size, 'reader')
        try {
          for (const [name, route] of [
            ['division', `/divisions/${world.ids.division}?tab=stats`],
            ['team', `/teams/${world.ids.homeTeam}?tab=stats`],
            ['player', `/players/${world.ids.playerId}?tab=stats`]
          ]) {
            await session.m.openLink({ link: origin(ctx) + route })
            await session.m.assertVisible({
              text: '.*Batting.*|.*BATTING.*|.*Career.*',
              timeout: 30000
            })
            const result = await session.m.evalBrowserScript({
              script: pageKeysScript()
            })
            await ctx.checkpoint(
              `${name}-${suffix}-keys`,
              {
                expect: [{ text: '.*Batting.*|.*BATTING.*|.*Career.*' }],
                readBack: async () => {
                  expect(
                    passed(result),
                    `${name} at ${suffix}: ${JSON.stringify(result)}`
                  ).equals(true)
                }
              },
              session.m
            )
          }
        } finally {
          await session.close()
        }
      }
    },
    'game-box-key': async ctx => {
      await boxKey(ctx, 'game')
    },
    'coach-box-key': async ctx => {
      await boxKey(ctx, 'coach')
    }
  }
})

/** The finished replay game's box score, or the coach's, at a phone's width. */
async function boxKey(
  ctx: HarnessContext,
  which: 'game' | 'coach'
): Promise<void> {
  const world = await ctx.fixture('stats-tables')
  const session = await signedInBrowser(ctx, PHONE, 'reader')
  try {
    if (which === 'game')
      await checkBoxKey(
        ctx,
        session,
        'game-box',
        `/games/${world.ids.boxScoreGame}?tab=boxScore`
      )
    else
      await checkBoxKey(
        ctx,
        session,
        'coach-box',
        `/games/${world.ids.boxScoreGame}/coach/${world.ids.coachTeam}`
      )
  } finally {
    await session.close()
  }
}
