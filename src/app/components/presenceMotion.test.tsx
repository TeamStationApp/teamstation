import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import Animated, { useAnimatedStyle } from 'react-native-reanimated'

import { byTestId, render, rerender, unmount } from '../../test/tessTestKit'
import { useEasedValue } from './presenceMotion'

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
    it(`tells the end once it has reached it, and none it turned back from, after ${frames} frames’ wait`, async () => {
      await render(<Shade to={1} frames={frames} />)
      await rerender(<Shade to={0} frames={frames} />)
      await wait(frames * 17 + 60)
      expect(shade()).greaterThan(0)
      expect(reached).deep.equals([])
      await rerender(<Shade to={1} frames={frames} />)
      await wait(800)
      expect(reached.map(([end]) => end)).deep.equals([1])
      await rerender(<Shade to={0} frames={frames} />)
      await wait(800)
      expect(reached.map(([end]) => end)).deep.equals([1, 0])
      expect(reached[1][1]).lessThan(0.05)
    })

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
