import { expect } from 'chai'
import { act } from 'react'

import { FRAME_MS, type FrameClock } from './frameClock'

/** An element's opacity as drawn: its own style's, else the computed one. */
export function opacityOf(node: HTMLElement): number {
  const own = node.style.opacity
  if (own !== '') return Number(own)
  const computed = getComputedStyle(node).opacity
  return computed === '' ? 1 : Number(computed)
}

/**
 * Watches the document for the first element matching `selector` to arrive,
 * and takes its opacity as it arrives, before a frame can move it.
 */
export function watchArrival(selector: string): {
  node: () => HTMLElement | null
  opacity: () => number | null
  stop: () => void
} {
  let found: HTMLElement | null = null
  let first: number | null = null
  const take = (added: Node): void => {
    if (found != null || added.nodeType !== 1) return
    const element = added as HTMLElement
    const hit = element.matches(selector)
      ? element
      : element.querySelector<HTMLElement>(selector)
    if (hit == null) return
    found = hit
    first = opacityOf(hit)
  }
  const observer = new MutationObserver(records => {
    for (const record of records) record.addedNodes.forEach(take)
  })
  observer.observe(document.body, { childList: true, subtree: true })
  return {
    node: () => found,
    opacity: () => first,
    stop: () => {
      observer.disconnect()
    }
  }
}

/**
 * The element's opacity every 16 ms of real time until it reaches `to` or
 * `ms` pass: for a fade a test only needs to have finished.
 */
export async function opacityUntil(
  node: HTMLElement,
  to: number,
  ms: number
): Promise<number[]> {
  const seen: number[] = []
  const end = performance.now() + ms
  while (performance.now() < end && node.isConnected) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 16))
    })
    seen.push(opacityOf(node))
    if (Math.abs(seen[seen.length - 1] - to) < 1e-9) break
  }
  return seen
}

/**
 * The element's opacity after each of up to `count` frames of a hand-turned
 * clock (`installFrameClock`), until it leaves the document; `gone` says
 * whether it left.
 */
export async function opacityByFrame(
  node: HTMLElement,
  clock: FrameClock,
  count: number
): Promise<{ seen: number[]; gone: boolean }> {
  const seen: number[] = []
  for (let frame = 0; frame < count && node.isConnected; frame++) {
    await act(async () => {
      clock.advance(FRAME_MS)
    })
    if (node.isConnected) seen.push(opacityOf(node))
  }
  return { seen, gone: !node.isConnected }
}

/**
 * Opacity samples that only ever head toward `to`, never past it nor back,
 * and, with `between`, at least one between the ends: a fade, not a snap.
 */
export function expectFadeToward(
  seen: number[],
  from: number,
  to: number,
  between = true
): void {
  const low = Math.min(from, to)
  const high = Math.max(from, to)
  for (const value of seen) {
    expect(value, String(seen)).at.least(low - 1e-9)
    expect(value, String(seen)).at.most(high + 1e-9)
  }
  for (let i = 1; i < seen.length; i++)
    expect((seen[i] - seen[i - 1]) * (to - from), String(seen)).at.least(-1e-9)
  if (!between) return
  expect(
    seen.some(value => value > low + 1e-3 && value < high - 1e-3),
    `a value between ${from} and ${to}: ${String(seen)}`
  ).equals(true)
}
