/* eslint-disable @typescript-eslint/unbound-method -- Retain accessibility functions for restoration. */
import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo, Platform, Text } from 'react-native'
import {
  type BaseAnimationBuilder,
  LinearTransition
} from 'react-native-reanimated'

import { movesOf } from '../../test/reanimatedMoves'
import { FADE_IN, FADE_OUT, useMovedTransition } from './presenceMotion'
import { type LeavingEntry, Reveal, useLeaving } from './Reveal'

const query = AccessibilityInfo.isReduceMotionEnabled
const subscribe = AccessibilityInfo.addEventListener
let root: Root | undefined
let host: HTMLDivElement

async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

/** Answers Reduce Motion as asked, and lets every view hear it. */
async function prefer(reduced: boolean): Promise<void> {
  AccessibilityInfo.isReduceMotionEnabled = async () => reduced
  AccessibilityInfo.addEventListener = () => ({ remove: () => undefined })
  // The last answer is remembered: a view drawn after this starts from it.
  await render(<Reveal key="settling">{null}</Reveal>)
  await wait(0)
}

async function render(view: React.ReactElement): Promise<void> {
  if (root == null) {
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(view)
  })
}

/** The view that eases, around its children's own. */
function outer(testID = 'r'): HTMLElement | null {
  return host.querySelector(`[data-testid="${testID}"]`)
}

/**
 * Tells the children's own view how tall they laid out: of every view named,
 * in one go, so that they start to move in the same frame.
 */
async function layOut(height: number, ...testIDs: string[]): Promise<void> {
  const inners = (testIDs.length > 0 ? testIDs : ['r']).map(
    testID =>
      outer(testID)!.firstElementChild as HTMLElement & {
        __reactLayoutHandler?: (event: unknown) => void
      }
  )
  await act(async () => {
    for (const inner of inners) {
      inner.__reactLayoutHandler?.({
        nativeEvent: { layout: { x: 0, y: 0, width: 300, height } }
      })
    }
  })
}

/**
 * Has the page lay out the children of each view named (by its test id) at
 * the height given, in the commit that draws them, as a browser does, and as
 * React Native does on the phones; jsdom lays out nothing. Change a height
 * before a render to lay them out anew. The function returned puts jsdom's
 * own back.
 */
function laidOutAsDrawn(heights: Record<string, number>): () => void {
  const proto = window.HTMLElement.prototype
  const parent = Object.getOwnPropertyDescriptor(proto, 'offsetParent')!
  const height = Object.getOwnPropertyDescriptor(proto, 'offsetHeight')!
  const box = Object.getOwnPropertyDescriptor(
    window.Element.prototype,
    'getBoundingClientRect'
  )!
  const sizeOf = (node: HTMLElement): number | undefined =>
    heights[node.parentElement?.dataset.testid ?? '']
  // The view named, and its children's own view, are laid out.
  Object.defineProperty(proto, 'offsetParent', {
    configurable: true,
    get(this: HTMLElement) {
      return sizeOf(this) == null && heights[this.dataset.testid ?? ''] == null
        ? null
        : document.body
    }
  })
  Object.defineProperty(proto, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return sizeOf(this) ?? 0
    }
  })
  Object.defineProperty(proto, 'getBoundingClientRect', {
    configurable: true,
    value(this: HTMLElement) {
      const size = sizeOf(this)
      if (size == null) return (box.value as () => DOMRect).call(this)
      return { x: 0, y: 0, top: 0, left: 0, width: 300, height: size }
    }
  })
  return () => {
    Object.defineProperty(proto, 'offsetParent', parent)
    Object.defineProperty(proto, 'offsetHeight', height)
    Reflect.deleteProperty(proto, 'getBoundingClientRect')
  }
}

/** Has Reveal run as on a phone; the function returned puts the web back. */
function onPhone(): () => void {
  const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
  Object.defineProperty(Platform, 'OS', { ...os, value: 'ios' })
  return () => {
    Object.defineProperty(Platform, 'OS', os)
  }
}

const heightOf = (testID = 'r'): string => outer(testID)!.style.height
function opacityOf(testID = 'r'): number {
  const value = outer(testID)!.style.opacity
  return value === '' ? 1 : Number(value)
}

afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  AccessibilityInfo.isReduceMotionEnabled = query
  AccessibilityInfo.addEventListener = subscribe
})

