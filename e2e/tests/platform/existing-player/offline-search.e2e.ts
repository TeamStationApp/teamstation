import { BlockedError } from '../../../core/result'
import { defineHarness } from '../../../core/spec'
import {
  openFalconsSettings,
  signedInPhone,
  STATUS_BAR_VARIES,
  tap,
  tapAboveTabBar
} from '../../../rigs/platform/existingPlayerNative'
import { seedGolden } from '../../../rigs/platform/seedMasks'

/**
 * Team settings' Add Player with the server out of reach: the list says
 * why it is empty. The legacy run stopped the API once the Falcons' team
 * settings were open. On the app Add Player searches over the search
 * WebSocket (`useRosterCandidates`), and says "Searching needs a connection."
 * only while that socket is `offline` (`SearchSocket`): dropped or refused.
 * `api-hang` holds HTTP requests and lets an upgrade through, so the search
 * still answers under it; `socket-drop` drops every open socket and refuses
 * each new one, which is the stopped server as the search sees it. It is
 * set once settings are open and cleared whatever happens.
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
  // It drops the whole stack's sockets.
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
  // The scenario sets and clears `socket-drop` itself, as setup.
  faults: [],
  manual: false,
  scenarios: {
    'add-player-offline': async ctx => {
      const control = ctx.stack.control
      if (control == null)
        throw new BlockedError('needs a stack whose fault server can be set')
      const world = await ctx.fixture('existing-player')
      const { m, appId } = await signedInPhone(ctx, 'coach')
      await openFalconsSettings(ctx, m, appId, world)
      await control.setFault('socket-drop')
      try {
        await m.scrollUntilVisible({ element: { text: 'Add Player' } })
        await tapAboveTabBar(m, 'Add Player')
        await m.assertVisible({
          text: 'Searching needs a connection.',
          timeout: 30000
        })
        await ctx.checkpoint('team-add-player-offline', {
          expect: [
            { text: 'Searching needs a connection.', timeout: 30000 },
            { text: 'Choose Corbin B', absent: true }
          ],
          golden: {
            ...(await seedGolden(m, {
              nonce: world.nonce,
              texts: ['RF'],
              ids: ['emblem']
            })),
            ...STATUS_BAR_VARIES
          }
        })
        await tap(m, 'Cancel')
      } finally {
        await control.setFault(null)
      }
    }
  }
})
