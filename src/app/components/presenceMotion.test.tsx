import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Pressable, View } from 'react-native'
import Animated, {
  type AnimationObject,
  type EasingFunctionFactory,
  FadeIn,
  FadeOut,
  ReduceMotion,
  useAnimatedStyle
} from 'react-native-reanimated'

import { steadily } from '../../test/steadyClock'
import { byTestId, render, rerender, unmount } from '../../test/tessTestKit'
import { MoveScope } from './Moved'
import {
  FADE_EASE,
  FADE_IN,
  FADE_OUT,
  FADE_OUT_MS,
  MOVE_FADE,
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

/** A move as the browser plays it, for as long as `progress` says. */
interface Move {
  view: HTMLElement
  animationName: string
  progress: number | null
  /** Its keyframes: where each is, and how much of the view it shows. */
  frames: Array<[offset: number, opacity?: string]>
}

const FADES: Move['frames'] = [
  [0, '1'],
  [0.2, '0'],
  [0.6, '0'],
  [1, '1']
]

describe('a view a move has out of sight, anywhere in the app', () => {
  const undo: Array<() => void> = []
  let root: Root
  let host: HTMLDivElement
  let played: Move[]
  let asked: number
  let looks: FrameRequestCallback[]
  let reads: number

  beforeEach(() => {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    played = []
    asked = 0
    looks = []
    reads = 0
    // As a browser does, each the same object for as long as it plays.
    document.getAnimations = () => {
      asked++
      return played.filter(({ progress }) => progress != null).map(browsers)
    }
    undo.push(() => {
      Reflect.deleteProperty(document, 'getAnimations')
    })
    // Frames come when asked for.
    const { requestAnimationFrame: ask } = globalThis
    globalThis.requestAnimationFrame = callback => looks.push(callback)
    undo.push(() => {
      globalThis.requestAnimationFrame = ask
    })
  })

  afterEach(async () => {
    // Every move over, for the next test.
    for (const move of played) end(move)
    frame()
    for (const put of undo.splice(0).reverse()) put()
    await act(async () => {
      root.unmount()
    })
    host.remove()
  })

  const animations = new WeakMap<Move, Animation>()
  const browsers = (move: Move): Animation => {
    const known = animations.get(move)
    if (known != null) return known
    const animation = {
      animationName: move.animationName,
      effect: {
        target: move.view,
        getComputedTiming: () => {
          reads++
          return { progress: move.progress }
        },
        getKeyframes: () =>
          move.frames.map(([computedOffset, opacity]) => ({
            computedOffset,
            ...(opacity == null ? {} : { opacity })
          }))
      }
    } as unknown as Animation
    animations.set(move, animation)
    return animation
  }
  const find = (testID: string): HTMLElement =>
    host.querySelector<HTMLElement>(`[data-testid="${testID}"]`)!
  const frame = (): void => {
    for (const draw of looks.splice(0)) draw(0)
  }
  const end = (move: Move): void => {
    move.progress = null
  }
  const rows = async (...ids: string[]): Promise<void> => {
    await act(async () => {
      root.render(
        ids.map(id => (
          <View key={id} testID={id}>
            <Pressable
              testID={`${id} button`}
              style={{ pointerEvents: 'auto' }}
            />
          </View>
        ))
      )
    })
  }
  const starts = (
    id: string,
    animationName: string,
    frames: Move['frames'] = FADES
  ): Move => {
    const view = find(id)
    const move: Move = { view, animationName, progress: 0, frames }
    played.push(move)
    const event = new window.Event('animationstart', { bubbles: true })
    view.dispatchEvent(Object.assign(event, { animationName }))
    return move
  }
  /** Whether the view, and what it holds, takes a press. */
  const takes = (id: string): boolean => {
    const [view, button] = [id, `${id} button`].map(
      name => getComputedStyle(find(name)).pointerEvents !== 'none'
    )
    expect(button, `what ${id} holds`).equals(view)
    return view
  }

  it('takes no presses while it is unseen, and takes them after', async () => {
    await rows('a', 'b')
    const move = starts('a', 'REA-LAYOUT-1')
    for (const [progress, pressable] of [
      [0, true],
      [0.19, true],
      [0.2, false],
      [0.4, false],
      [0.6, false],
      [0.61, true],
      [0.9, true]
    ] as const) {
      move.progress = progress
      frame()
      expect(takes('a'), String(progress)).equals(pressable)
      expect(takes('b')).equals(true)
    }
    end(move)
    frame()
    expect(looks).length(0)
  })

  it('takes them again when its move is cut short, or it leaves the page', async () => {
    await rows('a', 'b')
    const cut = starts('a', 'REA-LAYOUT-1')
    const left = starts('b', 'REA-LAYOUT-2')
    cut.progress = left.progress = 0.3
    frame()
    expect([takes('a'), takes('b')]).deep.equals([false, false])
    end(cut)
    frame()
    expect([takes('a'), takes('b')]).deep.equals([true, false])
    const view = find('b')
    await rows('a')
    end(left)
    frame()
    expect(view.hasAttribute('data-unseen')).equals(false)
    expect(looks).length(0)
  })

  it('goes by its latest move, whether that fades or slides', async () => {
    await rows('a')
    const first = starts('a', 'REA-LAYOUT-1')
    first.progress = 0.3
    frame()
    expect(takes('a')).equals(false)
    // The browser drops the first, and tells of the second before a frame.
    end(first)
    const second = starts('a', 'REA-LAYOUT-2')
    second.progress = 0.5
    frame()
    expect(takes('a')).equals(false)
    end(second)
    const slide = starts('a', 'REA-LAYOUT-3', [[0], [1]])
    slide.progress = 0.5
    frame()
    expect(takes('a')).equals(true)
    expect(looks).length(0)
  })

  it('is let be when it slides, fades in, or its fade is no move', async () => {
    await rows('a')
    starts('a', 'REA-LAYOUT-1', [[0], [1]]).progress = 0.5
    starts('a', 'REA-LAYOUT-2', [
      [0, '0'],
      [1, '1']
    ])
    frame()
    expect(takes('a')).equals(true)
    // None to watch: no more looks.
    expect(looks).length(0)
    starts('a', 'FadeIn')
    // An event of the page's own, with no name.
    find('a').dispatchEvent(
      new window.Event('animationstart', { bubbles: true })
    )
    expect(looks).length(0)
    expect(takes('a')).equals(true)
  })

  it('looks at many once a frame, and marks a view only as it turns', async () => {
    const ids = Array.from({ length: 40 }, (_, index) => `row ${index}`)
    await rows(...ids)
    const all = ids.map((id, index) => starts(id, `REA-LAYOUT-${index}`))
    expect(looks).length(1)
    const proto = window.Element.prototype
    const own = Object.getOwnPropertyDescriptor(proto, 'toggleAttribute')!
    let marks = 0
    proto.toggleAttribute = function (...given) {
      // Every move of the frame is read by now.
      expect(reads).equals(ids.length)
      marks++
      return own.value.apply(this, given)
    }
    undo.push(() => {
      Object.defineProperty(proto, 'toggleAttribute', own)
    })
    const marked: number[] = []
    for (const progress of [0.1, 0.3, 0.4, 0.5, 0.7, 0.8]) {
      for (const move of all) move.progress = progress
      reads = marks = 0
      frame()
      expect(looks).length(1)
      marked.push(marks)
    }
    expect(marked).deep.equals([0, 40, 0, 0, 40, 0])
    // The page is asked what moves only in the frame it starts in.
    expect(asked).equals(1)
    reads = 0
  })

  it('covers a view on a `MoveScope`’s page, which sets up no look of its own', async () => {
    const ids = ['a', 'b']
    await act(async () => {
      root.render(
        <MoveScope arrangement="">
          {ids.map(id => (
            <View key={id} testID={id}>
              <Pressable
                testID={`${id} button`}
                style={{ pointerEvents: 'auto' }}
              />
            </View>
          ))}
        </MoveScope>
      )
    })
    const all = ids.map(id => {
      const name = `REA-LAYOUT-${id}`
      find(id).style.animationName = name
      return starts(id, name)
    })
    expect(looks).length(1)
    for (const [progress, pressable] of [
      [0.1, true],
      [0.3, false],
      [0.7, true],
      [0.3, false],
      [null, true]
    ] as const) {
      for (const move of all) move.progress = progress
      frame()
      expect(ids.map(takes), String(progress)).deep.equals([
        pressable,
        pressable
      ])
    }
    expect(looks).length(0)
  })

  it('reads the unseen part from the keyframes a cross-fade really has', async () => {
    let place = 0
    HTMLElement.prototype.getBoundingClientRect = () =>
      new window.DOMRect(0, (place += 50), 300, 40)
    undo.push(() => {
      Reflect.deleteProperty(HTMLElement.prototype, 'getBoundingClientRect')
    })
    for (const drawn of [1, 2])
      await act(async () => {
        root.render(
          <Animated.View
            key="a"
            testID="a"
            layout={MOVE_FADE}
            accessibilityLabel={String(drawn)}
          />
        )
      })
    const { animationName } = find('a').style
    expect(animationName).match(/^REA-LAYOUT/)
    const rule = [...document.styleSheets]
      .flatMap(sheet => [...sheet.cssRules])
      .map(({ cssText }) => cssText)
      .find(text => text.includes(`@keyframes ${animationName} `))!
    const frames = [...rule.matchAll(/(\d+)%\s*\{([^}]*)\}/g)].map(
      ([, offset, style]): [number, string | undefined] => [
        Number(offset) / 100,
        /opacity:\s*([\d.]+)/.exec(style)?.[1]
      ]
    )
    expect(frames.map(([, opacity]) => opacity)).deep.equals([
      '1',
      '0',
      '0',
      '1'
    ])
    const move = starts('a', animationName, frames)
    const view = find('a')
    const unseen = [0.1, 0.2, 0.6, 0.7].map(progress => {
      move.progress = progress
      frame()
      return view.hasAttribute('data-unseen')
    })
    expect(unseen).deep.equals([false, true, true, false])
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

  // The phones' builders are given no curve (`presenceMotion.native.test.ts`),
  // so this is the one Reanimated falls to there.
  const phones = [
    { way: 'in', Fade: FadeIn, ms: 160, from: 0, to: 1 },
    { way: 'out', Fade: FadeOut, ms: FADE_OUT_MS, from: 1, to: 0 }
  ]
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
