import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { appLinkOriginOf } from '../../../rigs/platform/otherServerLink'
import { expectClaimed, startTv } from '../../../rigs/platform/tvRequest'

const CONFIRM = 'Sign this TV in to your TeamStation account?'
const SIGNED_IN = 'Your TV is signed in'

/**
 * A TV's link, opened on a signed-in phone, asks the phone's person to
 * confirm, and signs the TV in once they do.
 *
 * This is the operating system's link-open event, not the camera's QR
 * recognition: `platform/tv-login/tv-qr` holds the TV's side.
 */
export default defineHarness({
  id: 'platform/tv-login/phone-link',
  title: 'A signed-in phone opens a TV link and approves the TV',
  kind: 'e2e',
  covers: [
    'src/app/screens/TeamStationTvScreen.tsx',
    'src/app/navigation/routes.ts',
    'src/common/tvLogin.ts',
    'src/server/auth/tvLogin.ts',
    'src/server/routes/auth.ts'
  ],
  stack: 'isolated',
  fixtures: ['team-with-roster'],
  exclusive: false,
  surfaces: {
    // Only a real phone checks the app link host's association.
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
    'phone-approves-tv-link': async ctx => {
      const appOrigin = appLinkOriginOf(ctx)
      await ctx.fixture('team-with-roster')
      const appId = ctx.app('teamstation-ios')
      const m = await ctx.attach('phone', { appId })
      await ctx.signIn('player', m)

      const { tv, request } = await startTv(ctx, 'Apple TV', appOrigin)
      const qr = new URL(request.qrUrl)
      expect(qr.origin, 'the QR link is at the app link host').equals(
        new URL(appOrigin).origin
      )
      expect(qr.pathname).equals('/tv-login')
      expect(
        qr.searchParams.get('server') ?? '',
        'the QR names its server'
      ).not.equals('')

      await m.launchApp({ appId, stopApp: true })
      await m.openLink({ link: request.qrUrl })
      await m.extendedWaitUntil({ visible: { text: CONFIRM }, timeout: 30000 })
      await ctx.checkpoint('tv-app-confirmation', {
        expect: [{ text: CONFIRM }],
        golden: {
          mask: [{ text: '(Approximate location: .*|Location unavailable)' }]
        }
      })
      await m.tapOn({ text: 'Login', exact: true })
      await m.extendedWaitUntil({
        visible: { text: SIGNED_IN },
        timeout: 30000
      })
      await ctx.checkpoint('tv-app-approved', {
        expect: [{ text: SIGNED_IN }],
        readBack: async () => {
          await expectClaimed(tv, request)
        },
        golden: {}
      })
    }
  }
})
