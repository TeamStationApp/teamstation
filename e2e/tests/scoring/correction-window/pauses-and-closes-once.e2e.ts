import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { dropOfferedRunner } from '../../../rigs/fieldPointer'
import {
  attribute,
  check,
  chooseHit,
  fromMenu,
  hiddenWatch,
  holds,
  present,
  press,
  ready,
  shown,
  toBackground,
  toFront,
  watchHidden,
  withGame
} from '../../../rigs/scoring/port/corrections-and-more'

/**
 * The real correction window after a single, with no clock of the test's
 * own: it counts down from five seconds, stands still while Settings is
 * open and while the scoring tab is in the background (Mason opens a
 * tab in front of it, and the scoring page keeps its own readings until it
 * is brought back), then runs out once, starting the next batter. A runner held and a
 * runner advanced on the next pitch reopen no window.
 */

const WINDOW = '[aria-label="Time to edit play"]'
const COUNT = '[aria-label*="1 balls 0 strikes 0 outs · Pitches 2"]'

export default defineHarness({
  id: 'scoring/correction-window/pauses-and-closes-once',
  title:
    'The five-second correction window pauses for Settings and a hidden tab, and closes once',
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
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'paused-by-settings-and-hidden-tab': async ctx => {
      await withGame(ctx, { observeNetwork: true }, async desk => {
        const left = async (): Promise<string | null> =>
          await attribute(desk, WINDOW, 'aria-valuenow')
        await chooseHit(desk, 'Single')
        await shown(desk, WINDOW, 30000)
        await fromMenu(desk, 'Settings')
        const seconds = await left()
        // Ten and a half seconds with Settings open: longer than the window.
        const inSettings = await holds(left, 10500)
        await check(desk, 'paused-in-settings', async () => {
          expect(Number(seconds)).within(1, 5)
          expect(inSettings.last).equals(seconds)
        })
        await watchHidden(desk, WINDOW, 'aria-valuenow')
        await press(desk, 'Done')
        await toBackground(desk)
        await new Promise(resolve => setTimeout(resolve, 10500))
        await toFront(desk)
        await shown(desk, '[aria-label*="Batter Player 2"]', 20000)
        const { hiddenAt, shownAt, readings, now } = await hiddenWatch(desk)
        await check(desk, 'paused-in-background-then-closed', async () => {
          expect(hiddenAt, 'when the page hid').is.a('number')
          expect(shownAt, 'when the page showed again').is.a('number')
          expect(Number(shownAt) - Number(hiddenAt)).at.least(10000)
          // What was left as it hid, the same at every reading until it showed.
          const paused = Number(readings[0])
          expect(paused).within(1, Number(seconds))
          expect(readings.length).at.least(5)
          expect([...new Set(readings)]).deep.equals([readings[0]])
          expect(now - Number(shownAt)).greaterThan((paused - 1) * 1000 - 200)
        })
        await press(desk, 'Ball')
        await ready(desk)
        await dropOfferedRunner(desk.field, 'Safe')
        await ready(desk)
        await shown(desk, COUNT)
        await dropOfferedRunner(desk.field, 'Safe', true)
        await press(desk, 'Steal')
        await ready(desk)
        await check(desk, 'no-second-window', async () => {
          await shown(desk, COUNT)
          expect(await present(desk, WINDOW)).equals(false)
          const stray = await desk.unexpected()
          expect(stray, stray.join(', ')).deep.equals([])
        })
      })
    }
  }
})
