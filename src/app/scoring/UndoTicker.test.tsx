/* eslint-disable @typescript-eslint/unbound-method -- Restore replaced accessibility APIs. */
import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo, Animated } from 'react-native'

import { type HeldClock, holdClock } from '../../test/heldClock'
import { UndoTicker } from './UndoTicker'

const query = AccessibilityInfo.isReduceMotionEnabled
const subscribe = AccessibilityInfo.addEventListener
const WORDS = 'A long scoring description'
let clock: HeldClock
let root: Root | undefined
let host: HTMLElement
let reducedChanged: (value: boolean) => void

async function render(text = WORDS, enabled = true): Promise<void> {
  if (root == null) {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(
      <UndoTicker
        text={text}
        enabled={enabled}
        style={{ fontSize: 12 }}
        testID="ticker"
      />
    )
  })
}

const part = (testID: string): HTMLElement =>
  host.querySelector<HTMLElement>(`[data-testid="${testID}"]`)!

async function measure(width: number, content: number): Promise<void> {
  for (const [node, value] of [
    [part('ticker-viewport'), width],
    [part('ticker-motion').parentElement!, content]
  ] as const)
    await act(async () => {
      ;(
        node as HTMLElement & { __reactLayoutHandler: (event: unknown) => void }
      ).__reactLayoutHandler({
        nativeEvent: { layout: { x: 0, y: 0, width: value, height: 16 } }
      })
    })
}

/** How far the words stand from their start. */
function at(): number {
  const moved = /translateX\((-?[\d.]+)px\)/.exec(
    part('ticker-motion').style.transform
  )
  return moved == null ? 0 : Number(moved[1])
}

/** Draws a frame `ms` on, and says where the words are in it. */
async function after(ms: number): Promise<number> {
  await clock.frame(ms)
  return at()
}

/** Words 220 px long in 100 px of room, 24 px on their way: a second at 24 px/s. */
async function travel(): Promise<void> {
  await render()
  await measure(100, 220)
  await after(16)
  await after(1000)
  expect(await after(1000)).closeTo(-24, 0.5)
}

