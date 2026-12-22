import {
  defineSplash,
  dismissal,
  frames,
  resume
} from '../../../rigs/app/splash'

/**
 * The launch splash on an iPhone: frozen frames match the reference page at
 * the phone's own size and scale, the splash leaves for React Native's first
 * screen within 4 s, and coming back from the background shows no splash.
 * Runs on the caller's app, a physical phone first, a simulator where none is free.
 */
export default defineSplash({
  behaviour: 'phone-launch',
  title:
    'The iPhone launch splash plays the design, dismisses to the app and skips a resume',
  surface: 'ios-app',
  needs: ['ios-phone'],
  covers: [
    'mobile/apps/common/TeamStationSplash/**',
    'mobile/icons/splash/**',
    'ios/TeamStation/AppDelegate.swift',
    'ios/TeamStation/LaunchScreen.storyboard'
  ],
  target: {
    platform: 'ios',
    app: 'teamstation-ios',
    statusBar: 64,
    name: 'phone'
  },
  scenarios: {
    frames,
    dismiss: async (ctx, device, target) => {
      await dismissal(device, target)
      // The app shell in front: the header's mark, which is the About
      // TeamStation button signed out and the TeamStation menu signed in
      // (on iOS the button's label stands in for the mark's own, so no node
      // reads just "TeamStation"), over the floating tab bar's Home tab.
      // The booting mark can hold the screen while the app asks the stack
      // about its session, so the mark gets a longer look.
      await ctx.checkpoint('splash-phone-dismissed', {
        expect: [
          { text: '^(About TeamStation|TeamStation menu)$', timeout: 15000 },
          { text: '^Home$' },
          { id: 'tsSplash', absent: true }
        ]
      })
    },
    'warm-resume': async (ctx, device, target) => {
      await resume(ctx, device, target)
      await device.assertNotVisible({ id: 'tsSplash', timeout: 500 })
      await ctx.checkpoint('splash-phone-resumed', {
        expect: [{ id: 'tsSplash', absent: true }]
      })
    }
  }
})
