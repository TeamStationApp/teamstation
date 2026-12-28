import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { settledScript } from '../../../rigs/scoring/port/controls-and-layout-a'
import {
  centreOf,
  check,
  gone,
  hold,
  labelled,
  moveTo,
  present,
  press,
  ready,
  release,
  shown,
  withGame
} from '../../../rigs/scoring/port/corrections-and-more'

/**
 * More opens on a drag up from its button. Let go on Hit by Pitch, that
 * action is scored at once (no Finish at-bat is asked); dragged off to the
 * right and let go, it closes having done nothing. A plain press still
 * opens it, and Dismiss More closes it.
 */

const MORE = labelled('More')
const HBP = labelled('Hit by Pitch')

export default defineHarness({
  id: 'scoring/more-menu/drag-open',
  title:
    'More opens on an upward drag, and a release scores an action or escapes right',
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
    'release-on-action-or-escape-right': async ctx => {
      await withGame(ctx, {}, async desk => {
        await shown(desk, MORE)
        const [x, y] = await centreOf(desk, MORE)
        await hold(desk, [x, y])
        await moveTo(desk, [x, y - 20])
        await shown(desk, HBP)
        // The row is on the page while the panel round it still grows.
        await desk.page.waitForFunction(settledScript(HBP))
        await moveTo(desk, await centreOf(desk, HBP))
        await release(desk)
        await check(desk, 'released-on-hit-by-pitch', async () => {
          await shown(desk, labelled('Undo Hit by Pitch'))
          await ready(desk)
          expect(await present(desk, labelled('Finish at-bat'))).equals(false)
        })
        await hold(desk, [x, y])
        await moveTo(desk, [x, y - 20])
        await moveTo(desk, [500, y - 100])
        await release(desk)
        await check(desk, 'escaped-right', async () => {
          await gone(desk, HBP, 5000)
        })
        await press(desk, 'More')
        await shown(desk, HBP)
        await press(desk, 'Dismiss More')
      })
    }
  }
})
