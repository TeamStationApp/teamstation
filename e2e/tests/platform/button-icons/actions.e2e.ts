import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  act,
  ACTION_COVERS,
  CONTROLS_SHOWN,
  controlsOn,
  eachView,
  overflowProblem,
  planIconProblems,
  SCORING_SHOWN,
  SCREENS
} from './controlsFixture'

/** The stream screen's knob, which pulses between two reds, is masked. */
const PULSING = { mask: [{ css: '[data-testid="slide-to-stop-knob"]' }] }

/**
 * The button-icon controls on the web: each control acts, the game plan's
 * drawn icons sit centred in their pills, the scoring controls act, and every
 * screen region of the gallery draws, at a phone's and a desktop's size. The
 * fixture page is served from the stack's pages stand-in.
 */

export default defineHarness({
  id: 'platform/button-icons/actions',
  title:
    'Button-icon controls act, and their artwork sits centred, on the web at phone and desktop sizes',
  kind: 'e2e',
  covers: ACTION_COVERS,
  stack: 'isolated',
  fixtures: [],
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 4,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'control-actions': async ctx => {
      await eachView(ctx, async view => {
        await ctx.checkpoint(
          `controls-${view.label}`,
          {
            expect: CONTROLS_SHOWN,
            readBack: async () => {
              expect(await overflowProblem(view)).equals(undefined)
            },
            golden: {}
          },
          view.m
        )
        for (const [text, result] of controlsOn(view))
          await act(view, text, result)
        await ctx.checkpoint(
          `controls-acted-${view.label}`,
          { expect: [{ text: 'Action: videos' }] },
          view.m
        )
      })
    },
    'plan-icons-centred': async ctx => {
      await eachView(ctx, async view => {
        await ctx.checkpoint(
          `plan-icons-${view.label}`,
          {
            expect: [{ text: 'Share plan' }, { text: 'Print plan' }],
            readBack: async () => {
              expect(await planIconProblems(view)).deep.equals([])
            }
          },
          view.m
        )
      })
    },
    'scoring-controls': async ctx => {
      await eachView(ctx, async view => {
        await view.m.tapOn({ text: 'Show scoring', timeout: 10000 })
        await ctx.checkpoint(
          `scoring-${view.label}`,
          {
            expect: SCORING_SHOWN,
            readBack: async () => {
              expect(await overflowProblem(view)).equals(undefined)
            },
            golden: {}
          },
          view.m
        )
        await act(view, 'Open scoring menu', 'menu')
        await act(view, 'Mute game sounds', 'sound')
        await ctx.checkpoint(
          `scoring-acted-${view.label}`,
          { expect: [{ text: 'Action: sound' }] },
          view.m
        )
      })
    },
    'screen-gallery': async ctx => {
      await eachView(ctx, async view => {
        const screen = view.screen
        if (screen == null) throw new Error('the screen gallery is a web page')
        for (const name of SCREENS) {
          await screen(name)
          await ctx.checkpoint(
            `screen-${name}-${view.label}`,
            {
              expect: [{ text: 'Action: ready' }],
              readBack: async () => {
                expect(await overflowProblem(view)).equals(undefined)
              },
              golden: name === 'stream' ? PULSING : {}
            },
            view.m
          )
        }
      })
    }
  }
})
