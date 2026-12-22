/* eslint-disable @typescript-eslint/prefer-optional-chain -- Page functions are serialized without compiler helpers. */
import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { waitForCss } from '../../../core/webReads'
import { falling, of, rising } from '../../../rigs/app-shell/stackMotionLogic'
import {
  gateNow,
  measure,
  navigationWindow,
  originOf,
  settle,
  tapCss,
  tapText
} from '../../../rigs/app-shell/stackWeb'

/**
 * The scoring cover rises over the game and falls away again, measured
 * frame by frame in a phone-sized window (402 by 874) signed in as
 * the `stack-transitions` world's reader, Demo Hawks' scorekeeper. Score
 * (the hero's action for him) and Full game scoring raise it from the
 * bottom edge; held half way, it covers the tab bar, and the game's header
 * stands over the game beneath and under the cover; the scoring menu's
 * Exit Current Game lowers it. Its own file because the scorer draws the
 * field in 3D, which needs a browser with a GPU. Starts no game: exiting
 * before the first pitch saves nothing.
 */

const LOG = 'web-stack-samples.log'
const SCENES = '[data-scene]'

export default defineHarness({
  id: 'app-shell/navigation/scoring-cover',
  title:
    'The scoring cover rises from the bottom over the tab bar and the game, and falls away on Exit',
  kind: 'e2e',
  covers: [
    'src/app/navigation/StackNavigator.tsx',
    'src/app/navigation/stackScene.ts',
    'src/app/scoring/ScoringScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['stack-transitions'],
  exclusive: false,
  surfaces: {
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 4,
  guards: [],
  faults: [
    'api-500',
    'api-hang',
    'wrong-data',
    'hidden-element',
    'blank-screen'
  ],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'scoring-cover': async ctx => {
      const world = await ctx.fixture('stack-transitions')
      const { ids } = world
      const session = await navigationWindow(ctx, ids.readerRole, {
        touch: false
      })
      try {
        await session.m.openLink({ link: `${originOf(ctx)}/games/${ids.game}` })
        await settle(session, ids.visitorsName)
        await gateNow(session)
        // Score is the game hero's action for an assigned scorekeeper.
        await tapText(session, 'Score')
        await settle(session, 'Full game scoring')
        const cover = await measure(
          ctx,
          session,
          'W4 cover up',
          SCENES,
          async () => {
            await tapText(session, 'Full game scoring')
          },
          {
            log: LOG,
            // While held: the navbar is under the cover, and the header is
            // over the game and under the cover.
            check: async held => {
              await session.m.takeScreenshot({
                path: ctx.artifact('web-cover-after.png')
              })
              return await held.web.evaluate(() => {
                const inside = (x: number, y: number): boolean => {
                  const hit = document.elementFromPoint(x, y)
                  const rising = document.querySelector(
                    '[data-scene-role="incoming"]'
                  )
                  return hit !== null && rising !== null && rising.contains(hit)
                }
                const nav = document.querySelector(
                  '[role="tablist"]:not([aria-label])'
                )
                const box = nav === null ? null : nav.getBoundingClientRect()
                const chrome = document.querySelector('[data-chrome]')
                const beneath = document.querySelector(
                  '[data-scene-role="outgoing"]'
                )
                const z = (node: Element | null): number =>
                  node === null ? NaN : Number(getComputedStyle(node).zIndex)
                return `navbar under cover=${box === null ? 'missing' : inside(box.x + box.width / 2, box.y + box.height / 2)} header over the game=${chrome !== null && z(chrome) > z(beneath)} under the cover=${chrome !== null && z(chrome) < z(document.querySelector('[data-scene-role="incoming"]'))}`
              })
            }
          }
        )
        await waitForCss(session, '[aria-label="Open scoring menu"]', {
          timeout: 15000
        })
        const rise = of(cover, 'incoming').map(s => s.y)
        expect(rise.length > 2 && falling(rise), 'W4 cover rises').equals(true)
        expect(rise[0], `W4 cover starts at ${rise[0]}`).greaterThan(700)
        await ctx.checkpoint('cover-up', {
          expect: [{ text: 'Open scoring menu' }]
        })
        await tapCss(session, '[aria-label="Open scoring menu"]')
        const down = await measure(
          ctx,
          session,
          'W4 cover down',
          SCENES,
          async () => {
            await tapText(session, 'Exit Current Game')
          },
          { log: LOG }
        )
        const fall = of(down, 'outgoing').map(s => s.y)
        expect(fall.length > 2 && rising(fall), 'W4 cover falls').equals(true)
        await settle(session, ids.visitorsName)
        await ctx.checkpoint('cover-down', {
          expect: [{ text: 'Open scoring menu', absent: true }]
        })
      } finally {
        await session.close()
      }
    }
  }
})
