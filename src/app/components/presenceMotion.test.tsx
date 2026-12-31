import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import Animated, {
  type AnimationObject,
  type EasingFunctionFactory,
  FadeIn,
  ReduceMotion,
  useAnimatedStyle
} from 'react-native-reanimated'

import { steadily } from '../../test/steadyClock'
import { byTestId, render, rerender, unmount } from '../../test/tessTestKit'
import {
  END_SLIDE,
  FADE_EASE,
  FADE_IN,
  FADE_OUT,
  useEasedValue
} from './presenceMotion'

describe('a shade that eases where it stands', () => {
  let reached: Array<[number, number]> = []
  const shade = (): number =>
    Number(getComputedStyle(byTestId('shade')!).opacity)

  function Shade({
    to,
    frames
  }: {
    to: number
    frames: number
  }): React.ReactElement {
    const value = useEasedValue(to, frames, end => {
      reached.push([end, shade()])
    })
    const style = useAnimatedStyle(() => ({ opacity: value.value }))
    return <Animated.View testID="shade" style={style} />
  }

  const wait = async (ms: number): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  }

  afterEach(async () => {
    reached = []
    await unmount()
  })

  for (const frames of [0, 4])
    it(
      `tells the end once it has reached it, and none it turned back from, after ${frames} frames’ wait`,
      steadily(async () => {
        await render(<Shade to={1} frames={frames} />)
        await rerender(<Shade to={0} frames={frames} />)
        await wait(frames * 17 + 60)
        // On its way, neither where it was nor where it goes.
        expect(shade()).within(0.01, 0.99)
        expect(reached).deep.equals([])
        await rerender(<Shade to={1} frames={frames} />)
        await wait(800)
        expect(reached.map(([end]) => end)).deep.equals([1])
        await rerender(<Shade to={0} frames={frames} />)
        await wait(800)
        expect(reached.map(([end]) => end)).deep.equals([1, 0])
        expect(reached[1][1]).lessThan(0.05)
      })
    )

  it('stops where it is turned back, near its end too, and tells only the other', async () => {
    await render(<Shade to={1} frames={4} />)
    await rerender(<Shade to={0} frames={4} />)
    // Within a few frames of its end.
    while (shade() > 0.03) await wait(8)
    await rerender(<Shade to={1} frames={4} />)
    await wait(40)
    const stood = shade()
    for (let look = 0; look < 80; look++) {
      expect(shade()).greaterThanOrEqual(stood)
      await wait(8)
    }
    expect(shade()).equals(1)
    expect(reached.map(([end]) => end)).deep.equals([1])
  })

  it('waits with its end for a phone that is slow to begin', async () => {
    const { requestAnimationFrame: ask, cancelAnimationFrame: cancel } =
      globalThis
    let queued: FrameRequestCallback[] = []
    await render(<Shade to={1} frames={4} />)
    await wait(40)
    globalThis.requestAnimationFrame = run => queued.push(run)
    globalThis.cancelAnimationFrame = () => {}
    try {
      await rerender(<Shade to={0} frames={4} />)
      for (let frame = 0; frame < 4; frame++) {
        await wait(150)
        expect(shade()).equals(1)
        expect(reached).deep.equals([])
        const due = queued
        queued = []
        await act(async () => {
          for (const run of due) run(performance.now())
        })
      }
    } finally {
      globalThis.requestAnimationFrame = ask
      globalThis.cancelAnimationFrame = cancel
    }
    // The fade it began goes on by the page's own frames.
    for (const run of queued) ask(run)
    await wait(800)
    expect(reached.map(([end]) => end)).deep.equals([0])
    expect(shade()).equals(0)
  })
})

describe('the fades of what comes and goes in place', () => {
  it('carry the app’s own fade curve to the browser, both ways', () => {
    for (const fade of [FADE_IN, FADE_OUT]) {
      const curve = (fade.easingV as EasingFunctionFactory).factory()
      for (let part = 0; part <= 20; part++)
        expect(curve(part / 20)).closeTo(FADE_EASE(part / 20), 0.001)
    }
  })

  // The phones' `FADE_IN` is given no curve (`presenceMotion.native.test.ts`),
  // so this is the one Reanimated falls to there. `FADE_OUT` takes
  // `ENDS_EARLY`, whose own test is in `Reveal.test.tsx`.
  const phones = [{ way: 'in', Fade: FadeIn, ms: 160, from: 0, to: 1 }]
  for (const { way, Fade, ms, from, to } of phones)
    it(`slow to a stop on a phone, which keeps Reanimated’s own curve: ${way}`, () => {
      const drawn = Fade.duration(ms).reduceMotion(ReduceMotion.Never).build()
      const { animations } = (
        drawn as unknown as () => {
          animations: { opacity: AnimationObject<number> }
        }
      )()
      const { opacity } = animations
      opacity.onStart(opacity, from, 0, null)
      const places = [from]
      const FRAMES = 12
      for (let frame = 1; frame <= FRAMES; frame++) {
        const over = opacity.onFrame(opacity, (frame * ms) / FRAMES)
        expect(over).equals(frame === FRAMES)
        places.push(opacity.current!)
      }
      expect(places[FRAMES]).equals(to)
      for (const place of places) expect(place).within(0, 1)
      const steps = places.slice(1).map((at, i) => Math.abs(at - places[i]))
      for (let step = FRAMES / 2 + 1; step < FRAMES; step++)
        expect(steps[step]).lessThan(steps[step - 1])
    })
})

describe('a view held to its end edge, on a phone', () => {
  /** Where its end edge stands at the slide's start, half way and at its end. */
  const edges = (
    from: { x: number; width: number },
    to: { x: number; width: number }
  ): number[] => {
    const slide = END_SLIDE.build() as unknown as (values: object) => {
      initialValues: Record<'originX' | 'originY' | 'width' | 'height', number>
      animations: Record<'originX' | 'originY', AnimationObject<number>>
    }
    const { initialValues: start, animations } = slide({
      currentOriginX: from.x,
      currentOriginY: 4,
      currentWidth: from.width,
      currentHeight: 20,
      targetOriginX: to.x,
      targetOriginY: 4,
      targetWidth: to.width,
      targetHeight: 22
    })
    // Its size is the new one at once, and is not eased.
    expect([start.width, start.height]).deep.equals([to.width, 22])
    expect(Object.keys(animations)).deep.equals(['originX', 'originY'])
    const { originX } = animations
    originX.onStart(originX, start.originX, 0, null)
    return [
      start.originX,
      ...[100, 200].map(at => {
        originX.onFrame(originX, at)
        return originX.current!
      })
    ].map(left => left + to.width)
  }

  it('does not move as its words change their width, wider or narrower', () => {
    const final = { x: 223, width: 48 }
    const inProgress = { x: 182, width: 89 }
    expect(edges(final, inProgress)).deep.equals([271, 271, 271])
    expect(edges(inProgress, final)).deep.equals([271, 271, 271])
  })

  it('slides from where that edge stood as something comes beside it', () => {
    for (const was of [48, 89]) {
      const [start, half, end] = edges(
        { x: 319 - was, width: was },
        { x: 182, width: 89 }
      )
      expect([start, end]).deep.equals([319, 271])
      expect(half).within(271, 300)
    }
  })
})
