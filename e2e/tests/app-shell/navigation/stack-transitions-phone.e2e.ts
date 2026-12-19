import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { recorded } from '../../../rigs/app-shell/stackRecording'

/**
 * Pushed screens, drags back and pill pages in the phone app, signed in as
 * the `stack-transitions` world's reader. Each scenario is recorded with
 * maestro-d's `startRecording`/`stopRecording` (`<platform>-<scenario>.mp4`
 * in the run directory), and the recording's frames (`video.frames`) must
 * show a move drawn over several frames, not a cut; what each saw goes to
 * `native-<platform>.log`. Header Back and an edge drag pop a pushed
 * player, and pills pin under the header and stay pinned across a page
 * change. Changes nothing. iOS's drag let go short of half way is
 * `stack-transitions-phone-ios`; Android's back gesture and history are
 * `stack-transitions-phone-android`; the scorer's Back is
 * `scorer-history-phone`.
 */

const EDGE_BACK = { start: '1%, 50%', end: '85%, 50%', duration: 350 }
const PAGE_UP = { start: '50%, 70%', end: '50%, 30%', duration: 400 }

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

export default defineHarness({
  id: 'app-shell/navigation/stack-transitions-phone',
  title:
    'Back and edge drags in the phone app pop a pushed screen, and pill pages pin under the header',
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
    },
    'android-app': {
      devices: [
        { role: 'phone', needs: ['android-phone'], simulator: 'allowed' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 4,
  guards: [],
  faults: ['api-500', 'api-hang', 'wrong-data', 'blank-screen', 'app-crash'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'push-back': async ctx => {
      await recorded(ctx, 'push-back', async phone => {
        const { ids } = phone.world
        await phone.openPlayer()
        await phone.tap('Back')
        await phone.visible('Team sections')
        await phone.visible(ids.teamAName)
        await ctx.checkpoint('team-after-back', {
          expect: [{ text: 'Team sections' }]
        })
        await phone.pastHome()
      })
    },
    'edge-swipe-back': async ctx => {
      await recorded(ctx, 'edge-swipe-back', async phone => {
        await phone.openPlayer()
        await phone.m.swipe(EDGE_BACK)
        await phone.visible('Team sections')
        await phone.m.swipe(EDGE_BACK)
        await phone.visible('Your Home')
        await ctx.checkpoint('home-after-drags', {
          expect: [{ text: 'Your Home' }]
        })
      })
    },
    'pills-pin': async ctx => {
      await recorded(ctx, 'pills-pin', async phone => {
        await phone.openTeam()
        for (const pill of ['Team', 'Stats', 'Videos']) await phone.tap(pill)
        await phone.openGame()
        await phone.visible('Game sections')
        await phone.tap('Box score')
        await phone.tap('Info')
        // A player's pills pin under the header, and stay pinned across a
        // page change.
        await phone.openPlayer()
        const resting = await phone.topOf('Stats')
        await phone.m.swipe(PAGE_UP)
        await sleep(800)
        const held = await phone.topOf('Stats')
        await phone.tap('Stats')
        await sleep(600)
        const kept = await phone.topOf('Stats')
        phone.note(
          `  player pills: Stats pill at y=${resting} at rest, y=${held} pinned, y=${kept} after choosing Stats`
        )
        expect(held, 'the player pills pin').lessThan(resting)
        expect(Math.abs(kept - held), 'the player pills stay').lessThanOrEqual(
          2
        )
        // Back from under the pinned pills, the system's own on Android: the
        // team comes back, its header whole again. Android's Back walks the
        // history first (stack-transitions-phone-android), so its first Back
        // takes the player from Stats back to its earlier pill with the
        // pills still pinned, and the second pops to the team.
        if (phone.platform === 'android') {
          await phone.m.back()
          await sleep(800)
          await phone.visible('Player sections')
          const walked = await phone.topOf('Stats')
          phone.note(`  player pills: Stats pill at y=${walked} after one Back`)
          expect(
            Math.abs(walked - held),
            'the player pills stay pinned through the history Back'
          ).lessThanOrEqual(2)
          await phone.m.back()
        } else await phone.tap('Back')
        await phone.visible('Team sections')
        await phone.pastHome()
        // The schedule's pills still pin after a page change.
        await phone.tab('schedule')
        await phone.visible('Upcoming')
        await phone.m.swipe(PAGE_UP)
        await sleep(800)
        const pinned = await phone.topOf('Upcoming')
        await phone.tap('Past')
        await phone.visible('Past')
        const after = await phone.topOf('Upcoming')
        phone.note(
          `  schedule: Upcoming pill at y=${pinned} before Past, y=${after} after`
        )
        expect(
          Math.abs(after - pinned),
          'the schedule pills stay'
        ).lessThanOrEqual(2)
        await phone.pastHome()
      })
    }
  }
})
