import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import {
  defineSplash,
  dismissal,
  frames,
  readReport
} from '../../../rigs/app/splash'

/** The signed-out TV's code screen, which the splash leaves for. */
const CODE_SCREEN = 'Your games. On the big screen.'

/**
 * TeamStation TV's launch splash on a physical Apple TV: the same animation as
 * the phone's, frozen at each frame time and compared with the reference page
 * at the size the splash reports, then leaving for the code screen.
 *
 * There is no tvOS surface: the TV is a device role (`apple-tv`) on `ios-app`,
 * the platform Mason attaches a TV with, as `platform/tv-login/tv-qr` runs.
 * There is no Apple TV simulator class, so the role is `simulator: 'never'`.
 * The runner installs the branch's tvOS build, whose develop origin lets the
 * splash honour its freeze launch argument on a device build.
 */
export default defineSplash({
  behaviour: 'tv-launch',
  title:
    'The Apple TV launch splash draws each frame as the reference does and leaves for the code screen',
  surface: 'ios-app',
  needs: ['apple-tv'],
  simulator: 'never',
  covers: [
    'mobile/apps/common/TeamStationSplash/**',
    'mobile/icons/splash/**',
    'appletv/ios/TeamStationTV/AppDelegate.swift',
    'appletv/ios/TeamStationTV/LaunchScreen.storyboard'
  ],
  target: {
    platform: 'ios',
    app: 'teamstation-tvos',
    // A TV has no status bar.
    statusBar: 0,
    name: 'tv',
    // A TV starts React Native more slowly than a phone.
    timing: { ready: 60_000, shown: 10_000, gone: 8_000 }
  },
  scenarios: {
    frames,
    dismiss: async (ctx, device, target) => {
      await dismissal(device, target)
      await device.assertVisible({ text: CODE_SCREEN, timeout: 30_000 })
      // Gone, not just hidden: no splash report is left in the tree.
      expect(
        readReport(String(await device.hierarchyRaw())),
        'the splash report after it left'
      ).equals(undefined)
      await ctx.checkpoint('splash-tv-dismissed', {
        expect: [
          { text: '^Your games\\. On the big screen\\.$' },
          { id: 'tsSplash', absent: true }
        ]
      })
      writeFileSync(
        ctx.artifact('splash-tv-dismissed.png'),
        await device.screenshot()
      )
      // The code screen has no focusable control, so the select press shows
      // only that the remote's input reaches the TV after the splash: it is
      // answered, and the code screen stays.
      await device.pressKey('select')
      await device.assertVisible({ text: CODE_SCREEN, timeout: 5_000 })
    }
  }
})