describe('Reveal, moving', () => {
  it('grows from nothing as it fades in, then stands at its children’s height', async () => {
    await prefer(false)
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" shown={shown} gapBefore={12}>
        <Text>Field 1</Text>
      </Reveal>
    )
    await render(view(false))
    expect(outer()).equals(null)
    await render(view(true))
    expect(heightOf()).equals('0px')
    expect(opacityOf()).equals(0)
    // The parent's gap comes with it: nothing before it until it grows.
    expect(outer()!.style.marginTop).equals('-12px')
    expect((outer()!.firstElementChild as HTMLElement).style.paddingTop).equals(
      '12px'
    )
    await layOut(52)
    await wait(80)
    const midway = parseFloat(heightOf())
    expect(midway).greaterThan(0)
    expect(midway).lessThan(52)
    expect(opacityOf()).greaterThan(0)
    await wait(300)
    expect(heightOf()).equals('auto')
    expect(opacityOf()).equals(1)
    expect(outer()!.getAttribute('aria-hidden')).equals(null)
  })

  it('asked to, fades in no further than its edge has come, and goes as any other', async () => {
    await prefer(false)
    const view = (shown: boolean): React.ReactElement => (
      <>
        <Reveal testID="r" shown={shown} fadesEvenly>
          <Text>Keep game</Text>
        </Reveal>
        <Reveal testID="other" shown={shown}>
          <Text>Field 1</Text>
        </Reveal>
      </>
    )
    await render(view(false))
    await render(view(true))
    await layOut(200, 'r', 'other')
    let between = 0
    for (let i = 0; i < 12; i++) {
      await wait(15)
      const height = parseFloat(heightOf())
      if (Number.isNaN(height) || height <= 0 || height >= 200) continue
      between++
      expect(opacityOf()).lessThan(height / 200)
      expect(opacityOf('other')).greaterThan(opacityOf())
    }
    expect(between).greaterThan(0)
    await wait(300)
    expect(heightOf()).equals('auto')
    expect(opacityOf()).equals(1)
    await render(view(false))
    await wait(50)
    expect(opacityOf()).lessThan(1)
    expect(opacityOf()).closeTo(opacityOf('other'), 0.05)
    await render(view(true))
    await wait(400)
    expect(opacityOf()).equals(1)
  })

  it('grows from nothing on the web when motion comes back after it was first drawn with Reduce Motion on', async () => {
    let reduced = true
    const heard: Array<(reduced: boolean) => void> = []
    AccessibilityInfo.isReduceMotionEnabled = async () => reduced
    AccessibilityInfo.addEventListener = ((
      _event: string,
      hear: (reduced: boolean) => void
    ) => {
      heard.push(hear)
      return { remove: () => undefined }
    }) as unknown as typeof AccessibilityInfo.addEventListener
    await render(<Reveal key="settling">{null}</Reveal>)
    await wait(0)
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" shown={shown}>
        <Text>Field 1</Text>
      </Reveal>
    )
    await render(view(false))
    reduced = false
    await act(async () => {
      for (const hear of heard) hear(false)
    })
    await wait(0)
    await render(view(true))
    expect(heightOf()).equals('0px')
    expect(opacityOf()).equals(0)
    await layOut(52)
    await wait(80)
    const midway = parseFloat(heightOf())
    expect(midway).greaterThan(0)
    expect(midway).lessThan(52)
    await wait(300)
    expect(heightOf()).equals('auto')
    expect(opacityOf()).equals(1)
  })

  it('shrinks to nothing as it fades out, drawn as it last was, and then is gone', async () => {
    await prefer(false)
    let gone = 0
    const view = (shown: boolean, label: string): React.ReactElement => (
      <Reveal
        testID="r"
        shown={shown}
        onGone={() => {
          gone++
        }}
      >
        <Text>{label}</Text>
      </Reveal>
    )
    await render(view(true, 'Before'))
    expect(heightOf()).equals('auto')
    await layOut(40)
    // Its children as they stand need no easing.
    expect(heightOf()).equals('auto')
    await render(view(false, 'After'))
    expect(host.textContent).equals('Before')
    expect(outer()!.getAttribute('aria-hidden')).equals('true')
    expect(outer()!.style.pointerEvents).equals('none')
    await wait(80)
    const midway = parseFloat(heightOf())
    expect(midway).greaterThan(0)
    expect(midway).lessThan(40)
    expect(opacityOf()).lessThan(1)
    expect(gone).equals(0)
    await wait(300)
    expect(outer()).equals(null)
    expect(gone).equals(1)
  })

  it('goes back to its height when it is on again while going', async () => {
    await prefer(false)
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" shown={shown}>
        <Text>Field 1</Text>
      </Reveal>
    )
    await render(view(true))
    await layOut(40)
    await render(view(false))
    await wait(60)
    expect(parseFloat(heightOf())).lessThan(40)
    await render(view(true))
    expect(outer()!.getAttribute('aria-hidden')).equals(null)
    await wait(320)
    expect(heightOf()).equals('auto')
    expect(opacityOf()).equals(1)
  })

  it('comes as it is first drawn when asked to, easing to a new height its children take meanwhile', async () => {
    await prefer(false)
    await render(
      <Reveal testID="r" appear gapAfter={16}>
        <Text>Field 1</Text>
      </Reveal>
    )
    expect(heightOf()).equals('0px')
    expect(outer()!.style.marginBottom).equals('-16px')
    await layOut(30)
    await wait(60)
    await layOut(60)
    await wait(80)
    expect(parseFloat(heightOf())).greaterThan(30)
    await wait(300)
    expect(heightOf()).equals('auto')
  })

  it('goes at once when it never laid out, and takes no move of its own', async () => {
    await prefer(false)
    let gone = 0
    const view = (shown: boolean): React.ReactElement => (
      <Reveal
        testID="r"
        shown={shown}
        layout={LinearTransition.duration(220)}
        onGone={() => {
          gone++
        }}
      >
        <Text>Field 1</Text>
      </Reveal>
    )
    await render(view(true))
    await render(view(false))
    expect(outer()).equals(null)
    expect(gone).equals(1)
  })
})

