import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import {
  defineSplash,
  dismissal,
  frames,
  readReport
} from '../../../rigs/app/splash'

/** The signed-out TV's code screen. */
const CODE_SCREEN = 'Your games. On the big screen.'

/**
 * The first screen after the splash. The TV keeps its session in the
 * Keychain, which survives a reinstall, and the runner cannot clear a
 * physical TV's state, so a TV that `platform/tv-login/tv-qr` (or any spec)
 * signed in on this stack opens on the browser's greeting instead of the code
 * screen. Either one shows the splash has left.
 */
const FIRST_SCREEN =
  '^(Your games\\. On the big screen\\.|Welcome|Welcome, .+)$'

/**
 * TeamStation TV's launch splash on a physical Apple TV: the same animation as
 * the phone's, frozen at each frame time and compared with the reference page
 * at the size the splash reports, then leaving for the TV's first screen:
 * the code screen signed out, the browser's greeting signed in.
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
    'The Apple TV launch splash draws each frame as the reference does and leaves for the first screen',
  surface: 'ios-app',
  needs: ['apple-tv'],
  simulator: 'never',
  covers: [
    'mobile/apps/common/TeamStationSplash/**',
    'mobile/icons/splash/**',
    'appletv/ios/TeamStationTV/AppDelegate.swift',
    'appletv/ios/TeamStationTV/LaunchScreen.storyboard',
    'src/app/tv/TvApp.tsx',
    'src/app/tv/TvBrowser.tsx'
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
      await device.assertVisible({ text: FIRST_SCREEN, timeout: 30_000 })
      // Gone, not just hidden: no splash report is left in the tree.
      expect(
        readReport(String(await device.hierarchyRaw())),
        'the splash report after it left'
      ).equals(undefined)
      await ctx.checkpoint('splash-tv-dismissed', {
        expect: [{ text: FIRST_SCREEN }, { id: 'tsSplash', absent: true }]
      })
      writeFileSync(
        ctx.artifact('splash-tv-dismissed.png'),
        await device.screenshot()
      )
      // Signed out, the code screen has no focusable control, so a select
      // press shows only that the remote's input reaches the TV after the
      // splash: it is answered, and the code screen stays. Signed in, select
      // would open the browser's focused game, which is not the splash's, so
      // the press is left out there.
      if (String(await device.hierarchyRaw()).includes(CODE_SCREEN)) {
        await device.pressKey('select')
        await device.assertVisible({ text: CODE_SCREEN, timeout: 5_000 })
      }
    }
  }
})
