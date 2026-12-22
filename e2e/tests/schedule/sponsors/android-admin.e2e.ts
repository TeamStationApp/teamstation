import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect } from 'chai'

import { keyboardShowing } from '../../../core/keyboard'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  league,
  phoneOf,
  phoneSettings,
  pickNewest,
  REEL_PREVIEW
} from './sponsorAdmin'
import { clip, probe } from './sponsorMedia'

/**
 * A league administrator adds a sponsor reel (#220) in the Android app on
 * the real API: a 1080p clip picked from the photo album, shrunk on the
 * phone before upload and checked by the server. The `sponsors` world's
 * American League gets its "Home Plate" recording first. The caller's
 * develop app runs on the leased phone, which the runner has pointed at
 * the stack. The web's screens are `schedule/sponsors/admin`, the iPhone
 * app's `schedule/sponsors/ios-admin`.
 */

/**
 * E4: a 1080p clip picked on the Android app, shrunk and added. The video
 * layer's encoder makes 30 frames a second, where the legacy clip had 60.
 */
async function reelsApp(ctx: HarnessContext): Promise<void> {
  const phone = phoneOf(ctx, 'android-app')
  const setup = await league(ctx)
  const device = await phoneSettings(ctx, phone, setup, [
    clip(ctx.artifact('album-reel.mp4'), 12, 1920, 1080, ctx.runDir)
  ])
  await device.tapOn({ id: 'sponsor-features-row' })
  await device.tapOn({ text: 'Sponsor video reels', timeout: 30_000 })
  await device.tapOn({ text: 'Choose from Photos', timeout: 30_000 })
  await pickNewest(device, phone.platform)
  await device.assertVisible({ id: REEL_PREVIEW, timeout: 180_000 })
  await device.tapOn({ text: 'Broadcasts for this reel' })
  // A key at a time, as on the iPhone (ios-admin), where a whole string lost
  // keys.
  for (const key of '100') await device.inputText({ text: key })
  // Android's hideKeyboard is a Back press: with no keyboard up it leaves the
  // reels screen (run g4s3-20261224-064649 ended on the Schedule tab).
  if ((await keyboardShowing(device)) !== false)
    await device.hideKeyboard().catch(() => undefined)
  await device.tapOn({ text: 'Accept' })
  // The balance is under the table, below the fold on a phone.
  await device.scrollUntilVisible({
    element: { text: 'Remaining reel broadcast credits: 900 of 1,000' },
    timeout: 120_000
  })
  await ctx.checkpoint(
    'app-reel-added',
    {
      expect: [
        {
          text: 'Remaining reel broadcast credits: 900 of 1,000',
          timeout: 60_000
        }
      ],
      readBack: async () => {
        const state = await setup.api.sponsorState(setup.league)
        expect(state.reels).has.length(1)
        const stored = join(ctx.runDir, 'stored-app-reel.mp4')
        writeFileSync(
          stored,
          Buffer.from(
            await (await fetch(state.reels[0].videoUrl)).arrayBuffer()
          )
        )
        const probed = probe(stored)
        expect(probed.width).at.most(640)
        expect(probed.height).at.most(360)
        expect(probed.fps).at.most(30.01)
      }
    },
    device
  )
  writeFileSync(
    ctx.artifact('sponsor-reels-android.png'),
    Buffer.from(await device.screenshot())
  )
}

export default defineHarness({
  id: 'schedule/sponsors/android-admin',
  title:
    'A league administrator adds a sponsor reel from the photo album in the Android app, shrunk on the phone',
  kind: 'e2e',
  covers: [
    'src/app/sponsors/**',
    'src/app/screens/GroupSettingsScreen.tsx',
    'src/app/navigation/routes.ts',
    'src/common/sponsors/**',
    'src/server/routes/sponsors.ts',
    'src/server/sponsors/**',
    'android/app/src/main/java/app/teamstation/app/sponsormedia/**'
  ],
  stack: 'isolated',
  fixtures: ['packed-league', 'sponsors'],
  exclusive: false,
  surfaces: {
    // A clip picked from the album: no camera, so an emulator will do.
    'android-app': {
      devices: [
        { role: 'phone', needs: ['android-phone'], simulator: 'allowed' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-android'],
  secrets: [],
  costUsd: 0,
  sendsNoMail: true,
  minutes: 4,
  guards: [],
  faults: ['blank-screen', 'hidden-element'],
  manual: false,
  scenarios: {
    'reels-android-app': reelsApp
  }
})
