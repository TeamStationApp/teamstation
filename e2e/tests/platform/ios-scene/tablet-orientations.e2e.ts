import { defineHarness } from '../../../core/spec'
import { SIGN_IN, signInScreen } from '../../../rigs/platform/otherServerLink'

/** The iOS app's sign-in screen on an iPad, each way up. */
export default defineHarness({
  id: 'platform/ios-scene/tablet-orientations',
  title: 'The iPad sign-in screen holds in landscape and portrait',
  kind: 'e2e',
  covers: [
    'ios/TeamStation/SceneDelegate.swift',
    'src/app/screens/LoginScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: [],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'tablet', needs: ['ipad'], simulator: 'allowed' }]
    }
  },
  services: [],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0,
  minutes: 2,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'tablet-orientations': async ctx => {
      const appId = ctx.app('teamstation-ios')
      const m = await ctx.attach('tablet', { appId })
      await signInScreen(m, appId)
      try {
        await m.setOrientation({ orientation: 'LANDSCAPE_LEFT' })
        await m.assertVisible({ text: SIGN_IN })
        await ctx.checkpoint('ipad-landscape', {
          expect: [{ text: SIGN_IN }],
          golden: {}
        })
        await m.setOrientation({ orientation: 'PORTRAIT' })
        await m.assertVisible({ text: SIGN_IN })
        await ctx.checkpoint('ipad-portrait', {
          expect: [{ text: SIGN_IN }],
          golden: {}
        })
      } finally {
        // The next lease finds the iPad the usual way up.
        await m.setOrientation({ orientation: 'PORTRAIT' })
      }
    }
  }
})
