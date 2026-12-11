import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  type Box,
  centre,
  HAPTICS_RECORDER,
  openOn,
  openRosters,
  type Rosters,
  WORLD
} from '../../../rigs/scoring/port/rosters-and-defense'

/**
 * A roster card held until it is ready to drag pulses (up to about 5%
 * larger, then back) with one light haptic, and each new valid position it
 * enters gives one more; moving within a position, or off every position,
 * gives none, and coming back gives one. The same holds for a lineup row.
 * With Reduce Motion the card lifts without the pulse and still gives its
 * one haptic. Where the browser has no vibration the haptics are not
 * counted. The phone window is 390 × 844.
 */

const CARD = '[data-testid="Roster dragged card"]'
const SIZE = { width: 390, height: 844 }

const calls = async (r: Rosters): Promise<number> =>
  await r.read(() => {
    const list = (window as unknown as { gestureHaptics?: unknown[] })
      .gestureHaptics
    return list == null ? 0 : list.length
  })

const vibrates = async (r: Rosters): Promise<boolean> =>
  await r.read(
    () =>
      (window as unknown as { gestureHapticsRecorded?: boolean })
        .gestureHapticsRecorded === true
  )

/**
 * Waits until the dragged card, whose left edge was `x`, has followed a
 * move of `dx` (by `dx`, or as far as the window lets it): the page took
 * the move, and whatever it does on a move has run.
 */
async function cardMoved(r: Rosters, x: number, dx: number): Promise<void> {
  await r.until(
    'the dragged card to follow',
    (css: string, left: number, by: number) => {
      const node = document.querySelector(css)
      if (node == null) return false
      const moved = (node.getBoundingClientRect().x - left) * Math.sign(by)
      return moved >= Math.min(Math.abs(by), 2) - 0.5
    },
    [CARD, x, dx]
  )
}

/**
 * The largest the dragged card is drawn, as a share of `width`, over the
 * next `frames` frames: a pulse lasts 200 ms, about twelve frames.
 */
async function largestOver(
  r: Rosters,
  width: number,
  frames: number
): Promise<number> {
  return await r.read(
    async (css: string, base: number, count: number) =>
      await new Promise<number>(resolve => {
        let largest = 0
        let seen = 0
        const look = (): void => {
          const node = document.querySelector(css)
          if (node != null)
            largest = Math.max(
              largest,
              node.getBoundingClientRect().width / base
            )
          seen += 1
          if (seen >= count) resolve(largest)
          else requestAnimationFrame(look)
        }
        requestAnimationFrame(look)
      }),
    CARD,
    width,
    frames
  )
}

const box = async (r: Rosters, css: string): Promise<Box> => await r.still(css)