describe('Reveal, on a page laid out as it is drawn', () => {
  let restore: () => void = () => undefined
  afterEach(() => {
    restore()
  })

  it('grows in the commit that draws it, to the height its children are laid out at, before any layout reaches it', async () => {
    await prefer(false)
    restore = laidOutAsDrawn({ r: 52 })
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" shown={shown}>
        <Text>Field 1</Text>
      </Reveal>
    )
    await render(view(false))
    await render(view(true))
    // It starts growing at once, so a frame may already have passed.
    expect(parseFloat(heightOf())).lessThan(26)
    expect(opacityOf()).lessThan(0.5)
    await wait(80)
    const midway = parseFloat(heightOf())
    expect(midway).greaterThan(0)
    expect(midway).lessThan(52)
    await wait(300)
    expect(heightOf()).equals('auto')
  })

  it('grows once its children are laid out in a later render, when they were not as it came', async () => {
    await prefer(false)
    const heights: Record<string, number> = {}
    restore = laidOutAsDrawn(heights)
    const view = (label: string): React.ReactElement => (
      <Reveal testID="r" appear>
        <Text>{label}</Text>
      </Reveal>
    )
    await render(view('Field 1'))
    await wait(60)
    expect(heightOf()).equals('0px')
    heights.r = 40
    await render(view('Field 2'))
    await wait(80)
    expect(parseFloat(heightOf())).greaterThan(0)
    await wait(300)
    expect(heightOf()).equals('auto')
  })

  it('eases a change of its children’s height made in a render from the height they had, moving with them when they change again between renders', async () => {
    await prefer(false)
    const heights: Record<string, number> = { r: 40 }
    restore = laidOutAsDrawn(heights)
    const view = (label: string): React.ReactElement => (
      <Reveal testID="r">
        <Text>{label}</Text>
      </Reveal>
    )
    await render(view('One line'))
    expect(heightOf()).equals('auto')
    // The same height again moves nothing.
    await render(view('One line, again'))
    expect(heightOf()).equals('auto')
    heights.r = 100
    await render(view('Three lines'))
    // Drawn at the height they had, it starts easing at once: a frame may
    // already have passed.
    const start = parseFloat(heightOf())
    expect(start).greaterThanOrEqual(40)
    expect(start).lessThan(70)
    await wait(60)
    const before = parseFloat(heightOf())
    expect(before).greaterThan(40)
    expect(before).lessThan(100)
    // One of its children grows 30 px: it moves with them in that frame.
    await layOut(130)
    expect(parseFloat(heightOf()) - before).closeTo(30, 1)
    await wait(400)
    expect(heightOf()).equals('auto')
  })

  it('eases a height its children take between renders from the one they had only when asked to', async () => {
    await prefer(false)
    const heights: Record<string, number> = { r: 40 }
    restore = laidOutAsDrawn(heights)
    const view = (rewraps: boolean): React.ReactElement => (
      <Reveal testID="r" rewraps={rewraps}>
        <Text>Words</Text>
      </Reveal>
    )
    await render(view(false))
    await layOut(60)
    expect(heightOf()).equals('auto')
    heights.r = 60
    await render(view(true))
    expect(heightOf()).equals('auto')
    await layOut(80)
    const start = parseFloat(heightOf())
    expect(start).within(60, 75)
    await wait(60)
    // Wrapped once more on the way, it goes on from where it is.
    const before = parseFloat(heightOf())
    await layOut(100)
    expect(parseFloat(heightOf())).within(before, before + 15)
    await wait(400)
    expect(heightOf()).equals('auto')
  })

  it('shrinks from the height its children were last laid out at, though no layout reached it', async () => {
    await prefer(false)
    restore = laidOutAsDrawn({ r: 52 })
    let gone = 0
    const view = (shown: boolean): React.ReactElement => (
      <Reveal
        testID="r"
        shown={shown}
        onGone={() => {
          gone++
        }}
      >
        <Text>Field 1</Text>
      </Reveal>
    )
    await render(view(true))
    await render(view(false))
    await wait(80)
    const midway = parseFloat(heightOf())
    expect(midway).greaterThan(0)
    expect(midway).lessThan(52)
    expect(gone).equals(0)
    await wait(300)
    expect(outer()).equals(null)
    expect(gone).equals(1)
  })
})

