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
 * below it stood still.
 */
export function heldFrames(
  frames: ReadonlyArray<readonly [number, number, number, ...number[]]>
): string[] {
  return frames.slice(1).flatMap(([at, height, below], index) => {
    const [, before, stood] = frames[index]
    return before - height > 1 && below >= stood
      ? [
          `at ${Math.round(at)} ms ${before} became ${height}, below at ${below}`
        ]
      : []
  })
}

/** A dismissal before the cards below moved with it: every second frame. */
const HELD_EVERY_SECOND: Array<[number, number, number]> = [
  [375.2, 218, 444.2],
  [407.7, 203.5, 429.2],
  [425.6, 176.4, 402.2],
  [441.9, 136.7, 402.2],
  [454.9, 103.6, 330.2],
  [477.4, 76.2, 330.2],
  [491.4, 54.1, 280.2],
  [506.5, 36.9, 280.2],
  [525.8, 23.7, 250.2],
  [542.2, 14.1, 250.2],
  [559.1, 7.5, 234.2]
]

/**
 * The card below moved up in every frame the leaving one shrank in, by all of
 * its box in the end, and never down.
 */
export function movedWithLeaving(frames: LeavingFrame[], what: string): void {
  expect(
    heldFrames(HELD_EVERY_SECOND),
    'the check catches cards held every second frame'
  ).has.length(4)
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
