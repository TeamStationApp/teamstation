import { defineHarness } from '../../../core/spec'
import { recorded } from '../../../rigs/app-shell/stackRecording'

/**
 * iOS's interactive pop in the iPhone app, signed in as the
 * `stack-transitions` world's reader, recorded as
 * `stack-transitions-phone` records (`ios-swipe-cancel.mp4` in the run
 * directory, its frames showing a move, not a cut): a drag from the left
 * edge let go short of half way springs back, and the history is
 * untouched. Android's cancel is `stack-transitions-phone-android`.
 * Changes nothing.
 */
export default defineHarness({
  id: 'app-shell/navigation/stack-transitions-phone-ios',
  title:
    'On an iPhone, a drag back let go short of half way springs back and leaves the history as it was',
  kind: 'e2e',
  covers: [
    'src/app/navigation/StackNavigator.tsx',
    'src/app/navigation/stackScene.ts',
    'src/app/navigation/predictiveBack.ts',
    'src/app/navigation/predictiveBack.native.ts',
    'src/app/navigation/history.ts',
    'src/app/navigation/useAddressBar.native.ts',
    'src/app/components/TabPages.tsx'
  ],
  stack: 'isolated',
  fixtures: ['stack-transitions'],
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
  minutes: 2,
  guards: [],
  faults: ['api-500', 'api-hang', 'wrong-data', 'blank-screen', 'app-crash'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'swipe-cancel': async ctx => {
      await recorded(ctx, 'swipe-cancel', async phone => {
        await phone.openPlayer()
        await phone.m.swipe({
          start: '1%, 50%',
          end: '30%, 50%',
          duration: 1500
        })
        // Short of half way and let go: it springs back, and the history
        // is untouched.
        await phone.visible('Player sections')
        await ctx.checkpoint('springs-back', {
          expect: [{ text: 'Player sections' }]
        })
        await phone.tap('Back')
        await phone.visible('Team sections')
        await phone.pastHome()
      })
    }
  }
})
