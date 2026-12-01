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

/**
 * The TeamStation app launches through its scene on iOS, and a link by the
 * build's own scheme reaches it whether the app is closed or running. Each
 * link names another server, so the app refuses it without spending it, on a
 * screen unlike the sign-in screen the scenario starts from.
 */

/** The app as the runner launched it, signed out, and the scheme link to open. */
async function sceneLink(
  ctx: HarnessContext
): Promise<{ m: any; appId: string; link: string }> {
  const { scheme } = otherServerLinks(appLinkOriginOf(ctx), otherServerOf(ctx))
  const appId = ctx.app('teamstation-ios')
  const m = await ctx.attach('phone', { appId })
  return { m, appId, link: scheme }
}

export default defineHarness({
  id: 'platform/ios-scene/links',
  title:
    'The iOS app launches through its scene, and takes a scheme link closed or running',
  kind: 'e2e',
  covers: [
    'ios/TeamStation/SceneDelegate.swift',
    'ios/TeamStation/AppDelegate.swift',
    'ios/TeamStation/LinkLaunchOptions.swift',
    'src/app/screens/SignInLinkScreen.tsx',
    'src/app/screens/LoginScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: [],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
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
    relaunch: async ctx => {
      const appId = ctx.app('teamstation-ios')
      const m = await ctx.attach('phone', { appId })
      for (let launch = 1; launch <= 3; launch++) {
        await signInScreen(m, appId)
      }
      await ctx.checkpoint('first-screen', {
        expect: [{ text: SIGN_IN }],
        golden: {}
      })
    },

    'cold-scheme-link': async ctx => {
      const { m, appId, link } = await sceneLink(ctx)
      await signInScreen(m, appId)
      await m.stopApp({ appId })
      await m.openLink({ link })
      await refused(m)
      await ctx.checkpoint('cold-scheme-refused', {
        expect: [{ text: REFUSED }, { text: SIGN_IN, absent: true }]
      })
    },

    'running-scheme-link': async ctx => {
      const { m, appId, link } = await sceneLink(ctx)
      await signInScreen(m, appId)
      await m.openLink({ link })
      await refused(m)
      await ctx.checkpoint('running-scheme-refused', {
        expect: [{ text: REFUSED }, { text: SIGN_IN, absent: true }]
      })
    }
  }
})
