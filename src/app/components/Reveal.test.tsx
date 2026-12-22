/* eslint-disable @typescript-eslint/unbound-method -- Retain accessibility functions for restoration. */
import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo, Platform, Pressable, Text } from 'react-native'
import {
  type BaseAnimationBuilder,
  LinearTransition
} from 'react-native-reanimated'

import { onSteadyClock, steadily } from '../../test/steadyClock'
import { LeavingCards } from '../scoring/RosterLists'
import { useMovedTransition } from './presenceMotion'
import { type LeavingEntry, Reveal, useLeaving } from './Reveal'
import { Swapped } from './Swapped'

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
 * Has the page lay out the children of each view named (by its test id, or
 * its first child's where it has none) at the height given, in the commit
 * that draws them, as a browser does, and as React Native does on the phones;
 * jsdom lays out nothing. Change a height before a render to lay them out
 * anew. The function returned puts jsdom's own back.
 */
function laidOutAsDrawn(
  heights: Record<string, number | (() => number)>
): () => void {
  const proto = window.HTMLElement.prototype
  const parent = Object.getOwnPropertyDescriptor(proto, 'offsetParent')!
  const height = Object.getOwnPropertyDescriptor(proto, 'offsetHeight')!
  const box = Object.getOwnPropertyDescriptor(
    window.Element.prototype,
    'getBoundingClientRect'
  )!
  const sizeOf = (node: HTMLElement): number | undefined => {
    const first = node.firstElementChild as HTMLElement | null
    const given =
      heights[node.parentElement?.dataset.testid ?? first?.dataset.testid ?? '']
    if (given == null) return undefined
    const size = typeof given === 'number' ? given : given()
    if (Platform.OS === 'web') return size
    // On the phones a text in a box of a set height, however far around it,
    // is laid out no taller than the box, unless the box scrolls (Yoga's own
    // rule).
    for (let box = node.parentElement; box != null; box = box.parentElement) {
      const most = parseFloat(box.style.height)
      if (Number.isNaN(most)) continue
      return box.style.overflowY === 'scroll' ? size : Math.min(size, most)
    }
    return size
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

describe('Reveal, on a page laid out as it is drawn', function () {
  onSteadyClock()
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

  it('stands at its height as what hid it shows it again, its size observed as nothing meanwhile', async () => {
    const page = globalThis as { ResizeObserver?: unknown }
    const real = page.ResizeObserver
    const observers = new Map<Element, (entries: unknown[]) => void>()
    page.ResizeObserver = class {
      private readonly told: (entries: unknown[]) => void
      constructor(told: (entries: unknown[]) => void) {
        this.told = told
      }

      observe(node: Element, options?: { box?: string }): void {
        if (options?.box === 'border-box') observers.set(node, this.told)
      }

      unobserve(): void {}
      disconnect(): void {}
    }
    const observed = async (height: number): Promise<void> => {
      await act(async () => {
        observers.get(outer()!.firstElementChild!)!([
          { borderBoxSize: [{ blockSize: height }], contentRect: { height } }
        ])
      })
    }
    try {
      await prefer(false)
      const heights: Record<string, number> = { r: 86 }
      restore = laidOutAsDrawn(heights)
      const view = (label: string, shown = true): React.ReactElement => (
        <Reveal testID="r" shown={shown}>
          <Text>{label}</Text>
        </Reveal>
      )
      await render(view('Judge'))
      await observed(86)
      // Its tab is hidden, then on show again.
      delete heights.r
      await observed(0)
      heights.r = 86
      await render(view('Judge, on show'))
      expect(heightOf()).equals('auto')
      // On show, a change made in a render eases as ever.
      heights.r = 120
      await render(view('Judge, two lines'))
      expect(parseFloat(heightOf())).lessThan(110)
      await wait(40)
      // Hidden as it goes, and on again there, it stands at its height.
      await render(view('Judge', false))
      delete heights.r
      await observed(0)
      await render(view('Judge'))
      await wait(40)
      expect(heightOf()).equals('auto')
    } finally {
      page.ResizeObserver = real
    }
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

  /**
   * The look its box has in the render that draws it, before the commit's own
   * effects: what a phone may show for a frame.
   */
  function FirstLook({ seen }: { seen: string[][] }): React.ReactElement {
    React.useLayoutEffect(() => {
      const { height, opacity } = outer()!.style
      seen.push([height, opacity])
    }, [seen])
    return <Text>Offline</Text>
  }

  for (const resizes of [false, true])
    it(`first shown after it was drawn hidden, is nothing in the render that brings it, and each time after${resizes ? ', asked to resize' : ''}`, async () => {
      await prefer(false)
      const drawn = laidOutAsDrawn({ r: 40 })
      const web = onPhone()
      restore = () => {
        web()
        drawn()
      }
      const seen: string[][] = []
      const view = (shown: boolean): React.ReactElement => (
        <Reveal testID="r" shown={shown} resizes={resizes}>
          <FirstLook seen={seen} />
        </Reveal>
      )
      await render(view(false))
      await wait(40)
      for (const time of ['first', 'second']) {
        await render(view(true))
        expect(seen.at(-1), `the ${time} time`).deep.equals(['0px', '0'])
        await wait(400)
        expect(heightOf()).equals(resizes ? '40px' : 'auto')
        expect(opacityOf()).equals(1)
        await render(view(false))
        await wait(400)
        expect(outer()).equals(null)
      }
      expect(seen).has.length(2)
    })

  it(
    'grows to its children’s whole height when a layout reaches it on the way',
    steadily(async () => {
      await prefer(false)
      const drawn = laidOutAsDrawn({ r: 40 })
      const web = onPhone()
      restore = () => {
        web()
        drawn()
      }
      const view = (shown: boolean): React.ReactElement => (
        <Reveal testID="r" shown={shown}>
          <Text>Offline</Text>
        </Reveal>
      )
      await render(view(false))
      await render(view(true))
      const grown: number[] = []
      while (heightOf() !== 'auto') {
        grown.push(parseFloat(heightOf()))
        // The height its children have just been laid out at.
        const inner = outer()!.firstElementChild!
        await layOut(inner.getBoundingClientRect().height)
        await wait(16)
      }
      expect(grown.length).lessThan(20)
      expect(grown.at(-1)).greaterThan(38)
    })
  )

  it(
    'on again while it goes, eases back to its children’s whole height, though a layout reached it on the way, and shrinks from it after',
    steadily(async () => {
      await prefer(false)
      const drawn = laidOutAsDrawn({ r: 40 })
      const web = onPhone()
      restore = () => {
        web()
        drawn()
      }
      const view = (shown: boolean): React.ReactElement => (
        <Reveal testID="r" shown={shown}>
          <Text>Offline</Text>
        </Reveal>
      )
      const relaid = async (): Promise<void> => {
        await layOut(outer()!.firstElementChild!.getBoundingClientRect().height)
      }
      await render(view(true))
      await wait(32)
      await render(view(false))
      await wait(64)
      await relaid()
      const least = parseFloat(heightOf())
      expect(least).greaterThan(0)
      expect(least).lessThan(30)
      await render(view(true))
      const back: number[] = []
      while (heightOf() !== 'auto') {
        back.push(parseFloat(heightOf()))
        await relaid()
        await wait(16)
      }
      expect(back.length).lessThan(20)
      expect(back.at(-1)).greaterThan(38)
      expect(opacityOf()).equals(1)
      await render(view(false))
      await wait(16)
      expect(parseFloat(heightOf())).greaterThan(20)
      await wait(300)
      expect(outer()).equals(null)
    })
  )

  it(
    'asked to resize, eases to all that its children grow to while it stands, laid out in a render or after one',
    steadily(async () => {
      await prefer(false)
      const heights: Record<string, number> = { r: 40 }
      const drawn = laidOutAsDrawn(heights)
      const web = onPhone()
      restore = () => {
        web()
        drawn()
      }
      const view = (label: string): React.ReactElement => (
        <Reveal testID="r" resizes>
          <Text>{label}</Text>
        </Reveal>
      )
      await render(view('One line'))
      await wait(32)
      expect(heightOf()).equals('40px')
      expect(outer()!.style.overflowY).equals('scroll')
      heights.r = 100
      await render(view('Three lines'))
      await wait(300)
      expect(heightOf()).equals('100px')
      heights.r = 130
      await layOut(outer()!.firstElementChild!.getBoundingClientRect().height)
      await wait(300)
      expect(heightOf()).equals('130px')
      heights.r = 60
      await render(view('Two lines'))
      await wait(300)
      expect(heightOf()).equals('60px')
    })
  )

  it(
    'holds another, each growing to its own whole height',
    steadily(async () => {
      await prefer(false)
      const drawn = laidOutAsDrawn({ r: 80, inside: 30 })
      const web = onPhone()
      restore = () => {
        web()
        drawn()
      }
      const view = (outside: boolean, inside: boolean): React.ReactElement => (
        <Reveal testID="r" shown={outside}>
          <Text>Offline</Text>
          <Reveal testID="inside" shown={inside}>
            <Text>One edit</Text>
          </Reveal>
        </Reveal>
      )
      await render(view(false, false))
      await render(view(true, false))
      await wait(300)
      expect(heightOf()).equals('auto')
      await render(view(true, true))
      await layOut(
        outer('inside')!.firstElementChild!.getBoundingClientRect().height,
        'inside'
      )
      await wait(48)
      const midway = parseFloat(heightOf('inside'))
      expect(midway).greaterThan(5)
      expect(midway).lessThan(30)
      expect(heightOf()).equals('auto')
      await wait(300)
      expect(heightOf('inside')).equals('auto')
    })
  )

  it(
    'around words that swap in a box of their own, both come to stand at the words’ whole height, though the words were laid out cut on the way',
    steadily(async () => {
      await prefer(false)
      // The box `Swapped` draws, named as it is first drawn.
      function Words(): React.ReactElement {
        React.useLayoutEffect(() => {
          const press = host.querySelector('[data-testid="held"]')!
          ;(press.firstElementChild as HTMLElement).dataset.testid = 'words'
        }, [])
        return <Text>Not sent</Text>
      }
      const drawn = laidOutAsDrawn({
        words: 40,
        r: () => {
          const own = parseFloat(heightOf('words'))
          return Number.isNaN(own) ? 40 : own
        }
      })
      const web = onPhone()
      restore = () => {
        web()
        drawn()
      }
      const view = (shown: boolean): React.ReactElement => (
        <Reveal testID="r" shown={shown}>
          <Pressable testID="held">
            <Swapped swapKey="refused">
              <Words />
            </Swapped>
          </Pressable>
        </Reveal>
      )
      await render(view(false))
      await render(view(true))
      await wait(48)
      // A layout as the phone made it: the words no taller than the box
      // around them all had grown.
      const cut = parseFloat(heightOf())
      expect(cut).greaterThan(0)
      expect(cut).lessThan(38)
      await layOut(cut, 'words')
      const told = { words: cut, r: 40 }
      for (let frame = 0; frame < 60; frame++) {
        await wait(16)
        for (const box of ['words', 'r'] as const) {
          const inner = outer(box)!.firstElementChild!
          const size = inner.getBoundingClientRect().height
          if (size === told[box]) continue
          told[box] = size
          await layOut(size, box)
        }
      }
      expect(heightOf('words')).equals('40px')
      expect(heightOf()).equals('auto')
      expect(opacityOf()).equals(1)
    })
  )

  for (const by of ['Reduce Motion', 'still'])
    it(
      `hidden as ${by} is turned on, then shown, stands whole as it only fades, and moves again once it is off`,
      steadily(async () => {
        const drawn = laidOutAsDrawn({ r: 40 })
        const web = onPhone()
        restore = () => {
          web()
          drawn()
        }
        await prefer(false)
        const heard: Array<(reduced: boolean) => void> = []
        AccessibilityInfo.addEventListener = ((
          _event: string,
          hear: (reduced: boolean) => void
        ) => {
          heard.push(hear)
          return { remove: () => undefined }
        }) as unknown as typeof AccessibilityInfo.addEventListener
        const seen: string[][] = []
        const view = (shown: boolean, still: boolean): React.ReactElement => (
          <Reveal testID="r" shown={shown} still={still}>
            <FirstLook seen={seen} />
          </Reveal>
        )
        const only = async (on: boolean): Promise<void> => {
          if (by === 'still') await render(view(false, on))
          else
            await act(async () => {
              for (const hear of heard) hear(on)
            })
          await wait(48)
        }
        await render(view(false, false))
        await wait(48)
        await only(true)
        await render(view(true, by === 'still'))
        // Nothing said of its opacity: Reanimated's own fade has it.
        expect(seen.at(-1)![0]).equals('auto')
        expect(['', '1']).contains(seen.at(-1)![1])
        await wait(300)
        expect(heightOf()).equals('auto')
        expect(opacityOf()).equals(1)
        await render(view(false, by === 'still'))
        expect(outer()).equals(null)
        await only(false)
        await render(view(true, false))
        expect(seen.at(-1)).deep.equals(['0px', '0'])
        await wait(300)
        expect(heightOf()).equals('auto')
        expect(opacityOf()).equals(1)
      })
    )

  it(
    'a card that comes back to the top of a list pushes the others down as it grows, not in one frame',
    steadily(async () => {
      await prefer(false)
      const drawn = laidOutAsDrawn({ 'card 3': 70, 'card 4': 70, 'card 5': 70 })
      const web = onPhone()
      restore = () => {
        web()
        drawn()
      }
      const view = (ids: number[]): React.ReactElement => (
        <LeavingCards ids={ids} atOnce={false} gap={16}>
          {id => <Text testID={`card ${id}`}>{id}</Text>}
        </LeavingCards>
      )
      const boxOf = (id: number): HTMLElement =>
        outer(`card ${id}`)!.parentElement!.parentElement!
      await render(view([4, 5]))
      await render(view([3, 4, 5]))
      expect(boxOf(3).nextElementSibling).equals(boxOf(4))
      const heights: number[] = []
      while (boxOf(3).style.height !== 'auto') {
        heights.push(parseFloat(boxOf(3).style.height))
        await wait(16)
      }
      // The room it takes above the others, frame by frame.
      expect(heights.length).greaterThan(8)
      expect(heights[0]).lessThan(35)
      expect(heights.at(-1)).greaterThan(68)
      for (const [at, tall] of heights.entries())
        expect(tall).least(heights[at - 1] ?? 0)
      expect(boxOf(3).style.opacity).equals('1')
    })
  )

  it(
    'shown in the render that has it only fade, does not stay at nothing',
    steadily(async () => {
      await prefer(false)
      const drawn = laidOutAsDrawn({ r: 40 })
      const web = onPhone()
      restore = () => {
        web()
        drawn()
      }
      const view = (shown: boolean): React.ReactElement => (
        <Reveal testID="r" shown={shown} still={shown}>
          <Text>Offline</Text>
        </Reveal>
      )
      await render(view(false))
      await wait(48)
      await render(view(true))
      await wait(48)
      expect(heightOf()).equals('auto')
      expect(opacityOf()).equals(1)
    })
  )

  it('hidden as Reduce Motion is turned off, is nothing in the render that brings it', async () => {
    const drawn = laidOutAsDrawn({ r: 40 })
    const web = onPhone()
    restore = () => {
      web()
      drawn()
    }
    await prefer(true)
    const heard: Array<(reduced: boolean) => void> = []
    AccessibilityInfo.addEventListener = ((
      _event: string,
      hear: (reduced: boolean) => void
    ) => {
      heard.push(hear)
      return { remove: () => undefined }
    }) as unknown as typeof AccessibilityInfo.addEventListener
    const seen: string[][] = []
    const view = (shown: boolean): React.ReactElement => (
      <Reveal testID="r" shown={shown}>
        <FirstLook seen={seen} />
      </Reveal>
    )
    await render(view(false))
    await wait(60)
    await act(async () => {
      for (const hear of heard) hear(false)
    })
    await wait(60)
    await render(view(true))
    expect(seen).deep.equals([['0px', '0']])
    await wait(400)
    expect(heightOf()).equals('auto')
    expect(opacityOf()).equals(1)
  })

  for (const still of [false, true])
    it(`first shown ${still ? 'still' : 'with Reduce Motion on'}, is as tall as its children from the render that brings it`, async () => {
      const drawn = laidOutAsDrawn({ r: 40 })
      const web = onPhone()
      restore = () => {
        web()
        drawn()
      }
      await prefer(!still)
      const seen: string[][] = []
      const view = (shown: boolean): React.ReactElement => (
        <Reveal testID="r" shown={shown} still={still}>
          <FirstLook seen={seen} />
        </Reveal>
      )
      await render(view(false))
      await wait(60)
      await render(view(true))
      expect(seen).deep.equals([['auto', '']])
      await wait(300)
      expect(heightOf()).equals('auto')
      expect(opacityOf()).equals(1)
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
    atOnce,
    seen
  }: {
    items: string[]
    atOnce?: boolean
    seen: (
      entries: Array<LeavingEntry<string>>,
      gone: (key: string) => void
    ) => void
  }): React.ReactElement {
    const { entries, gone } = useLeaving(items, item => item, atOnce)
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

  it('has the items of a drop stand at once, with none going', async () => {
    let last: Array<LeavingEntry<string>> = []
    const seen = (entries: Array<LeavingEntry<string>>): void => {
      last = entries
    }
    await render(<List items={['a', 'b', 'c']} seen={seen} />)
    await render(<List items={['a', 'c']} seen={seen} />)
    await render(<List items={['d', 'c']} atOnce seen={seen} />)
    expect(
      last.map(entry => [entry.key, entry.shown, entry.fresh])
    ).deep.equals([
      ['d', true, false],
      ['c', true, false]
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
})