describe('Reveal, on the phones', () => {
  let restore: () => void = () => undefined
  afterEach(() => {
    restore()
  })

  it('asked to resize, stands at its children’s height, so that a render that changes it is drawn at the old one and eases to the new, then moves with them between renders', async () => {
    await prefer(false)
    const heights: Record<string, number> = { r: 40 }
    const drawn = laidOutAsDrawn(heights)
    const web = onPhone()
    restore = () => {
      web()
      drawn()
    }
    const view = (label: string, still = false): React.ReactElement => (
      <Reveal testID="r" still={still} resizes>
        <Text>{label}</Text>
      </Reveal>
    )
    await render(view('One line'))
    // Reanimated draws what it is given in its next frame.
    await wait(40)
    expect(heightOf()).equals('40px')
    // Its children have room around them for their shadows, which it would
    // otherwise cut, where they stand.
    const inner = getComputedStyle(outer()!.firstElementChild!)
    const box = getComputedStyle(outer()!)
    expect([inner.paddingLeft, inner.paddingBottom]).deep.equals(['8px', '8px'])
    expect([box.marginLeft, box.marginBottom]).deep.equals(['-8px', '-8px'])
    heights.r = 100
    await render(view('Three lines'))
    // Drawn at the height they had, it starts easing at once: a frame may
    // already have passed.
    const start = parseFloat(heightOf())
    expect(start).greaterThanOrEqual(40)
    expect(start).lessThan(70)
    await wait(60)
    const before = parseFloat(heightOf())
    expect(before).greaterThan(40)
    expect(before).lessThan(100)
    // One of its children grows 30 px, laid out after the render.
    heights.r = 130
    await layOut(130)
    expect(parseFloat(heightOf()) - before).closeTo(30, 1)
    await wait(400)
    // It stays at their height, rather than as tall as they are.
    expect(heightOf()).equals('130px')
    // Only fading, it is as tall as they are, its style still on: a frame
    // later it leaves the opacity alone.
    await render(view('Three lines', true))
    await wait(60)
    expect(heightOf()).equals('auto')
    expect(opacityOf()).equals(1)
    heights.r = 160
    await render(view('Four lines', true))
    await wait(40)
    expect(heightOf()).equals('auto')
    // Moving again, it stands at their height once more.
    await render(view('Four lines'))
    await wait(40)
    expect(heightOf()).equals('160px')
  })

  it('not asked to resize, stays as tall as its children through a render that changes them, as it grows and shrinks', async () => {
    await prefer(false)
    const heights: Record<string, number> = { r: 40 }
    const drawn = laidOutAsDrawn(heights)
    const web = onPhone()
    restore = () => {
      web()
      drawn()
    }
    const view = (label: string): React.ReactElement => (
      <Reveal testID="r">
        <Text>{label}</Text>
      </Reveal>
    )
    await render(view('One line'))
    await wait(40)
    expect(heightOf()).equals('auto')
    expect(outer()!.style.overflowY).equals('visible')
    expect(getComputedStyle(outer()!.firstElementChild!).paddingLeft).equals(
      '0px'
    )
    heights.r = 100
    await render(view('Three lines'))
    expect(heightOf()).equals('auto')
    await wait(60)
    expect(heightOf()).equals('auto')
  })

  /** Tells how the box around it is drawn in the commit that draws it. */
  function Mounted({
    seen
  }: {
    seen: (box: CSSStyleDeclaration) => void
  }): React.ReactElement {
    const text = React.useRef<React.ComponentRef<typeof Text>>(null)
    React.useLayoutEffect(() => {
      seen(outer()!.style)
    }, [seen])
    return <Text ref={text}>Row</Text>
  }

  it('comes at nothing in the commit that draws it, first drawn gone, come back, or with a height known only later, and always ends whole', async () => {
    await prefer(false)
    const heights: Record<string, number> = { r: 40 }
    const drawn = laidOutAsDrawn(heights)
    const web = onPhone()
    restore = () => {
      web()
      drawn()
    }
    const mounts: string[] = []
    const seen = ({ height, opacity }: CSSStyleDeclaration): void => {
      mounts.push(`${height} ${opacity}`)
    }
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" shown={shown}>
        <Mounted seen={seen} />
      </Reveal>
    )
    const whole = async (): Promise<void> => {
      await wait(350)
      expect(heightOf()).equals('auto')
      expect(opacityOf()).equals(1)
    }
    await render(view(false))
    await render(view(true))
    await whole()
    await render(view(false))
    await wait(350)
    expect(outer()).equals(null)
    // No layout yet, as on a screen not on show: it waits for one.
    Reflect.deleteProperty(heights, 'r')
    await render(view(true))
    await wait(60)
    expect(heightOf()).equals('0px')
    await layOut(40)
    await whole()
    // Gone at once, never having had a height, and back.
    await render(<Reveal key="other" testID="r" shown={false} />)
    await render(view(true))
    await render(view(false))
    await render(view(true))
    heights.r = 40
    await layOut(40)
    await whole()
    // Going and coming before either is over.
    for (const shown of [false, true, false, true]) {
      await render(view(shown))
      await wait(50)
    }
    await whole()
    // The first standing one was drawn so; every other came from nothing.
    expect(mounts.length).greaterThan(3)
    expect(new Set(mounts.filter(each => each !== 'auto 1')).size).equals(1)
    expect(mounts[0]).equals('0px 0')
  })

  it('first drawn on show, stands whole from the first', async () => {
    await prefer(false)
    restore = onPhone()
    const mounts: string[] = []
    const seen = ({ height, opacity }: CSSStyleDeclaration): void => {
      mounts.push(`${height} ${opacity}`)
    }
    await render(
      <Reveal testID="r">
        <Mounted seen={seen} />
      </Reveal>
    )
    await wait(60)
    expect(mounts).deep.equals(['auto 1'])
    expect(heightOf()).equals('auto')
    expect(opacityOf()).equals(1)
  })

  it('comes and goes whole when Reduce Motion is turned on and off while it draws nothing', async () => {
    const heights: Record<string, number> = { r: 40 }
    const drawn = laidOutAsDrawn(heights)
    const web = onPhone()
    restore = () => {
      web()
      drawn()
    }
    let reduced = false
    const heard: Array<(reduced: boolean) => void> = []
    AccessibilityInfo.isReduceMotionEnabled = async () => reduced
    AccessibilityInfo.addEventListener = ((
      _event: string,
      hear: (reduced: boolean) => void
    ) => {
      heard.push(hear)
      return { remove: () => undefined }
    }) as unknown as typeof AccessibilityInfo.addEventListener
    const turn = async (on: boolean): Promise<void> => {
      reduced = on
      await act(async () => {
        for (const hear of heard) hear(on)
      })
      await wait(60)
    }
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" shown={shown}>
        <Text>Row</Text>
      </Reveal>
    )
    await render(view(false))
    await wait(0)
    for (const on of [true, false, true]) {
      await turn(on)
      await render(view(true))
      await wait(350)
      expect(heightOf()).equals('auto')
      expect(opacityOf()).equals(1)
      await render(view(false))
      await wait(350)
      expect(outer()).equals(null)
    }
  })

  it('with Reduce Motion turned on while it stands, stands as tall as its children, wholly seen, so that what grows after is not cut', async () => {
    const heights: Record<string, number> = { r: 40 }
    const drawn = laidOutAsDrawn(heights)
    const web = onPhone()
    restore = () => {
      web()
      drawn()
    }
    let reduced = false
    const heard: Array<(reduced: boolean) => void> = []
    AccessibilityInfo.isReduceMotionEnabled = async () => reduced
    AccessibilityInfo.addEventListener = ((
      _event: string,
      hear: (reduced: boolean) => void
    ) => {
      heard.push(hear)
      return { remove: () => undefined }
    }) as unknown as typeof AccessibilityInfo.addEventListener
    await render(<Reveal key="settling">{null}</Reveal>)
    await wait(0)
    const view = (label: string): React.ReactElement => (
      <Reveal testID="r" resizes>
        <Text>{label}</Text>
      </Reveal>
    )
    await render(view('One line'))
    await wait(40)
    expect(heightOf()).equals('40px')
    // Cut off, and what it holds still laid out at its own height.
    expect(outer()!.style.overflowY).equals('scroll')
    reduced = true
    await act(async () => {
      for (const hear of heard) hear(true)
    })
    await wait(60)
    expect(heightOf()).equals('auto')
    expect(outer()!.style.overflowY).equals('visible')
    expect(opacityOf()).equals(1)
    heights.r = 100
    await render(view('Three lines'))
    await wait(40)
    expect(heightOf()).equals('auto')
  })
})

