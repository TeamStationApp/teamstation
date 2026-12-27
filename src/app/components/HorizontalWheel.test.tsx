import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'
import { Pressable, Text } from 'react-native'
import { PointerType } from 'react-native-gesture-handler'

import {
  click,
  mountAssessment,
  nativeProp
} from '../../test/assessmentUiHarness'
import {
  FRAME_MS,
  type FrameClock,
  installFrameClock
} from '../../test/frameClock'
import { Wheel } from './Wheel'
import { WHEEL_PITCH } from './wheelTouch'

let close: (() => Promise<void>) | undefined
let restoreWidth: (() => void) | undefined
let clock: FrameClock
const vibrate = Object.getOwnPropertyDescriptor(navigator, 'vibrate')
/**
 * The wheel's frames, dates and timers move only when a test turns them, so a
 * busy machine neither drops a frame nor runs past the end of a glide.
 */
beforeEach(() => {
  clock = installFrameClock(performance.now())
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
})
afterEach(async () => {
  try {
    await close?.()
    // Reanimated lets go of an unmounted view on the frames that follow.
    await frame()
    await frame()
  } finally {
    mock.timers.reset()
    clock.restore()
    close = undefined
    restoreWidth?.()
    restoreWidth = undefined
    if (vibrate == null) delete (navigator as Partial<Navigator>).vibrate
    else Object.defineProperty(navigator, 'vibrate', vibrate)
  }
})

/**
 * Draws one frame, after `dropped` ms in which none was. Each has an `act` of
 * its own: what a frame hands to the JS thread runs before the next one.
 */
async function frame(dropped = 0): Promise<void> {
  await act(async () => {
    clock.stall(dropped)
    clock.advance(FRAME_MS)
    mock.timers.tick(dropped + FRAME_MS)
  })
}
/** Draws frames until at least `ms` have gone by. */
async function wait(ms: number): Promise<void> {
  for (let gone = 0; gone < ms; gone += FRAME_MS) await frame()
}

/** Sizes the window, as `useWindowDimensions` reads it. */
function windowWidth(width: number): void {
  restoreWidth?.()
  const old = Object.getOwnPropertyDescriptor(
    document.documentElement,
    'clientWidth'
  )
  Object.defineProperty(document.documentElement, 'clientWidth', {
    configurable: true,
    get: () => width
  })
  window.dispatchEvent(new window.Event('resize'))
  restoreWidth = () => {
    if (old != null)
      Object.defineProperty(document.documentElement, 'clientWidth', old)
    else
      delete (document.documentElement as unknown as Record<string, unknown>)
        .clientWidth
    window.dispatchEvent(new window.Event('resize'))
  }
}

interface Mounted {
  writes: number[]
  opened: () => number
}
/** A wheel over 0–20 holding its value, at a window `width` wide. */
async function mount(start = 5, width = 1440): Promise<Mounted> {
  windowWidth(width)
  const writes: number[] = []
  let opened = 0
  function Held(): React.ReactElement {
    const [index, setIndex] = useState(start)
    return (
      <Wheel
        orientation="horizontal"
        label="Arm for Ted"
        index={index}
        maximumIndex={20}
        format={i => (i === 0 ? 'N/A' : String(i))}
        onChange={next => {
          writes.push(next)
          setIndex(next)
        }}
        onActivate={() => {
          opened++
        }}
      />
    )
  }
  close = await mountAssessment(<Held />)
  // Reanimated starts a view's mappers on the frame after its mount.
  await frame()
  return { writes, opened: () => opened }
}
/**
 * The on-screen step between numbers: half the logical `WHEEL_PITCH` that
 * the offset and snapping keep. A seven-number wheel is 140 points wide, its
 * centre at 70.
 */
const STEP = WHEEL_PITCH / 2
const CENTRE = 70
const wheel = (): HTMLElement =>
  document.querySelector<HTMLElement>('[aria-label="Arm for Ted"]')!
const number = (i: number): HTMLElement =>
  document.querySelector<HTMLElement>(`[data-testid="wheel-number-${i}"]`)!
