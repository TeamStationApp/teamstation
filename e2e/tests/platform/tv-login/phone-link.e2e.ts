import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import type { GoldenOptions } from '../../../core/visual'
import { appLinkOriginOf } from '../../../rigs/platform/otherServerLink'
import { seedGolden } from '../../../rigs/platform/seedMasks'
import { expectClaimed, startTv } from '../../../rigs/platform/tvRequest'

const CONFIRM = 'Sign this TV in to your TeamStation account?'
const SIGNED_IN = 'Your TV is signed in'

/** A person's tile letters as the app draws them: their two words' initials. */
function initialsOf(displayName: string): string {
  return displayName
    .split(/\s+/)
    .slice(0, 2)
    .map(word => word.slice(0, 1).toUpperCase())
    .join('')
}

/**
 * The phone's golden as its screen is now, with what differs from seed to
 * seed masked: names carrying the world's nonce, the team `Sox <nonce>`'s
 * tile (S and the nonce's first character, tinted from the team's id), the
 * signed-in person's (`person`'s) avatar tiles and emblems, tinted from
 * their id, and `extra`.
 */
async function seeded(
  m: any,
  { nonce, person }: { nonce: string; person: string },
  extra: Array<Record<string, unknown>> = []
): Promise<GoldenOptions> {
  const golden = await seedGolden(m, {
    nonce,
    texts: [`S${nonce.slice(0, 1).toUpperCase()}`, initialsOf(person)],
    ids: ['emblem']
  })
  return { ...golden, mask: [...(golden.mask ?? []), ...extra] }
}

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
      const world = await ctx.fixture('team-with-roster')
      const seed = {
        nonce: world.nonce,
        person: world.accounts.player.displayName
      }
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
        golden: await seeded(m, seed, [
          { text: '(Approximate location: .*|Location unavailable)' }
        ])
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
        golden: await seeded(m, seed)
      })
    }
  }
})
