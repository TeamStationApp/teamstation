import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { navigationPhone } from '../../../rigs/app-shell/stackPhone'

/**
 * A pushed game, its scorer and the history walk out of it in the phone
 * app, signed in as the `stack-transitions` world's reader, Demo Hawks'
 * scorekeeper. The game opened by the app's own link still scrolls from
 * its left edge (the edge pan gives a vertical move to the page); Score and
 * Full game scoring raise the scorer, and its menu's Exit Current Game
 * lowers it back to the game. On Android, system Back on the scorer walks
 * the history back to the scoring choice. Its own file because the scorer
 * draws the field in 3D, which needs a phone with a GPU. Starts no game:
 * leaving before the first pitch saves nothing.
 */
export default defineHarness({
  id: 'app-shell/navigation/scorer-history-phone',
  title:
    'A pushed game scrolls from its edge, and the scorer rises over it and leaves by its menu or by Back',
  kind: 'e2e',
  covers: [
    'src/app/navigation/StackNavigator.tsx',
    'src/app/navigation/predictiveBack.native.ts',
    'src/app/navigation/scoringPlayerReturn.ts',
    'src/app/scoring/ScoringScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['stack-transitions'],
  exclusive: false,
  surfaces: {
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
  faults: ['api-500', 'api-hang', 'wrong-data', 'blank-screen', 'app-crash'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'scorer-history': async ctx => {
      const phone = await navigationPhone(ctx)
      phone.note('scorer-history: start')
      await phone.openGame()
      await phone.visible('Location not set')
      // A pushed screen still scrolls from its left edge: the edge pan
      // fails on a vertical move and leaves it to the page.
      const before = await phone.topOf('Location not set')
      await phone.m.swipe({ start: '2%, 70%', end: '2%, 40%', duration: 500 })
      await new Promise(resolve => setTimeout(resolve, 800))
      const after = await phone.topOf('Location not set')
      phone.note(
        `  edge scroll: Location not set at y=${before}, then y=${after}`
      )
      expect(after, 'a scroll from the edge moves the page').lessThan(
        before - 40
      )
      await phone.m.swipe({ start: '50%, 40%', end: '50%, 75%', duration: 300 })
      await new Promise(resolve => setTimeout(resolve, 600))
      await phone.tap('Score')
      await phone.visible('Full game scoring')
      await phone.tap('Full game scoring')
      await phone.visible('Open scoring menu')
      await ctx.checkpoint('scorer-up', {
        expect: [{ text: 'Open scoring menu' }]
      })
      await phone.tap('Open scoring menu')
      await phone.tap('Exit Current Game')
      await phone.visible('Game sections')
      if (phone.platform === 'android') {
        // System Back on the scorer: the history walk and its save.
        await phone.tap('Score')
        await phone.tap('Full game scoring')
        await phone.visible('Open scoring menu')
        await phone.m.back()
        await phone.visible('Full game scoring')
      }
      await ctx.checkpoint('scorer-left', {
        expect: [{ text: 'Open scoring menu', absent: true }]
      })
      await phone.pastHome()
      phone.note('scorer-history: passed')
    }
  }
})
