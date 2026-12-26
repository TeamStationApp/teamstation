import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { SAVED_PLAY } from '../../../rigs/scoring/gameWrites'
import {
  type ScoringWeb,
  withScoring
} from '../../../rigs/scoring/port/offline'

/**
 * Scoring goes on with no connection: across leaving the scoring screen and
 * coming back, and across a swap of home and away, which resets the plays.
 * Nothing reaches the server while it is unreachable; once it answers again
 * the swap, then every pitch after it, are saved.
 */

const balls = (n: number): string => `[aria-label*=" ${n} balls "]`
const SWAPPED = '[aria-label^="Hawks 0 · Owls 0"]'

/** A stored value that must be this one. */
const is =
  (value: unknown) =>
  (after: unknown): void => {
    expect(after).equals(value)
  }

/**
 * Back to the Score screen, and Full game scoring again once the scoring
 * screen and its field have gone. `offlineSaid`: the Score screen shows the
 * offline banner (the scorer, as on the phone, draws none of the shell's
 * chrome).
 */
async function backAndReturn(
  ctx: HarnessContext,
  s: ScoringWeb,
  step: string,
  offlineSaid = false
): Promise<void> {
  await s.back()
  await s.shown('[aria-label="Full game scoring"]')
  if (offlineSaid)
    await ctx.checkpoint(`${step}-offline-banner`, {
      expect: [{ text: '^Full game scoring$' }],
      readBack: async () => {
        await s.shown('[data-testid="offlineBanner"]')
      }
    })
  await s.gone('[aria-label^="Baseball field"]')
  await s.tap('Full game scoring')
  await s.at(s.path('/score'))
  await s.shown('canvas, [aria-label="Retry loading scoring"]', 20000)
}

export default defineHarness({
  id: 'scoring/offline/scored-across-leaving-and-swap',
  title:
    'Scoring offline survives leaving, coming back and a swap, and every pitch is saved once online',
  kind: 'e2e',
  covers: ['src/app/scoring/**', 'src/app/field/**'],
  stack: 'isolated',
  fixtures: ['scoring-field'],
  // It holds the stack's API (api-hang), which every scenario on the stack sees.
  exclusive: true,
  surfaces: {
    // The field draws in 3D: a GPU, so the Mac's Chrome.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 5,
  guards: [],
  // The unreachable server is set by the scenario itself.
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'every-pitch-reaches-server': async ctx => {
      const setup = {
        path: (game: string) => `/games/${game}`,
        watchWrites: 'bodies' as const
      }
      await withScoring(ctx, setup, async s => {
        await s.startScoring()
        await s.shown('canvas')
        await s.tap('Ball')
        await ctx.checkpoint('first-ball-saved', {
          readBack: async () => {
            await eventually(async () => {
              expect((await s.serverCount())?.balls).equals(1)
            }, 15000)
          }
        })

        // The connection goes: nothing reaches the server from here.
        await s.hang(true)
        await s.tap('Ball')
        await s.shown(balls(2), 20000)
        await backAndReturn(ctx, s, 'leave', true)
        // Scoring opens on the pitches the tab's own copy holds.
        await s.shown(balls(2), 20000)
        await s.shot('offline-return')
        await ctx.checkpoint('opened-offline', {
          expect: [{ text: '^Retry loading scoring$', absent: true }],
          readBack: async () => {
            expect(await s.has(balls(2)), 'the two balls the tab holds').equals(
              true
            )
          }
        })
        await s.tap('Ball')
        await s.shown(balls(3), 20000)

        // Home and away swapped, still offline: the plays are reset, and
        // the scorer goes on on the swapped sides.
        await s.tap('Open scoring menu')
        await s.tap('Swap Home and Away')
        await s.tap('Reset and Swap')
        await s.shown(SWAPPED, 20000)
        await s.tap('Ball')
        await s.shown(balls(1), 20000)
        await backAndReturn(ctx, s, 'swapped')
        await s.shown(SWAPPED, 20000)
        await s.shown(balls(1), 20000)
        await s.tap('Ball')
        await s.shown(balls(2), 20000)
        await ctx.checkpoint('nothing-sent-offline', {
          readBack: async () => {
            expect(
              await s.serverSwapped(),
              'nothing sent while offline'
            ).equals(false)
          }
        })

        // The connection comes back: the swap, then the pitches after it.
        await s.hang(false)
        await ctx.checkpoint('swap-and-pitches-saved', {
          readBack: async () => {
            await eventually(
              async () => {
                expect(await s.serverSwapped(), 'the swap saved').equals(true)
                expect((await s.serverCount())?.balls).equals(2)
              },
              60000,
              500
            )
            expect(await s.has(balls(2))).equals(true)
            const { game } = s.scorer
            const swap = `/api/v1${s.path('/swap-sides')}`
            const { awayTeam, homeTeam } = s.world.ids
            /** What the swap itself moved: who is home, who is away. */
            const swapped = {
              'events.halves': (after: unknown) => {
                expect(after).deep.equals([homeTeam, awayTeam])
              },
              'lineups.away.teamId': is(homeTeam),
              'lineups.away.teamName': is('Hawks'),
              'lineups.home.teamId': is(awayTeam),
              'lineups.home.teamName': is('Owls'),
              'game.awayTeamId': is(homeTeam),
              'game.awayTeamName': is('Hawks'),
              'game.homeTeamId': is(awayTeam),
              'game.homeTeamName': is('Owls'),
              // One swap: a save made before it is told so.
              'events.generation': is(1),
              'lineups.generation': is(1),
              'game.generation': is(1)
            }
            const sent = (await s.page.evaluate(
              'window.__requestWatch.sent.length'
            )) as number
            const writes = await game.settle({
              // Every request but the one swap is a save.
              writes: [
                game.saves(sent - 1),
                { method: 'POST', path: swap, count: 1 }
              ],
              changes: {
                ...SAVED_PLAY,
                ...swapped,
                'events.currentPlay': after => {
                  expect(after.about.atBatIndex).equals(0)
                  expect(after.count).include({ balls: 2, strikes: 0, outs: 0 })
                }
              }
            })
            // A write whose request was cut goes out again, until the server
            // answers it: how often depends on how long it was held. Each
            // time it is the same write, byte for byte, so with those left
            // out the presses remain, the two pitches after the swap as one.
            const once = writes.filter(
              ({ path, body }, i) =>
                path !== writes[i - 1]?.path || body !== writes[i - 1]?.body
            )
            expect(
              once.map(({ path, body }) =>
                path === swap
                  ? 'swap'
                  : JSON.parse(body!).currentPlay.count.balls
              )
            ).deep.equals([1, 2, 3, 'swap', 2])
          }
        })
      })
    }
  }
})
