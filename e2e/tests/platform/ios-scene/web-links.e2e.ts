import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  appLinkOriginOf,
  otherServerLinks,
  otherServerOf,
  REFUSED,
  refused,
  SIGN_IN,
  signInScreen
} from '../../../rigs/platform/otherServerLink'

/** The app as the runner launched it, signed out, and the web link to open. */
async function sceneLink(
  ctx: HarnessContext
): Promise<{ m: any; appId: string; link: string }> {
  const { web } = otherServerLinks(appLinkOriginOf(ctx), otherServerOf(ctx))
  const appId = ctx.app('teamstation-ios')
  const m = await ctx.attach('phone', { appId })
  return { m, appId, link: web }
}

/**
 * A web address at the app's link host reaches the iOS app through its
 * scene, whether the app is closed or running. The link names another
 * server, so the app refuses it without spending it.
 */
export default defineHarness({
  id: 'platform/ios-scene/web-links',
  title: 'The iOS app takes a universal link closed or running',
  kind: 'e2e',
  covers: [
    'ios/TeamStation/SceneDelegate.swift',
    'ios/TeamStation/AppDelegate.swift',
    'ios/TeamStation/LinkLaunchOptions.swift',
    'src/app/screens/SignInLinkScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: [],
  exclusive: false,
  surfaces: {
    // A simulator hands a universal link to the app only with simulated
    // entitlements, which the runner's build does not carry.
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
  scenarios: {
    'cold-web-link': async ctx => {
      const { m, appId, link } = await sceneLink(ctx)
      await signInScreen(m, appId)
      await m.stopApp({ appId })
      await m.openLink({ link })
      await refused(m)
      await ctx.checkpoint('cold-web-refused', {
        expect: [{ text: REFUSED }, { text: SIGN_IN, absent: true }]
      })
    },

    'running-web-link': async ctx => {
      const { m, appId, link } = await sceneLink(ctx)
      await signInScreen(m, appId)
      await m.openLink({ link })
      await refused(m)
      await ctx.checkpoint('running-web-refused', {
        expect: [{ text: REFUSED }, { text: SIGN_IN, absent: true }]
      })
    }
  }
})
