/* eslint-disable @typescript-eslint/unbound-method -- Restore the clock and accessibility APIs. */
import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, Profiler } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo } from 'react-native'

import { windowSize } from '../../test/tessTestKit'
import { SceneShownProvider } from '../components/sceneShown'
import { resetMotionPreference } from '../components/useMotionPreference'
import { inWindow, UndoTicker } from './UndoTicker'

// Reanimated's web frames, on a clock the test moves.
const original = {
  now: performance.now,
  frame: globalThis.requestAnimationFrame,
  query: AccessibilityInfo.isReduceMotionEnabled,
  subscribe: AccessibilityInfo.addEventListener
}
let clock = 0
let frames: FrameRequestCallback[] = []
let root: Root | undefined
let host: HTMLElement
let reducedChanged: (value: boolean) => void
// Where the viewport sits in the window, and how often it was measured.
let place = { x: 0, y: 0 }
let measures = 0
let restoreWindow: (() => Promise<void>) | undefined

beforeEach(async () => {
  // A phone's window: the viewport is on screen until a test moves it.
  restoreWindow = (await windowSize(390, 800)).restore
  clock = 1000
  frames = []
  place = { x: 0, y: 0 }
  measures = 0
  performance.now = () => clock
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    configurable: true,
    writable: true,
    value: (callback: FrameRequestCallback) => frames.push(callback)
  })
  AccessibilityInfo.isReduceMotionEnabled = async () => false
  AccessibilityInfo.addEventListener = ((
    _name: string,
    listener: (value: boolean) => void
  ) => {
    reducedChanged = listener
    return { remove: () => undefined }
  }) as typeof AccessibilityInfo.addEventListener
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  await restoreWindow?.()
  performance.now = original.now
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    configurable: true,
    writable: true,
    value: original.frame
  })
  AccessibilityInfo.isReduceMotionEnabled = original.query
  AccessibilityInfo.addEventListener = original.subscribe
  resetMotionPreference()
})

/** Lets timers of `ms` real milliseconds and the measure callbacks run. */
async function settle(ms = 5): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}
/** Moves the clock on by `ms`, one 50 ms frame at a time. */
async function advance(ms: number): Promise<void> {
  const end = clock + ms
  while (clock < end) {
    clock = Math.min(end, clock + 50)
    const due = frames
    frames = []
    await act(async () => {
      for (const frame of due) frame(clock)
    })
    // A pass that ended asks where the viewport is before the next one.
    await settle(1)
  }
}
// Commits that reached the ticker.
let commits = 0
async function render(
  text = 'A long scoring description',
  enabled = true,
  shown = true
): Promise<void> {
  if (root == null) {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(
      <SceneShownProvider value={shown}>
        <Profiler
          id="ticker"
          onRender={() => {
            commits++
          }}
        >
          <UndoTicker
            text={text}
            enabled={enabled}
            style={{ fontSize: 12 }}
            testID="ticker"
          />
        </Profiler>
      </SceneShownProvider>
    )
  })
}
function motion(): HTMLElement {
  return host.querySelector<HTMLElement>('[data-testid="ticker-motion"]')!
}
/** Where the line is drawn: its translateX, 0 with none. */
function shift(): number {
  const match = /translateX\((-?[\d.]+)px\)/.exec(motion().style.transform)
  return match == null ? 0 : Number(match[1])
}
async function measure(width: number, content: number): Promise<void> {
  const viewport = host.querySelector<HTMLElement>(
    '[data-testid="ticker-viewport"]'
  )!
  const inner = motion().parentElement!
  viewport.getBoundingClientRect = () => {
    measures++
    return new window.DOMRect(place.x, place.y, width, 16)
  }
  inner.getBoundingClientRect = () => new window.DOMRect(0, 0, content, 16)
  for (const [node, value] of [
    [viewport, width],
    [inner, content]
  ] as const) {
    await act(async () => {
      ;(
        node as HTMLElement & { __reactLayoutHandler: (event: unknown) => void }
      ).__reactLayoutHandler({
        nativeEvent: { layout: { x: 0, y: 0, width: value, height: 16 } }
      })
    })
    await settle()
  }
}