type Handler = (event: Record<string, unknown>) => void
/** The pan's callbacks, as gesture handler calls them for a touch. */
async function pan(
  name: 'onBegin' | 'onActivate' | 'onUpdate' | 'onDeactivate' | 'onFinalize',
  event: Record<string, unknown>
): Promise<void> {
  const config = nativeProp<{ config: Record<string, Handler> }>(
    wheel(),
    'gesture'
  ).config
  await act(async () => {
    config[name]({
      x: CENTRE,
      y: 24,
      velocityX: 0,
      canceled: false,
      pointerType: PointerType.TOUCH,
      ...event
    })
  })
}
/** A finger down at `from`, dragged sideways to `to`, let go at `velocityX`. */
async function flick(
  from: number,
  to: number,
  velocityX: number
): Promise<void> {
  await pan('onBegin', { x: from })
  await pan('onActivate', { x: to })
  await pan('onUpdate', { x: to })
  await pan('onDeactivate', { x: to, velocityX })
  await pan('onFinalize', { x: to, canceled: false })
}
/** How each number on show is drawn: `resting` or `animated`. */
const drawn = (): string[] =>
  [
    ...document.querySelectorAll<HTMLElement>('[data-testid^="wheel-number-"]')
  ].map(node => node.dataset.wheelNumber ?? '')
/** The strip that carries the numbers. */
const strip = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('[data-testid="wheel-strip"]')
/** How far a view's own transform moves it sideways, in points. */
function translateOf(node: HTMLElement | null): number {
  const found = /translateX\((-?[\d.]+)px\)/.exec(node?.style.transform ?? '')
  return found == null ? 0 : Number(found[1])
}
/** A number's place in the strip, which never follows the offset itself. */
const placeInStrip = (i: number): number => translateOf(number(i))
/** Each number's place from the centre, in points: the strip's and its own. */
function placeOf(i: number): number {
  return translateOf(strip()) + placeInStrip(i)
}
/** Draws frames until `done`, or until `ms` have gone by. */
async function until(done: () => boolean, ms = 3000): Promise<void> {
  const end = clock.now() + ms
  while (!done() && clock.now() < end) await frame()
}

