/* eslint-disable @typescript-eslint/unbound-method -- Retain accessibility functions for restoration. */
import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo, Platform, Text, View } from 'react-native'
import {
  type AnimationObject,
  type BaseAnimationBuilder,
  FadeIn,
  LinearTransition,
  ReduceMotion,
  withTiming
} from 'react-native-reanimated'

import { copyOf } from '../../test/fadingCopy'
import {
  FRAME_MS,
  type FrameClock,
  installFrameClock,
  runFrames
} from '../../test/frameClock'
import { ContentEase } from './contentEase'
import { CrossFade } from './CrossFade'
import { FieldRowsCard } from './FieldRowsCard'
import { Moved, MoveScope } from './Moved'
import {
  EASE_OUT,
  fromFirstFrame,
  MOVE_FADE,
  useMovedTransition,
  useReorderedTransition,
  withPacedTiming
} from './presenceMotion'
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

/**
 * A child of the view named `r` that reads that view's height and opacity as
 * its commit draws them, before the view's own layout effect sets any: what a
 * phone draws first.
 */
function AsDrawn({
  read
}: {
  read: (height: string, opacity: number) => void
}): React.ReactElement {
  useLayoutEffect(() => {
    read(heightOf(), opacityOf())
  }, [read])
  return <Text>40 games scheduled.</Text>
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

  it('shrinks from the height it has reached when it goes while it still grows', async () => {
    await prefer(false)
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" shown={shown}>
        <Text>Field 1</Text>
      </Reveal>
    )
    await render(view(false))
    await render(view(true))
    await layOut(400)
    await wait(40)
    const reached = parseFloat(heightOf())
    expect(reached).greaterThan(0)
    expect(reached).lessThan(400)
    await render(view(false))
    expect(parseFloat(heightOf())).lessThan(400)
    let tallest = 0
    for (let frame = 0; frame < 20 && outer() != null; frame++) {
      tallest = Math.max(tallest, parseFloat(heightOf()))
      await wait(10)
    }
    expect(tallest).lessThan(400)
    await wait(300)
    expect(outer()).equals(null)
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

  it('starts at the first frame that draws it, so a render that holds the page up costs it none of its motion', async () => {
    await prefer(false)
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" shown={shown}>
        <Text>Field 1</Text>
      </Reveal>
    )
    // Longer than nearly all of the motion, before the page's next frame.
    const holdUp = (): void => {
      const until = Date.now() + 170
      while (Date.now() < until);
    }
    await render(view(false))
    await render(view(true))
    await layOut(52)
    holdUp()
    await wait(20)
    expect(parseFloat(heightOf())).within(0, 46)
    await wait(320)
    expect(heightOf()).equals('auto')
    await render(view(false))
    holdUp()
    await wait(20)
    expect(parseFloat(heightOf())).within(6, 52)
    await wait(320)
    expect(outer()).equals(null)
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

  it('drawn again while one in it moves with what grows there, stands at that one’s height and holds nothing back', async () => {
    await prefer(false)
    const heights = { o: 100, m: 90, r: 40 }
    const restore = laidOutAsDrawn(heights)
    try {
      const view = (words: string): React.ReactElement => (
        <Reveal testID="o">
          <Reveal testID="m">
            <Reveal testID="r">
              <Text>{words}</Text>
            </Reveal>
          </Reveal>
        </Reveal>
      )
      await render(view('One line'))
      heights.r = 60
      await render(view('Two lines'))
      expect(heightOf()).equals('40px')
      // What is in the innermost grows by 30 px between renders. It moves with
      // it at once; the browser has yet to tell the two around it.
      heights.r = 90
      heights.m = 120
      heights.o = 130
      await layOut(90)
      expect(parseFloat(heightOf())).at.least(70)
      await render(view('Two lines '))
      expect([heightOf('m'), heightOf('o')]).deep.equals(['auto', 'auto'])
      // A change a render makes itself is still eased from the height it had.
      heights.o = 160
      await render(view('Two lines'))
      expect(heightOf('o')).equals('130px')
    } finally {
      restore()
    }
  })

  it('swapping cards, holds the page’s height while the shorter one is measured, and shrinks to it once the old one has faded', async () => {
    await prefer(false)
    const heights: Record<string, number> = { r: 400 }
    restore = laidOutAsDrawn(heights)
    /** The box's height as its new card's own parts are measured. */
    const measured: string[] = []
    function Card({ label }: { label: string }): React.ReactElement {
      React.useLayoutEffect(() => {
        measured.push(heightOf())
      }, [label])
      return <Text>{label}</Text>
    }
    const view = (label: string): React.ReactElement => (
      <Reveal testID="r" swaps>
        <Card label={label} />
      </Reveal>
    )
    await render(view('Review'))
    expect(heightOf()).equals('auto')
    // Drawn again as tall, it is as tall as its children again.
    await render(view('Review, again'))
    expect(measured.at(-1)).equals('400px')
    expect(heightOf()).equals('auto')
    heights.r = 100
    await render(view('Search'))
    expect(measured.at(-1)).equals('400px')
    // Cut, without being what a sticky view in it sticks to.
    expect(outer()?.style.overflow).equals('clip')
    await wait(50)
    expect(parseFloat(heightOf())).equals(400)
    expect(outer()?.style.overflow).equals('clip')
    // Then from the first frame that draws it.
    await wait(180)
    expect(parseFloat(heightOf())).lessThan(400)
    await wait(400)
    expect(heightOf()).equals('auto')
    // A taller card grows at once.
    heights.r = 300
    await render(view('Review'))
    await wait(60)
    expect(parseFloat(heightOf())).greaterThan(100)
  })

  it('shrinking on a page at its end, leaves the page where it was scrolled to', async () => {
    await prefer(false)
    const page = document.createElement('div')
    page.style.overflowY = 'auto'
    let tall = 60
    let top = 0
    // A page of 1000 and the box in it, in a window of 500, that keeps its
    // place no further than its end each time it is laid out.
    const laidOut = (): number => {
      const box = parseFloat(outer()?.style.height ?? '')
      const length = 1000 + (Number.isNaN(box) ? tall : box)
      top = Math.min(top, length - 500)
      return length
    }
    Object.defineProperties(page, {
      clientHeight: { value: 500 },
      scrollHeight: { get: laidOut },
      scrollTop: {
        get: () => {
          laidOut()
          return top
        },
        set: (to: number) => {
          top = to
          laidOut()
        }
      }
    })
    const asBefore = laidOutAsDrawn({
      get r() {
        laidOut()
        return tall
      }
    })
    restore = () => {
      asBefore()
      page.remove()
    }
    const view = (label: string): React.ReactElement => (
      <Reveal testID="r">
        <Text>{label}</Text>
      </Reveal>
    )
    await render(view('24 games scheduled. Choose Send notifications.'))
    document.body.append(page)
    page.append(host)
    const scrollTo = (to: number): void => {
      page.scrollTop = to
      page.dispatchEvent(new window.Event('scroll'))
    }
    scrollTo(560)
    tall = 22
    await render(view('Game rejected.'))
    expect(heightOf()).equals('60px')
    expect(top).equals(560)
    await wait(400)
    expect(heightOf()).equals('auto')
    expect(page.scrollTop).equals(522)
    // Away from its end, a page is left as it is.
    tall = 60
    await render(view('24 games scheduled. Choose Send notifications.'))
    await wait(400)
    scrollTo(300)
    tall = 22
    await render(view('Game rejected.'))
    expect(top).equals(300)
  })

  for (const how of ['resizes', 'swaps'])
    it(`${how} to a taller card by the time that has faded in`, async () => {
      await prefer(false)
      const heights: Record<string, number> = { r: 100 }
      restore = laidOutAsDrawn(heights)
      const view = (id: string): React.ReactElement => (
        <Reveal testID="r" {...{ [how]: true }}>
          <CrossFade id={id}>
            <Text testID={id}>{id}</Text>
          </CrossFade>
        </Reveal>
      )
      await render(view('one'))
      heights.r = 400
      await render(view('two'))
      const faint: number[] = []
      for (let i = 0; i < 40; i++) {
        await wait(10)
        const { opacity } = copyOf(host.querySelector('[data-testid="two"]')!)
        const height = heightOf() === 'auto' ? 400 : parseFloat(heightOf())
        if (opacity >= 0.95) expect(height).greaterThan(390)
        else faint.push(height)
      }
      // It was seen growing before that.
      expect(faint.some(height => height > 100 && height < 390)).equals(true)
      expect(heightOf()).equals('auto')
    })

  it('comes as evenly as another goes, asked to resize or not, so that what is under both stands', async () => {
    await prefer(false)
    const heights = { comes: 70, goes: 70 }
    restore = laidOutAsDrawn(heights)
    const view = (published: boolean): React.ReactElement => (
      <>
        <Reveal testID="comes" resizes shown={published}>
          <Text>12 games scheduled.</Text>
        </Reveal>
        <Reveal testID="goes" shown={!published}>
          <Text>Option 1</Text>
        </Reveal>
      </>
    )
    const clock = installFrameClock()
    try {
      await render(view(false))
      await runFrames(clock, FRAME_MS)
      await render(view(true))
      const drawn = (testID: 'comes' | 'goes'): number => {
        const height = outer(testID)?.style.height
        return height === 'auto' ? heights[testID] : parseFloat(height ?? '0')
      }
      const midway: number[] = []
      for (let frame = 0; frame < 20; frame++) {
        expect(drawn('comes') + drawn('goes')).closeTo(70, 0.1)
        if (drawn('goes') > 5 && drawn('goes') < 65) midway.push(drawn('goes'))
        await runFrames(clock, FRAME_MS)
      }
      expect(midway.length).greaterThan(2)
      expect([drawn('comes'), drawn('goes')]).deep.equals([70, 0])
    } finally {
      clock.restore()
    }
  })

  it('asked to wait, grows once a card below it that swaps would have faded', async () => {
    await prefer(false)
    restore = laidOutAsDrawn({ r: 52 })
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" waits shown={shown}>
        <Text>Game rejected.</Text>
      </Reveal>
    )
    await render(view(false))
    await render(view(true))
    await wait(60)
    expect(parseFloat(heightOf())).equals(0)
    expect(Number(outer()?.style.opacity)).equals(0)
    await wait(160)
    expect(parseFloat(heightOf())).greaterThan(0)
    await wait(400)
    expect(heightOf()).equals('auto')
    expect(Number(outer()?.style.opacity)).equals(1)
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
  // Frames come only as a test asks, so a busy machine passes none between
  // a render and what is read after it.
  let clock: FrameClock
  const frames = async (ms: number): Promise<void> => {
    await runFrames(clock, ms)
  }
  beforeEach(() => {
    clock = installFrameClock()
  })
  afterEach(async () => {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    restore()
    clock.restore()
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
    await frames(40)
    expect(heightOf()).equals('40px')
    // At rest too it scrolls: React Native's layout would squeeze words that
    // come to need another line into the height they had, and it would never
    // hear that they are taller.
    expect(outer()!.style.overflowY).equals('scroll')
    // Its children have room around them for their shadows, which it would
    // otherwise cut, where they stand.
    const inner = getComputedStyle(outer()!.firstElementChild!)
    const box = getComputedStyle(outer()!)
    expect([inner.paddingLeft, inner.paddingBottom]).deep.equals(['8px', '8px'])
    expect([box.marginLeft, box.marginBottom]).deep.equals(['-8px', '-8px'])
    heights.r = 100
    await render(view('Three lines'))
    expect(outer()!.style.overflowY).equals('scroll')
    // Drawn at the height they had, until the next frame.
    expect(heightOf()).equals('40px')
    await frames(60)
    const before = parseFloat(heightOf())
    expect(before).greaterThan(40)
    expect(before).lessThan(100)
    // One of its children grows 30 px, laid out after the render.
    heights.r = 130
    await layOut(130)
    expect(parseFloat(heightOf()) - before).closeTo(30, 0.01)
    await frames(400)
    // It stays at their height, rather than as tall as they are.
    expect(heightOf()).equals('130px')
    // Only fading, it is as tall as they are, its style still on: a frame
    // later it leaves the opacity alone.
    await render(view('Three lines', true))
    await frames(60)
    expect(heightOf()).equals('auto')
    expect(opacityOf()).equals(1)
    heights.r = 160
    await render(view('Four lines', true))
    await frames(40)
    expect(heightOf()).equals('auto')
    // Moving again, it stands at their height once more.
    await render(view('Four lines'))
    await frames(40)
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
    await frames(40)
    expect(heightOf()).equals('auto')
    expect(outer()!.style.overflowY).equals('visible')
    expect(getComputedStyle(outer()!.firstElementChild!).paddingLeft).equals(
      '0px'
    )
    heights.r = 100
    await render(view('Three lines'))
    expect(heightOf()).equals('auto')
    await frames(60)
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
    await frames(40)
    expect(heightOf()).equals('40px')
    expect(outer()!.style.overflowY).equals('scroll')
    reduced = true
    await act(async () => {
      for (const hear of heard) hear(true)
    })
    await frames(60)
    expect(heightOf()).equals('auto')
    expect(outer()!.style.overflowY).equals('visible')
    expect(opacityOf()).equals(1)
    heights.r = 100
    await render(view('Three lines'))
    await frames(40)
    expect(heightOf()).equals('auto')
  })

  for (const resizes of [false, true])
    it(`first drawn not shown${resizes ? ', asked to resize' : ''}, is drawn at nothing as it comes, and grows from there`, async () => {
      await prefer(false)
      const drawn = laidOutAsDrawn({ r: 100 })
      const web = onPhone()
      restore = () => {
        web()
        drawn()
      }
      let first: [string, number] | undefined
      const read = (height: string, opacity: number): void => {
        first = [height, opacity]
      }
      const view = (shown: boolean): React.ReactElement => (
        <Reveal testID="r" shown={shown} resizes={resizes}>
          <AsDrawn read={read} />
        </Reveal>
      )
      await render(view(false))
      await frames(40)
      expect(outer()).equals(null)
      // The second time it went itself, and stands at nothing since.
      for (let time = 0; time < 2; time++) {
        first = undefined
        await render(view(true))
        // One that leaves room around its children takes that much for its
        // margins to take back, so that what is under it does not move.
        const none = resizes ? 16 : 0
        expect(first).deep.equals([`${none}px`, 0])
        const { marginTop, marginBottom } = getComputedStyle(outer()!)
        expect(none + parseFloat(marginTop) + parseFloat(marginBottom)).equals(
          0
        )
        await frames(60)
        expect(parseFloat(heightOf())).greaterThan(none)
        expect(parseFloat(heightOf())).lessThan(100)
        await frames(600)
        expect(heightOf()).equals(resizes ? '100px' : 'auto')
        expect(opacityOf()).equals(1)
        await render(view(false))
        let least = 100
        for (let frame = 0; outer() != null && frame < 60; frame++) {
          await frames(FRAME_MS)
          if (outer() != null) least = Math.min(least, parseFloat(heightOf()))
        }
        expect(outer()).equals(null)
        expect(least).within(none, none + 10)
      }
    })

  it('asked to hold the page, tells it once how much shorter it gets as it goes, and nothing with Reduce Motion on', async () => {
    const drawn = laidOutAsDrawn({ r: 100, plain: 60 })
    const web = onPhone()
    restore = () => {
      web()
      drawn()
    }
    for (const reduced of [false, true]) {
      await prefer(reduced)
      const told: number[] = []
      const ease = (change: number): void => {
        told.push(change)
      }
      const view = (shown: boolean): React.ReactElement => (
        <ContentEase.Provider value={ease}>
          <Reveal testID="r" shown={shown} holdsPage>
            <Text>Publish this option</Text>
          </Reveal>
          <Reveal testID="plain" shown={shown}>
            <Text>40 games scheduled.</Text>
          </Reveal>
        </ContentEase.Provider>
      )
      await render(view(true))
      await frames(600)
      expect(told).deep.equals([])
      await render(view(false))
      await frames(600)
      expect(told).deep.equals(reduced ? [] : [-100])
    }
  })

  it('comes at its own height while it only fades, and at nothing once it moves again, however that changed while it was not in the page', async () => {
    const drawn = laidOutAsDrawn({ r: 100 })
    const web = onPhone()
    restore = () => {
      web()
      drawn()
    }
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
    let first: string | undefined
    const read = (height: string): void => {
      first = height
    }
    const view = (shown: boolean, still = false): React.ReactElement => (
      <Reveal testID="r" shown={shown} still={still}>
        <AsDrawn read={read} />
      </Reveal>
    )
    const change = async (next: boolean): Promise<void> => {
      reduced = next
      await act(async () => {
        for (const hear of heard) hear(next)
      })
      await frames(60)
    }
    const comes = async (at: string, still = false): Promise<void> => {
      first = undefined
      await render(view(true, still))
      expect(first).equals(at)
      await frames(600)
      expect(heightOf()).equals('auto')
      expect(opacityOf()).equals(1)
      await render(view(false, still))
      await frames(600)
      expect(outer()).equals(null)
    }
    // Never shown yet, with Reduce Motion on.
    await render(view(false))
    await frames(40)
    await change(false)
    await comes('0px')
    // Turned on and off while it is out of the page.
    await change(true)
    await comes('auto')
    await change(false)
    await comes('0px')
    // Gone at once as it was still, then moving.
    await render(view(false, true))
    await frames(60)
    await comes('auto', true)
    await render(view(false))
    await frames(60)
    await comes('0px')
  })
})

describe('Reveal, on the phones, by the browser’s own frames', () => {
  let restore: () => void = () => undefined
  afterEach(() => {
    restore()
  })

  it('at rest, takes each height something in it eases to as it is, beginning no ease of its own', async () => {
    await prefer(false)
    const heights: Record<string, number> = { r: 40 }
    const drawn = laidOutAsDrawn(heights)
    const web = onPhone()
    restore = () => {
      web()
      drawn()
    }
    const view = (label: string): React.ReactElement => (
      <Reveal testID="r" resizes eases>
        <Text>{label}</Text>
      </Reveal>
    )
    await render(view('One line'))
    await wait(40)
    // Then once more after it eased a change of its own, and stands again.
    for (const [from, taken] of [
      [40, [41, 47, 55, 60]],
      [100, [97, 80, 62]]
    ] as const) {
      if (from !== 40) {
        heights.r = from
        await render(view('Three lines'))
        expect(parseFloat(heightOf())).lessThan(from - 10)
        await wait(400)
      }
      expect(heightOf()).equals(`${from}px`)
      for (const next of taken) {
        heights.r = next
        await layOut(next)
        await wait(40)
        expect(heightOf()).equals(`${next}px`)
      }
    }
  })

  it('comes and goes little by little from its start, so that a first frame drawn late shows no more than its share of the way', async () => {
    await prefer(false)
    const heights: Record<string, number> = { r: 100 }
    const drawn = laidOutAsDrawn(heights)
    const web = onPhone()
    restore = () => {
      web()
      drawn()
    }
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" shown={shown}>
        <Text>Field 1</Text>
      </Reveal>
    )
    // What each frame of the first half shows, and how long after the change
    // it was read, which is never sooner than it was drawn.
    const frames = async (
      shown: boolean
    ): Promise<Array<{ after: number; height: number; opacity: number }>> => {
      const start = performance.now()
      const seen: Array<{ after: number; height: number; opacity: number }> = []
      await render(view(shown))
      while (performance.now() - start < 110) {
        await wait(5)
        const height = parseFloat(heightOf())
        const opacity = opacityOf()
        const after = performance.now() - start
        // Until Reanimated draws its first frame it has no height in pixels.
        if (after < 110 && !Number.isNaN(height))
          seen.push({ after, height, opacity })
      }
      await wait(300)
      return seen
    }
    await render(view(false))
    const coming = await frames(true)
    expect(heightOf()).equals('auto')
    const going = await frames(false)
    expect(outer()).equals(null)
    expect(coming.some(({ height }) => height > 0)).equals(true)
    expect(going.some(({ height }) => height < 100)).equals(true)
    // Its height takes 220 ms either way, one shrinking just as another
    // grows; its fade 160 ms.
    for (const { after, height } of coming)
      expect(height).lessThanOrEqual((after / 220) * 100 + 1)
    for (const { after, height, opacity } of going) {
      expect(100 - height).lessThanOrEqual((after / 220) * 100 + 1)
      expect(1 - opacity).lessThanOrEqual(after / 160 + 0.01)
    }
  })

  it('shows no more than a frame’s share of the way after a frame that was held up, taking longer instead', async () => {
    await prefer(false)
    const heights: Record<string, number> = { r: 100 }
    const drawn = laidOutAsDrawn(heights)
    const web = onPhone()
    restore = () => {
      web()
      drawn()
    }
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" shown={shown}>
        <Text>Field 1</Text>
      </Reveal>
    )
    // Changed, with nothing drawn for 150 ms once it has begun: how far each
    // frame then drawn takes it, out of 1, until it stands or is gone.
    const steps = async (
      shown: boolean
    ): Promise<{ heights: number[]; opacities: number[] }> => {
      const seen = { heights: [] as number[], opacities: [] as number[] }
      let last = shown ? 0 : 100
      let lit = shown ? 0 : 1
      let held = false
      await render(view(shown))
      const start = performance.now()
      await act(async () => {
        await new Promise<void>(resolve => {
          const frame = (): void => {
            const box = outer()
            const height = parseFloat(box?.style.height ?? '')
            if (performance.now() - start > 1500) {
              resolve()
              return
            }
            if (!Number.isNaN(height)) {
              const opacity = opacityOf()
              seen.heights.push(Math.abs(height - last) / 100)
              seen.opacities.push(Math.abs(opacity - lit))
              last = height
              lit = opacity
              if (!held && Math.abs(height - (shown ? 0 : 100)) > 0) {
                held = true
                const until = performance.now() + 150
                while (performance.now() < until);
              }
            } else if (held) {
              resolve()
              return
            }
            requestAnimationFrame(frame)
          }
          requestAnimationFrame(frame)
        })
      })
      expect(held).equals(true)
      return seen
    }
    await render(view(false))
    for (const shown of [true, false]) {
      const seen = await steps(shown)
      // Read each frame, a frame of its own may fall between two reads.
      expect(Math.max(...seen.heights)).lessThan(0.3)
      expect(Math.max(...seen.opacities)).lessThan(0.3)
      expect(seen.heights.filter(step => step > 0).length).greaterThan(5)
    }
  })

  it('lets its children be as tall as they are while it grows and shrinks, cutting them', async () => {
    await prefer(false)
    const heights: Record<string, number> = { r: 100 }
    const drawn = laidOutAsDrawn(heights)
    const web = onPhone()
    restore = () => {
      web()
      drawn()
    }
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" shown={shown}>
        <Text>Field 1</Text>
      </Reveal>
    )
    await render(view(false))
    // The layout of React Native squeezes the children of a box of a set
    // height into it, unless it scrolls.
    for (const shown of [true, false]) {
      await render(view(shown))
      await wait(60)
      expect(heightOf()).matches(/px$/)
      expect(outer()!.style.overflowY).equals('scroll')
      await wait(500)
    }
    expect(outer()).equals(null)
  })
})