describe('Reveal, on the phones with Reduce Motion on', () => {
  let restore: () => void = () => undefined
  afterEach(() => {
    restore()
  })
  for (const still of [true, false])
    for (const snaps of [true, false])
      it(`${still ? 'still, ' : ''}${snaps ? 'asked to, comes and goes at once' : 'fades as it comes and goes'}`, async () => {
        await prefer(true)
        restore = onPhone()
        let gone = 0
        const view = (shown: boolean): React.ReactElement => (
          <Reveal
            testID="r"
            still={still}
            snaps={snaps}
            shown={shown}
            onGone={() => {
              gone++
            }}
          >
            <Text>Field 1</Text>
          </Reveal>
        )
        await render(view(false))
        gone = 0
        await render(view(true))
        expect(movesOf(outer('r')!)).deep.equals(
          snaps ? [] : [FADE_IN, FADE_OUT]
        )
        if (snaps) expect(opacityOf()).equals(1)
        await render(view(false))
        if (snaps) expect(outer()).equals(null)
        expect(gone).equals(1)
      })

  it('asked to come at once, stands there whole though the setting was turned on while it was away', async () => {
    await prefer(false)
    restore = onPhone()
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" snaps shown={shown}>
        <Text>Field 1</Text>
      </Reveal>
    )
    await render(view(false))
    await prefer(true)
    await render(view(false))
    await wait(100)
    await render(view(true))
    await wait(100)
    expect(opacityOf()).equals(1)
  })

  for (const snaps of [true, false])
    it(`${snaps ? 'asked to go at once' : 'fading as it goes'}, is not drawn again when the setting is turned off once it has gone`, async () => {
      await prefer(false)
      const drawn = laidOutAsDrawn({ r: 40 })
      const web = onPhone()
      restore = () => {
        web()
        drawn()
      }
      const heard: Array<(reduced: boolean) => void> = []
      AccessibilityInfo.isReduceMotionEnabled = async () => false
      AccessibilityInfo.addEventListener = ((
        _event: string,
        hear: (reduced: boolean) => void
      ) => {
        heard.push(hear)
        return { remove: () => undefined }
      }) as unknown as typeof AccessibilityInfo.addEventListener
      let mounts = 0
      let gone = 0
      const Row = (): React.ReactElement => {
        React.useEffect(() => {
          mounts++
        }, [])
        return <Text>Field 1</Text>
      }
      const view = (shown: boolean): React.ReactElement => (
        <Reveal
          testID="r"
          snaps={snaps}
          shown={shown}
          onGone={() => {
            gone++
          }}
        >
          <Row />
        </Reveal>
      )
      const turn = async (on: boolean): Promise<void> => {
        await act(async () => {
          for (const hear of heard) hear(on)
        })
      }
      // It goes with the setting on, or is on its way when that is turned on.
      for (const goingFirst of [false, true]) {
        await render(view(true))
        await wait(350)
        mounts = 0
        gone = 0
        if (!goingFirst) await turn(true)
        await render(view(false))
        if (goingFirst) {
          await wait(40)
          expect(outer(), 'still going').not.equals(null)
          await turn(true)
        }
        expect(outer()).equals(null)
        expect(gone).equals(1)
        await wait(60)
        await turn(false)
        expect(outer()).equals(null)
        await wait(350)
        expect(outer()).equals(null)
        expect([mounts, gone]).deep.equals([0, 1])
        // And it comes back by growing, with motion on.
        await render(view(true))
        expect(heightOf()).equals('0px')
      }
      await wait(350)
      expect([heightOf(), opacityOf()]).deep.equals(['auto', 1])
    })

  it('grows as it comes when the setting was turned on and off again within two frames, while it was away', async () => {
    await prefer(false)
    const drawn = laidOutAsDrawn({ r: 40 })
    const web = onPhone()
    restore = () => {
      web()
      drawn()
    }
    const heard: Array<(reduced: boolean) => void> = []
    AccessibilityInfo.isReduceMotionEnabled = async () => false
    AccessibilityInfo.addEventListener = ((
      _event: string,
      hear: (reduced: boolean) => void
    ) => {
      heard.push(hear)
      return { remove: () => undefined }
    }) as unknown as typeof AccessibilityInfo.addEventListener
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" shown={shown}>
        <Text>Field 1</Text>
      </Reveal>
    )
    await render(view(false))
    await wait(60)
    const { requestAnimationFrame: frame } = globalThis
    const next: FrameRequestCallback[] = []
    try {
      globalThis.requestAnimationFrame = call => next.push(call)
      const draw = async (): Promise<void> => {
        await act(async () => {
          for (const call of next.splice(0)) call(performance.now())
        })
      }
      await act(async () => {
        for (const hear of heard) hear(true)
      })
      await draw()
      expect(next, 'a frame it waits for').not.deep.equals([])
      await act(async () => {
        for (const hear of heard) hear(false)
      })
      await draw()
      await draw()
    } finally {
      globalThis.requestAnimationFrame = frame
    }
    await render(view(true))
    expect(heightOf()).equals('0px')
    await wait(350)
    expect([heightOf(), opacityOf()]).deep.equals(['auto', 1])
  })
})