describe('horizontal wheel', () => {
  it('draws its numbers 20 points apart, half the 40-point pitch, seven wide from 320 pt up, and five below', async () => {
    expect(STEP).eq(20)
    for (const width of [320, 768, 1440]) {
      await mount(5, width)
      expect(wheel().style.width, String(width)).eq('140px')
      for (const i of [2, 4, 5, 6, 8]) expect(placeOf(i)).eq((i - 5) * STEP)
      await close!()
      close = undefined
    }
    await mount(5, 300)
    expect(wheel().style.width).eq('100px')
    expect(placeOf(7)).eq(2 * STEP)
  })
  it('draws the centre number at full size, and each further one smaller, dimmed toward the edge', async () => {
    await mount(5)
    const look = (i: number): [number, number] => [
      Number(/scale\(([\d.]+)\)/.exec(number(i).style.transform)![1]),
      Number(number(i).style.opacity)
    ]
    // `numberScale`: 1 at the centre, halved by two numbers out, and 15%
    // smaller again for each number, compounding.
    const numberScale = (d: number): number =>
      (1 / (1 + 0.5 * d)) * Math.pow(0.85, d)
    expect(look(5)).deep.eq([1, 1])
    const [scale, opacity] = look(6)
    expect(scale).closeTo(numberScale(1), 1e-6)
    expect(scale).closeTo(0.85 / 1.5, 1e-6)
    expect(opacity).closeTo(1 - 0.65 / 3, 1e-6)
    expect(look(4)).deep.eq(look(6))
    expect(look(7)[0]).closeTo(numberScale(2), 1e-6)
    expect(look(8)[0]).closeTo(numberScale(3), 1e-6)
    expect(look(8)[1]).closeTo(0.35, 1e-6)
    // Each number out is smaller than the one before it.
    const scales = [5, 6, 7, 8].map(i => look(i)[0])
    for (let at = 1; at < scales.length; at++)
      expect(scales[at]).lessThan(scales[at - 1])
    // The one in the centre is drawn as the current value.
    expect(number(5).textContent).eq('5')
  })
  it('follows a drag, coasts a flick on to the projected number and commits once at rest', async () => {
    const ticks: number[] = []
    Object.defineProperty(navigator, 'vibrate', {
      configurable: true,
      value: (ms: number) => ticks.push(ms)
    })
    const { writes } = await mount(5)
    await pan('onBegin', { x: CENTRE })
    await pan('onActivate', { x: CENTRE - 10 })
    await pan('onUpdate', { x: CENTRE - 20 })
    await wait(30)
    // One step of the finger is one number.
    expect(placeOf(6)).eq(0)
    // 200 points a second, 400 in the offset's units, carries 200 of them:
    // five more numbers.
    await pan('onDeactivate', { x: CENTRE - 20, velocityX: -200 })
    await pan('onFinalize', { x: CENTRE - 20 })
    await wait(100)
    expect(writes).deep.eq([])
    // Coasting: past 6, short of 11.
    expect(placeOf(6)).lessThan(0)
    expect(placeOf(11)).greaterThan(0)
    await until(() => writes.length > 0)
    expect(writes).deep.eq([11])
    expect(placeOf(11)).eq(0)
    // A tick for each number passed: 6 under the finger, then 7 to 11.
    expect(ticks).deep.eq([8, 8, 8, 8, 8, 8])
    await wait(200)
    expect(writes).deep.eq([11])
  })
  it('commits the projected number once when frames are dropped', async () => {
    const ticks: number[] = []
    Object.defineProperty(navigator, 'vibrate', {
      configurable: true,
      value: (ms: number) => ticks.push(ms)
    })
    const { writes } = await mount(5)
    await flick(CENTRE, CENTRE - 20, -200)
    for (let frames = 0; frames < 30 && writes.length === 0; frames++)
      await frame(80)
    expect(writes).deep.eq([11])
    expect(placeOf(11)).eq(0)
    // A frame ticks once, however many numbers passed since the last one.
    expect(ticks.length).within(1, 5)
    await wait(200)
    expect(writes).deep.eq([11])
  })
  it('scales a drag to WHEEL_PITCH units: each 20 points of finger is one number', async () => {
    const { writes } = await mount(5)
    // 40 points left, released still: two numbers on.
    await flick(CENTRE, CENTRE - 2 * STEP, 0)
    await until(() => writes.length > 0)
    expect(writes).deep.eq([7])
    expect(placeOf(7)).eq(0)
    // 20 points right: one number back.
    await flick(CENTRE, CENTRE + STEP, 0)
    await until(() => writes.length > 1)
    expect(writes).deep.eq([7, 6])
    // Under half a step, 9 points, rests where it was.
    await flick(CENTRE, CENTRE - 9, 0)
    await wait(400)
    expect(writes).deep.eq([7, 6])
    expect(placeOf(6)).eq(0)
  })
  it('snaps a slow release to the nearest number and clamps a flick at either end', async () => {
    const { writes } = await mount(5)
    await flick(CENTRE, CENTRE - 12, -25)
    await until(() => writes.length > 0)
    expect(writes).deep.eq([6])
    await flick(CENTRE, CENTRE - 20, -2500)
    await until(() => writes.length > 1)
    expect(writes).deep.eq([6, 20])
    expect(placeOf(20)).eq(0)
    await flick(CENTRE, CENTRE + 130, 2500)
    await until(() => writes.length > 2)
    expect(writes).deep.eq([6, 20, 0])
  })
  it('stretches past an end and settles back without committing', async () => {
    const { writes } = await mount(0)
    await pan('onBegin', { x: 50 })
    await pan('onUpdate', { x: 150 })
    await wait(30)
    // Dragged 100 points past N/A, it moves less than that.
    expect(placeOf(0)).within(1, 99)
    await pan('onDeactivate', { x: 150 })
    await pan('onFinalize', { x: 150 })
    await wait(400)
    expect(placeOf(0)).eq(0)
    expect(writes).deep.eq([])
  })
  it('returns a drag the system cancels to the committed value', async () => {
    const { writes } = await mount(5)
    await pan('onBegin', { x: CENTRE })
    await pan('onUpdate', { x: CENTRE - 40 })
    await pan('onDeactivate', { x: CENTRE - 40, canceled: true })
    await pan('onFinalize', { x: CENTRE - 40, canceled: true })
    await wait(400)
    expect(placeOf(5)).eq(0)
    expect(writes).deep.eq([])
  })
  it('opens entry on a 100 ms stationary hold on the centre only', async () => {
    const { writes, opened } = await mount(5)
    await pan('onBegin', {})
    await pan('onFinalize', { canceled: true })
    expect(opened()).eq(0)
    await pan('onBegin', {})
    await wait(110)
    await pan('onFinalize', { y: 40, canceled: true })
    expect(opened()).eq(0)
    // Outside the centre's target, a hold is a tap on 6.
    await pan('onBegin', { x: CENTRE + 17.5 })
    await wait(110)
    await pan('onFinalize', { x: CENTRE + 17.5, canceled: true })
    expect(opened()).eq(0)
    await wait(400)
    await pan('onBegin', {})
    await wait(110)
    await pan('onFinalize', { x: CENTRE + 1, y: 25, canceled: true })
    expect(opened()).eq(1)
    expect(writes).deep.eq([6])
  })
  it('takes a hold as the centre within STEP * 0.75, 15 points, either side', async () => {
    const { writes, opened } = await mount(5)
    for (const x of [CENTRE + 14, CENTRE - 14]) {
      await pan('onBegin', { x })
      await wait(110)
      await pan('onFinalize', { x, canceled: true })
    }
    expect(opened()).eq(2)
    expect(writes).deep.eq([])
    // Just past it, the hold is a tap that glides the next number in.
    await pan('onBegin', { x: CENTRE + STEP * 0.75 + 1 })
    await wait(110)
    await pan('onFinalize', { x: CENTRE + STEP * 0.75 + 1, canceled: true })
    expect(opened()).eq(2)
    await until(() => writes.length > 0)
    expect(writes).deep.eq([6])
  })
  it('glides a tapped side number to the centre and commits it', async () => {
    const { writes } = await mount(5)
    // 42.5 points right of the centre: 2.1 steps, so 7.
    await pan('onBegin', { x: CENTRE + 42.5 })
    await pan('onFinalize', { x: CENTRE + 42.5, canceled: true })
    expect(writes).deep.eq([])
    await until(() => writes.length > 0)
    expect(writes).deep.eq([7])
    await pan('onBegin', { x: CENTRE - 55 })
    await pan('onFinalize', { x: CENTRE - 55, canceled: true })
    await until(() => writes.length > 1)
    expect(writes).deep.eq([7, 4])
  })
  it('leaves the number as it is on a quick tap inside the highlighted box, either side', async () => {
    const tap = async (x: number): Promise<void> => {
      await pan('onBegin', { x })
      await pan('onFinalize', { x, canceled: true })
    }
    // The middle of the scale, its first number and its last.
    for (const start of [5, 0, 20]) {
      const { writes, opened } = await mount(start)
      for (const out of [0, 9, 11, 14, 15]) {
        for (const x of [CENTRE + out, CENTRE - out]) {
          await tap(x)
          // Not even a glide: the numbers stay plain, where they were.
          expect(
            drawn().every(kind => kind === 'resting'),
            `${start} at ${x}`
          ).eq(true)
        }
      }
      await wait(300)
      expect(writes, String(start)).deep.eq([])
      expect(opened()).eq(0)
      expect(placeOf(start)).eq(0)
      await close!()
      close = undefined
    }
  })
  it('glides to the neighbour on a quick tap just outside the box, and stays at an end', async () => {
    for (const out of [16, STEP]) {
      for (const [start, side, wanted] of [
        [5, 1, 6],
        [5, -1, 4],
        [0, 1, 1],
        [0, -1, 0],
        [20, -1, 19],
        [20, 1, 20]
      ]) {
        const { writes } = await mount(start)
        const x = CENTRE + side * out
        await pan('onBegin', { x })
        await pan('onFinalize', { x, canceled: true })
        await wait(400)
        expect(writes, `${start} at ${x}`).deep.eq(
          wanted === start ? [] : [wanted]
        )
        expect(placeOf(wanted)).eq(0)
        await close!()
        close = undefined
      }
    }
  })
  it('rests a moving wheel on its nearest number on a quick tap, in the box or outside it', async () => {
    for (const out of [0, 9, 11, 14, 16, 20]) {
      const { writes, opened } = await mount(5)
      await flick(CENTRE, CENTRE - 20, -1500)
      await wait(60)
      await pan('onBegin', { x: CENTRE + out })
      await wait(30)
      // Where the touch stopped it, whatever the tap's own place.
      const nearest = [...Array(21).keys()].find(
        i => number(i) != null && Math.abs(placeOf(i)) <= STEP / 2
      )
      await pan('onFinalize', { x: CENTRE + out, canceled: true })
      await until(() => writes.length > 0)
      await wait(300)
      expect(writes, String(out)).deep.eq([nearest])
      expect(opened()).eq(0)
      await close!()
      close = undefined
    }
  })
  it('stops a coasting wheel on a touch and rests it on the nearest number', async () => {
    const { writes, opened } = await mount(5)
    await flick(CENTRE, CENTRE - 20, -1500)
    await wait(60)
    await pan('onBegin', { x: CENTRE + 42.5 })
    await wait(110)
    await pan('onFinalize', { x: CENTRE + 42.5, canceled: true })
    await until(() => writes.length > 0)
    expect(writes).length(1)
    expect(writes[0]).within(7, 19)
    expect(placeOf(writes[0])).eq(0)
    expect(opened()).eq(0)
    // One stopped by a scroll of the list rests the same way.
    await flick(CENTRE, CENTRE + 20, 1500)
    await wait(60)
    await pan('onBegin', {})
    await pan('onFinalize', { y: 70, canceled: true })
    await until(() => writes.length > 1)
    expect(writes[1]).below(writes[0])
  })
  it('steps by one from the keyboard and assistive technology', async () => {
    const { writes, opened } = await mount(5)
    const key = async (name: string): Promise<void> => {
      await act(async () => {
        wheel().dispatchEvent(
          new window.KeyboardEvent('keydown', { bubbles: true, key: name })
        )
      })
    }
    const action = async (actionName: string): Promise<void> => {
      await act(async () => {
        nativeProp<(e: unknown) => void>(
          wheel(),
          'onAccessibilityAction'
        )({
          nativeEvent: { actionName }
        })
      })
    }
    await key('ArrowRight')
    await key('ArrowLeft')
    await key('ArrowLeft')
    await action('increment')
    await action('decrement')
    expect(writes).deep.eq([6, 5, 4, 5, 4])
    await key('End')
    await key('ArrowRight')
    await key('Home')
    await key('ArrowLeft')
    expect(writes).deep.eq([6, 5, 4, 5, 4, 20, 0])
    await key('Enter')
    await action('activate')
    expect(opened()).eq(2)
    // Gesture handler's own press for Enter leaves the wheel to its keys.
    await pan('onBegin', { pointerType: PointerType.KEY })
    await wait(110)
    await pan('onFinalize', { pointerType: PointerType.KEY, canceled: true })
    expect(opened()).eq(2)
    // The wheel glides to a value stepped from outside, without committing it.
    await wait(400)
    expect(placeOf(0)).eq(0)
    expect(writes).length(7)
  })
  it('leaves a vertical drag to the list', async () => {
    const { writes, opened } = await mount(5)
    const config = nativeProp<{ config: Record<string, unknown> }>(
      wheel(),
      'gesture'
    ).config
    expect([config.failOffsetYStart, config.failOffsetYEnd]).deep.eq([-8, 8])
    expect([config.activeOffsetXStart, config.activeOffsetXEnd]).deep.eq([
      -8, 8
    ])
    expect(nativeProp(wheel(), 'touchAction')).eq('pan-y')
    // The pan fails on the vertical move; nothing turns or opens.
    await pan('onBegin', {})
    await wait(110)
    await pan('onFinalize', { x: CENTRE + 1, y: 70, canceled: true })
    await wait(300)
    expect(placeOf(5)).eq(0)
    expect(writes).deep.eq([])
    expect(opened()).eq(0)
    const vertical = new window.WheelEvent('wheel', {
      deltaY: 30,
      deltaX: 2,
      bubbles: true,
      cancelable: true
    })
    wheel().dispatchEvent(vertical)
    expect(vertical.defaultPrevented).eq(false)
  })
  it('commits a released choice when the wheel goes away while still gliding', async () => {
    windowWidth(1440)
    const writes: number[] = []
    function Filtered(): React.ReactElement {
      const [index, setIndex] = useState(5)
      const [shown, setShown] = useState(true)
      return (
        <>
          {shown && (
            <Wheel
              orientation="horizontal"
              label="Arm for Ted"
              index={index}
              maximumIndex={20}
              format={String}
              onChange={next => {
                writes.push(next)
                setIndex(next)
              }}
              onActivate={() => {}}
            />
          )}
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setShown(false)
            }}
          >
            <Text>Hide</Text>
          </Pressable>
          <Text testID="held">{'held ' + index}</Text>
        </>
      )
    }
    close = await mountAssessment(<Filtered />)
    // Released toward 11, as in the coast above, and taken away mid-coast.
    await pan('onBegin', { x: CENTRE })
    await pan('onUpdate', { x: CENTRE - 20 })
    await pan('onDeactivate', { x: CENTRE - 20, velocityX: -200 })
    await pan('onFinalize', { x: CENTRE - 20 })
    await wait(30)
    expect(writes).deep.eq([])
    await click('Hide')
    expect(wheel()).eq(null)
    expect(writes).deep.eq([11])
    expect(document.querySelector('[data-testid="held"]')?.textContent).eq(
      'held 11'
    )
    await close()
    close = undefined
    // One the touch never released saves nothing when it goes.
    const held = await mount(5)
    await pan('onBegin', { x: CENTRE })
    await pan('onUpdate', { x: CENTRE - 20 })
    await close!()
    close = undefined
    expect(held.writes).deep.eq([])
  })
  it('keeps one gesture across renders and leaves the drag to the UI thread', async () => {
    const { writes } = await mount(5)
    const gesture = (): { config: Record<string, unknown> } =>
      nativeProp(wheel(), 'gesture')
    const first = gesture()
    // Neither the JS thread nor a reconfigured gesture between the finger
    // and the numbers.
    expect(first.config.runOnJS).not.eq(true)
    // A render of the wheel, and one per number the drag crosses.
    await act(async () => {
      wheel().dispatchEvent(
        new window.KeyboardEvent('keydown', { bubbles: true, key: 'End' })
      )
    })
    expect(writes).deep.eq([20])
    await wait(400)
    // 60 points right: three numbers back.
    await pan('onBegin', { x: CENTRE })
    await pan('onUpdate', { x: CENTRE + 60 })
    await wait(30)
    expect(placeOf(17)).eq(0)
    expect(gesture().config).eq(first.config)
  })
  it('draws plain numbers at rest and animated ones only from a drag until the wheel settles', async () => {
    const { writes } = await mount(5)
    const look = (i: number): number[] => [
      placeOf(i),
      Number(/scale\(([\d.]+)\)/.exec(number(i).style.transform)![1]),
      Number(number(i).style.opacity)
    ]
    const shown = [2, 3, 4, 5, 6, 7, 8]
    expect(drawn().length).greaterThan(0)
    expect(drawn().every(kind => kind === 'resting')).eq(true)
    const resting = shown.map(look)
    // A finger down alone leaves them plain, where they were.
    await pan('onBegin', { x: CENTRE })
    expect(drawn().every(kind => kind === 'resting')).eq(true)
    expect(shown.map(look)).deep.eq(resting)
    // The pan's activation swaps in the animated numbers; they stay through
    // the drag and the coast, and go once it rests.
    await pan('onActivate', { x: CENTRE - 20 })
    expect(drawn().every(kind => kind === 'animated')).eq(true)
    await pan('onUpdate', { x: CENTRE - 20 })
    await pan('onDeactivate', { x: CENTRE - 20, velocityX: -200 })
    await pan('onFinalize', { x: CENTRE - 20 })
    await wait(30)
    expect(drawn().every(kind => kind === 'animated')).eq(true)
    await until(() => writes.length > 0)
    await until(() => drawn().every(kind => kind === 'resting'))
    expect(writes).deep.eq([11])
    expect(drawn().every(kind => kind === 'resting')).eq(true)
    expect(placeOf(11)).eq(0)
    expect(placeOf(12)).eq(STEP)
    // A touch that only opens entry rests again at once, where it was.
    await pan('onBegin', {})
    await wait(110)
    await pan('onFinalize', { x: CENTRE + 1, y: 25, canceled: true })
    expect(drawn().every(kind => kind === 'resting')).eq(true)
    expect(placeOf(11)).eq(0)
    // A step from outside glides animated, from the plain look, and rests.
    await act(async () => {
      wheel().dispatchEvent(
        new window.KeyboardEvent('keydown', {
          bubbles: true,
          key: 'ArrowRight'
        })
      )
    })
    expect(drawn().every(kind => kind === 'animated')).eq(true)
    expect(placeOf(11)).within(-STEP, 0)
    await wait(400)
    expect(drawn().every(kind => kind === 'resting')).eq(true)
    expect(placeOf(12)).eq(0)
    expect(writes).deep.eq([11, 12])
  })
  it('never swaps the numbers for a tap or a scroll of the list that starts on the wheel', async () => {
    const { writes, opened } = await mount(5)
    const plain = (): boolean =>
      drawn().length > 0 && drawn().every(kind => kind === 'resting')
    // A scroll of the list: the pan begins, then fails on the vertical move.
    await pan('onBegin', {})
    expect(plain()).eq(true)
    await wait(30)
    await pan('onFinalize', { x: CENTRE + 1, y: 70, canceled: true })
    await wait(30)
    expect(plain()).eq(true)
    // A touch that only finds the wheel never slides its strip either.
    expect(strip()!.style.transform).eq('')
    // A quick tap on the centre number leaves it where it is, drawn plain.
    await pan('onBegin', {})
    await pan('onFinalize', { canceled: true })
    expect(plain()).eq(true)
    expect(writes).deep.eq([])
    // A hold on the centre opens entry without a swap.
    await pan('onBegin', {})
    await wait(110)
    expect(plain()).eq(true)
    await pan('onFinalize', { x: CENTRE + 1, y: 25, canceled: true })
    expect(opened()).eq(1)
    expect(plain()).eq(true)
    // A tap on a side number stays plain until the lift glides the wheel.
    await pan('onBegin', { x: CENTRE + 42.5 })
    expect(plain()).eq(true)
    await pan('onFinalize', { x: CENTRE + 42.5, canceled: true })
    expect(drawn().every(kind => kind === 'animated')).eq(true)
    await until(() => writes.length > 0 && plain())
    expect(writes).deep.eq([7])
    expect(placeOf(7)).eq(0)
  })
  it('slides the resting numbers with the finger until the animated ones take over where they are', async () => {
    await mount(5)
    const config = nativeProp<{ config: Record<string, Handler> }>(
      wheel(),
      'gesture'
    ).config
    await pan('onBegin', { x: CENTRE })
    // The UI thread's frame: Reanimated's mappers, which draw the offset.
    const runMappers = (globalThis as { __mapperRun?: () => void }).__mapperRun
    expect(runMappers).a('function')
    // Hold the JS thread: keep every microtask the activation queues, the
    // wake among them, and run the UI thread's frame before it reaches React.
    // Reanimated runs the mappers at once or queues a run, depending on its
    // test mode and on whether one is pending, so the count is not fixed.
    const held: Array<() => void> = []
    const queue = globalThis.queueMicrotask
    globalThis.queueMicrotask = task => {
      held.push(task)
    }
    try {
      config.onActivate({
        x: CENTRE - 20,
        y: 24,
        velocityX: 0,
        canceled: false,
        pointerType: PointerType.TOUCH
      })
      // The drag asked the JS thread to wake the wheel; that wake is held.
      expect(held.length).greaterThan(0)
      runMappers!()
    } finally {
      globalThis.queueMicrotask = queue
    }
    // The finger moved 20 points, one step: the plain numbers went with it.
    expect(drawn().every(kind => kind === 'resting')).eq(true)
    const sliding = strip()
    expect(sliding!.style.transform).eq('translateX(-20px)')
    expect(placeInStrip(6)).eq(STEP)
    expect(placeOf(6)).eq(0)
    // The JS thread catches up: the animated numbers come in inside the same
    // strip, each where the plain one was, with 6 now in the centre.
    await act(async () => {
      for (const task of held.splice(0)) task()
    })
    expect(strip()).eq(sliding)
    expect(sliding!.style.transform).eq('translateX(-20px)')
    expect(drawn().every(kind => kind === 'animated')).eq(true)
    for (const i of [3, 4, 5, 6, 7, 8, 9]) {
      expect(placeInStrip(i)).eq((i - 5) * STEP)
      expect(placeOf(i)).eq((i - 6) * STEP)
    }
    await pan('onDeactivate', { x: CENTRE - 20, velocityX: 0 })
    await pan('onFinalize', { x: CENTRE - 20 })
  })
  it('draws the moving numbers inside the strip, each fixed where the wheel last rested', async () => {
    await mount(5)
    const resting = strip()
    await pan('onBegin', { x: CENTRE })
    await pan('onActivate', { x: CENTRE - 20 })
    await pan('onUpdate', { x: CENTRE - 20 })
    await wait(30)
    // Awake, the numbers are animated and still in the strip they rested in.
    expect(strip()).eq(resting)
    expect(drawn().every(kind => kind === 'animated')).eq(true)
    for (const i of [2, 5, 8]) {
      expect(resting!.contains(number(i))).eq(true)
      expect(placeInStrip(i)).eq((i - 5) * STEP)
    }
    expect(translateOf(resting)).eq(-STEP)
    // Further on, only the strip moves; the numbers keep their places in it.
    await pan('onUpdate', { x: CENTRE - 60 })
    await until(() => number(12) != null)
    expect(translateOf(strip())).eq(-3 * STEP)
    for (const i of [5, 8]) expect(placeInStrip(i)).eq((i - 5) * STEP)
    // One that comes in mid-drag, rendered with the offset past 5, is placed
    // from the anchor, not from that offset: 7 steps along the strip.
    expect(strip()!.contains(number(12))).eq(true)
    expect(placeInStrip(12)).eq(7 * STEP)
    expect(placeOf(12)).eq(4 * STEP)
    await pan('onDeactivate', { x: CENTRE - 60, velocityX: 0 })
    await pan('onFinalize', { x: CENTRE - 60 })
  })
  it('keys a new resting strip at each rest, which draws no transform of its own', async () => {
    const { writes } = await mount(5)
    const first = strip()
    // At rest, and on a bare touch, the strip's style is empty.
    expect(first!.style.transform).eq('')
    await pan('onBegin', { x: CENTRE })
    await pan('onFinalize', { x: CENTRE + 1, y: 70, canceled: true })
    await wait(30)
    expect(strip()).eq(first)
    expect(first!.style.transform).eq('')
    // A drag moves this strip, and the rest replaces it with a clean one.
    await flick(CENTRE, CENTRE - 12, -25)
    await until(() => writes.length > 0)
    await until(() => drawn().every(kind => kind === 'resting'))
    expect(writes).deep.eq([6])
    const second = strip()
    expect(second).not.eq(first)
    expect(second!.style.transform).eq('')
    expect(placeInStrip(6)).eq(0)
    expect(placeInStrip(7)).eq(STEP)
    // A glide from outside wakes and rests it too: a new strip again, empty.
    await act(async () => {
      wheel().dispatchEvent(
        new window.KeyboardEvent('keydown', { bubbles: true, key: 'ArrowLeft' })
      )
    })
    expect(strip()).eq(second)
    await until(() => drawn().every(kind => kind === 'resting'))
    await wait(30)
    expect(strip()).not.eq(second)
    expect(strip()!.style.transform).eq('')
    expect(placeOf(5)).eq(0)
    expect(writes).deep.eq([6, 5])
  })
  it('turns with a trackpad swipe and comes to rest once the swipe stops', async () => {
    const { writes } = await mount(5)
    // 42.5 points of swipe, 85 in the offset's units: just past 7.
    for (const deltaX of [15, 15, 12.5]) {
      const swipe = new window.WheelEvent('wheel', {
        deltaX,
        bubbles: true,
        cancelable: true
      })
      await act(async () => {
        wheel().dispatchEvent(swipe)
      })
      expect(swipe.defaultPrevented).eq(true)
    }
    await wait(30)
    expect(placeOf(7)).eq(-2.5)
    expect(writes).deep.eq([])
    await until(() => writes.length > 0)
    expect(writes).deep.eq([7])
    expect(placeOf(7)).eq(0)
  })
})