describe('fromFirstFrame', () => {
  it('starts values given moments apart in one render at the same frame, skips nothing over slow first frames, and ends as its timing does', () => {
    // An array: a worklet keeps what it captures by value.
    const ended: number[] = []
    const given = (at: number): { step: (now: number) => boolean } => {
      const held = fromFirstFrame(
        withTiming(
          100,
          {
            duration: 100,
            easing: t => t,
            reduceMotion: ReduceMotion.Never
          },
          () => {
            ended.push(at)
          }
        )
      ) as unknown as AnimationObject<number>
      held.onStart(held, 0, at, null)
      expect(held.onFrame(held, at)).equals(false)
      return {
        step: now => {
          const done = held.onFrame(held, now)
          if (done) held.callback?.(true)
          values.set(at, held.current!)
          return done
        }
      }
    }
    const values = new Map<number, number>()
    // The next frame's time falls between the two, as it can after a render
    // that ran past it.
    const early = given(1000)
    const late = given(1003)
    for (const [now, value] of [
      [1001.5, 0],
      // Five slow frames, each worth one at 60 a second at most, the first
      // two less, then real time.
      [1041.5, 5],
      [1081.5, 15],
      [1121.5, 32],
      [1161.5, 49],
      [1201.5, 66],
      [1221.5, 86]
    ]) {
      expect([early.step(now), late.step(now)]).deep.equals([false, false])
      // To rounding: the clock is a sum of frames.
      for (const drawn of values.values()) expect(drawn).closeTo(value, 1e-9)
    }
    expect(values.size).equals(2)
    expect([early.step(1241.5), late.step(1241.5)]).deep.equals([true, true])
    expect([...values.values()]).deep.equals([100, 100])
    expect(ended).deep.equals([1000, 1003])
  })

  it('draws the steep start of a fade out and of a shrink, though its frames are at 60 a second or slower', () => {
    for (const frame of [17, 40]) {
      const drawn = (duration: number): number[] => {
        const held = fromFirstFrame(
          withTiming(0, {
            duration,
            easing: EASE_OUT,
            reduceMotion: ReduceMotion.Never
          })
        ) as unknown as AnimationObject<number>
        held.onStart(held, 1, 0, null)
        return [0, 1, 2, 3].map(step => {
          held.onFrame(held, step * frame)
          return held.current!
        })
      }
      // Its first step still shows what goes, before most of it has gone.
      const opacity = drawn(120)
      expect(opacity[1]).equals(1)
      expect(opacity[2]).within(0.7, 0.95)
      expect(opacity[3]).greaterThan(0.4)
      // The last button of the build window's question is a third of what
      // shrinks away: the shrink's first step leaves half of it at least.
      expect(drawn(220)[2]).greaterThan(5 / 6)
    }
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

  it('goes with what holds it as it stands, with no exit of its own', async () => {
    await prefer(true)
    await render(
      <View testID="holder">
        <Reveal testID="r">
          <Text>One line</Text>
        </Reveal>
      </View>
    )
    const holder = outer('holder')!
    const line = outer()!
    await render(<Text>Another page</Text>)
    expect(holder.isConnected).equals(false)
    // An exit would empty the view into a copy that fades on its own.
    expect(holder.contains(line)).equals(true)
    expect(line.textContent).equals('One line')
    expect(document.body.textContent).not.includes('One line')
  })

  it('leaves from where it stood in the window when the page, at its end, is scrolled back as it goes', async () => {
    await prefer(true)
    const restore = laidOutAsDrawn({ r: 40 })
    const clone = Object.getOwnPropertyDescriptor(Node.prototype, 'cloneNode')!
    // The page is scrolled 100 px while the view holds it up, 40 px without.
    const collapsed = (): boolean => outer()?.style.height === '0px'
    const drawn: string[][] = []
    try {
      const view = (shown: boolean): React.ReactElement => (
        <Reveal testID="r" shown={shown}>
          <Text>Field 1</Text>
        </Reveal>
      )
      await render(view(true))
      let gone = false
      const box = outer()!
      Object.defineProperty(box, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({ top: gone || collapsed() ? 60 : 0 })
      })
      HTMLElement.prototype.cloneNode = function (this: HTMLElement, deep) {
        // Reanimated's copy, which fades out, is made of the view as drawn.
        if (this === outer()) {
          gone = true
          const { position, top, height, overflow } = this.style
          drawn.push([position, top, height, overflow])
        }
        return (clone.value as typeof this.cloneNode).call(this, deep)
      }
      await render(view(false))
      expect(drawn).deep.equals([['absolute', '-60px', 'auto', 'visible']])
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'cloneNode')
      restore()
    }
  })

  it('eases a new height all the same for a view that asks to', async () => {
    await prefer(true)
    const heights: Record<string, number> = { r: 21 }
    const restore = laidOutAsDrawn(heights)
    try {
      const view = (label: string): React.ReactElement => (
        <Reveal testID="r" eases>
          <Text>{label}</Text>
        </Reveal>
      )
      await render(view('One line'))
      expect(heightOf()).equals('auto')
      heights.r = 42
      await render(view('Two lines'))
      expect(parseFloat(heightOf())).within(21, 36)
      await wait(400)
      expect(heightOf()).equals('auto')
    } finally {
      restore()
    }
  })

  it('fades out where it stood, though what holds it moves as it goes', async () => {
    await prefer(true)
    const restore = laidOutAsDrawn({ r: 20 })
    try {
      const ends: string[] = []
      let shown = true
      const view = (): React.ReactElement => (
        <Reveal
          testID="r"
          shown={shown}
          onGone={() => {
            ends.push(outer()!.style.top)
          }}
        >
          <Text>Try again.</Text>
        </Reveal>
      )
      // A centered dialog closes up around it by half its height.
      const by = async (moved: number): Promise<void> => {
        shown = true
        await render(view())
        const box = outer()!
        Object.defineProperty(box, 'getBoundingClientRect', {
          configurable: true,
          value: () => ({
            top:
              box.style.position === 'absolute'
                ? 100 + moved + parseFloat(box.style.top)
                : 100
          })
        })
        shown = false
        await render(view())
        expect(outer()).equals(null)
      }
      await by(17.5)
      await by(0)
      expect(ends).deep.equals(['-17.5px', '0px'])
    } finally {
      restore()
    }
  })

  it('carries a view in it that has a move of its own out from where both stood, still the same view', async () => {
    await prefer(true)
    const restore = laidOutAsDrawn({ r: 20 })
    const clone = Object.getOwnPropertyDescriptor(Node.prototype, 'cloneNode')!
    try {
      let mounts = 0
      function Words(): React.ReactElement {
        useLayoutEffect(() => {
          mounts++
        }, [])
        return <Text>Group 1</Text>
      }
      const view = (shown: boolean): React.ReactElement => (
        <MoveScope arrangement={String(shown)}>
          <Reveal testID="r" shown={shown}>
            <Moved>
              <Words />
            </Moved>
          </Reveal>
        </MoveScope>
      )
      await render(view(true))
      const box = outer()!
      const content = box.firstElementChild!
      const moved = content.firstElementChild as HTMLElement
      // What is above it goes in the same render, 246 px of it.
      const rect = (): DOMRect =>
        new window.DOMRect(
          0,
          box.style.position === 'absolute'
            ? 100 - 246 + parseFloat(box.style.top)
            : 100,
          300,
          20
        )
      for (const node of [box, moved])
        Object.defineProperty(node, 'getBoundingClientRect', {
          configurable: true,
          value: rect
        })
      const left: Array<[string, string, boolean]> = []
      HTMLElement.prototype.cloneNode = function (this: HTMLElement, deep) {
        // Reanimated's copy, which fades out, is made of the view as drawn.
        if (this === box)
          left.push([
            box.style.top,
            moved.style.animationName,
            box.lastElementChild === content
          ])
        return (clone.value as typeof this.cloneNode).call(this, deep)
      }
      await render(view(false))
      expect(left).deep.equals([['246px', '', true]])
      expect(moved.textContent).equals('Group 1')
      expect(mounts).equals(1)
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, 'cloneNode')
      restore()
    }
  })

  it('is not seen before its fade starts, drawn again or not, and is gone with what held it, fading nothing over the page', async () => {
    await prefer(true)
    const restore = laidOutAsDrawn({ r: 20 })
    try {
      const view = (held: boolean, label = 'Field 1'): React.ReactElement => (
        <>
          {held && (
            <Reveal testID="r" appear>
              <Text>{label}</Text>
            </Reveal>
          )}
        </>
      )
      await render(view(false))
      act(() => {
        root!.render(view(true))
      })
      act(() => {
        root!.render(view(true, 'Field 2'))
      })
      expect(opacityOf()).equals(0)
      await wait(60)
      expect(opacityOf()).equals(1)
      expect(outer()!.style.animationName).not.equals('')
      await render(view(false))
      expect(document.body.textContent).not.includes('Field 2')
    } finally {
      restore()
    }
  })

  it('takes its fade in off once over, so a move in the page plays none again', async () => {
    await prefer(true)
    await render(
      <Reveal testID="r" appear>
        <Text>Field 1</Text>
      </Reveal>
    )
    const box = outer()!
    const ends = (animationName: string): string => {
      box.style.animationName = animationName
      box.dispatchEvent(
        Object.assign(new window.Event('animationend', { bubbles: true }), {
          animationName
        })
      )
      return box.style.animationName
    }
    expect(ends(FadeIn.presetName)).equals('')
    expect(ends('another')).equals('another')
  })

  /** What of a view is seen at the start of each frame, until its fade ends. */
  const seen = (): string => {
    const box = outer()
    if (box == null) return 'gone'
    if (box.style.visibility === 'hidden' || opacityOf() === 0) return 'unseen'
    // `FadeIn` starts from nothing in the frame that is given it.
    return box.style.animationName === 'FadeIn' ? 'fading' : 'whole'
  }

  it('is seen from the frame that starts its fade, before the page hears that it has, and never whole before it', async () => {
    await prefer(true)
    const restore = laidOutAsDrawn({ r: 20 })
    const frames: string[] = []
    try {
      await render(<View />)
      act(() => {
        root!.render(
          <Reveal testID="r" appear>
            <Text>Field 1</Text>
          </Reveal>
        )
      })
      frames.push(seen())
      // Asked for after the view's own: what each frame then draws. Nothing
      // here tells of the fade's start (`animationstart`), as a page kept busy
      // does not.
      for (let frame = 0; frame < 3; frame++) {
        await act(async () => {
          await new Promise(resolve => requestAnimationFrame(resolve))
        })
        frames.push(seen())
      }
      expect(frames).deep.equals(['unseen', 'fading', 'fading', 'fading'])
      // Reanimated writes its fades when the page tells of the sheet's load.
      const fades = document.getElementById(
        'ReanimatedPredefinedWebAnimationsStyle'
      ) as HTMLStyleElement
      act(() => {
        fades.dispatchEvent(new window.Event('load'))
      })
      const fadeIn = Array.from(fades.sheet!.cssRules)
        .map(rule => rule.cssText)
        .find(text => /@keyframes FadeIn\b/.test(text))
      expect(fadeIn).match(/0% \{\s*opacity: 0;/)
      expect(outer()!.style.animationDelay).oneOf(['', '0s'])
    } finally {
      restore()
    }
  })

  it('does not stay unseen when its fade is late, or motion comes back before it starts, and leaves nothing when taken away at once', async () => {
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
    const restore = laidOutAsDrawn({ r: 20 })
    // A tab in the background draws no frame until it is looked at again.
    const draw = globalThis.requestAnimationFrame
    const held: FrameRequestCallback[] = []
    const hold = (callback: FrameRequestCallback): number => held.push(callback)
    const look = async (): Promise<void> => {
      globalThis.requestAnimationFrame = draw
      await act(async () => {
        for (const callback of held.splice(0)) callback(performance.now())
      })
    }
    const come = (shown: boolean): void => {
      act(() => {
        root!.render(
          <>
            {shown && (
              <Reveal testID="r" appear>
                <Text>Field 1</Text>
              </Reveal>
            )}
          </>
        )
      })
    }
    try {
      come(false)
      globalThis.requestAnimationFrame = hold
      come(true)
      await wait(50)
      expect(seen()).equals('unseen')
      await look()
      expect(seen()).equals('fading')

      come(false)
      globalThis.requestAnimationFrame = hold
      come(true)
      reduced = false
      act(() => {
        for (const hear of heard) hear(false)
      })
      await look()
      await wait(400)
      expect(seen()).not.equals('unseen')
      expect(outer()!.style.visibility).not.equals('hidden')

      reduced = true
      act(() => {
        for (const hear of heard) hear(true)
      })
      come(false)
      globalThis.requestAnimationFrame = hold
      come(true)
      come(false)
      await look()
      await wait(20)
      expect(document.body.textContent).not.includes('Field 1')
    } finally {
      globalThis.requestAnimationFrame = draw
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
    webFade,
    seen
  }: {
    arrangement: string
    webFade?: BaseAnimationBuilder
    seen: (moved: BaseAnimationBuilder | undefined) => void
  }): React.ReactElement {
    seen(useMovedTransition(arrangement, webFade))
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
    // The fade a page names, for one whose cards take another.
    await render(<Moved arrangement="c" webFade={MOVE_FADE} seen={record} />)
    expect(seen.at(-1)).equals(MOVE_FADE)
  })
})