describe('undo ticker', () => {
  beforeEach(() => {
    clock = holdClock(Animated)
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
    clock.release()
    AccessibilityInfo.isReduceMotionEnabled = query
    AccessibilityInfo.addEventListener = subscribe
  })

  it('waits, travels at one speed to the end of the words, waits there and starts over', async () => {
    await render()
    await measure(100, 220)
    expect(await after(16)).equals(0)
    expect(await after(900), 'the first pause').equals(0)
    expect(await after(100)).equals(0)
    expect(await after(1000)).closeTo(-24, 0.5)
    expect(await after(1000)).closeTo(-48, 0.5)
    expect(await after(3000), 'the end').equals(-120)
    expect(await after(1900), 'the pause at the end').equals(-120)
    expect(await after(100)).equals(0)
    await after(16)
    expect(await after(900), 'the next pause').equals(0)
    await after(100)
    expect(await after(1000), 'the next pass').closeTo(-24, 0.5)
    expect(host.textContent).equals(WORDS)
  })

  it('stays still when its words fit, or while it is not enabled', async () => {
    await render()
    await measure(220, 100)
    await after(1000)
    expect(await after(2000)).equals(0)
    await render(WORDS, false)
    await measure(100, 220)
    await after(1000)
    expect(await after(2000)).equals(0)
  })

  it('holds its place while it is not enabled, and goes on from there', async () => {
    await travel()
    const held = at()
    await render(WORDS, false)
    expect(at()).equals(held)
    expect(await after(5000)).equals(held)
    await render(WORDS, true)
    expect(at()).equals(held)
    await after(16)
    expect(await after(900), 'a pause first').equals(held)
    await after(100)
    // At the same speed, to the same end.
    expect(await after(1000)).closeTo(held - 24, 0.5)
    expect(await after(3000)).equals(-120)
    await after(2000)
    expect(at()).equals(0)
  })

  it('starts over with other words, other room or Reduce Motion', async () => {
    await travel()
    await render('Another scoring description')
    await after(16)
    expect(at(), 'other words').equals(0)
    await after(1000)
    expect(await after(1000)).closeTo(-24, 0.5)
    await measure(90, 240)
    await after(16)
    expect(at(), 'other room').equals(0)
    await after(1000)
    expect(await after(1000)).closeTo(-24, 0.5)
    await act(async () => {
      reducedChanged(true)
    })
    await after(16)
    expect(at(), 'Reduce Motion').equals(0)
    await after(1000)
    expect(await after(2000)).equals(0)
    await act(async () => {
      reducedChanged(false)
    })
    await after(16)
    await after(1000)
    expect(await after(1000)).closeTo(-24, 0.5)
    await measure(300, 240)
    await after(16)
    expect(await after(3000), 'words that fit').equals(0)
  })

  it('draws no frame while it waits', async () => {
    const draws = globalThis.requestAnimationFrame
    let drawn = 0
    /** How many frames are asked for in a pause of `ms`, and a while after. */
    const framesIn = async (ms: number): Promise<number> => {
      drawn = 0
      await clock.pass(ms)
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 60))
      })
      return drawn
    }
    globalThis.requestAnimationFrame = run => {
      drawn++
      return draws(run)
    }
    try {
      await render()
      await measure(100, 220)
      expect(await framesIn(900), 'the first pause').equals(0)
      await after(100)
      expect(await after(5000)).equals(-120)
      expect(await framesIn(1900), 'the pause at the end').equals(0)
      expect(at()).equals(-120)
      await after(100)
      expect(await framesIn(900), 'the next pause').equals(0)
      await render(WORDS, false)
      expect(await framesIn(5000), 'not enabled').equals(0)
    } finally {
      globalThis.requestAnimationFrame = draws
    }
  })

  it('leaves its travel to the native driver, also from where it was held', async () => {
    const animated = Animated as unknown as {
      timing: (
        value: Animated.Value,
        config: Animated.TimingAnimationConfig
      ) => Animated.CompositeAnimation
    }
    const { timing } = animated
    const travels: Array<{ native: boolean; duration?: number }> = []
    animated.timing = (value, config) => {
      if (config.toValue === -120)
        travels.push({
          native: config.useNativeDriver,
          duration: config.duration
        })
      return timing(value, config)
    }
    try {
      await travel()
      const whole = travels.length
      await render(WORDS, false)
      const held = at()
      await render(WORDS, true)
      await after(16)
      await after(1000)
      expect(whole).greaterThan(0)
      expect(travels.length).greaterThan(whole)
      expect(travels.map(one => one.native)).not.includes(false)
      // At the same 24 px a second over what is left.
      expect(
        travels.some(
          one => Math.abs(one.duration! - (120 + held) / 0.024) < 0.01
        ),
        JSON.stringify(travels)
      ).equals(true)
    } finally {
      animated.timing = timing
    }
  })

  it('goes on from its place though the phone answers late where that is, and not once it is held again', async () => {
    const prototype = Animated.Value.prototype
    const stop = prototype.stopAnimation
    const late: Array<() => void> = []
    prototype.stopAnimation = function (
      this: Animated.Value,
      answer?: (value: number) => void
    ) {
      stop.call(
        this,
        answer == null
          ? undefined
          : value => {
              late.push(() => {
                answer(value)
              })
            }
      )
    }
    const answers = async (): Promise<void> => {
      await act(async () => {
        for (const answer of late.splice(0)) answer()
      })
    }
    try {
      await travel()
      const held = at()
      await render(WORDS, false)
      await render(WORDS, true)
      await after(16)
      await after(1000)
      expect(late, 'asked where it is').has.length(1)
      await render(WORDS, false)
      await answers()
      expect(await after(3000), 'held again').equals(held)
      await render(WORDS, true)
      await after(16)
      await after(1000)
      await answers()
      expect(await after(1000)).closeTo(held - 24, 0.5)
    } finally {
      prototype.stopAnimation = stop
    }
  })

  it('stops when its control unmounts', async () => {
    await travel()
    const motion = part('ticker-motion')
    const held = motion.style.transform
    await act(async () => {
      root!.unmount()
      root = undefined
    })
    await clock.frame(1000)
    expect(motion.style.transform).equals(held)
  })
})