describe('undo ticker', () => {
  it('knows a box in the window from one beside or past it', () => {
    const window = { width: 390, height: 800 }
    const box = { width: 100, height: 16 }
    expect(inWindow({ ...box, x: 10, y: 10 }, window)).equals(true)
    expect(inWindow({ ...box, x: -99, y: 10 }, window)).equals(true)
    expect(inWindow({ ...box, x: -100, y: 10 }, window)).equals(false)
    expect(inWindow({ ...box, x: 390, y: 10 }, window)).equals(false)
    expect(inWindow({ ...box, x: 10, y: -16 }, window)).equals(false)
    expect(inWindow({ ...box, x: 10, y: 800 }, window)).equals(false)
  })

  it('pans its overflow on a shared value after the start pause, and measures again for the next pass', async () => {
    await render()
    await measure(100, 220)
    expect(host.textContent).equals('A long scoring description')
    expect(measures).equals(1)
    // The start pause holds it at its start.
    await advance(900)
    expect(shift()).equals(0)
    // 120 points at 24 a second: 5 seconds, linear.
    await advance(2600)
    expect(shift()).within(-61, -59)
    await advance(2600)
    expect(shift()).equals(-120)
    // It holds the end for 2 seconds, then jumps back and looks again.
    await advance(1800)
    expect(shift()).equals(-120)
    expect(measures).equals(1)
    await advance(200)
    expect(shift()).equals(0)
    expect(measures).equals(2)
    await advance(1100)
    expect(shift()).lessThan(0)
  })

  it('attaches no animated transform until a pass starts', async function () {
    this.timeout(10000)
    // Text that fits never moves: the line is drawn with no transform.
    await render()
    await measure(220, 100)
    await advance(3000)
    expect(motion().style.transform).equals('')
    // Off screen, an overflowing line waits with none either.
    place = { x: 0, y: 2000 }
    await render('A much longer scoring description')
    await measure(100, 220)
    await advance(3000)
    expect(motion().style.transform).equals('')
    // On screen, the pass starts and its transform takes over.
    place = { x: 0, y: 100 }
    await settle(1050)
    await advance(2000)
    expect(motion().style.transform).contains('translateX')
    expect(shift()).lessThan(0)
  })

  it('never starts off screen, and starts within one start pause once on screen', async function () {
    this.timeout(10000)
    place = { x: 0, y: 2000 }
    await render()
    await measure(100, 220)
    await advance(7000)
    expect(shift()).equals(0)
    expect(measures).equals(1)
    // Each start pause it looks again.
    await settle(1050)
    expect(measures).equals(2)
    place = { x: 0, y: 100 }
    await settle(1050)
    expect(measures).equals(3)
    await advance(2000)
    expect(shift()).lessThan(0)
  })

  it('finishes its pass when moved off screen, and starts no other', async () => {
    await render()
    await measure(100, 220)
    await advance(2000)
    expect(shift()).lessThan(0)
    place = { x: 0, y: -500 }
    await advance(6500)
    expect(shift()).equals(0)
    expect(measures).equals(2)
    await advance(3000)
    expect(shift()).equals(0)
  })

  it('stays still when the text fits, when not enabled and under reduced motion', async () => {
    await render()
    await measure(220, 100)
    await advance(3000)
    expect(shift()).equals(0)
    expect(measures).equals(0)
    await render('A long scoring description', false)
    await measure(100, 220)
    await advance(3000)
    expect(shift()).equals(0)
    expect(measures).equals(0)
    await render('A long scoring description', true)
    await settle()
    await advance(2000)
    expect(shift()).lessThan(0)
    await act(async () => {
      reducedChanged(true)
    })
    expect(shift()).equals(0)
    await advance(3000)
    expect(shift()).equals(0)
    await act(async () => {
      reducedChanged(false)
    })
    await settle()
    await advance(2000)
    expect(shift()).lessThan(0)
  })

  it('starts over at 0 on new text, and is reset with its timer cleared on unmount', async function () {
    this.timeout(10000)
    await render()
    await measure(100, 220)
    await advance(2000)
    expect(shift()).lessThan(0)
    await render('A new scoring description')
    expect(shift()).equals(0)
    // Off screen, it waits on its check timer; unmounted, the timer is gone.
    place = { x: 0, y: 2000 }
    await render('Another scoring description')
    await settle()
    const before = measures
    await act(async () => {
      root!.unmount()
      root = undefined
    })
    await settle(1100)
    expect(measures).equals(before)
  })

  it('renders nothing when the window resizes, and reads the window as it checks', async () => {
    // Below the bottom of a window 700 tall, inside one 800 tall.
    place = { x: 0, y: 750 }
    const short = await windowSize(390, 700)
    await render()
    await measure(100, 220)
    await advance(3000)
    expect(shift()).equals(0)
    commits = 0
    await short.restore()
    expect(commits).equals(0)
    // The next check finds it in the taller window.
    await settle(1050)
    await advance(2000)
    expect(shift()).lessThan(0)
  })

  it('stands down on a screen not shown, and looks again when it shows', async function () {
    this.timeout(10000)
    await render()
    await measure(100, 220)
    await advance(2000)
    expect(shift()).lessThan(0)
    // Covered by a page pushed over it: back at its start, and no more checks.
    await render(undefined, true, false)
    expect(shift()).equals(0)
    const before = measures
    await advance(4000)
    await settle(1100)
    expect(shift()).equals(0)
    expect(measures).equals(before)
    // Shown again, it measures at once and pans after the start pause.
    await render(undefined, true, true)
    await settle()
    expect(measures).equals(before + 1)
    await advance(2000)
    expect(shift()).lessThan(0)
  })
})
