import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { labelIs, withFieldPlays } from '../../../rigs/scoring/port/field-plays'

const EDIT = labelIs('Time to edit play')

/**
 * A hit's coordinated flight plays out before the screen offers its edit
 * window: the window is not up the moment the trajectory is accepted, then
 * opens and Finish closes it; a home run opens none. Nothing but plays is
 * written.
 */
async function flight(ctx: HarnessContext, outcome: string): Promise<void> {
  await withFieldPlays(ctx, { observeNetwork: true }, async f => {
    await f.chooseHit(outcome)
    const editAtOnce = await f.has(EDIT)
    await f.verify('no-edit-during-flight', () => {
      expect(editAtOnce, 'the edit window waits for the flight').equals(false)
    })
    if (outcome !== 'Home Run') {
      await f.shown(EDIT, 30000)
      await f.click('Finish at-bat')
    }
    await f.ready()
    await f.verify('flight-finished', async () => {
      expect(await f.stray(), 'writes that are not plays').deep.equals([])
    })
  })
}

/** Each hit's flight finishes before its correction or home decisions show. */
export default defineHarness({
  id: 'scoring/hit-flight/flight-before-decisions',
  title: "A hit's flight finishes before its correction or home decisions show",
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
  minutes: 3,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    single: async ctx => {
      await flight(ctx, 'Single')
    },
    double: async ctx => {
      await flight(ctx, 'Double')
    },
    triple: async ctx => {
      await flight(ctx, 'Triple')
    },
    'home-run': async ctx => {
      await flight(ctx, 'Home Run')
    }
  }
})
