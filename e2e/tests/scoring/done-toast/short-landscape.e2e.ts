import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { placeOffered, setTrajectory } from '../../../rigs/fieldPointer'
import {
  FIELD_READY,
  labelHas,
  labelIs,
  labelStarts,
  withFieldPlays
} from '../../../rigs/scoring/port/field-plays'

/**
 * In a short landscape window (874 × 292) the play's toast compacts beside
 * the scoring menu with its Done above the footer's controls, where a tap
 * reaches it, and the lower Done pill sits clear of the catcher's card and
 * above the deck; pressing it finishes the play.
 */
async function toastDone(
  ctx: HarnessContext,
  defensive: boolean
): Promise<void> {
  await withFieldPlays(ctx, {}, async f => {
    if (defensive) {
      await f.click('Swing in Play')
      await f.click('Batter Out')
      await f.click('Ground Out')
      await f.shown(FIELD_READY)
      await placeOffered(f.field)
      await setTrajectory(f.field)
      await f.shown(labelStarts('Tap or drag the next defender'))
    } else {
      await f.chooseHit('Single')
      await f.shown(labelIs('Time to edit play'), 30000)
    }
    await f.scorer.session.resize({ width: 874, height: 292 })
    const label = defensive ? 'Finish defensive play' : 'Finish at-bat'
    // The old portrait toast can also span 400 points: wait for the compact
    // toast to align with the menu at the new size.
    await f.page.waitForFunction(
      (label: string) => {
        const done = document.querySelector(`[aria-label="${label}"]`)
        const row = done == null ? null : done.parentElement
        const toast = row == null ? null : row.parentElement
        const menu = document.querySelector('[aria-label="Open scoring menu"]')
        if (toast == null || menu == null) return false
        const box = toast.getBoundingClientRect()
        return (
          box.width > 400 &&
          Math.abs(box.top - menu.getBoundingClientRect().top) <= 1
        )
      },
      { timeout: 15000 },
      label
    )
    const measured = await f.page.evaluate((label: string) => {
      const done = document
        .querySelector(`[aria-label="${label}"]`)!
        .getBoundingClientRect()
      const undo = document
        .querySelector('[aria-label^="Undo "]')!
        .getBoundingClientRect()
      const hit = document
        .elementFromPoint(done.x + done.width / 2, done.y + done.height / 2)!
        .closest('[aria-label]')!
      return {
        bottom: done.bottom,
        footerTop: undo.top,
        hit: hit.getAttribute('aria-label')
      }
    }, label)
    const pill = `[data-testid="scoring-done-pill"][aria-label="Bottom ${label}"]`
    await f.page.waitForSelector(pill, { visible: true, timeout: 15000 })
    const lower = await f.page.$eval(pill, node => {
      const box = node.getBoundingClientRect()
      const card = document
        .querySelector('[data-position="C"]')!
        .getBoundingClientRect()
      const deck = document
        .querySelector('[data-testid="scoring-deck"]')!
        .getBoundingClientRect()
      return {
        gapAfterCard: box.left - card.right,
        gapAboveDeck: deck.top - box.bottom,
        receivesTap: node.contains(
          document.elementFromPoint(
            box.left + box.width / 2,
            box.top + box.height / 2
          )
        )
      }
    })
    await f.verify('done-above-controls', () => {
      expect(measured.bottom).lessThan(measured.footerTop)
      expect(measured.hit, 'a tap on Done reaches Done').equals(label)
      expect(lower.gapAfterCard).at.least(8 - 0.1)
      expect(lower.gapAboveDeck).at.least(0)
      expect(lower.receivesTap).equals(true)
    })
    await f.click(`Bottom ${label}`)
    await f.shown(labelHas('Batter Player 2'), 30000)
    const outs = labelHas(`${defensive ? 1 : 0} outs`)
    await f.shown(outs)
    await f.verify('done-finishes-play', async () => {
      expect(await f.has(outs)).equals(true)
    })
  })
}

/** A play's Done in a short landscape window, for a defensive play and a correction. */
export default defineHarness({
  id: 'scoring/done-toast/short-landscape',
  title:
    "A play's Done stays above the controls and takes a tap in short landscape",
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
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    correction: async ctx => {
      await toastDone(ctx, false)
    },
    defensive: async ctx => {
      await toastDone(ctx, true)
    }
  }
})
