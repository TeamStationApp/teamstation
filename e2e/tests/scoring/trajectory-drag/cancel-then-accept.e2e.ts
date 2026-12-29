import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { groundPoint } from '../../../rigs/fieldPointer'
import {
  check,
  hold,
  moveTo,
  onElement,
  press,
  release,
  shot,
  shown,
  stroke,
  withGame
} from '../../../rigs/scoring/port/corrections-and-more'

/**
 * On a single, the scorer drags a fielder across the drawn field to where
 * he took the ball, and the trajectory control opens. A trajectory drag the
 * system cancels part way keeps the angle the play started at (45°, a fly
 * ball); a whole drag down sets it (-15°, a ground ball) and records the
 * play. Points on the field are projected through the field's live camera.
 */

export default defineHarness({
  id: 'scoring/trajectory-drag/cancel-then-accept',
  title:
    'A fielder dragged on the drawn field, then a cancelled trajectory drag and an accepted one',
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
    'fielder-placed-cancelled-then-accepted': async ctx => {
      await withGame(ctx, { observeNetwork: true }, async desk => {
        await press(desk, 'Swing in Play')
        await press(desk, 'Single')
        await shown(desk, 'canvas[data-field-ready="true"]')
        // From the mound, out to shallow left-centre, 6 m up where the
        // fielders' figures stand.
        const from = await groundPoint(desk.field, 0, -18.44, 6)
        const to = await groundPoint(desk.field, 12, -40, 6)
        await stroke(desk, from, to)
        await check(desk, 'trajectory-offered', async () => {
          await shown(
            desk,
            '[aria-label^="Drag up and down for ball trajectory."]'
          )
        })
        await shot(desk, 'fielder-trajectory')
        // A drag down the field that the system cancels before it ends.
        await hold(desk, [500, 500])
        await moveTo(desk, [500, 620], 12)
        await onElement(
          desk,
          '[aria-label="Baseball field"]',
          `target.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 1, pointerType: 'mouse', clientX: 500, clientY: 620 }))`
        )
        await release(desk)
        await check(desk, 'cancelled-keeps-angle', async () => {
          await shown(desk, '[aria-label*="45° Fly Ball"]')
        })
        await stroke(desk, [500, 500], [500, 620])
        await check(desk, 'accepted-drag-records', async () => {
          await shown(desk, '[aria-label="Undo -15° Ground Ball"]')
          const stray = await desk.unexpected()
          expect(stray, stray.join(', ')).deep.equals([])
        })
      })
    }
  }
})