describe('Reveal, still', () => {
  it('only fades, where it stands: it never grows, shrinks or eases a new height, and gives up its room at once, fading over the page', async () => {
    await prefer(false)
    const restore = laidOutAsDrawn({ r: 20 })
    try {
      let gone = 0
      const view = (shown: boolean, label = 'Loading'): React.ReactElement => (
        <Reveal
          testID="r"
          still
          appear
          shown={shown}
          onGone={() => {
            gone++
          }}
        >
          <Text>{label}</Text>
        </Reveal>
      )
      await render(view(true))
      expect(heightOf()).equals('')
      await render(view(true, 'Loading the times'))
      await layOut(40)
      expect(heightOf()).equals('')
      await wait(300)
      await render(view(false))
      // Out of the page's flow where it stood, so what was below has taken
      // its place.
      expect(outer()!.style.position).equals('absolute')
      expect(outer()!.getAttribute('aria-hidden')).equals('true')
      expect(gone).equals(0)
      // On again before it has gone: back in its place, and wholly seen.
      await render(view(true))
      expect(outer()!.style.position).not.equals('absolute')
      await wait(300)
      expect([opacityOf(), gone]).deep.equals([1, 0])
      await render(view(false))
      const seen: number[] = []
      const watch = new MutationObserver(() => seen.push(opacityOf()))
      watch.observe(outer()!, { attributeFilter: ['style'] })
      await wait(300)
      watch.disconnect()
      expect(seen.some(value => value < 1)).equals(true)
      expect(outer()).equals(null)
      expect(gone).equals(1)
    } finally {
      restore()
    }
  })
})

