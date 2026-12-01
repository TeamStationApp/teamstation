import { defineHarness } from '../../../core/spec'
import {
  SIGN_IN,
  TYPED,
  typeOnSignInScreen
} from '../../../rigs/platform/otherServerLink'

/**
 * What a person typed on the sign-in screen, with the keyboard up, is still
 * there after a trip to the Home screen and back: the scene keeps its state
 * through the background.
 *
 * The app comes back by an ordinary launch that does not stop it. The first
 * version of this check also asked the launch to reset the app's access
 * grants, which only a simulator honours; on a real phone the plain launch
 * is the same step, and the role keeps to real phones.
 */
export default defineHarness({
  id: 'platform/ios-scene/background-typing',
  title: 'Typing on the iOS sign-in screen survives a trip to the background',
  kind: 'e2e',
  covers: [
    'ios/TeamStation/SceneDelegate.swift',
    'ios/TeamStation/AppDelegate.swift',
    'src/app/screens/LoginScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: [],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'never' }]
    }
  },
  services: [],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0,
  minutes: 3,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'background-keeps-typing': async ctx => {
      const appId = ctx.app('teamstation-ios')
      const m = await ctx.attach('phone', { appId })
      await typeOnSignInScreen(m, appId)
      await m.pressKey({ key: 'Home' })
      await m.launchApp({ appId, stopApp: false })
      await m.assertVisible({ text: TYPED })
      await ctx.checkpoint('typing-kept', {
        expect: [{ text: SIGN_IN }, { text: TYPED }]
      })
    }
  }
})
