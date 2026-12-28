import { expect } from 'chai'
import { act } from 'react'

import { FRAME_MS, type FrameClock } from './frameClock'

/** A `#RRGGBB` colour as the page's computed styles give it. */
export function cssColor(hex: string): string {
  const probe = document.createElement('div')
  probe.style.color = hex
  return probe.style.color
}

/** The text colour `node` is drawn in. */
export const inkOf = (node: Element): string => getComputedStyle(node).color

/** The colour `node`'s border is drawn in. */
export const borderInkOf = (node: Element): string =>
  cssColor(getComputedStyle(node).borderTopColor)

/** Turns `frames` frames of the clock, and gives what `read` saw after each. */
export async function eachFrame<T>(
  clock: FrameClock,
  frames: number,
  read: () => T
): Promise<T[]> {
  const seen: T[] = []
  for (let frame = 0; frame < frames; frame++) {
    await act(async () => {
      clock.advance(FRAME_MS)
    })
    seen.push(read())
  }
  return seen
}

/**
 * Expects colours seen a frame at a time to go from one to the other through
 * several between the two, never turning back, and to rest at the end.
 */
export function expectEased(seen: string[], from: string, to: string): void {
  const channels = (color: string): number[] =>
    color
      .match(/[\d.]+/g)!
      .slice(0, 3)
      .map(Number)
  const [start, end] = [channels(from), channels(to)]
  const far = (color: string): number =>
    channels(color).reduce(
      (sum, value, index) => sum + Math.abs(value - start[index]),
      0
    )
  expect(seen.at(-1)).equals(to)
  const between = seen.filter(color => color !== from && color !== to)
  expect(between.length, seen.join(' ')).greaterThan(2)
  for (const color of between)
    channels(color).forEach((value, index) => {
      expect(value).within(
        Math.min(start[index], end[index]),
        Math.max(start[index], end[index])
      )
    })
  const distances = seen.map(far)
  expect([...distances].sort((a, b) => a - b)).deep.equals(distances)
}