for (const [how, still, reduced] of [
  ['still', true, false],
  ['with Reduce Motion on', false, true]
] as const)
  describe(`Reveal, ${how}, as it comes`, () => {
    it('is unseen in the commit that draws it, drawn again before its first frame or not, and then fades in', async () => {
      await prefer(reduced)
      const view = (shown: boolean): React.ReactElement => (
        <Reveal testID="r" still={still} shown={shown}>
          <Text>Field 1</Text>
        </Reveal>
      )
      await render(view(false))
      await render(view(true))
      expect(opacityOf()).equals(0)
      await render(view(true))
      expect(opacityOf()).lessThan(1)
      await wait(300)
      expect(opacityOf()).equals(1)
    })
  })

describe('Reveal, told of its shrink', () => {
  it('says as it goes how much what holds it will shrink and how long that takes: at once when it only fades', async () => {
    const restore = laidOutAsDrawn({ r: 30 })
    try {
      for (const [reduced, expected] of [
        [false, [22, 220]],
        [true, [22, 0]]
      ] as const) {
        await prefer(reduced)
        const shrinks: number[][] = []
        const view = (shown: boolean): React.ReactElement => (
          <Reveal
            testID="r"
            shown={shown}
            gapBefore={8}
            onShrink={(height, ms) => {
              shrinks.push([height, ms])
            }}
          >
            <Text>Plays</Text>
          </Reveal>
        )
        await render(view(true))
        expect(shrinks).deep.equals([])
        await render(view(false))
        expect(shrinks).deep.equals([expected])
        await wait(300)
        expect(outer()).equals(null)
        expect(shrinks).length(1)
        await render(<Reveal>{null}</Reveal>)
      }
    } finally {
      restore()
    }
  })

  it('that stops being still stands where it stood, and shrinks from there', async () => {
    await prefer(false)
    const restore = laidOutAsDrawn({ r: 30 })
    try {
      const view = (still: boolean, shown = true): React.ReactElement => (
        <Reveal testID="r" still={still} shown={shown}>
          <Text>Plays</Text>
        </Reveal>
      )
      await render(view(true))
      expect(heightOf()).equals('')
      await render(view(false))
      expect(heightOf()).equals('auto')
      expect(opacityOf()).equals(1)
      await render(view(false, false))
      await wait(80)
      expect(parseFloat(heightOf())).within(0, 30)
      await wait(300)
      expect(outer()).equals(null)
    } finally {
      restore()
    }
  })
})

