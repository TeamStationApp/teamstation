/* eslint-disable @typescript-eslint/unbound-method -- Retain accessibility functions for restoration. */
import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo, Platform, Text, View } from 'react-native'
import Animated, {
  type LayoutAnimationsValues,
  LinearTransition,
  type SharedValue,
  useSharedValue
} from 'react-native-reanimated'

import { drawExits } from '../../test/gameFormDom'
import {
  ENDS_EARLY,
  type MovedTransition,
  PHONE_CROSS_FADE,
  useMovedFade,
  useMovedTransition
} from './presenceMotion'
import { AUTO, type LeavingEntry, Reveal, useLeaving } from './Reveal'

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

/** Tells the children's own view how tall they laid out. */
async function layOut(height: number, testID = 'r'): Promise<void> {
  const inner = outer(testID)!.firstElementChild as HTMLElement & {
    __reactLayoutHandler?: (event: unknown) => void
  }
  await act(async () => {
    inner.__reactLayoutHandler?.({
      nativeEvent: { layout: { x: 0, y: 0, width: 300, height } }
    })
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
function onPhone(value: 'ios' | 'android' = 'ios'): () => void {
  const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
  Object.defineProperty(Platform, 'OS', { ...os, value })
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

  it('is first drawn at nothing on a phone, before what its commit gives it, however it came to be out', async () => {
    await prefer(false)
    const web = onPhone('android')
    restore = web
    const first: Array<[string, number]> = []
    // Its children's effects run before its own, as the commit left it.
    function Child(): React.ReactElement {
      useLayoutEffect(() => {
        first.push([heightOf(), opacityOf()])
      }, [])
      return <Text>Saved.</Text>
    }
    const view = (shown: boolean, still = false): React.ReactElement => (
      <Reveal testID="r" shown={shown} still={still} resizes>
        <Child />
      </Reveal>
    )
    await render(view(false))
    await render(view(true))
    await layOut(40)
    await wait(300)
    await render(view(false))
    await wait(300)
    expect(outer()).equals(null)
    await render(view(true))
    await layOut(40)
    await wait(300)
    // Gone at once while it only faded, then moving again while it was out.
    await render(view(true, true))
    await wait(60)
    await render(view(false, true))
    await wait(60)
    await render(view(false))
    await wait(60)
    await render(view(true))
    // As tall as the room around its children, which its margins take off
    // again: what is below it stays where it was.
    expect(first).deep.equals([
      ['16px', 0],
      ['16px', 0],
      ['16px', 0]
    ])
    expect(outer()!.style.marginTop).equals('-8px')
    expect(outer()!.style.marginBottom).equals('-8px')
  })

  it('pulls what is below it no higher as it goes than where that ends', async () => {
    await prefer(false)
    const heights: Record<string, number> = { r: 58 }
    const web = onPhone()
    const lay = laidOutAsDrawn(heights)
    restore = () => {
      lay()
      web()
    }
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" shown={shown} resizes>
        <Text>Saved.</Text>
      </Reveal>
    )
    await render(view(true))
    await render(view(false))
    let least = Infinity
    for (let tries = 0; tries < 60 && outer() != null; tries++) {
      const height = parseFloat(heightOf())
      if (!Number.isNaN(height)) least = Math.min(least, height)
      await wait(10)
    }
    expect(outer()).equals(null)
    expect(least).at.least(16).and.lessThan(58)
  })

  for (const os of ['ios', 'android'] as const)
    it(`with Reduce Motion on, comes unseen in its first frame and fades in: ${os}`, async () => {
      await prefer(true)
      restore = onPhone(os)
      const first: number[] = []
      function Child(): React.ReactElement {
        useLayoutEffect(() => {
          first.push(seen())
        }, [])
        return <Text>Saved.</Text>
      }
      const seen = (): number =>
        Number((outer()!.firstElementChild as HTMLElement).style.opacity)
      const view = (shown: boolean): React.ReactElement => (
        <Reveal testID="r" shown={shown} resizes>
          <Child />
        </Reveal>
      )
      await render(view(false))
      for (let turn = 0; turn < 2; turn++) {
        await render(view(true))
        await wait(40)
        expect(seen()).greaterThan(0).and.lessThan(1)
        await wait(300)
        expect(seen()).equals(1)
        await render(view(false))
        await wait(60)
        expect(outer()).equals(null)
      }
      expect(first).deep.equals([0, 0])
    })

  it('as it grows, holds nothing to its own height, so that the height it is told is its children’s whole one', async () => {
    await prefer(false)
    const heights: Record<string, number> = { r: 58 }
    const drawn = laidOutAsDrawn(heights)
    const web = onPhone()
    restore = () => {
      web()
      drawn()
    }
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" shown={shown} resizes>
        <Text>A message of two lines</Text>
      </Reveal>
    )
    await render(view(false))
    await render(view(true))
    await wait(60)
    const growing = outer()!.style
    expect(parseFloat(growing.height)).greaterThan(0).lessThan(58)
    // Yoga squashes a column into the height of its box unless the box scrolls.
    expect(growing.overflowY).equals('scroll')
    await wait(300)
    expect(heightOf()).equals('58px')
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
    // It cuts what is taller, and Yoga lays its children out past its height.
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

describe('a fade out on the phones', () => {
  it('has nothing left to see before its time ends, and never goes past it', () => {
    expect(ENDS_EARLY(0)).equals(0)
    expect(ENDS_EARLY(0.5)).equals(0.75)
    for (const progress of [0.67, 0.8, 1])
      expect(ENDS_EARLY(progress)).equals(1)
  })
})

describe('Reveal, still', () => {
  it('only fades, where it stands: it never grows, shrinks or eases a new height, and goes at once, fading over the page', async () => {
    await prefer(false)
    const restore = laidOutAsDrawn({ r: 20 })
    try {
      let gone = 0
      let place = ''
      const view = (shown: boolean, label = 'Loading'): React.ReactElement => (
        <Reveal
          testID="r"
          still
          appear
          shown={shown}
          onGone={() => {
            gone++
            // Its last render, which Reanimated's copy fades from.
            place = outer()!.style.position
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
      await render(view(false))
      expect(outer()).equals(null)
      expect(gone).equals(1)
      // Drawn last out of the page's flow where it stood, so what was below
      // took its place as it went.
      expect(place).equals('absolute')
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

describe('Reveal, taken away with what it is in', () => {
  it('leaves nothing over the page, though it only fades, and still fades as it goes itself', async () => {
    for (const reduced of [false, true]) {
      await prefer(reduced)
      const view = (there: boolean, shown = true): React.ReactElement => (
        <View>
          {there ? (
            <Reveal still>
              <Reveal testID="r" still shown={shown}>
                <Text>Field 1</Text>
              </Reveal>
            </Reveal>
          ) : (
            <Text>The next page</Text>
          )}
        </View>
      )
      const drawn = drawExits()
      try {
        await render(view(true))
        await render(view(true, false))
        // Reanimated's copy of it, on its way out.
        expect(host.textContent).equals('Field 1')
        await render(<Text key="between">Between</Text>)
        await wait(0)
        await render(view(true))
        await render(view(false))
        await wait(0)
        expect(host.textContent).equals('The next page')
      } finally {
        drawn()
      }
    }
  })
})

describe('Reveal, telling how tall it is drawn', () => {
  let drawn: SharedValue<number>
  function Told(props: {
    shown: boolean
    there?: boolean
  }): React.ReactElement {
    drawn = useSharedValue(0)
    return (
      <>
        {props.there === false ? null : (
          <Reveal testID="r" shown={props.shown} drawn={drawn}>
            <Text>Field 1</Text>
          </Reveal>
        )}
      </>
    )
  }
  let restore: () => void = () => undefined
  afterEach(() => {
    restore()
    restore = () => undefined
  })

  it('gives each frame’s height as it grows and shrinks, and nothing once it is gone or taken away', async () => {
    await prefer(false)
    await render(<Told shown={false} />)
    expect(drawn.value).equals(0)
    await render(<Told shown />)
    await layOut(60)
    await wait(60)
    expect(drawn.value).greaterThan(0).and.lessThan(60)
    expect(parseFloat(heightOf())).closeTo(drawn.value, 12)
    await wait(300)
    // At rest its layout knows, on the web.
    expect(drawn.value).equals(AUTO)
    await render(<Told shown={false} />)
    await wait(60)
    expect(drawn.value).greaterThan(0).and.lessThan(60)
    await wait(300)
    expect(outer()).equals(null)
    expect(drawn.value).equals(0)
    await render(<Told shown />)
    await layOut(60)
    await wait(300)
    await render(<Told shown there={false} />)
    expect(drawn.value).equals(0)
  })

  it('stands in pixels on the phones, with no room around its children', async () => {
    await prefer(false)
    const laid = laidOutAsDrawn({ r: 60 })
    const web = onPhone()
    restore = () => {
      web()
      laid()
    }
    await render(<Told shown={false} />)
    await render(<Told shown />)
    await wait(400)
    expect(drawn.value).equals(60)
    expect(heightOf()).equals('60px')
    const inner = getComputedStyle(outer()!.firstElementChild!)
    expect(['', '0px']).includes(inner.paddingLeft)
  })

  it('leaves its height to its layout with Reduce Motion on, and says it is gone at once', async () => {
    await prefer(true)
    await render(<Told shown={false} />)
    await render(<Told shown />)
    expect(drawn.value).equals(AUTO)
    await render(<Told shown={false} />)
    expect(drawn.value).equals(0)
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
    swaps,
    seen
  }: {
    arrangement: string
    swaps?: boolean
    seen: (moved: MovedTransition | undefined) => void
  }): React.ReactElement {
    seen(useMovedTransition(arrangement, swaps))
    return <Text>{arrangement}</Text>
  }

  it('gives a view moved by what came or went none while moving, and on the web a cross-fade only as it moves with Reduce Motion on', async () => {
    const seen: Array<MovedTransition | undefined> = []
    const record = (moved: MovedTransition | undefined): void => {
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

  it('cross-fades with motion on too while what is above swaps, through the render that ends it', async () => {
    const seen: Array<MovedTransition | undefined> = []
    const draw = async (arrangement: string, swaps: boolean): Promise<void> => {
      seen.length = 0
      await render(
        <Moved
          arrangement={arrangement}
          swaps={swaps}
          seen={moved => {
            seen.push(moved)
          }}
        />
      )
    }
    await prefer(false)
    await draw('loading', true)
    expect(seen.at(-1)).equals(undefined)
    await draw('failed', true)
    expect(seen.at(-1)).not.equals(undefined)
    await draw('loaded', false)
    expect(seen.at(-1)).not.equals(undefined)
    await draw('saved', false)
    expect(seen.at(-1)).equals(undefined)
  })
})

describe('the cross-fade of a moved view on the phones', () => {
  it('names every part of it as motion the app chose, so that the phone’s own setting skips none', () => {
    const { initialValues, animations } = PHONE_CROSS_FADE({
      currentOriginX: 0,
      currentOriginY: 10,
      currentWidth: 300,
      currentHeight: 40,
      targetOriginX: 0,
      targetOriginY: 90,
      targetWidth: 300,
      targetHeight: 40
    } as unknown as LayoutAnimationsValues)
    expect(initialValues).deep.equals({
      opacity: 1,
      originX: 0,
      originY: 10,
      width: 300,
      height: 40
    })
    expect(Object.keys(animations)).deep.equals([
      'opacity',
      'originX',
      'originY',
      'width',
      'height'
    ])
  })
})

describe('useMovedFade', () => {
  let restore: () => void = () => undefined
  afterEach(() => {
    restore()
  })

  function Moved(props: { arrangement: string }): React.ReactElement {
    return (
      <Animated.View testID="r" style={useMovedFade(props.arrangement)}>
        <Text>Save</Text>
      </Animated.View>
    )
  }
  const placed = (): string => outer()!.style.transform

  it('on Android draws the render that moves it out of sight, then fades it in where it now stands', async () => {
    await prefer(true)
    restore = onPhone('android')
    await render(<Moved arrangement="a" />)
    expect(placed()).equals('')
    expect(opacityOf()).equals(1)
    await render(<Moved arrangement="b" />)
    expect(placed()).includes('100000px')
    for (let tries = 0; tries < 20 && placed() !== ''; tries++) await wait(10)
    expect(placed()).equals('')
    expect(opacityOf()).lessThan(1)
    await wait(300)
    expect(opacityOf()).equals(1)
  })

  it('on an iPhone fades it in at once, and moves it nowhere with motion on', async () => {
    await prefer(true)
    restore = onPhone('ios')
    await render(<Moved arrangement="a" />)
    await render(<Moved arrangement="b" />)
    expect(placed()).equals('')
    await wait(20)
    expect(opacityOf()).lessThan(1)
    await wait(300)
    expect(opacityOf()).equals(1)
    await prefer(false)
    await render(<Moved arrangement="c" />)
    await wait(0)
    await render(<Moved arrangement="d" />)
    await wait(20)
    expect(opacityOf()).equals(1)
  })
})