export default defineHarness({
  id: 'scoring/roster-feedback/drag-ready-pulse',
  title:
    'A drag-ready roster row pulses once and light haptics mark only valid entries',
  kind: 'e2e',
  covers: ['src/app/scoring/**', 'src/app/field/**'],
  stack: 'isolated',
  fixtures: [WORLD],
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
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'phone-window': async ctx => {
      const r = await openRosters(ctx, SIZE, { beforeLoad: HAPTICS_RECORDER })
      const supported = await vibrates(r)
      const jordan = r.player('away', 1)
      const source = `[data-roster-target="roster"] [data-roster-player="${jordan}"]`
      await r.rosters('Defense')
      await r.tap('Clear P')
      const card = await box(r, source)
      const from = centre(card)
      await r.down(from)
      try {
        // The transient scale, read in the frame that met the threshold.
        const peak = await r.until(
          'the card to pulse',
          (css: string, width: number) => {
            const node = document.querySelector(css)
            if (node == null) return false
            const scale = node.getBoundingClientRect().width / width
            return scale > 1.025 ? scale : false
          },
          [CARD, card.width],
          { timeout: 3000, polling: 'raf' }
        )
        const scale = (await (peak as any).jsonValue()) as number
        await r.check('ready-pulse', async () => {
          expect(scale).within(1.025, 1.061)
          if (supported) expect(await calls(r)).equals(1)
        })
        await r.move({ x: from.x + 20, y: from.y - 20 })
        await r.until(
          'the pulse to settle',
          (css: string, width: number) =>
            Math.abs(
              document.querySelector(css)!.getBoundingClientRect().width - width
            ) < 1,
          [CARD, card.width]
        )
        const pitcher = centre(await r.box('[data-roster-target="defense-P"]'))
        const catcher = centre(await r.box('[data-roster-target="defense-C"]'))
        const left = async (): Promise<number> => (await r.box(CARD)).x
        // Into P: one haptic.
        let x = await left()
        await r.move(pitcher)
        await cardMoved(r, x, pitcher.x - (from.x + 20))
        if (supported)
          await r.until(
            'a haptic entering P',
            () =>
              (window as unknown as { gestureHaptics: unknown[] })
                .gestureHaptics.length >= 2
          )
        await r.check('haptic-entering-p', async () => {
          if (supported) expect(await calls(r)).equals(2)
        })
        // Within P: none.
        x = await left()
        await r.move({ x: pitcher.x + 1, y: pitcher.y })
        await r.move({ x: pitcher.x + 2, y: pitcher.y })
        await cardMoved(r, x, 2)
        await r.check('no-haptic-within-p', async () => {
          if (supported) expect(await calls(r)).equals(2)
        })
        // Into C: one more.
        x = await left()
        await r.move(catcher)
        await cardMoved(r, x, catcher.x - (pitcher.x + 2))
        if (supported)
          await r.until(
            'a haptic entering C',
            () =>
              (window as unknown as { gestureHaptics: unknown[] })
                .gestureHaptics.length >= 3
          )
        await r.check('haptic-entering-c', async () => {
          if (supported) expect(await calls(r)).equals(3)
        })
        // Off every position: none.
        x = await left()
        await r.move({ x: 1, y: catcher.y })
        await cardMoved(r, x, 1 - catcher.x)
        await r.check('no-haptic-off-positions', async () => {
          if (supported) expect(await calls(r)).equals(3)
        })
        // Back onto C: one.
        x = await left()
        await r.move(catcher)
        await cardMoved(r, x, catcher.x - 1)
        if (supported)
          await r.until(
            'a haptic back on C',
            () =>
              (window as unknown as { gestureHaptics: unknown[] })
                .gestureHaptics.length >= 4
          )
        await r.check('haptic-back-on-c', async () => {
          if (supported) expect(await calls(r)).equals(4)
        })
      } finally {
        await r.up()
      }
      await r.gone(CARD)
      await r.check('dropped-off-the-bench', async () => {
        expect(
          await r.read(
            (css: string) => document.querySelector(css) != null,
            source
          )
        ).equals(false)
      })
      await r.tap('Cancel')
      // A lineup row pulses and gives its haptic too.
      await r.rosters('Lineup')
      await r.idle()
      const lineupSource = '[data-roster-target^="lineup-"][data-roster-player]'
      const row = await box(r, lineupSource)
      const lineupBefore = await calls(r)
      await r.down(centre(row))
      try {
        await r.until(
          'the lineup row to pulse',
          (css: string, width: number) => {
            const node = document.querySelector(css)
            return (
              node != null && node.getBoundingClientRect().width > width * 1.025
            )
          },
          [CARD, row.width],
          { timeout: 3000, polling: 'raf' }
        )
        await r.check('lineup-ready-haptic', async () => {
          if (supported) expect(await calls(r)).equals(lineupBefore + 1)
        })
        await r.move({ x: centre(row).x + 20, y: centre(row).y - 20 })
      } finally {
        await r.up()
      }
      await r.gone(CARD)
      await r.tap('Cancel')
      // Reduce Motion: a browser that prefers it, on the same game.
      const reduced = await openOn(ctx, r.world, SIZE, {
        beforeLoad: HAPTICS_RECORDER,
        reducedMotion: true
      })
      await reduced.rosters('Defense')
      await reduced.tap('Clear P')
      const still = await box(reduced, source)
      const before = await calls(reduced)
      await reduced.down(centre(still))
      try {
        await reduced.shown(CARD)
        if (supported)
          await reduced.until(
            'the ready haptic',
            (count: number) =>
              (window as unknown as { gestureHaptics: unknown[] })
                .gestureHaptics.length > count,
            [before]
          )
        const largest = await largestOver(reduced, still.width, 15)
        await reduced.check('reduced-motion-no-pulse', async () => {
          expect(largest).within(0.99, 1.01)
          if (supported) expect(await calls(reduced)).equals(before + 1)
        })
      } finally {
        await reduced.up()
      }
      await reduced.gone(CARD)
      await reduced.tap('Cancel')
    }
  }
})
