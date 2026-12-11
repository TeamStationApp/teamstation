import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { appLink, openInApp } from '../../../rigs/app/pointAtStack'
import {
  pointTvAtStack,
  shownCode,
  typedCode
} from '../../../rigs/platform/tvRequest'

const TV_LOGIN = 'Your games. On the big screen.'
const SIGNED_IN = 'Your TV is signed in'

/**
 * The TeamStation TV app, signed out, shows its QR code and its eight
 * letters; a signed-in phone takes the TV's request to its Account,
 * TeamStation TV page, and the TV signs in as the phone's person.
 *
 * The phone enters the letters the TV shows: no test can point a phone's
 * camera at the TV's QR code, so the QR's link is proved where the
 * operating system opens it (`platform/tv-login/phone-link`), and here the
 * TV is shown to draw it beside the same request's letters.
 */
export default defineHarness({
  id: 'platform/tv-login/tv-qr',
  title: 'A signed-out TV shows its QR code, and a phone signs it in',
  kind: 'e2e',
  covers: [
    'src/app/tv/TvApp.tsx',
    'src/app/tv/session.ts',
    'src/app/screens/TeamStationTvScreen.tsx',
    'src/server/auth/tvLogin.ts',
    'src/server/routes/auth.ts'
  ],
  stack: 'isolated',
  fixtures: ['team-with-roster'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [
        { role: 'phone', needs: ['ios-phone'], simulator: 'never' },
        { role: 'tv', needs: ['apple-tv'], simulator: 'never' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-tvos'],
  secrets: [],
  costUsd: 0,
  minutes: 4,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'tv-qr-to-phone': async ctx => {
      const world = await ctx.fixture('team-with-roster')
      const first = world.accounts.player.displayName.split(' ')[0]

      const tvApp = ctx.app('teamstation-tvos')
      const tv = await ctx.attach('tv', { appId: tvApp })
      await pointTvAtStack(tv, ctx.stack.origin, tvApp)
      await tv.assertVisible({ text: TV_LOGIN, timeout: 60000 })
      const code = shownCode(await tv.hierarchy())
      expect(code, 'the TV shows its eight letters').not.equals(undefined)
      await ctx.checkpoint(
        'tv-login',
        {
          expect: [
            { id: 'tv-login-panel' },
            { text: 'Scan to sign in' },
            { id: 'tv-login-code' }
          ],
          // The letters and the countdown are new on every request.
          golden: { mask: [{ id: 'tv-login-code' }, { text: 'New code in.*' }] }
        },
        tv
      )

      const appId = ctx.app('teamstation-ios')
      const phone = await ctx.attach('phone', { appId })
      await ctx.signIn('player', phone)
      // The app routes only the link it was launched with.
      await openInApp(phone, appId, appLink('account/tv'))
      await phone.assertVisible({
        text: 'Enter the eight letters shown on your TV to sign it in.',
        timeout: 30000
      })
      await phone.tapOn({ text: 'Enter TV code' })
      await phone.inputText({ text: typedCode(code ?? '') })
      await phone.assertVisible({ text: SIGNED_IN, timeout: 15000 })
      await ctx.checkpoint('phone-approved', {
        expect: [{ text: SIGNED_IN }]
      })

      await tv.assertVisible({ text: `Welcome, ${first}`, timeout: 15000 })
      await ctx.checkpoint(
        'tv-signed-in',
        { expect: [{ text: `Welcome, ${first}` }] },
        tv
      )
    }
  }
})
