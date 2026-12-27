import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  act,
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
 * Notes, in the page at the Escape that closes the menu, when it came,
 * whether the Ball was still locked and whether the menu was open: read
 * there, not by Mason steps after it, which take longer than the pitch's
 * 280 ms picture once it resumes.
 */
const NOTE_ESCAPE = `(() => {
  window.qaEscape = null
  window.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || window.qaEscape != null) return
    const ball = document.querySelector('[aria-label="Ball"]')
    window.qaEscape = {
      at: performance.now(),
      ballLocked: ball != null && ball.getAttribute('aria-disabled') === 'true',
      menuOpen: document.querySelector('[aria-label="Overrides"]') != null
    }
  }, true)
})()`

/**
 * Taps Foul Ball as soon as the page is hidden, in the hidden page's own
 * task: no Mason step reaches a tab behind another, and while the cover tab
 * is open Mason's reads run in it. So the page notes, 1700 ms after it hid,
 * whether it was still hidden, whether the Ball was still locked and when
 * the Ball came back so far; and it notes when it is shown again.
 */
const FOUL_WHEN_HIDDEN = `(() => {
  window.qaHidden = null
  window.qaVisibleAt = null
  const foul = () => {
    if (!document.hidden) return
    document.removeEventListener('visibilitychange', foul)
    window.qaHiddenAt = performance.now()
    document.querySelector('[aria-label="Foul Ball"]').click()
    setTimeout(() => {
      const ball = document.querySelector('[aria-label="Ball"]')
      window.qaHidden = {
        at: performance.now(),
        hidden: document.hidden,
        ballLocked: ball != null && ball.getAttribute('aria-disabled') === 'true',
        enabledAt: (window.qaEnabledAt ?? []).slice()
      }
    }, 1700)
    const shown = () => {
      if (document.hidden) return
      document.removeEventListener('visibilitychange', shown)
      window.qaVisibleAt = performance.now()
    }
    document.addEventListener('visibilitychange', shown)
  }
  document.addEventListener('visibilitychange', foul)
})()`

interface HiddenNote {
  at: number
  hidden: boolean
  ballLocked: boolean
  enabledAt: number[]
}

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
      await act(f, NOTE_ESCAPE)
      await act(f, BALL_THEN_MENU)
      const tapped = (await f.page.evaluate('window.qaTappedAt')) as number
      // Five times the picture's length, by the page's own clock.
      await pageClockPasses(f, tapped + 1400)
      await f.m.pressKey({ key: 'escape' })
      const escape = (await f.page.evaluate('window.qaEscape')) as {
        at: number
        ballLocked: boolean
        menuOpen: boolean
      } | null
      const enabled = await ballEnabledAt(f)
      await ready(f)
      await checkpoint(f, 'menu-paused-the-pitch', async () => {
        expect(escape, 'the Escape reached the page').not.equals(null)
        // The menu was open over the field until the Escape.
        expect(escape!.menuOpen).equals(true)
        // Under the menu the pitch did not finish: still locked at Escape.
        expect(escape!.ballLocked).equals(true)
        expect(enabled.filter(at => at < escape!.at)).deep.equals([])
      })

      // Hidden first, then the foul tapped: its 540 ms picture waits.
      await act(f, WATCH_BALL)
      await act(f, FOUL_WHEN_HIDDEN)
      await f.m.openTab({ url: 'about:blank', tabLabel: 'cover' })
      try {
        // The page notes itself 1700 ms after it hides: give it that and more.
        await new Promise(resolve => setTimeout(resolve, 3000))
      } finally {
        await f.m.closeTab()
      }
      const note = (await f.page.evaluate(
        'window.qaHidden'
      )) as HiddenNote | null
      if (note == null)
        throw new Error(
          'The page never noted itself 1700 ms after it hid: it did not hide, or the Foul was never tapped'
        )
      const hiddenAt = (await f.page.evaluate('window.qaHiddenAt')) as number
      await f.page.waitForFunction('window.qaVisibleAt != null', {
        timeout: 15000,
        polling: 100
      })
      const visibleAt = (await f.page.evaluate('window.qaVisibleAt')) as number
      const hidden = note.hidden
      const foulPaused = note.ballLocked
      const enabledWhileHidden = note.enabledAt
      const enabledBeforeShown = (await ballEnabledAt(f)).filter(
        at => at >= hiddenAt && at < visibleAt
      )
      await ready(f)
      await f.page.waitForSelector('[aria-label*="Pitches 2"]', {
        visible: true
      })
      await checkpoint(f, 'hidden-page-paused-the-pitch', async () => {
        expect(hidden).equals(true)
        expect(foulPaused).equals(true)
        expect(enabledWhileHidden).deep.equals([])
        // Nor between that note and the page shown again.
        expect(enabledBeforeShown).deep.equals([])
        expect(await f.page.$('[aria-label*="Pitches 2"]')).not.equals(null)
      })
    }
  }
})
