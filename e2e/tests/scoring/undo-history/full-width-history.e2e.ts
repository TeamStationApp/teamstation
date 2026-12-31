import { expect } from 'chai'

import { emulateSafeArea } from '../../../core/meshSession'
import { defineHarness } from '../../../core/spec'
import {
  countOf,
  type FieldPlays,
  HISTORY,
  labelHas,
  UNDO,
  withFieldPlays
} from '../../../rigs/scoring/port/field-plays'
import { tapPoint } from '../../../rigs/tapPoint'

/** The scoreboard's label once `pitches` pitches of a 1–2 count are in. */
const counted = (pitches: number): string =>
  labelHas(`${countOf(1, 2, 0)} · Pitches ${pitches}`)

/** The Undo button's label now. */
async function undoLabel(f: FieldPlays): Promise<string | null> {
  return await f.page.$eval(UNDO, node => node.getAttribute('aria-label'))
}

/** The panel's box, as the page lays it out. */
async function panelBox(
  f: FieldPlays
): Promise<{ left: number; right: number; top: number }> {
  return await f.page.$eval(HISTORY, node => {
    const box = node.getBoundingClientRect()
    return { left: box.left, right: box.right, top: box.top }
  })
}

/** The newest row shows whole, and the history is scrolled to its end. */
async function newestIsVisible(f: FieldPlays): Promise<void> {
  await f.page.waitForFunction(
    () => {
      const scroll = document.querySelector(
        '[data-testid="scoring-history-older-scroll"]'
      )
      const rows = document.querySelectorAll('[data-testid^="tag-history-"]')
      if (scroll == null || rows.length === 0) return false
      const newest = rows[rows.length - 1].getBoundingClientRect()
      const visible = scroll.getBoundingClientRect()
      return (
        newest.top >= visible.top &&
        newest.bottom <= visible.bottom + 1 &&
        Math.abs(scroll.scrollTop + scroll.clientHeight - scroll.scrollHeight) <
          1
      )
    },
    { timeout: 15000 }
  )
}

/**
 * Holding Undo opens the game's history full width above the button,
 * without taking anything back; a tap above it closes it, and a short
 * press then takes back one pitch even when the next one has the same
 * label. In short landscape the history clears the browser's unsafe strips
 * and a modal host's offset, and keeps its newest row in view.
 */
export default defineHarness({
  id: 'scoring/undo-history/full-width-history',
  title:
    'Held Undo opens the full-width history above it; a short press takes back one pitch',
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
    'opens-above-undo-and-keeps-short-press': async ctx => {
      await withFieldPlays(
        ctx,
        { size: { width: 402, height: 874 }, observeNetwork: true },
        async f => {
          for (const pitch of [
            'Ball',
            'Called Strike',
            'Foul Ball',
            'Foul Ball',
            'Foul Ball',
            'Foul Ball'
          ]) {
            await f.click(pitch)
            await f.ready()
          }
          await f.shown(UNDO)
          const before = await undoLabel(f)
          await f.holdUndo()
          await f.page.waitForFunction(
            (history: string, undo: string) => {
              const panel = document.querySelector(history)
              const button = document.querySelector(undo)
              if (panel == null || button == null) return false
              return (
                panel.getBoundingClientRect().bottom <=
                button.getBoundingClientRect().top - 3
              )
            },
            { timeout: 15000 },
            HISTORY,
            UNDO
          )
          const portrait = await panelBox(f)
          const rows = await f.page.$$eval(
            '[data-testid^="tag-history-"]',
            nodes => nodes.length
          )
          await f.shown(counted(6))
          await f.verify('history-full-width-above-undo', () => {
            expect(before, 'Undo names what it takes back').not.equals(null)
            expect(portrait.left).closeTo(12, 1)
            expect(portrait.right).closeTo(390, 1)
            expect(rows, 'one row a pitch').equals(6)
          })
          // Above the history and inside its width, where its own place in the
          // window lies over the backdrop.
          expect(portrait.top, 'room above the history').greaterThan(40)
          await f.m.tapOnPoint(tapPoint({ x: 201, y: portrait.top / 2 }))
          await f.gone(HISTORY)
          const afterClose = await undoLabel(f)
          await f.verify('history-closes-without-undo', () => {
            expect(afterClose).equals(before)
          })
          await f.click(before!)
          await f.shown(counted(5))
          await f.ready()
          const repeated = await undoLabel(f)
          await f.verify('short-press-takes-one-pitch', () => {
            expect(repeated, 'the previous pitch has the same label').equals(
              before
            )
          })
          // The history opens without taking back another pitch.
          await f.holdUndo()
          await f.shown(counted(5))
          await f.verify('held-undo-takes-nothing', async () => {
            expect(await f.has(counted(5))).equals(true)
          })
          await f.scorer.session.resize({ width: 844, height: 390 })
          await f.gone(HISTORY)
          // A larger heading shrinks the scroll viewport after content measurement.
          await f.style(
            '[data-testid="scoring-tag-history"]>div:first-child{font-size:40px!important}'
          )
          // Scoring fills the screen on web, the browser's unsafe strips
          // included: the browser emulates a notched phone's insets.
          await emulateSafeArea(f.m, {
            left: 44,
            right: 44,
            top: 30,
            bottom: 21
          })
          await f.holdUndo()
          await newestIsVisible(f)
          const safe = await panelBox(f)
          await f.verify('history-inside-safe-area', () => {
            expect(safe.left).closeTo(44, 1)
            expect(safe.right).closeTo(800, 1)
            expect(safe.top).at.least(29)
          })
          await emulateSafeArea(f.m, {})
          await f.m.pressKey({ key: 'Escape' })
          await f.gone(HISTORY)
          // Some modal hosts start at an offset while keeping the window's width.
          await f.style(
            '[role="dialog"]{left:62px!important;width:844px!important;right:auto!important}'
          )
          await f.holdUndo()
          await f.page.waitForFunction(
            (history: string) => {
              const panel = document.querySelector(history)
              if (panel == null) return false
              const box = panel.getBoundingClientRect()
              return box.left >= 12 && box.right <= innerWidth - 12
            },
            { timeout: 15000 },
            HISTORY
          )
          await newestIsVisible(f)
          await f.verify('history-inside-offset-host', async () => {
            expect(await f.stray(), 'writes that are not plays').deep.equals([])
          })
        }
      )
    }
  }
})
