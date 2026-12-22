import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  league,
  LOGO_PREVIEW,
  phoneOf,
  phoneSettings,
  pickNewest
} from './sponsorAdmin'
import { picture, pngSize } from './sponsorMedia'

/**
 * A league administrator sets up Sponsor features (#220) in the iPhone app
 * on the real API: League Settings' Sponsor features row with its Premium
 * pill, and a logo picked from the photo album, shrunk on the phone before
 * upload and checked by the server. The `sponsors` world's American League
 * gets its "Home Plate" recording first. The caller's develop app runs on
 * the leased phone, which the runner has pointed at the stack; a picture
 * picked from the album needs no camera, so a simulator will do. The web's
 * screens are `schedule/sponsors/admin`, the Android app's
 * `schedule/sponsors/android-admin`.
 */

/** E4: League Settings on the iPhone app, with the Premium pill. */
async function settingsApp(ctx: HarnessContext): Promise<void> {
  const phone = phoneOf(ctx, 'ios-app')
  const setup = await league(ctx)
  const device = await phoneSettings(ctx, phone, setup)
  await ctx.checkpoint(
    'app-settings-row',
    {
      expect: [{ text: 'Sponsor features' }, { id: 'sponsor-premium-pill' }]
    },
    device
  )
  writeFileSync(
    ctx.artifact('league-settings-ios-app.png'),
    Buffer.from(await device.screenshot())
  )
}

/** E4: a logo picked from the album on the iPhone app, previewed and added. */
async function logosApp(ctx: HarnessContext): Promise<void> {
  const phone = phoneOf(ctx, 'ios-app')
  const setup = await league(ctx)
  const device = await phoneSettings(ctx, phone, setup, [
    picture(ctx.artifact('album-logo.png'), 960, 540, 'blue')
  ])
  await device.tapOn({ id: 'sponsor-features-row' })
  await device.tapOn({ text: 'Sponsor video logos', timeout: 30_000 })
  await device.tapOn({ text: 'Choose from Photos', timeout: 30_000 })
  await pickNewest(device, phone.platform)
  await device.assertVisible({ id: LOGO_PREVIEW, timeout: 60_000 })
  await device.tapOn({ text: 'Credits for this logo' })
  // A key at a time: typed whole, "50" arrived as "5" and the balance read
  // 295 of 300 (run g4s3-20261223-201640).
  for (const key of '50') await device.inputText({ text: key })
  await device.hideKeyboard().catch(() => undefined)
  await device.tapOn({ text: 'Accept' })
  // The balance is under the table, below the fold on a phone.
  await device.scrollUntilVisible({
    element: { text: 'Remaining game logo credits: 250 of 300' },
    timeout: 120_000
  })
  await ctx.checkpoint(
    'app-logo-added',
    {
      expect: [
        { text: 'Remaining game logo credits: 250 of 300', timeout: 60_000 }
      ],
      readBack: async () => {
        const state = await setup.api.sponsorState(setup.league)
        expect(state.logos).has.length(1)
        const stored = Buffer.from(
          await (await fetch(state.logos[0].imageUrl)).arrayBuffer()
        )
        const size = pngSize(stored)
        expect(size.width).at.most(480)
        expect(size.height).at.most(270)
      }
    },
    device
  )
  writeFileSync(
    ctx.artifact('sponsor-logos-ios.png'),
    Buffer.from(await device.screenshot())
  )
}

export default defineHarness({
  id: 'schedule/sponsors/ios-admin',
  title:
    'A league administrator opens Sponsor features and adds a sponsor logo from the photo album in the iPhone app, shrunk on the phone',
  kind: 'e2e',
  covers: [
    'src/app/sponsors/**',
    'src/app/screens/GroupSettingsScreen.tsx',
    'src/app/navigation/routes.ts',
    'src/common/sponsors/**',
    'src/server/routes/sponsors.ts',
    'src/server/sponsors/**',
    'ios/TeamStation/SponsorMedia/**'
  ],
  stack: 'isolated',
  fixtures: ['packed-league', 'sponsors'],
  exclusive: false,
  surfaces: {
    // A picture picked from the album: no camera, so a simulator will do.
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
    }
  },
  services: [],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0,
  sendsNoMail: true,
  minutes: 4,
  guards: [],
  faults: ['blank-screen', 'hidden-element'],
  manual: false,
  scenarios: {
    'logos-ios-app': logosApp,
    'settings-ios-app': settingsApp
  }
})
