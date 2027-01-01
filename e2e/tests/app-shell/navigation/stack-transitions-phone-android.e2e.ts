import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { tapTeamTab } from '../../../rigs/app/teamTab'
import {
  appInFront,
  EDGE_OUT_AND_BACK,
  flatten,
  type ViewNode
} from '../../../rigs/app-shell/stackMotionLogic'
import { recorded } from '../../../rigs/app-shell/stackRecording'

/**
 * Android's back gesture and system Back in the phone app, signed in as
 * the `stack-transitions` world's reader, each scenario recorded as
 * `stack-transitions-phone` records (`android-<scenario>.mp4` in the run
 * directory, its frames showing a move, not a cut; what each saw in
 * `native-android.log`): a back gesture whose finger comes back to the
 * edge cancels, the history walks back across pills and tabs, and Back at
 * the bottom of it leaves the app. iOS's interactive pop is
 * `stack-transitions-phone-ios`. Changes nothing.
 */

const SLOW_LEFT_EDGE = { start: '0%, 50%', end: '80%, 50%', duration: 600 }

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

export default defineHarness({
  id: 'app-shell/navigation/stack-transitions-phone-android',
  title:
    'On Android, a back gesture brought back to the edge cancels, and Back walks the history and then leaves the app',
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
  minutes: 3,
  guards: [],
  faults: ['api-500', 'api-hang', 'wrong-data', 'blank-screen', 'app-crash'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'android-back-cancel': async ctx => {
      await recorded(ctx, 'android-back-cancel', async phone => {
        const { ids } = phone.world
        await phone.openPlayer()
        await phone.m.swipe(SLOW_LEFT_EDGE)
        await phone.visible('Team sections')
        await tapTeamTab(phone.m)
        await sleep(700)
        await phone.visible(ids.playerName)
        await phone.open(ids.playerName, 'Player sections')
        // Android commits a back gesture let go anywhere; it cancels one
        // whose finger comes back to the edge first: out and back, one
        // stroke.
        await phone.m.dragPath({ points: EDGE_OUT_AND_BACK, duration: 900 })
        await sleep(800)
        await phone.visible('Player sections')
        await phone.m.back()
        await phone.visible('Team sections')
        // Out to the launcher and back: the stack is where it was.
        await phone.m.pressKey({ key: 'Home' })
        await phone.m.launchApp({ appId: phone.appId, stopApp: false })
        await tapTeamTab(phone.m)
        await sleep(700)
        await phone.visible(ids.playerName)
        await phone.open(ids.playerName, 'Player sections')
        await phone.m.swipe(SLOW_LEFT_EDGE)
        await phone.visible('Team sections')
        await phone.pastHome()
      })
    },
    'android-history-exit': async ctx => {
      await recorded(ctx, 'android-history-exit', async phone => {
        await phone.openTeam()
        await phone.tap('Stats')
        await phone.m.swipe(SLOW_LEFT_EDGE)
        // The history walk: the team on its earlier pill.
        await phone.visible('Team sections')
        await phone.m.swipe(SLOW_LEFT_EDGE)
        await phone.visible('Your Home')
        await phone.openTeam()
        await phone.tab('schedule')
        await phone.tab('home')
        await phone.m.swipe(SLOW_LEFT_EDGE)
        await phone.visible('Upcoming')
        // Back at the bottom of the history leaves the app.
        await phone.m.stopApp({ appId: phone.appId })
        await phone.m.launchApp({ appId: phone.appId, stopApp: false })
        await phone.visible('Your Home')
        await phone.m.back()
        await sleep(1500)
        const nodes = flatten((await phone.m.hierarchy()) as ViewNode)
        phone.note(
          `android-history-exit after Back at Home: ${nodes.length} nodes`
        )
        expect(nodes.length, 'something is in front').greaterThan(0)
        expect(
          appInFront(nodes, phone.appId, 'Your Home'),
          'the app is still in front'
        ).equals(false)
        await phone.m.launchApp({ appId: phone.appId, stopApp: false })
      })
    }
  }
})
