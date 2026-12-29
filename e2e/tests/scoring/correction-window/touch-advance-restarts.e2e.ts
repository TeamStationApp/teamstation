import { expect } from 'chai'

import { BASES } from '../../../../src/app/field/fieldModel'
import { defineHarness } from '../../../core/spec'
import { groundPoint } from '../../../rigs/fieldPointer'
import {
  centreOf,
  check,
  chooseHit,
  hold,
  moveTo,
  present,
  release,
  shown,
  until,
  withGame
} from '../../../rigs/scoring/port/corrections-and-more'

/**
 * On a phone's touch screen (390 × 844), while the correction window of a
 * single runs out, the scorer holds the batter-runner on first with a
 * finger and drags him to second, onto Safe: the targets go, the window
 * starts again at five seconds, no Steal is asked (the play is still
 * open), and the pitch buttons stay gray.
 */

const WINDOW = '[aria-label="Time to edit play"]'
const SAFE = '[aria-label="Safe drag target"]'
/** The window's readings the page keeps itself, a new one at each change. */
const READINGS = 'window.qaWindow'
const KEEP_READINGS = `(() => {
  const readings = ${READINGS} = []
  const read = () => {
    const window = document.querySelector('${WINDOW}')
    const reading = {
      left: window == null ? null : window.getAttribute('aria-valuenow'),
      steal: document.querySelector('[aria-label="Steal"]') != null,
      gray: document.querySelector('[aria-label="Ball"]')?.getAttribute('aria-disabled') === 'true'
    }
    if (JSON.stringify(reading) !== JSON.stringify(readings[readings.length - 1])) readings.push(reading)
  }
  read()
  setInterval(read, 50)
})()`
const PHONE = { width: 390, height: 844 }

export default defineHarness({
  id: 'scoring/correction-window/touch-advance-restarts',
  title:
    'A runner held and advanced by touch during the correction window restarts it',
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
    'runner-held-and-advanced-by-touch': async ctx => {
      const open = { size: PHONE, touch: true, observeNetwork: true }
      await withGame(ctx, open, async desk => {
        await chooseHit(desk, 'Single')
        await shown(desk, WINDOW, 30000)
        await until(
          desk,
          `Number(document.querySelector('[aria-label="Time to edit play"]')?.getAttribute('aria-valuenow')) <= 4`,
          10000
        )
        // The runner's figure on first, 6 m up; second base on the ground.
        const from = await groundPoint(desk.field, BASES[1].x, BASES[1].z, 6)
        const to = await groundPoint(desk.field, BASES[2].x, BASES[2].z, 0)
        await hold(desk, from, 'touch')
        // A still grab shows Safe and Out: the finger has taken him.
        await shown(desk, SAFE)
        await moveTo(desk, to)
        await shown(desk, SAFE)
        await moveTo(desk, await centreOf(desk, SAFE))
        // A second of the window can pass before the test's next read of the
        // page, so the page keeps the readings, from before the release on.
        await desk.page.evaluate(KEEP_READINGS)
        expect(
          await desk.page.evaluate(`${READINGS}[0].left`),
          'the seconds left as he is let go'
        ).not.equals('5')
        await release(desk)
        await check(desk, 'advanced-and-window-restarted', async () => {
          expect(await present(desk, SAFE)).equals(false)
          await until(
            desk,
            `${READINGS}.some(({ left }) => left === '5')`,
            30000
          )
          await until(
            desk,
            `${READINGS}.some(({ left, gray }) => left === '5' && gray)`
          )
          const open = (await desk.page.evaluate(
            `${READINGS}.filter(({ left }) => left != null)`
          )) as Array<{ left: string; steal: boolean }>
          expect(open.filter(({ steal }) => steal)).deep.equals([])
          const stray = await desk.unexpected()
          expect(stray, stray.join(', ')).deep.equals([])
        })
      })
    }
  }
})
