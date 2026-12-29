import { expect } from 'chai'

import type { MasonPage } from '../../core/masonPage'

/**
 * One painted frame of a list with a card on its way out: the time in ms, the
 * height of the box the list places that card by, and the top of the card
 * below it, in the window and in the page.
 */
export type LeavingFrame = [
  at: number,
  height: number,
  below: number,
  belowInPage: number
]

/** Records both cards from now on, each frame as it was painted, for `ms`. */
export async function watchLeaving(
  web: MasonPage,
  leaving: string,
  below: string,
  ms: number
): Promise<void> {
  await web.evaluate(
    (leavingCss: string, belowCss: string, howLong: number) => {
      const frames: number[][] = []
      ;(window as unknown as { __leaving: number[][] }).__leaving = frames
      const began = performance.now()
      const first = document.querySelector<HTMLElement>(leavingCss)!
      let box: HTMLElement | null = first
      while (box !== null && getComputedStyle(box).position !== 'absolute')
        box = box.parentElement
      let page: HTMLElement | null = first
      while (
        page !== null &&
        !/auto|scroll/.test(getComputedStyle(page).overflowY)
      )
        page = page.parentElement
      if (box === null || page === null)
        throw new Error('the card is in no list')
      const placed = box
      const scroller = page
      // A message comes after the frame it was sent in has been painted.
      const painted = new MessageChannel()
      painted.port1.onmessage = () => {
        const card = document.querySelector(belowCss)
        if (card === null) return
        const { top } = card.getBoundingClientRect()
        frames.push([
          performance.now() - began,
          placed.isConnected ? placed.getBoundingClientRect().height : 0,
          top,
          top + scroller.scrollTop
        ])
      }
      const step = (): void => {
        painted.port2.postMessage(0)
        if (performance.now() - began < howLong) requestAnimationFrame(step)
      }
      requestAnimationFrame(step)
    },
    leaving,
    below,
    ms
  )
}

export async function leavingFrames(web: MasonPage): Promise<LeavingFrame[]> {
  return await web.evaluate(
    () => (window as unknown as { __leaving: LeavingFrame[] }).__leaving
  )
}

/**
 * The frames in which the leaving card lost more than a pixel and the card
 * below it stood still in the page. In the window it can move all the same,
 * as the page is scrolled.
 */
export function heldFrames(frames: readonly LeavingFrame[]): string[] {
  return frames.slice(1).flatMap(([at, height, , below], index) => {
    const [, before, , stood] = frames[index]
    return before - height > 1 && below >= stood
      ? [
          `at ${Math.round(at)} ms ${before} became ${height}, below at ${below} in the page`
        ]
      : []
  })
}

/**
 * A card accepted as the page scrolls, recorded before the cards below moved
 * with it: held in the page every second frame, and in the window hardly ever.
 */
const HELD_EVERY_SECOND: LeavingFrame[] = [
  [1426.6, 284, 470.2, 510.2],
  [1444.9, 265, 470.2, 510.2],
  [1462.6, 229.8, 416.2, 456.2],
  [1474.8, 178.3, 416.2, 456.2],
  [1494, 135, 313.2, 361.2],
  [1509.9, 99.5, 304.2, 361.2],
  [1527.5, 70.7, 232.2, 297.2],
  [1547.7, 48.1, 224.2, 297.2],
  [1563.5, 31, 175.2, 257.2],
  [1579.1, 18.4, 167.2, 257.2],
  [1595.6, 9.8, 138.2, 236.2],
  [1607.9, 4.4, 129.2, 236.2],
  [1633.9, 1.5, 112.2, 227.2]
]

/**
 * The card below moved up in every frame the leaving one shrank in, by all of
 * its box in the end, and never down.
 */
export function movedWithLeaving(frames: LeavingFrame[], what: string): void {
  expect(
    heldFrames(HELD_EVERY_SECOND),
    'the check catches cards held every second frame'
  ).has.length(6)
  const shrinks = frames
    .slice(1)
    .filter(([, height], index) => frames[index][1] - height > 1)
  expect(shrinks.length, `${what}: frames of the shrink`).at.least(5)
  expect(heldFrames(frames), what).deep.equals([])
  const [first] = frames
  const last = frames[frames.length - 1]
  for (const [index, [at, , , top]] of frames.slice(1).entries())
    expect(top, `${what}, at ${Math.round(at)} ms`).at.most(
      frames[index][3] + 0.5
    )
  expect(last[1], `${what}: gone`).equals(0)
  expect(first[3] - last[3], `${what}: how far up`).closeTo(first[1], 1)
}