describe('useReorderedTransition', () => {
  /**
   * A list as its screens draw it: through `useLeaving`, which sets state in
   * the render that is given a new order, so React runs that render twice.
   */
  function Reordered({
    order,
    drops,
    seen
  }: {
    order: string
    /** This order comes of the reader's own drop. */
    drops: boolean
    seen: (moved: BaseAnimationBuilder | undefined) => void
  }): React.ReactElement {
    const dropped = useRef(false)
    const [given, setGiven] = useState(order)
    if (given !== order) {
      // As a drop's handler turns it on, before the render it makes.
      if (drops) dropped.current = true
      setGiven(order)
    }
    const items = useMemo(() => order.split(' '), [order])
    const rows = useLeaving(items, item => item)
    const moved = useReorderedTransition(
      rows.entries
        .filter(entry => entry.shown)
        .map(entry => entry.key)
        .join(' '),
      dropped
    )
    // What was committed, not each pass of the render.
    useLayoutEffect(() => {
      seen(moved)
    })
    return <Text>{order}</Text>
  }

  it('slides rows put back in order, in that render only, and gives a drop none', async () => {
    const seen: Array<BaseAnimationBuilder | undefined> = []
    const record = (moved: BaseAnimationBuilder | undefined): void => {
      seen.push(moved)
    }
    /** What the commits of one order gave, the first given if any was. */
    const given = async (
      order: string,
      drops = false
    ): Promise<BaseAnimationBuilder | undefined> => {
      seen.length = 0
      await render(<Reordered order={order} drops={drops} seen={record} />)
      return seen.find(moved => moved != null)
    }
    await prefer(false)
    expect(await given('a b')).equals(undefined)
    await wait(0)
    // The reader's own drop lands in its gap.
    expect(await given('b a', true)).equals(undefined)
    // Cancel puts the rows back: they slide, in that render only.
    const slide = await given('a b')
    expect(slide).not.equals(undefined)
    expect(await given('a b')).equals(undefined)
    // A row that joins or leaves moves none of the others.
    expect(await given('a c b')).equals(undefined)
    expect(await given('a b')).equals(undefined)
    // With Reduce Motion they cross-fade instead.
    await prefer(true)
    expect(await given('a b')).equals(undefined)
    await wait(0)
    const fade = await given('b a')
    expect(fade).not.equals(undefined)
    expect(fade).not.equals(slide)
  })
})

