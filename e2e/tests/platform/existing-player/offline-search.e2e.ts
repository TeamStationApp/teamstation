import { BlockedError } from '../../../core/result'
import { defineHarness } from '../../../core/spec'
import {
  openFalconsSettings,
  signedInPhone,
  tap
} from '../../../rigs/platform/existingPlayerNative'

/**
 * Team settings' Add Player with the server not answering: the list says
 * why it is empty. The API is held (`api-hang`) once the Falcons' team
 * settings are open, as the legacy run stopped the API there, and cleared
 * whatever happens.
 */
export default defineHarness({
  id: 'platform/existing-player/offline-search',
  title:
    'Add Player says searching needs a connection when the server does not answer, on the app',
  kind: 'e2e',
  covers: [
    'src/app/screens/AddPlayerScene.tsx',
    'src/app/scoring/ExistingPlayerSheet.tsx'
  ],
  stack: 'isolated',
  fixtures: ['existing-player'],
  // It holds the whole stack's API.
  exclusive: true,
  surfaces: {
    // `covers` reach the scoring sheet, so a GPU and a physical phone.
    'ios-app': {
      devices: [
        { role: 'phone', needs: ['ios-phone', 'gpu'], simulator: 'never' }
      ]
    },
    'android-app': {
      devices: [
        { role: 'phone', needs: ['android-phone', 'gpu'], simulator: 'never' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 5,
  guards: [],
  // The scenario sets and clears `api-hang` itself, as setup.
  faults: [],
  manual: false,
  scenarios: {
    'add-player-offline': async ctx => {
      const control = ctx.stack.control
      if (control == null)
        throw new BlockedError('needs a stack whose fault server can be set')
      const world = await ctx.fixture('existing-player')
      const { m, appId } = await signedInPhone(ctx, 'coach')
      await openFalconsSettings(m, appId, world)
      await control.setFault('api-hang')
      try {
        await m.scrollUntilVisible({ element: { text: 'Add Player' } })
        await tap(m, 'Add Player')
        await ctx.checkpoint('team-add-player-offline', {
          expect: [
            { text: 'Searching needs a connection.', timeout: 30000 },
            { text: 'Choose Corbin B', absent: true }
          ],
          golden: {}
        })
        await tap(m, 'Cancel')
      } finally {
        await control.setFault(null)
      }
    }
  }
})
