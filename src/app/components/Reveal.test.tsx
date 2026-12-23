/* eslint-disable @typescript-eslint/unbound-method -- Retain accessibility functions for restoration. */
import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo, Platform, Text, View } from 'react-native'
import {
  type BaseAnimationBuilder,
  LinearTransition
} from 'react-native-reanimated'

import { leftNoCopy } from '../../test/motionDom'
import { useMovedTransition } from './presenceMotion'
import { type LeavingEntry, Reveal, useLeaving, useSettling } from './Reveal'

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
  const sizeOf = (node: HTMLElement): number | undefined => {
    const size = heights[node.parentElement?.dataset.testid ?? '']
    if (size == null || Platform.OS === 'web') return size
    // The phones' layout (Yoga) measures words within the height of the box
    // they are in, however deep, unless that box scrolls: seen on an iPhone
    // and a Pixel, where one closed left them no height but its padding.
    const { height, overflowY } = node.parentElement!.style
    if (!height.endsWith('px') || overflowY === 'scroll') return size
    const { paddingTop, paddingBottom } = node.style
    return Math.min(
      size,
      Math.max(
        parseFloat(height),
        parseFloat(`0${paddingTop}`) + parseFloat(`0${paddingBottom}`)
      )
    )
  }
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

  it('hears its children’s height from one observer shared by every view, and not at all where it only fades', async () => {
    const real = globalThis.ResizeObserver
    const observers: Watching[] = []
    /** As a browser's: told of each view it watches, all in one call. */
    class Watching {
      readonly nodes = new Set<Element>()
      constructor(readonly report: (entries: unknown[]) => void) {
        observers.push(this)
      }

      observe(node: Element): void {
        this.nodes.add(node)
      }

      unobserve(node: Element): void {
        this.nodes.delete(node)
      }

      disconnect(): void {
        this.nodes.clear()
      }
    }
    globalThis.ResizeObserver = Watching as unknown as typeof ResizeObserver
    try {
      await prefer(false)
      observers.length = 0
      const list = (count: number): React.ReactElement => (
        <>
          {Array.from({ length: count }, (_, at) => (
            <Reveal key={at} testID={`r${at}`} appear>
              <Text>{at}</Text>
            </Reveal>
          ))}
          <Reveal still testID="still">
            <Text>still</Text>
          </Reveal>
          <Reveal shown={false}>
            <Text>none</Text>
          </Reveal>
        </>
      )
      await render(list(3))
      const [shared] = observers.slice(-1)
      const inner = (id: string): Element => outer(id)!.firstElementChild!
      expect(shared.nodes).deep.equals(
        new Set(['r0', 'r1', 'r2'].map(id => inner(id)))
      )
      // Each grows to its own height, once the page has laid it out.
      await act(async () => {
        shared.report(
          [40, 80].map((height, at) => ({
            target: inner(`r${at}`),
            contentRect: { height }
          }))
        )
      })
      await wait(100)
      expect(parseFloat(heightOf('r0')))
        .greaterThan(0)
        .and.lessThan(40)
      expect(parseFloat(heightOf('r1'))).greaterThan(parseFloat(heightOf('r0')))
      expect(heightOf('r2')).equals('0px')
      const last = inner('r2')
      await render(list(2))
      expect(shared.nodes.has(last)).equals(false)
      expect(shared.nodes.size).equals(2)
      await act(async () => {
        root!.unmount()
      })
      root = undefined
      expect(shared.nodes.size).equals(0)
      expect(observers).length(1)
    } finally {
      globalThis.ResizeObserver = real
    }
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

describe('Reveal, holding one that is still', () => {
  let restore: () => void = () => undefined
  afterEach(() => {
    restore()
  })

  it('takes it away as it goes, with no fading copy of it left over the page', async () => {
    await prefer(false)
    restore = laidOutAsDrawn({ r: 52, held: 20 })
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" shown={shown}>
        <Reveal testID="held" still>
          <Text>Field 1</Text>
        </Reveal>
      </Reveal>
    )
    const held = (): number =>
      document.querySelectorAll('[data-testid="held"]').length
    await render(view(true))
    expect(held()).equals(1)
    await render(view(false))
    await wait(400)
    expect(outer()).equals(null)
    expect(held()).equals(0)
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

  for (const resizes of [true, false])
    it(`on a phone, ${resizes ? 'asked to resize, ' : ''}opens to its children’s whole height, the first time and again`, async () => {
      await prefer(false)
      const drawn = laidOutAsDrawn({ r: 60 })
      const web = onPhone()
      restore = () => {
        web()
        drawn()
      }
      const view = (shown: boolean): React.ReactElement => (
        <Reveal testID="r" shown={shown} resizes={resizes} gapBefore={12}>
          <Text>Withdraw Demo Hawks?</Text>
        </Reveal>
      )
      await render(view(false))
      for (const time of ['first', 'again']) {
        await render(view(true))
        await wait(100)
        const midway = parseFloat(heightOf())
        expect(midway, time).greaterThan(0).and.lessThan(60)
        await wait(80)
        // Past all that its padding alone would open it to.
        expect(parseFloat(heightOf()), time).greaterThan(28)
        await wait(250)
        expect(heightOf(), time).equals(resizes ? '60px' : 'auto')
        expect(opacityOf(), time).equals(1)
        await render(view(false))
        await wait(400)
        expect(outer(), time).equals(null)
      }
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

describe('Reveal, gone with what is around it', () => {
  it('leaves no copy of its own on the web, as it does when it goes itself', async () => {
    await prefer(false)
    const line = (shown: boolean): React.ReactElement => (
      <Reveal still shown={shown} testID="r">
        <Text>Loading</Text>
      </Reveal>
    )
    await render(line(true))
    const whole = outer()!
    await render(<Text>Another screen</Text>)
    expect(whole.isConnected).equals(false)
    expect(leftNoCopy(whole)).equals(true)
    await render(line(true))
    const itself = outer()!
    await render(line(false))
    expect(itself.isConnected).equals(false)
    expect(leftNoCopy(itself)).equals(false)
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

describe('useSettling', () => {
  let renders = 0
  function Rows({ arrangement }: { arrangement: string }): React.ReactElement {
    const settling = useSettling(arrangement)
    renders++
    return (
      <View testID="rows" style={settling}>
        <Text>{arrangement}</Text>
      </View>
    )
  }
  const taps = (): boolean =>
    getComputedStyle(outer('rows')!).pointerEvents !== 'none'

  for (const reduced of [false, true])
    it(`takes no tap from the render that changes what is on show until it stands, with Reduce Motion ${reduced ? 'on' : 'off'}`, async () => {
      await prefer(reduced)
      await render(<Rows arrangement="a" />)
      // What was first drawn stands.
      expect(taps()).equals(true)
      await render(<Rows arrangement="a" />)
      expect(taps()).equals(true)
      await render(<Rows arrangement="a b" />)
      expect(taps()).equals(false)
      await wait(200)
      expect(taps()).equals(false)
      await wait(150)
      expect(taps()).equals(true)
      // Settled, it draws nothing more.
      const drawn = renders
      await wait(350)
      expect(renders).equals(drawn)
    })

  it('starts its time again for a change on the way, back to what stood before too', async () => {
    await render(<Rows arrangement="a" />)
    await render(<Rows arrangement="a b" />)
    await wait(180)
    await render(<Rows arrangement="a" />)
    expect(taps()).equals(false)
    // Past the end of the first change's time.
    await wait(180)
    expect(taps()).equals(false)
    await wait(180)
    expect(taps()).equals(true)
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
})
