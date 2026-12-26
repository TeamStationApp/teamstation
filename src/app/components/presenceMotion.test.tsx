import { expect } from 'chai'
<<<<<<< origin/develop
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
=======
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Pressable, View } from 'react-native'
import Animated from 'react-native-reanimated'

import { MoveScope } from './Moved'
import { CROSS_FADE } from './presenceMotion'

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

  it('gives a view on a `MoveScope`’s page its presses back too, by both its marks', async () => {
    await act(async () => {
      root.render(
        <MoveScope arrangement="">
          <View testID="a">
            <Pressable testID="a button" style={{ pointerEvents: 'auto' }} />
          </View>
        </MoveScope>
      )
    })
    // The page marks its views itself, by a look of its own at each.
    const proto = HTMLElement.prototype
    proto.getAnimations = function (this: HTMLElement) {
      return played.filter(({ view }) => view === this).map(browsers)
    }
    undo.push(() => {
      Reflect.deleteProperty(proto, 'getAnimations')
    })
    const view = find('a')
    view.style.animationName = 'REA-LAYOUT-1'
    const move = starts('a', 'REA-LAYOUT-1')
    const marks = (): string[] =>
      [...view.attributes]
        .map(({ name }) => name)
        .filter(name => /^data-(unseen|out)/.test(name))
        .sort()
    for (const [progress, opacity, marked] of [
      [0.3, '0', ['data-out-of-sight', 'data-unseen']],
      [0.7, '0.25', []],
      [0.3, '0', ['data-out-of-sight', 'data-unseen']],
      [null, '', []]
    ] as const) {
      move.progress = progress
      view.style.opacity = opacity
      frame()
      expect(marks(), String(progress)).deep.equals(marked)
      expect(takes('a')).equals(marked.length === 0)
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
            layout={CROSS_FADE}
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
>>>>>>> paul/schedulingImprovements
  })
})
