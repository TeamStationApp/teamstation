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

import { afterDrawn, useMovedTransition } from './presenceMotion'
import {
  type LeavingEntry,
  Reveal,
  RevealAtRest,
  type RevealProps,
  useLeaving
} from './Reveal'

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
function onPhone(phone: 'ios' | 'android' = 'ios'): () => void {
  const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
  Object.defineProperty(Platform, 'OS', { ...os, value: phone })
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
    const before = parseFloat(heightOf())
    await layOut(60)
    // Not a frame of it stands still as it is sent further.
    await wait(20)
    expect(parseFloat(heightOf())).greaterThan(before + (60 - before) * 0.25)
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

  it('on Android has what comes wait with what goes in the same render, never both whole', async () => {
    await prefer(false)
    const page = laidOutAsDrawn({ r: 52, s: 30 })
    const back = onPhone('android')
    restore = () => {
      back()
      page()
    }
    const view = (first: boolean): React.ReactElement => (
      <>
        <Reveal testID="r" shown={first}>
          <Text>Composer</Text>
        </Reveal>
        <Reveal testID="s" shown={!first}>
          <Text>Banner</Text>
        </Reveal>
      </>
    )
    await render(view(true))
    await wait(50)
    const real = globalThis.requestAnimationFrame
    let frames: FrameRequestCallback[] = []
    globalThis.requestAnimationFrame = callback => frames.push(callback)
    const drawnAt: Array<{ goes: number; comes: number }> = []
    try {
      await render(view(false))
      for (let i = 0; i < 6; i++) {
        await wait(16)
        const due = frames
        frames = []
        await act(async () => {
          for (const one of due) one(performance.now())
        })
        const [goes, comes] = ['r', 's'].map(id => parseFloat(heightOf(id)))
        drawnAt.push({
          goes: Number.isFinite(goes) ? goes : 52,
          comes: Number.isFinite(comes) ? comes : 0
        })
      }
    } finally {
      globalThis.requestAnimationFrame = real
      for (const one of frames) real(one)
    }
    for (const { goes, comes } of drawnAt)
      expect(comes === 0 || goes < 52, JSON.stringify(drawnAt)).equals(true)
    expect(drawnAt.at(-1)!.goes, 'on its way').below(52)
    await wait(600)
    expect(outer('r')).equals(null)
    expect(opacityOf('s')).equals(1)
    expect(heightOf('s')).not.equals('0px')
  })

  it('starts an ease at once on an iPhone, asking nothing a shared value may not tell there yet, and on Android unless it was overtaken', async () => {
    let started = 0
    const start = (): void => {
      started++
    }
    restore = onPhone()
    afterDrawn(() => false, start)
    expect(started).equals(1)
    restore()
    restore = onPhone('android')
    afterDrawn(() => false, start)
    await wait(80)
    expect(started, 'overtaken').equals(1)
    afterDrawn(() => true, start)
    expect(started, 'not before it is drawn').equals(1)
    await wait(80)
    expect(started).equals(2)
  })

  it('fades in on Android though its children’s height is corrected before the render that brought it is drawn', async () => {
    await prefer(false)
    const sizes = { r: 40 }
    const page = laidOutAsDrawn(sizes)
    const back = onPhone('android')
    restore = () => {
      back()
      page()
    }
    const real = globalThis.requestAnimationFrame
    let frames: FrameRequestCallback[] = []
    await render(
      <Reveal testID="r" shown={false}>
        <Text>Blair B</Text>
      </Reveal>
    )
    globalThis.requestAnimationFrame = frame => frames.push(frame)
    try {
      await render(
        <Reveal testID="r">
          <Text>Blair B</Text>
        </Reveal>
      )
      // Laid out taller, before the first frame has drawn it.
      await layOut(52)
      while (frames.length > 0) {
        const due = frames
        frames = []
        await act(async () => {
          for (const one of due) one(performance.now())
        })
        if (Number(opacityOf()) > 0) break
        await wait(5)
      }
    } finally {
      globalThis.requestAnimationFrame = real
      for (const one of frames) real(one)
    }
    await wait(400)
    expect(opacityOf(), 'seen').equals(1)
  })

  it('goes on Android from the frame after the render that sends it is drawn, unless it is on again by then', async () => {
    await prefer(false)
    const page = laidOutAsDrawn({ r: 52 })
    const back = onPhone('android')
    restore = () => {
      back()
      page()
    }
    // The page draws a frame only as the test lets it.
    const real = globalThis.requestAnimationFrame
    let frames: FrameRequestCallback[] = []
    const held = (callback: FrameRequestCallback): number =>
      frames.push(callback)
    const draw = async (): Promise<void> => {
      const due = frames
      frames = []
      await act(async () => {
        for (const one of due) one(performance.now())
      })
    }
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" shown={shown}>
        <Text>Field 1</Text>
      </Reveal>
    )
    await render(view(true))
    await wait(50)
    globalThis.requestAnimationFrame = held
    try {
      await render(view(false))
      await wait(120)
      expect(['auto', '52px', '']).includes(heightOf())
      expect(opacityOf()).equals(1)
      await render(view(true))
      while (frames.length > 0 && frames.length < 50) await draw()
    } finally {
      globalThis.requestAnimationFrame = real
      for (const one of frames) real(one)
    }
    await wait(400)
    expect(outer(), 'on again').not.equals(null)
    expect(opacityOf()).equals(1)
    await render(view(false))
    await wait(500)
    expect(outer()).equals(null)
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

  it('asked to resize, comes from and goes to the room around its children, no less, so that what is beside it never comes into its place', async () => {
    await prefer(false)
    const drawn = laidOutAsDrawn({ r: 40 })
    const web = onPhone()
    restore = () => {
      web()
      drawn()
    }
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" shown={shown} resizes>
        <Text>One line</Text>
      </Reveal>
    )
    await render(view(false))
    await render(view(true))
    const heights: number[] = []
    const look = async (): Promise<void> => {
      for (let i = 0; i < 12; i++) {
        const height = parseFloat(outer()?.style.height ?? '')
        if (Number.isFinite(height)) heights.push(height)
        await wait(25)
      }
    }
    await look()
    expect(heights.at(-1)).equals(40)
    await render(view(false))
    await look()
    expect(outer()).equals(null)
    // Its margins take back 8 points on each side.
    expect(Math.min(...heights)).greaterThanOrEqual(16)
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
    // Nothing is cut at rest.
    expect(outer()!.style.overflowY).equals('visible')
    heights.r = 60
    await render(view('Two lines'))
    await wait(40)
    // Cut as it eases, its children measured however little room it has.
    expect(outer()!.style.overflowY).equals('scroll')
    await wait(400)
    expect(heightOf()).equals('60px')
    expect(outer()!.style.overflowY).equals('visible')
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

/** Runs in the commit that draws it, as a change of layout would. */
function Commit({ run }: { run: () => void }): null {
  React.useLayoutEffect(run)
  return null
}

describe('Reveal, going from what moves as it goes', () => {
  it('is put back where it was painted before its copy is made, and ends the fades inside it', async () => {
    await prefer(false)
    const unlay = laidOutAsDrawn({ r: 40 })
    const own = Object.getOwnPropertyDescriptor(
      window.HTMLElement.prototype,
      'getBoundingClientRect'
    )!
    let top = 100
    Object.defineProperty(
      window.HTMLElement.prototype,
      'getBoundingClientRect',
      {
        configurable: true,
        value(this: HTMLElement) {
          if (this.dataset.testid !== 'r')
            return (own.value as () => DOMRect).call(this)
          // It stands on its holder's top edge, whichever margin moves it.
          const by = parseFloat(this.style.marginTop)
          return new window.DOMRect(
            0,
            top + (Number.isFinite(by) ? by : 0),
            300,
            40
          )
        }
      }
    )
    try {
      const view = (shown: boolean): React.ReactElement => (
        <Reveal testID="r" still shown={shown}>
          <View testID="inside">
            <Text>Field 1</Text>
          </View>
        </Reveal>
      )
      await render(<>{view(true)}</>)
      const inside = host.querySelector<HTMLElement>('[data-testid="inside"]')!
      inside.style.animationName = 'FadeIn'
      const box = outer()!
      // Its holder shrinks from its top in the render that takes it away.
      const holder = (): void => {
        top = 150
      }
      await render(
        <>
          {view(false)}
          <Commit run={holder} />
        </>
      )
      expect(outer()).equals(null)
      expect(inside.style.animationName).equals('')
      expect(box.style.marginTop).equals('-50px')
    } finally {
      Object.defineProperty(
        window.HTMLElement.prototype,
        'getBoundingClientRect',
        own
      )
      unlay()
    }
  })
})

describe('Reveal, unmounted with what holds it', () => {
  it('leaves no copy of itself fading in the page, still or moving', async () => {
    await prefer(false)
    const unlay = laidOutAsDrawn({ r: 40, holder: 40 })
    try {
      const view = (held: boolean): React.ReactElement => (
        <View testID="page">
          {held && (
            <View testID="holder">
              <Reveal testID="r" still>
                <Text>Field 1</Text>
              </Reveal>
            </View>
          )}
        </View>
      )
      await render(view(true))
      await render(view(false))
      await wait(30)
      expect(outer('page')!.textContent).equals('')
      expect(host.textContent).not.contains('Field 1')
    } finally {
      unlay()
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

describe('Reveal out of sight', () => {
  const kinds: Record<string, RevealProps> = {
    'one that is still': { still: true },
    'one that moves': {},
    'one with resizes': { resizes: true }
  }
  /** Reanimated's copies of what it is fading out. */
  const copies = (): number =>
    [...document.body.querySelectorAll('*')].filter(
      node => (node as { isDummy?: boolean }).isDummy === true
    ).length
  const drawn = (
    props: RevealProps,
    lines: number,
    rest = true
  ): React.ReactElement => (
    <RevealAtRest.Provider value={rest}>
      <View>
        <Reveal {...props} testID="r">
          <Text>{'Line '.repeat(lines)}</Text>
        </Reveal>
      </View>
    </RevealAtRest.Provider>
  )
  const still = (): void => {
    const { style } = outer()!
    expect(style.animationName).equals('')
    expect(['', '1']).includes(style.opacity)
  }
  for (const os of ['web', 'ios'] as const)
    for (const [name, props] of Object.entries(kinds))
      it(`${name} comes, changes and goes in one render: ${os}`, async () => {
        const before = Object.getOwnPropertyDescriptor(Platform, 'OS')!
        Object.defineProperty(Platform, 'OS', { ...before, value: os })
        try {
          await prefer(false)
          let gone = 0
          const given = {
            ...props,
            onGone: () => {
              gone += 1
            }
          }
          await render(drawn({ ...given, shown: false }, 1))
          expect(outer()).equals(null)
          await render(drawn({ ...given, shown: true }, 1))
          still()
          await layOut(20)
          await render(drawn({ ...given, shown: true }, 3))
          await layOut(60)
          still()
          const at = outer()!.style.height
          await wait(60)
          expect(outer()!.style.height, 'no height between').equals(at)
          await render(drawn({ ...given, shown: false }, 3))
          expect(outer()).equals(null)
          expect(copies()).equals(0)
          expect(gone).equals(2)
        } finally {
          Object.defineProperty(Platform, 'OS', before)
        }
      })

  it('plays nothing for one unmounted in the render that ends it', async () => {
    await prefer(false)
    await render(drawn({ still: true }, 1))
    await render(
      <RevealAtRest.Provider value={false}>
        <View />
      </RevealAtRest.Provider>
    )
    expect(outer()).equals(null)
    expect(copies()).equals(0)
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
