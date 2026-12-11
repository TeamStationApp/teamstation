import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { dropOfferedRunner, placeOffered } from '../../../rigs/fieldPointer'
import {
  labelHas,
  labelIs,
  labelStarts,
  withFieldPlays
} from '../../../rigs/scoring/port/field-plays'

const NEXT = labelStarts('Tap or drag the next defender')
const EDIT = labelIs('Time to edit play')

/**
 * A single's runner dropped Out at second starts a relay with no thrower
 * to pick; three recipients chained in turn put no out on the board and
 * open no edit window, and Finish on the toast records one out with no Done
 * left behind.
 */
export default defineHarness({
  id: 'scoring/throw-relay/three-recipients',
  title:
    'A relay chains three recipients with no intermediate out and finishes from the toast',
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
    'chain-and-finish': async ctx => {
      await withFieldPlays(ctx, {}, async f => {
        await f.chooseHit('Single')
        await f.shown(EDIT, 30000)
        await dropOfferedRunner(f.field, 'Out', true)
        await f.shown(NEXT)
        const thrower = await f.has(labelStarts('Tap and Drag Thrower'))
        await f.verify('relay-needs-no-thrower', () => {
          expect(thrower, 'no thrower to pick').equals(false)
        })
        for (let n = 0; n < 3; n++) {
          await placeOffered(f.field, n % 2 === 0 ? 1 : 0)
          await f.shown(NEXT, 30000)
          const edit = await f.has(EDIT)
          await f.verify(`recipient-${n + 1}-no-edit`, () => {
            expect(edit, 'no edit window mid-relay').equals(false)
          })
        }
        await f.click('Finish defensive play')
        await f.shown(labelHas('1 outs'), 30000)
        const done = await f.has(labelIs('Done'))
        await f.verify('relay-one-out', () => {
          expect(done, 'no Done left behind').equals(false)
        })
      })
    }
  }
})