describe('Reveal, with Reduce Motion on', () => {
  it('stands at its height as it fades in, and goes at once, fading over the page', async () => {
    await prefer(true)
    let gone = 0
    const view = (shown: boolean): React.ReactElement => (
      <Reveal
        testID="r"
        shown={shown}
        onGone={() => {
          gone++
        }}
      >
        <Text>Field 1</Text>
      </Reveal>
    )
    await render(view(true))
    expect(outer()).not.equals(null)
    // No height of its own to ease: nothing grows.
    expect(heightOf()).equals('')
    await layOut(40)
    expect(heightOf()).equals('')
    await render(view(false))
    expect(outer()).equals(null)
    expect(gone).equals(1)
    await render(view(true))
    expect(host.textContent).equals('Field 1')
    expect(heightOf()).equals('')
  })

  it('fades where it stood, taking no part in how long the page is', async () => {
    await prefer(true)
    const restore = laidOutAsDrawn({ r: 20 })
    try {
      const view = (shown: boolean): React.ReactElement => (
        <Reveal testID="r" shown={shown}>
          <Text>Field 1</Text>
        </Reveal>
      )
      await render(view(true))
      await render(view(false))
      expect(outer()!.style.position).equals('absolute')
      expect(heightOf()).equals('0px')
      // On again before it has gone: back in its place, as tall as it was.
      await render(view(true))
      expect(outer()!.style.position).not.equals('absolute')
      expect(heightOf()).equals('')
      await render(view(false))
      await wait(300)
      expect(outer()).equals(null)
    } finally {
      restore()
    }
  })

  it('tells an item drawn first already gone that it has gone', async () => {
    await prefer(true)
    let gone = 0
    await render(
      <Reveal
        testID="r"
        shown={false}
        onGone={() => {
          gone++
        }}
      >
        <Text>Field 1</Text>
      </Reveal>
    )
    expect(outer()).equals(null)
    expect(gone).equals(1)
  })
})

describe('useLeaving', () => {
  function List({
    items,
    seen
  }: {
    items: string[]
    seen: (
      entries: Array<LeavingEntry<string>>,
      gone: (key: string) => void
    ) => void
  }): React.ReactElement {
    const { entries, gone } = useLeaving(items, item => item)
    seen(entries, gone)
    return <Text>{entries.map(entry => entry.key).join(' ')}</Text>
  }

  it('keeps an item no longer given in its place, going, until it is gone, and marks what came later', async () => {
    let last: Array<LeavingEntry<string>> = []
    let drop: (key: string) => void = () => undefined
    const seen = (
      entries: Array<LeavingEntry<string>>,
      gone: (key: string) => void
    ): void => {
      last = entries
      drop = gone
    }
    const first = ['a', 'b', 'c']
    await render(<List items={first} seen={seen} />)
    expect(
      last.map(entry => [entry.key, entry.shown, entry.fresh])
    ).deep.equals([
      ['a', true, false],
      ['b', true, false],
      ['c', true, false]
    ])
    await render(<List items={['a', 'c', 'd']} seen={seen} />)
    expect(
      last.map(entry => [entry.key, entry.shown, entry.fresh])
    ).deep.equals([
      ['a', true, false],
      ['b', false, false],
      ['c', true, false],
      ['d', true, true]
    ])
    await act(async () => {
      drop('b')
    })
    expect(last.map(entry => entry.key)).deep.equals(['a', 'c', 'd'])
    // A new order is kept, and an item given again is on show.
    await render(<List items={['d', 'a']} seen={seen} />)
    expect(last.map(entry => [entry.key, entry.shown])).deep.equals([
      ['d', true],
      ['a', true],
      ['c', false]
    ])
    await render(<List items={['c', 'd', 'a']} seen={seen} />)
    expect(last.map(entry => [entry.key, entry.shown])).deep.equals([
      ['c', true],
      ['d', true],
      ['a', true]
    ])
  })
})

describe('useMovedTransition', () => {
  function Moved({
    arrangement,
    seen
  }: {
    arrangement: string
    seen: (moved: BaseAnimationBuilder | undefined) => void
  }): React.ReactElement {
    seen(useMovedTransition(arrangement))
    return <Text>{arrangement}</Text>
  }

  it('gives a view moved by what came or went none while moving, and on the web a cross-fade only as it moves with Reduce Motion on', async () => {
    const seen: Array<BaseAnimationBuilder | undefined> = []
    const record = (moved: BaseAnimationBuilder | undefined): void => {
      seen.push(moved)
    }
    await prefer(false)
    await render(<Moved arrangement="a" seen={record} />)
    await render(<Moved arrangement="b" seen={record} />)
    expect(seen.every(moved => moved == null)).equals(true)
    await prefer(true)
    seen.length = 0
    await render(<Moved arrangement="a" seen={record} />)
    await wait(0)
    seen.length = 0
    await render(<Moved arrangement="b" seen={record} />)
    expect(seen.at(-1)).not.equals(undefined)
    seen.length = 0
    await render(<Moved arrangement="b" seen={record} />)
    expect(seen.at(-1)).equals(undefined)
  })

  it('on a phone with Reduce Motion on, gives one whatever changed', async () => {
    const seen: Array<BaseAnimationBuilder | undefined> = []
    const record = (moved: BaseAnimationBuilder | undefined): void => {
      seen.push(moved)
    }
    await prefer(true)
    const web = onPhone()
    try {
      await render(<Moved arrangement="a" seen={record} />)
    } finally {
      web()
    }
    expect(seen.at(-1)).not.equals(undefined)
  })
})
