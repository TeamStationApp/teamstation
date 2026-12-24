import { defineHarness } from '../../../core/spec'
import {
  act,
  ACTION_COVERS,
  CONTROLS_SHOWN,
  controlsOn,
  eachView,
  FIXTURE_APPS,
  SCORING_SHOWN
} from './controlsFixture'

/**
 * The button-icon controls on the principal fixture app
 * (`src/test/buttonIcons.native.tsx`): each control acts, and the scoring
 * controls draw and act. The app is its own build, so its kinds are the
 * fixture's, not the TeamStation app's. The game plan's drawn pills and the
 * screen gallery are the web page's (`platform/button-icons/actions`).
 */
export default defineHarness({
  id: 'platform/button-icons/actions-app',
  title: 'Button-icon controls act on the principal fixture app',
  kind: 'e2e',
  covers: [...ACTION_COVERS, 'src/test/buttonIcons.native.tsx'],
  stack: 'none',
  fixtures: [],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
    },
    'android-app': {
      devices: [
        { role: 'phone', needs: ['android-phone'], simulator: 'allowed' }
      ]
    }
  },
  services: [],
  apps: [FIXTURE_APPS['ios-app'], FIXTURE_APPS['android-app']],
  secrets: [],
  costUsd: 0,
  minutes: 3,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'control-actions': async ctx => {
      await eachView(ctx, async view => {
        await ctx.checkpoint('controls', {
          expect: CONTROLS_SHOWN,
          golden: { excludeIosStatusBar: true }
        })
        for (const [text, result] of controlsOn(view))
          await act(view, text, result)
        await ctx.checkpoint('controls-acted', {
          expect: [{ text: 'Action: videos' }]
        })
      })
    },
    'scoring-controls': async ctx => {
      await eachView(ctx, async view => {
        await view.m.tapOn({ text: 'Show scoring', timeout: 10000 })
        await ctx.checkpoint('scoring', { expect: SCORING_SHOWN, golden: {} })
        await act(view, 'Open scoring menu', 'menu')
        await act(view, 'Mute game sounds', 'sound')
        await ctx.checkpoint('scoring-acted', {
          expect: [{ text: 'Action: sound' }]
        })
      })
    }
  }
})
