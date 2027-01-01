import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import {
  glassFrameOf,
  grownOf,
  pinned,
  readHierarchy,
  stepOnPhone,
  tabPoint
} from '../../../rigs/app/glassGrowth'
import { prove } from '../../../rigs/app/keyboardDock'
import { tapTeamTab } from '../../../rigs/app/teamTab'
import { openCoachApp } from '../../../rigs/coach/coachApp'

/**
 * On iOS, the header's glass grows over a pinned pill band with the scroll,
 * on the `coach-game` world's game and team pages: the event's section pill
 * travels as tinted Liquid Glass and lifts while held; 40pt drags from rest
 * to the pin and back move the pane's lower line 1:1 with the scroll, with
 * the header bare and one line in every step (read from the hierarchy); a
 * player pushed over the pinned team page has the normal header, and Back
 * gives the glass to the band again. The whole run is recorded, so it sits
 * in its own spec; the web's scenarios are `app-shell/header/glass-growth`.
 */

export default defineHarness({
  id: 'app-shell/header/glass-growth-ios',
  title:
    'On iOS the header’s glass grows down over a pinned pill band with the scroll, and the section pill is Liquid Glass',
  kind: 'e2e',
  covers: [
    'src/app/components/AppHeader.tsx',
    'src/app/components/GlassTabs.tsx',
    'src/app/components/GlassView.native.tsx',
    'src/app/components/PinnedBands.tsx',
    'src/app/components/pinnedGlass.ts',
    'src/app/components/pinnedHead.ts',
    'src/app/components/sceneTop.ts',
    'src/app/components/usePinnedHead.native.ts',
    'src/app/navigation/sceneSlot.tsx',
    'ios/TeamStation/TSGlassView.mm'
  ],
  stack: 'isolated',
  fixtures: ['coach-game'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'device', needs: ['ios-phone'], simulator: 'allowed' }]
    }
  },
  services: [],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0.1,
  minutes: 6,
  guards: [],
  faults: ['api-500', 'wrong-data', 'app-crash'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'pinned-band': async ctx => {
      const world = await ctx.fixture('coach-game')
      const app = await openCoachApp(ctx, 'coach')
      const { m } = app
      const screen = await app.window()
      const shot = async (name: string): Promise<void> => {
        await prove(ctx, m, `${name}.png`)
      }
      // Kept as the run's `ios-event-glass-pill.mp4`, fetched off the phone.
      await recordScreen(m, ctx.runDir, 'ios-event-glass-pill', async () => {
        // The pill's travel and its lift, on the event's sections.
        await app.openGame(world.ids.game)
        await m.assertVisible({ text: 'Game sections', timeout: 30000 })
        // The game's sections, as the lineup game has them: over each, then
        // a finger held on one, so the recording has the pill's lift.
        for (const tab of ['Box score', 'Videos', 'Info'])
          await m.tapOnPoint({ point: await tabPoint(m, screen, tab) })
        await m.holdOn({ text: 'Info', duration: 1500 })
        await stepOnPhone(m, screen, 'ios-event', shot)
        // The team page: pinned, then a push with no band and Back.
        await app.openTeam(world.ids.homeTeam)
        await m.assertVisible({ text: 'Team sections', timeout: 30000 })
        await stepOnPhone(m, screen, 'ios-team', shot, true)
        // The roster, under the pinned pills, and its first player's page.
        await tapTeamTab(m)
        const { LINEUP_NAMES } =
          await import('../../../../src/server/dev/lineupFixture')
        // The roster lists its players by name, so the lineup's first one
        // may sit below the fold: scrolled to the middle, clear of the
        // pinned pills and the tab bar, before the tap.
        const player = `.*${LINEUP_NAMES.home[0]}.*`
        await m.scrollUntilVisible({
          element: { text: player },
          direction: 'DOWN',
          centerElement: true,
          timeout: 20000
        })
        await m.tapOn({ text: player })
        await prove(ctx, m, 'ios-push-while-pinned-player.png')
        const over = glassFrameOf(await readHierarchy(m), screen.height)
        expect(
          over == null || !pinned(over) || grownOf(over) === 0,
          'over the player, no band carries the glass'
        ).equals(true)
        await m.tapOn({ text: 'Back' })
        const back = glassFrameOf(await readHierarchy(m), screen.height)
        await prove(ctx, m, 'ios-push-while-pinned-back.png')
        expect(back, 'the team’s band after Back').not.equals(undefined)
        expect(pinned(back!), 'still pinned after Back').equals(true)
        expect(grownOf(back!), 'the glass grown again').closeTo(1, 0.1)
      })
    }
  }
})