describe('FieldRowsCard', () => {
  it('brings a row in a short step a frame, though the page is held up midway', async () => {
    await prefer(false)
    const view = (ids: string[]): React.ReactElement => (
      <FieldRowsCard
        fields={ids.map(id => ({ id }))}
        row={({ id }) => <Text>{id}</Text>}
      />
    )
    await render(view(['Field 1']))
    await render(view(['Field 1', 'Field 2']))
    const words = Array.from(host.querySelectorAll<HTMLElement>('*')).find(
      node => node.childElementCount === 0 && node.textContent === 'Field 2'
    )!
    const inner = words.parentElement as HTMLElement & {
      __reactLayoutHandler: (event: unknown) => void
    }
    const row = inner.parentElement!
    await act(async () => {
      inner.__reactLayoutHandler({
        nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 80 } }
      })
    })
    const frames = async (count: number): Promise<void> => {
      await act(async () => {
        for (let i = 0; i < count; i++)
          await new Promise(resolve => requestAnimationFrame(resolve))
      })
    }
    // Past the first few steps, which every ease takes short.
    await frames(5)
    const before = parseFloat(row.style.height)
    expect(before).within(1, 72)
    const until = Date.now() + 200
    while (Date.now() < until);
    await frames(1)
    expect(row.style.height).not.equals('auto')
    expect(parseFloat(row.style.height)).within(before, before + 24)
    expect(Number(row.style.opacity)).lessThan(0.95)
    await wait(500)
    expect(row.style.height).equals('auto')
  })
})

describe('withPacedTiming', () => {
  it('plays a short step a frame however late the frame, so that a page held up shows the ease and not its end', () => {
    let ended: boolean | undefined
    const ease = withPacedTiming(
      1,
      {
        duration: 100,
        easing: progress => progress,
        reduceMotion: ReduceMotion.Never
      },
      finished => {
        ended = finished
      }
    ) as unknown as AnimationObject<number>
    ease.onStart(ease, 0, 1000, undefined)
    const drawn = [1010, 1500, 2000, 2500, 3000, 3500].map(now => {
      const done = ease.onFrame(ease, now)
      return [Math.round(ease.current! * 100), done]
    })
    expect(drawn).deep.equals([
      [10, false],
      [34, false],
      [58, false],
      [82, false],
      [100, true],
      [100, true]
    ])
    ease.callback?.(true)
    expect(ended).equals(true)
  })
})
