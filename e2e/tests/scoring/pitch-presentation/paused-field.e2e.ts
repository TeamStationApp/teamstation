import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  act,
  ballDisabled,
  ballEnabledAt,
  checkpoint,
  fieldReady,
  openField,
  pageClockPasses,
  ready,
  WATCH_BALL
} from '../../../rigs/scoring/port/scoring-port-small'

/**
 * A pitch's picture pauses while something covers the field: the scoring
 * menu opened as the pitch is tapped, or the page hidden behind another
 * tab. The controls stay locked while it is paused, long past the
 * picture's own length, and the pitch finishes and counts once the field
 * is back.
 */

/**
 * The Ball and the menu in one task, as a scorer's quick second tap: a
 * pitch's picture lasts 280 ms, shorter than any two Mason steps.
 */
const BALL_THEN_MENU = `(() => {
  window.qaTappedAt = performance.now()
  for (const label of ['Ball', 'Open scoring menu'])
    document.querySelector('[aria-label="' + label + '"]').click()
})()`

/**
 * Taps Foul Ball as soon as the page is hidden, in the hidden page's own
 * task: no Mason step reaches a tab behind another.
 */
const FOUL_WHEN_HIDDEN = `(() => {
  const foul = () => {
    if (!document.hidden) return
    document.removeEventListener('visibilitychange', foul)
    window.qaHiddenAt = performance.now()
    document.querySelector('[aria-label="Foul Ball"]').click()
  }
  document.addEventListener('visibilitychange', foul)
})()`

export default defineHarness({
  id: 'scoring/pitch-presentation/paused-field',
  title: 'A pitch pauses while a menu or a hidden page blocks the field',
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
    'menu-or-hidden-page-pauses-the-pitch': async ctx => {
      const f = await openField(ctx)
      await fieldReady(f)
      await ready(f)
      await act(f, WATCH_BALL)
      await act(f, BALL_THEN_MENU)
      const tapped = (await f.page.evaluate('window.qaTappedAt')) as number
      // Five times the picture's length, by the page's own clock.
      await pageClockPasses(f, tapped + 1400)
      await f.m.pressKey({ key: 'escape' })
      const menuPaused = await ballDisabled(f)
      const enabledUnderMenu = await ballEnabledAt(f)
      await ready(f)
      await checkpoint(f, 'menu-paused-the-pitch', async () => {
        // Under the menu the pitch did not finish: still locked at Escape.
        expect(menuPaused).equals(true)
        expect(enabledUnderMenu).deep.equals([])
      })

      // Hidden first, then the foul tapped: its 540 ms picture waits.
      await act(f, WATCH_BALL)
      await act(f, FOUL_WHEN_HIDDEN)
      await f.m.openTab({ url: 'about:blank', tabLabel: 'cover' })
      let hidden: boolean
      let foulPaused: boolean
      let enabledWhileHidden: number[]
      try {
        // A hidden page draws no frames: polled on a timer.
        await f.page.waitForFunction('window.qaHiddenAt != null', {
          timeout: 15000,
          polling: 100
        })
        const hiddenAt = (await f.page.evaluate('window.qaHiddenAt')) as number
        await pageClockPasses(f, hiddenAt + 1700)
        hidden = (await f.page.evaluate('document.hidden')) as boolean
        foulPaused = await ballDisabled(f)
        enabledWhileHidden = await ballEnabledAt(f)
      } finally {
        await f.m.closeTab()
      }
      await ready(f)
      await f.page.waitForSelector('[aria-label*="Pitches 2"]', {
        visible: true
      })
      await checkpoint(f, 'hidden-page-paused-the-pitch', async () => {
        expect(hidden).equals(true)
        expect(foulPaused).equals(true)
        expect(enabledWhileHidden).deep.equals([])
        expect(await f.page.$('[aria-label*="Pitches 2"]')).not.equals(null)
      })
    }
  }
})
