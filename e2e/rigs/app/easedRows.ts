/* eslint-disable @typescript-eslint/prefer-nullish-coalescing -- Code that runs in the page is serialized without the test transform's helpers, so it spells out `??` as a ternary. */
import { expect } from 'chai'

import type { MasonPage } from '../../core/masonPage'

/**
 * One painted frame: the time in ms, and of each view watched its height on
 * show and its opacity (both 0 while it is not on the page) and its top, in
 * the page it scrolls with: one scrolled to its end comes down in the window,
 * all of it, as it gets shorter.
 */
export interface EasedFrame {
  at: number
  views: Array<{ height: number; opacity: number; top: number }>
}

interface Watched {
  __eased: { frames: EasedFrame[]; pressed: string | null; on: boolean }
}

/**
 * Records the views the selectors name, each frame as it was painted, until
 * `easedFrames` reads them. With `press`, the first frame in which that button
 * is on its way out presses whatever a tap at its middle would reach.
 */
export async function watchEased(
  web: MasonPage,
  views: string[],
  press?: string
): Promise<void> {
  await web.evaluate(
    (selectors: string[], pressCss: string) => {
      const state: Watched['__eased'] = { frames: [], pressed: null, on: true }
      ;(window as unknown as Watched).__eased = state
      const button =
        pressCss === '' ? null : document.querySelector<HTMLElement>(pressCss)
      const read = (css: string): EasedFrame['views'][number] => {
        const node = document.querySelector(css)
        if (node === null) return { height: 0, opacity: 0, top: 0 }
        const own = node.getBoundingClientRect()
        let { top, bottom } = own
        let opacity = 1
        let scrolled = 0
        for (
          let at: Element | null = node;
          at !== null;
          at = at.parentElement
        ) {
          const style = getComputedStyle(at)
          opacity *= Number(style.opacity)
          if (/auto|scroll/.test(style.overflowY)) scrolled += at.scrollTop
          // What a box that shrinks round it, and no scroller, cuts off.
          if (style.overflowY === 'hidden' || style.overflowY === 'clip') {
            const box = at.getBoundingClientRect()
            top = Math.max(top, box.top)
            bottom = Math.min(bottom, box.bottom)
          }
        }
        return {
          height: Math.max(0, bottom - top),
          opacity,
          top: own.top + scrolled
        }
      }
      // A message comes after the frame it was sent in has been painted.
      const painted = new MessageChannel()
      painted.port1.onmessage = () => {
        state.frames.push({
          at: performance.now(),
          views: selectors.map(read)
        })
        if (
          state.pressed !== null ||
          button === null ||
          !button.isConnected ||
          button.closest('[inert]') === null
        )
          return
        const { left, top, width, height } = button.getBoundingClientRect()
        const hit = document.elementFromPoint(
          left + width / 2,
          top + height / 2
        )
        state.pressed =
          hit !== null && button.contains(hit)
            ? 'the row on its way out'
            : 'what is behind or over it'
        if (hit !== null) (hit as HTMLElement).click()
      }
      const step = (): void => {
        if (!state.on) return
        painted.port2.postMessage(0)
        requestAnimationFrame(step)
      }
      requestAnimationFrame(step)
    },
    views,
    press === undefined ? '' : press
  )
}

/** Stops the watch: its frames, and what the press on the leaving row reached. */
export async function easedFrames(
  web: MasonPage
): Promise<{ frames: EasedFrame[]; pressed: string | null }> {
  return await web.evaluate(() => {
    const state = (window as unknown as Watched).__eased
    state.on = false
    return { frames: state.frames, pressed: state.pressed }
  })
}

/**
 * The values went one way from the first to the last over several frames,
 * never past the last, and slowed as they came to it.
 */
export function eased(values: number[], what: string): void {
  const from = values[0]
  const to = values[values.length - 1]
  const way = Math.sign(to - from)
  const told = `${what}: ${values.map(value => Math.round(value)).join(' ')}`
  expect(Math.abs(to - from), told).above(4)
  const steps = values
    .slice(1)
    .map((value, index) => (value - values[index]) * way)
  expect(Math.min(...steps), `goes one way, ${told}`).at.least(-1)
  const moved = steps.filter(step => step > 0.5)
  expect(moved.length, `over several frames, ${told}`).at.least(4)
  expect(Math.max(...moved), `in no jump, ${told}`).below(
    Math.abs(to - from) * 0.6
  )
  expect(moved[moved.length - 1], `eases to a stop, ${told}`).below(
    Math.max(...moved)
  )
}

/** Two views moved as one: at every frame each had gone as far as the other. */
export function together(one: number[], other: number[], what: string): void {
  const off = one.map((value, index) =>
    Math.abs(value - one[0] - (other[index] - other[0]))
  )
  expect(Math.max(...off), `${what}, px apart at most`).at.most(2)
}
