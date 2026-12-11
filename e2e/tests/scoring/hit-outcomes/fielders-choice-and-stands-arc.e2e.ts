import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { aimLanding, setTrajectory } from '../../../rigs/fieldPointer'
import {
  FIELD_READY,
  labelHas,
  labelIs,
  withFieldPlays
} from '../../../rigs/scoring/port/field-plays'

const FIELDERS_CHOICE = labelIs("Fielder's Choice")

/**
 * With the bases empty the hit menu offers no Fielder's Choice; a home run
 * landed deep in the stands and dragged as low as it goes is still a Line
 * Drive; once a runner is on, Fielder's Choice is offered.
 */
export default defineHarness({
  id: 'scoring/hit-outcomes/fielders-choice-and-stands-arc',
  title:
    "Fielder's Choice waits for a runner, and a home run into the stands is at least a Line Drive",
  kind: 'e2e',
  covers: ['src/app/scoring/**', 'src/app/field/**'],
  stack: 'isolated',
  fixtures: ['scoring-field'],
  exclusive: false,
  surfaces: {
    // The field draws in 3D: a GPU, so the Mac's Chrome.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 4,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'empty-bases-and-stands-line-drive': async ctx => {
      await withFieldPlays(ctx, {}, async f => {
        await f.click('Swing in Play')
        const offeredEmpty = await f.has(FIELDERS_CHOICE)
        await f.verify('no-fielders-choice-on-empty-bases', () => {
          expect(offeredEmpty).equals(false)
        })
        await f.click('Home Run')
        await f.shown(FIELD_READY)
        // Deep into the stands, then dragged as low as it goes: a ball over
        // the fence is a line drive at the least.
        await aimLanding(f.field, 0.5, 0.08)
        await setTrajectory(f.field, -45)
        await f.shown(labelHas('10° Line Drive'))
        await f.shown(labelHas('Batter Player 2'), 30000)
        await f.verify('stands-arc-clamped-to-line-drive', async () => {
          expect(await f.has(labelHas('Batter Player 2'))).equals(true)
        })
        await f.chooseHit('Single')
        await f.click('Finish at-bat')
        await f.click('Swing in Play')
        await f.shown(FIELDERS_CHOICE)
        await f.verify('fielders-choice-with-a-runner', async () => {
          expect(await f.has(FIELDERS_CHOICE)).equals(true)
        })
      })
    }
  }
})
