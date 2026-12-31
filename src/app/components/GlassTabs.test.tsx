import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo, Platform, StyleSheet } from 'react-native'

import { installFrameClock } from '../../test/frameClock'
import { onSteadyClock } from '../../test/steadyClock'
import { pillPadding } from '../theme/pill'
import { ThemeProvider } from '../theme/ThemeContext'
import { tsBallpark } from '../theme/tsBallpark'
import { ContentInsetContext } from './contentInset'
import { heldHandovers } from './GlassTabs'
import { GlassView } from './GlassView'
import { type PillTab, PillTabs, type PillTabsProps } from './PillTabs'

let root: Root | undefined
let host: HTMLElement | undefined
const restore: Array<() => void> = []

afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  host?.remove()
  host = undefined
  while (restore.length > 0) restore.pop()!()
})

const TABS: PillTab[] = [
  { id: 'past', label: 'Past' },
  { id: 'upcoming', label: 'Upcoming' },
  { id: 'all', label: 'All' }
]

/** Each target's x and width, in order, as the layouts below deliver them. */
const WIDTHS = [80, 120, 60]

const rem = (value: number): string => `${tsBallpark.rem(value)}px`

/** A `#rrggbb` color as the DOM writes it back. */
function hexToRgb(hex: string): string {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))
  return `rgb(${r}, ${g}, ${b})`
}

interface Fiber {
  type: unknown
  memoizedProps: Record<string, unknown> | null
  return: Fiber | null
  child: Fiber | null
  sibling: Fiber | null
  stateNode: unknown
}

function fiberOf(node: Element): Fiber {
  const key = Object.keys(node).find(name => name.startsWith('__reactFiber'))!
  return (node as unknown as Record<string, Fiber>)[key]
}

/** The props of the nearest component above `node` that takes `key`. */
function propsWith(node: Element, key: string): Record<string, unknown> {
  let fiber: Fiber | null = fiberOf(node)
  while (fiber != null && !(key in (fiber.memoizedProps ?? {})))
    fiber = fiber.return
  if (fiber == null) throw new Error(`nothing above takes ${key}`)
  return fiber.memoizedProps!
}

/**
 * The `GlassView` the pill holds, or undefined for a filled pill. Read from
 * the root's current tree: a node's own fiber can be the stale alternate.
 */
function glassOf(pill: HTMLElement): Record<string, unknown> | undefined {
  if (pill.firstElementChild == null) return undefined
  const key = Object.keys(host!).find(name =>
    name.startsWith('__reactContainer')
  )!
  const container = (host as unknown as Record<string, Fiber>)[key]
  const current = (container.stateNode as { current: Fiber }).current
  const stack: Array<Fiber | null> = [current]
  while (stack.length > 0) {
    const fiber = stack.pop()
    if (fiber == null) continue
    if (fiber.type === GlassView) return fiber.memoizedProps ?? undefined
    stack.push(fiber.sibling, fiber.child)
  }
  return undefined
}
// eslint-disable-next-line @typescript-eslint/unbound-method -- Restored after the suite.
const reduceQuery = AccessibilityInfo.isReduceMotionEnabled

/** A face of the label that shows: `active` or `idle`. */
function face(label: string, which: 'active' | 'idle'): HTMLElement {
  return tab(label).querySelector<HTMLElement>(
    `[data-testid="glass-tab-face-${which}"]`
  )!
}

/** A colour the DOM wrote back, as `rgb(r, g, b)`, whatever its alpha. */
function rgbOf(color: string): string {
  const parts = /rgba?\(([^)]*)\)/.exec(color)
  if (parts == null) return color
  const [r, g, b] = parts[1]
    .split(',')
    .map(part => Math.round(parseFloat(part)))
  return `rgb(${r}, ${g}, ${b})`
}

/**
 * Puts the test past the handover's 1.5 seconds, so a strip it draws starts
 * its pill in place rather than where the last test's strip left it.
 */
function freshStrips(): void {
  const now = Date.now
  Date.now = () => now() + 2000
  restore.push(() => {
    Date.now = now
  })
}

/** The opacity a face is drawn at right now. */
function opacity(node: HTMLElement): number {
  const { opacity } = getComputedStyle(node)
  return opacity === '' ? 1 : parseFloat(opacity)
}

function onIos(version = '26.0'): void {
  const was = Platform.OS
  // The web's Platform answers its version through a getter.
  const wasVersion = Object.getOwnPropertyDescriptor(Platform, 'Version')!
  Platform.OS = 'ios'
  Object.defineProperty(Platform, 'Version', {
    configurable: true,
    get: () => version
  })
  restore.push(() => {
    Platform.OS = was
    Object.defineProperty(Platform, 'Version', wasVersion)
  })
}

let selections: string[] = []

function Harness(
  props: Partial<PillTabsProps> & { initial?: string }
): React.ReactElement {
  const { initial = 'past', ...rest } = props
  const [selected, setSelected] = useState(initial)
  return (
    <PillTabs
      tabs={TABS}
      accessibilityLabel="When"
      {...rest}
      selected={selected}
      onSelect={id => {
        selections.push(id)
        setSelected(id)
      }}
    />
  )
}

async function render(
  element: React.ReactElement,
  reduced = false
): Promise<HTMLElement> {
  selections = []
  AccessibilityInfo.isReduceMotionEnabled = async () => reduced
  restore.push(() => {
    AccessibilityInfo.isReduceMotionEnabled = reduceQuery
  })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root?.render(<ThemeProvider>{element}</ThemeProvider>)
  })
  return host
}

async function rerender(element: React.ReactElement): Promise<void> {
  await act(async () => {
    root?.render(<ThemeProvider>{element}</ThemeProvider>)
  })
}

function list(container: ParentNode = document): HTMLElement {
  return container.querySelector<HTMLElement>('[role="tablist"]')!
}

function targets(container: ParentNode = document): HTMLElement[] {
  return [...list(container).querySelectorAll<HTMLElement>('[role="tab"]')]
}

function pill(container: ParentNode = document): HTMLElement {
  return list(container).querySelector<HTMLElement>(
    '[data-testid="glass-tab-pill"]'
  )!
}

/** Every tab drawn, those on their way out too, in order. */
function drawnTabs(): HTMLElement[] {
  return [...list().querySelectorAll<HTMLElement>('[aria-label]')]
}

/** The tab that says `label`, one on its way out included. */
function tab(label: string): HTMLElement {
  return drawnTabs().find(n => n.getAttribute('aria-label') === label)!
}

/** Every tab's slot, those of tabs on their way out too, in order. */
function slots(): HTMLElement[] {
  return [...list().querySelectorAll<HTMLElement>('[data-testid="pill-slot"]')]
}

function slotOf(label: string): HTMLElement {
  return slots().find(
    slot => slot.querySelector(`[aria-label="${label}"]`) != null
  )!
}

/** Tells a slot and its tab they are `width` wide: jsdom lays nothing out. */
async function layOutSlot(label: string, width: number): Promise<void> {
  await act(async () => {
    for (const node of [slotOf(label).firstElementChild, tab(label)])
      (node as LayoutTarget).__reactLayoutHandler({
        nativeEvent: { layout: { x: 0, y: 0, width, height: 48 } }
      })
  })
}

/** How far the pill is drawn from its place. */
function driftOf(node: HTMLElement): number {
  const [, x] = /translateX\((-?[\d.e-]+)px\)/.exec(node.style.transform) ?? []
  return parseFloat(x)
}

type LayoutTarget = HTMLElement & {
  __reactLayoutHandler: (event: {
    nativeEvent: {
      layout: { x: number; y: number; width: number; height: number }
    }
  }) => void
}

/** Lays the targets out side by side at `WIDTHS`, as React Native would. */
async function layOut(
  container: ParentNode = document,
  widths = WIDTHS
): Promise<number[]> {
  const xs: number[] = []
  let x = 0
  await act(async () => {
    targets(container).forEach((target, at) => {
      xs.push(x)
      ;(target as LayoutTarget).__reactLayoutHandler({
        nativeEvent: { layout: { x, y: 0, width: widths[at], height: 48 } }
      })
      x += widths[at]
    })
  })
  // The pill's animated style is written on the next frame.
  await settle(50)
  return xs
}

/**
 * Holds the animation clock still (Reanimated reads `performance.now`) and
 * moves it only by `tick`, so a sampled animation lands on the same frames
 * however loaded the machine is. `release` gives the real clock back.
 */
function holdClock(): {
  tick: (ms: number) => Promise<void>
  release: () => void
} {
  const real = performance.now.bind(performance)
  let now = real()
  performance.now = () => now
  const release = (): void => {
    performance.now = real
  }
  restore.push(release)
  return {
    async tick(ms: number): Promise<void> {
      now += ms
      // One frame steps the animation, the next writes its style.
      await act(async () => {
        for (let i = 0; i < 2; i++)
          await new Promise(resolve => requestAnimationFrame(resolve))
      })
    },
    release
  }
}

/**
 * Waits `ms`; with none given, until the pill rests: a page slow to draw
 * takes longer over its travel.
 */
async function settle(ms?: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms ?? 700))
  })
  if (ms != null) return
  const drawn = (): string =>
    [...document.querySelectorAll('[data-testid="glass-tab-pill"]')]
      .map(node => node.getAttribute('style') ?? '')
      .join()
  let was: string | undefined
  for (let look = 0; look < 30 && was !== drawn(); look++) {
    was = drawn()
    await settle(100)
  }
}

const side = tsBallpark.rem(0.875)
const pad = pillPadding(tsBallpark.rem(2.25))

/** Where the pill sits under the target at `x` of `width`. */
function under(x: number, width: number): [string, string] {
  return [`${x + side - pad}px`, `${width - 2 * side + 2 * pad}px`]
}

function placed(): [string, string] {
  return [pill().style.left, pill().style.width]
}

describe('the glass tab strip', function () {
  it('draws one pill under the selected tab, its label between the pill’s arcs', async function () {
    await render(<Harness />)
    const xs = await layOut()
    // The same layouts again change nothing.
    await layOut()
    expect(list().querySelectorAll('[data-testid="glass-tab-pill"]')).length(1)
    expect(placed()).deep.equals(under(xs[0], WIDTHS[0]))
    // The label box is the target less its sides, so the pill reaches past
    // it by the pill's padding on each side: half the pill's height.
    const labelWidth = WIDTHS[0] - 2 * side
    expect(parseFloat(pill().style.width) - labelWidth).equals(2 * pad)
    expect(pad).equals(tsBallpark.rem(2.25) / 2)
    const box = tab('Past').querySelector<HTMLElement>(
      '[data-testid="glass-tab-label"]'
    )!
    expect(getComputedStyle(box).height).equals(rem(2.25))
    expect(getComputedStyle(box).justifyContent).equals('center')
    expect(getComputedStyle(pill()).height).equals(rem(2.25))
    expect(getComputedStyle(pill()).top).equals(rem(0.375))
  })

  it('moves the pill to a tab that is chosen, and says which was chosen', async function () {
    await render(<Harness />)
    const xs = await layOut()
    await act(async () => {
      tab('All').click()
    })
    expect(selections).deep.equals(['all'])
    await settle()
    expect(placed()).deep.equals(under(xs[2], WIDTHS[2]))
    await act(async () => {
      tab('Upcoming').click()
    })
    await settle()
    expect(placed()).deep.equals(under(xs[1], WIDTHS[1]))
  })

  it('is a tablist whose selected tab alone is aria-selected, and its idle face is hidden and takes no tap', async function () {
    await render(<Harness />)
    expect(list().getAttribute('aria-label')).equals('When')
    const selected = targets().map(n => n.getAttribute('aria-selected'))
    expect(selected).deep.equals(['true', 'false', 'false'])
    for (const target of targets()) {
      const box = target.querySelector('[data-testid="glass-tab-label"]')!
      // The idle face, whose text is the label's again.
      const hidden = box.querySelectorAll('[aria-hidden="true"]')
      expect(hidden).length(1)
      expect(hidden[0].getAttribute('data-testid')).equals(
        'glass-tab-face-idle'
      )
      // Drawn over the active face, it never takes a tap: its text is a
      // pseudo-element, which a hit test cannot trace back to the tab.
      expect(getComputedStyle(hidden[0]).pointerEvents).equals('none')
      expect(
        getComputedStyle(
          box.querySelector('[data-testid="glass-tab-face-active"]')!
        ).pointerEvents
      ).not.equals('none')
    }
    await act(async () => {
      tab('Upcoming').click()
    })
    expect(targets().map(n => n.getAttribute('aria-selected'))).deep.equals([
      'false',
      'true',
      'false'
    ])
  })

  it('holds each tab at the wider of its two faces, whichever is selected', async function () {
    await render(<Harness />)
    const faces = (): string[][] =>
      targets().map(target =>
        (['active', 'idle'] as const).map(which => {
          const node = face(target.getAttribute('aria-label')!, which)
          const style = getComputedStyle(node)
          const text = getComputedStyle(node.querySelector('div[dir]')!)
          return [
            style.position,
            style.height,
            style.marginTop,
            text.fontWeight,
            text.fontSize
          ].join(' ')
        })
      )
    const before = faces()
    // Both faces in the label box's flow, as tall as the pill: the semibold
    // active one, and the regular idle one pulled up over it, so the box
    // takes the wider of the two and each is drawn whole.
    expect(before[0][0]).equals(`relative ${rem(2.25)} 0px 600 14px`)
    expect(before[0][1]).equals(`relative ${rem(2.25)} -${rem(2.25)} 400 14px`)
    const box = tab('Past').querySelector<HTMLElement>(
      '[data-testid="glass-tab-label"]'
    )!
    expect(getComputedStyle(box).alignItems).equals('stretch')
    // The idle face's text is drawn from an attribute, so a tab's text is
    // its label once.
    const drawn = tab('Past').querySelectorAll('[data-glass-sizer]')
    expect([...drawn].map(n => n.getAttribute('data-glass-sizer'))).deep.equals(
      ['Past']
    )
    expect(tab('Past').textContent).equals('Past')
    await act(async () => {
      tab('All').click()
    })
    expect(faces()).deep.equals(before)
  })

  it('draws each label whole, never cut to an ellipsis', async function () {
    for (const props of [{}, { dense: true }, { size: 'small' as const }]) {
      await render(<Harness {...props} />)
      for (const target of targets()) {
        const label = target.getAttribute('aria-label')!
        const active = face(label, 'active')
        // In the flow, so the box is as wide as the text: a phone's rounding
        // has nothing narrower to cut it to.
        expect(getComputedStyle(active).position).equals('relative')
        expect(getComputedStyle(active).justifyContent).equals('center')
        const text = active.querySelector<HTMLElement>('div[dir]')!
        expect(getComputedStyle(text).textOverflow).not.equals('ellipsis')
        // On one line, however narrow the slot a joining tab is measured in.
        expect(getComputedStyle(text).whiteSpace).equals('nowrap')
        expect(active.textContent).equals(label)
      }
      await act(async () => {
        root?.unmount()
      })
      root = undefined
      host?.remove()
    }
  })

  it('draws small strips as a 32-point pill in 44-point targets that meet', async function () {
    await render(<Harness size="small" stacked />)
    const target = targets()[0]
    const box = target.querySelector<HTMLElement>(
      '[data-testid="glass-tab-label"]'
    )!
    expect(getComputedStyle(box).height).equals('32px')
    expect(getComputedStyle(pill()).height).equals('32px')
    // 6 above and below: a 44-point target.
    expect(getComputedStyle(target).paddingTop).equals('6px')
    expect(getComputedStyle(target).paddingBottom).equals('6px')
    // The pill's padding and 4 more on each side, and no gap between.
    expect(getComputedStyle(target).paddingLeft).equals('20px')
    const row = slots()[0].parentElement!
    expect(['', '0px']).includes(getComputedStyle(row).gap)
    expect(getComputedStyle(row).marginLeft).equals('-4px')
    const xs = await layOut(document, [60, 70, 50])
    // A strip with these tabs went a moment ago: its pill travels here.
    await settle()
    expect(placed()).deep.equals([`${xs[0] + 20 - 16}px`, `${60 - 40 + 32}px`])
    const label = box.querySelector<HTMLElement>('div[dir]')!
    expect(getComputedStyle(label).fontSize).equals('12px')
  })

  it('narrows only the gaps of a dense strip, never the pill around a label', async function () {
    await render(<Harness dense />)
    const target = targets()[0]
    expect(getComputedStyle(target).paddingLeft).equals(rem(0.75))
    const box = target.querySelector<HTMLElement>(
      '[data-testid="glass-tab-label"]'
    )!
    expect(getComputedStyle(box).height).equals(rem(2.25))
    const xs = await layOut()
    const dense = tsBallpark.rem(0.75)
    expect(placed()).deep.equals([
      `${xs[0] + dense - pad}px`,
      `${WIDTHS[0] - 2 * dense + 2 * pad}px`
    ])
  })

  it('keeps its room above and below unless it is stacked', async function () {
    const container = await render(<Harness />)
    const content = list(container).firstElementChild as HTMLElement
    expect(getComputedStyle(content).paddingTop).equals(rem(0.25))
    await rerender(<Harness stacked />)
    expect(
      getComputedStyle(list(container).firstElementChild!).paddingTop
    ).equals('0px')
  })

  it('reaches the screen’s edges through the column’s padding, unless told not to', async function () {
    const container = await render(
      <ContentInsetContext.Provider value={{ left: 16, right: 20 }}>
        <Harness style={{ flexGrow: 0 }} />
      </ContentInsetContext.Provider>
    )
    const strip = list(container)
    expect(getComputedStyle(strip).marginLeft).equals('-16px')
    expect(getComputedStyle(strip).marginRight).equals('-20px')
    expect(getComputedStyle(strip).flexGrow).equals('0')
    expect(getComputedStyle(strip.firstElementChild!).paddingLeft).equals(
      '16px'
    )
    await rerender(
      <ContentInsetContext.Provider value={{ left: 16, right: 20 }}>
        <Harness bleed={false} />
      </ContentInsetContext.Provider>
    )
    expect(getComputedStyle(list(container)).marginLeft).not.equals('-16px')
    expect(
      getComputedStyle(list(container).firstElementChild!).paddingLeft
    ).equals(rem(0.25))
  })

  it('draws a badge in the face that shows', async function () {
    await render(
      <Harness
        tabs={[
          { id: 'videos', label: 'Videos', badge: '3' },
          { id: 'plays', label: 'Plays' }
        ]}
        initial="videos"
      />
    )
    expect(face('Videos', 'active').textContent).equals('Videos3')
  })

  it('scrolls to centre the selected tab in a strip too narrow for its tabs', async function () {
    const scrolled: Array<{ left?: number }> = []
    const own = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scroll')
    Object.defineProperty(HTMLElement.prototype, 'scroll', {
      configurable: true,
      writable: true,
      value(options?: ScrollToOptions | number) {
        if (typeof options === 'object') scrolled.push({ left: options.left })
      }
    })
    restore.push(() => {
      if (own != null)
        Object.defineProperty(HTMLElement.prototype, 'scroll', own)
      else delete (HTMLElement.prototype as Partial<HTMLElement>).scroll
    })
    // The row starts past the content's padding, and by its own margin, the
    // pill's padding less a target's side.
    const margin = pad - side
    for (const [inset, padding] of [
      [undefined, tsBallpark.rem(0.25)],
      [{ left: 16, right: 20 }, 16]
    ] as const) {
      await render(
        <ContentInsetContext.Provider value={inset ?? { left: 0, right: 0 }}>
          <Harness />
        </ContentInsetContext.Provider>
      )
      await act(async () => {
        ;(list() as LayoutTarget).__reactLayoutHandler({
          nativeEvent: { layout: { x: 0, y: 0, width: 100, height: 56 } }
        })
      })
      await layOut()
      await act(async () => {
        tab('All').click()
      })
      // The third tab's middle in the content, less half the strip.
      expect(scrolled.at(-1)).deep.equals({
        left: padding + margin + 200 + 30 - 50
      })
      await act(async () => {
        root?.unmount()
      })
      root = undefined
      host?.remove()
    }
  })

  /** Every `scroll` the strip asks of the page, with whether it eases. */
  function scrolls(): Array<{ left?: number; behavior?: string }> {
    const scrolled: Array<{ left?: number; behavior?: string }> = []
    const own = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scroll')
    Object.defineProperty(HTMLElement.prototype, 'scroll', {
      configurable: true,
      writable: true,
      value(options?: ScrollToOptions | number) {
        if (typeof options === 'object')
          scrolled.push({ left: options.left, behavior: options.behavior })
      }
    })
    restore.push(() => {
      if (own != null)
        Object.defineProperty(HTMLElement.prototype, 'scroll', own)
      else delete (HTMLElement.prototype as Partial<HTMLElement>).scroll
    })
    return scrolled
  }
  /** Gives the strip `width` on screen. */
  async function stripOf(width: number): Promise<void> {
    await act(async () => {
      ;(list() as LayoutTarget).__reactLayoutHandler({
        nativeEvent: { layout: { x: 0, y: 0, width, height: 56 } }
      })
    })
  }
  /** A finger scrolls the strip to `x`. */
  async function swipeTo(x: number): Promise<void> {
    const node = list()
    Object.defineProperty(node, 'scrollLeft', {
      configurable: true,
      get: () => x
    })
    await act(async () => {
      node.dispatchEvent(new node.ownerDocument.defaultView!.Event('scroll'))
    })
    // Past the scroll's end, which reports once more.
    await settle(150)
  }
  /** Where the row starts in the content: its padding and margin. */
  const rowAt = tsBallpark.rem(0.25) + pad - side

  it('places a strip that opens on a later tab at once, and eases only to a new selection', async function () {
    const scrolled = scrolls()
    await render(<Harness initial="all" />)
    await stripOf(100)
    await layOut()
    expect(scrolled.at(-1)).deep.equals({
      left: rowAt + 200 + 30 - 50,
      behavior: 'auto'
    })
    expect(scrolled.some(call => call.behavior === 'smooth')).equals(false)
    await act(async () => {
      tab('Past').click()
    })
    expect(scrolled.at(-1)).deep.equals({ left: 0, behavior: 'smooth' })
  })

  it('leaves where a finger scrolled the strip through a relayout, unless it pushed the selected tab out of view', async function () {
    const scrolled = scrolls()
    await render(<Harness initial="upcoming" />)
    await stripOf(150)
    await layOut()
    expect(scrolled.at(-1)).deep.equals({
      left: rowAt + 80 + 60 - 75,
      behavior: 'auto'
    })
    // Swiped on to the last tab, the selected one half off the strip: a
    // badge on an earlier tab leaves it there.
    await swipeTo(rowAt + 150)
    const count = scrolled.length
    await layOut(document, [100, 120, 60])
    await settle(50)
    expect(scrolled.length).equals(count)
    // Swiped back to where it is whole: a relayout that pushes it out of
    // view brings it back, at once.
    await swipeTo(rowAt + 80)
    await layOut(document, [140, 120, 60])
    expect(scrolled.length).equals(count + 1)
    expect(scrolled.at(-1)).deep.equals({
      left: rowAt + 140 + 60 - 75,
      behavior: 'auto'
    })
  })

  it('starts a strip that replaces one with the same handover key where that one’s pill was, and later ones in place', async function () {
    onIos()
    await render(<Harness initial="all" handover="sections" />)
    await layOut()
    await settle(500)
    expect(heldHandovers()).deep.equals(['sections'])
    await act(async () => {
      root?.unmount()
    })
    // Another strip with the same key, straight after: its pill travels
    // from where the last one was, so it is lifted on the way.
    await render(<Harness initial="past" handover="sections" />)
    // Before its tabs are laid out it already draws the pill where the last
    // one left it, under All, with All's label active over it and Past's
    // idle on the bare strip: no frame without a pill, or with a white label
    // on the bare strip.
    expect(placed(), 'unplaced').deep.equals(under(200, WIDTHS[2]))
    expect(opacity(face('Past', 'active')), 'Past unplaced').equals(0)
    expect(opacity(face('All', 'active')), 'All unplaced').equals(1)
    // Held at the travel's first frame: the pill starts under All, and All's
    // label is active over it, to follow it out.
    const clock = holdClock()
    await layOut()
    const tint = (): unknown => glassOf(pill())?.tint
    expect(tint(), 'tint 1').equals(`${tsBallpark.pillActiveBackground}33`)
    expect(placed(), 'handed over').deep.equals(under(200, WIDTHS[2]))
    expect(opacity(face('All', 'active')), 'All at the start').equals(1)
    expect(opacity(face('Past', 'active')), 'Past at the start').equals(0)
    clock.release()
    await settle()
    expect(tint(), 'tint 2').equals(`${tsBallpark.pillActiveBackground}8C`)
    expect(placed()).deep.equals(under(0, WIDTHS[0]))
    expect(opacity(face('All', 'active')), 'All at rest').equals(0)
    expect(opacity(face('Past', 'active')), 'Past at rest').equals(1)
    await act(async () => {
      root?.unmount()
    })
    // Past the handover's 1.5 seconds, a strip starts in place, at rest, and
    // the key is let go of.
    const now = Date.now
    Date.now = () => now() + 2000
    restore.push(() => {
      Date.now = now
    })
    await render(<Harness initial="all" handover="sections" />)
    await layOut()
    expect(tint(), 'tint 3').equals(`${tsBallpark.pillActiveBackground}8C`)
    expect(placed()).deep.equals(under(200, WIDTHS[2]))
    await act(async () => {
      root?.unmount()
    })
    Date.now = () => now() + 4000
    await render(<Harness initial="all" />)
    expect(heldHandovers()).deep.equals([])
  })

  it('hands the pill over to a strip that replaces one in the same commit, however long the pill rested', async function () {
    onIos()
    await render(<Harness key="game" initial="all" handover="dwell" />)
    await layOut()
    await settle(500)
    // Longer than the handover's 1.5 seconds on All before the switch: the
    // strip going is still showing, so the pill is still handed over.
    const now = Date.now
    Date.now = () => now() + 2000
    restore.push(() => {
      Date.now = now
    })
    const clock = holdClock()
    await rerender(<Harness key="videos" initial="past" handover="dwell" />)
    // The first frame draws the pill under All, with All's label active over
    // it and Past's idle.
    expect(placed(), 'first frame').deep.equals(under(200, WIDTHS[2]))
    expect(opacity(face('All', 'active')), 'All first frame').equals(1)
    expect(opacity(face('Past', 'active')), 'Past first frame').equals(0)
    // Laid out, held at the travel's first frame: the pill is still under
    // All, and All's label follows it out.
    await layOut()
    expect(placed(), 'travel start').deep.equals(under(200, WIDTHS[2]))
    expect(opacity(face('All', 'active')), 'All at the start').equals(1)
    expect(opacity(face('Past', 'active')), 'Past at the start').equals(0)
    // Partway, All has started to let go as the trailing edge leaves it.
    await clock.tick(200)
    expect(opacity(face('All', 'active')), 'All partway').lessThan(1)
    clock.release()
    await settle()
    expect(placed()).deep.equals(under(0, WIDTHS[0]))
    expect(opacity(face('All', 'active')), 'All at rest').equals(0)
    expect(opacity(face('Past', 'active')), 'Past at rest').equals(1)
    // Let go of, so the next case starts with no handover held.
    await act(async () => {
      root?.unmount()
    })
    Date.now = () => now() + 4000
    expect(heldHandovers()).deep.equals([])
  })

  it('starts the pill in place in another screen’s strip with the same tabs', async function () {
    onIos()
    await render(<Harness initial="all" />)
    await layOut()
    await settle(500)
    await act(async () => {
      root?.unmount()
    })
    // The same tabs straight after, with no handover key: not the strip it
    // replaced, so nothing travels.
    await render(<Harness initial="past" />)
    await layOut()
    expect(glassOf(pill())?.tint).equals(`${tsBallpark.pillActiveBackground}8C`)
    expect(placed()).deep.equals(under(0, WIDTHS[0]))
    expect(heldHandovers()).deep.equals([])
  })

  it('carries the pill with its tab through a relayout, with no lift or fade', async function () {
    onIos()
    await render(<Harness initial="upcoming" />)
    await layOut()
    await settle()
    // The tabs before it grow (a badge, a late font, a wider window).
    const xs = await layOut(document, [100, 140, 60])
    const seen: Array<{ opacity: number; transform: string }> = []
    for (let i = 0; i < 10; i++) {
      await settle(16)
      seen.push({
        opacity: opacity(pill()),
        transform: pill().style.transform
      })
    }
    expect(placed()).deep.equals(under(xs[1], 140))
    for (const frame of seen) {
      expect(frame.opacity).equals(1)
      expect(frame.transform).equals('translateX(0px) scale(1)')
    }
    expect(glassOf(pill())?.tint).equals(`${tsBallpark.pillActiveBackground}8C`)
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    host?.remove()
  })

  it('fades the pill out while the selection is none of its tabs, and back in under the next', async function () {
    await render(<Harness />)
    const xs = await layOut()
    await act(async () => {
      tab('Upcoming').click()
    })
    await settle()
    // Upcoming leaves the strip while it is still selected.
    await rerender(<Harness tabs={[TABS[0], TABS[2]]} />)
    await settle()
    expect(opacity(pill())).equals(0)
    // The tab the pill left before shows its idle face.
    expect(opacity(face('Past', 'active'))).equals(0)
    expect(opacity(face('Past', 'idle'))).equals(1)
    await act(async () => {
      tab('All').click()
    })
    await settle()
    expect(opacity(pill())).equals(1)
    // All moved up to where Upcoming was, though it reported no layout.
    expect(xs[1]).equals(WIDTHS[0])
    expect(placed()).deep.equals(under(xs[1], WIDTHS[2]))
  })

  // A browser reports a tab's layout only when it resizes, so the tabs a
  // change only moves report nothing: none is delivered for them here.
  it('keeps the pill under the selected tab as tabs before it leave, move or arrive', async function () {
    await render(<Harness initial="all" />)
    await layOut()
    await settle()
    expect(placed()).deep.equals(under(200, WIDTHS[2]))
    // Past, before it, leaves: All moves up by Past's width.
    await rerender(<Harness tabs={[TABS[1], TABS[2]]} />)
    await settle()
    expect(placed()).deep.equals(under(WIDTHS[1], WIDTHS[2]))
    // All moves to the front.
    await rerender(<Harness tabs={[TABS[2], TABS[1]]} />)
    await settle()
    expect(placed()).deep.equals(under(0, WIDTHS[2]))
    // Past comes back before the other two, and reports its own width.
    await rerender(<Harness tabs={TABS} />)
    await act(async () => {
      ;(tab('Past') as LayoutTarget).__reactLayoutHandler({
        nativeEvent: { layout: { x: 0, y: 0, width: 90, height: 48 } }
      })
    })
    await settle()
    expect(placed()).deep.equals(under(90 + WIDTHS[1], WIDTHS[2]))
  })

  it('grows a tab that joins from no width, the pill going along with its label, and settles it', async function () {
    await render(<Harness initial="all" tabs={[TABS[0], TABS[2]]} />)
    await layOut(document, [80, 60])
    await settle()
    // Tabs of the first draw stand as they are.
    expect(slotOf('Past').style.width).equals('')
    expect(placed()).deep.equals(under(80, 60))
    await rerender(<Harness tabs={TABS} />)
    expect(slots().indexOf(slotOf('Upcoming'))).equals(1)
    expect(parseFloat(slotOf('Upcoming').style.width)).equals(0)
    const clock = holdClock()
    await layOutSlot('Upcoming', 120)
    // It eases from the first frame that draws it.
    await clock.tick(0)
    await clock.tick(60)
    const midway = parseFloat(slotOf('Upcoming').style.width)
    expect(midway).greaterThan(0)
    expect(midway).lessThan(120)
    expect(opacity(slotOf('Upcoming'))).lessThan(1)
    // The pill is on its way to its new place, with its label.
    const drift = driftOf(pill())
    expect(drift).greaterThan(-120)
    expect(drift).lessThan(0)
    clock.release()
    await settle()
    // Settled: it sizes to its own label again.
    expect(['', 'auto']).includes(slotOf('Upcoming').style.width)
    expect(placed()).deep.equals(under(200, 60))
    expect(driftOf(pill())).equals(0)
  })

  it('keeps a tab that leaves in its place while it shrinks and fades, unchoosable, then removes it', async function () {
    const chosen: string[] = []
    const strip = (tabs: PillTab[]): React.ReactElement => (
      <PillTabs
        tabs={tabs}
        selected="all"
        onSelect={id => {
          chosen.push(id)
        }}
        accessibilityLabel="Games"
      />
    )
    await render(strip(TABS))
    await layOut()
    await layOutSlot('Upcoming', 120)
    await settle()
    await rerender(strip([TABS[0], TABS[2]]))
    expect(slots()).length(3)
    const leaving = slotOf('Upcoming')
    expect(getComputedStyle(leaving).pointerEvents).equals('none')
    // Read as nothing now: no longer one of the strip's tabs.
    expect(targets().map(n => n.getAttribute('aria-label'))).deep.equals([
      'Past',
      'All'
    ])
    expect(leaving.getAttribute('aria-hidden')).equals('true')
    await act(async () => {
      leaving.querySelector<HTMLElement>('[aria-label="Upcoming"]')!.click()
    })
    expect(chosen).deep.equals([])
    await settle()
    expect(slots()).length(2)
    expect(placed()).deep.equals(under(80, 60))
    expect(driftOf(pill())).equals(0)
  })

  it('places every tab again when one comes back before it has gone, with no new layout', async function () {
    await render(<Harness initial="all" />)
    await layOut()
    await settle()
    expect(placed()).deep.equals(under(200, WIDTHS[2]))
    await rerender(<Harness tabs={[TABS[0], TABS[2]]} />)
    expect(slots()).length(3)
    await rerender(<Harness tabs={TABS} />)
    await settle()
    expect(slots()).length(3)
    expect(placed()).deep.equals(under(200, WIDTHS[2]))
    // A tab after it still takes the pill.
    await act(async () => {
      tab('Upcoming').click()
    })
    await settle()
    expect(placed()).deep.equals(under(WIDTHS[0], WIDTHS[1]))
  })

  it('shows a tab leave, though the page it leaves is slow to draw', async function () {
    await render(<Harness initial="all" />)
    await layOut()
    await layOutSlot('Upcoming', 120)
    await settle()
    await rerender(<Harness tabs={[TABS[0], TABS[2]]} />)
    // The rest of the page takes longer than the whole ease.
    const drawn = performance.now() + 250
    while (performance.now() < drawn);
    await settle(20)
    expect(slots()).length(3)
    expect(opacity(slotOf('Upcoming'))).greaterThan(0.5)
    await settle()
    expect(slots()).length(2)
    await act(async () => {
      root?.unmount()
    })
    host?.remove()
  })

  it('travels the pill to a tab chosen as the selected one leaves, at that tab’s new place', async function () {
    const plays = { id: 'plays', label: 'Plays' }
    const box = { id: 'box', label: 'Box score' }
    const videos = { id: 'videos', label: 'Videos' }
    const info = { id: 'info', label: 'Info' }
    const strip = (tabs: PillTab[], selected: string): React.ReactElement => (
      <PillTabs
        tabs={tabs}
        selected={selected}
        onSelect={() => {}}
        accessibilityLabel="Sections"
      />
    )
    await render(strip([plays, box, videos, info], 'plays'))
    await layOut(document, [70, 110, 80, 50])
    await settle()
    expect(placed()).deep.equals(under(0, 70))
    // Plays goes and Info, last, moves to the front and is selected.
    await rerender(strip([info, box, videos], 'info'))
    const [, fromWidth] = under(0, 70).map(parseFloat)
    const [endLeft, endWidth] = under(0, 50).map(parseFloat)
    const rights: number[] = []
    const widths: number[] = []
    const scales: number[] = []
    for (let i = 0; i < 30; i++) {
      await settle(20)
      const left = parseFloat(pill().style.left)
      widths.push(parseFloat(pill().style.width))
      rights.push(left + widths[widths.length - 1])
      const scale = /scale\(([\d.]+)\)/.exec(pill().style.transform)
      scales.push(scale == null ? 1 : parseFloat(scale[1]))
    }
    // It eases from Plays' place to Info's new one, with the strip's lift,
    // and never heads for where Info was, past Videos.
    expect(Math.max(...rights)).at.most(endLeft + fromWidth)
    expect(widths.some(w => w > endWidth && w < fromWidth)).equals(true)
    expect(Math.max(...scales)).greaterThan(1)
    await settle()
    expect(placed()).deep.equals(under(0, 50))
    expect(opacity(pill())).equals(1)
  })

  it('dims a pressed tab that is not selected, and only that one', async function () {
    await render(<Harness />)
    await layOut()
    /** The target's opacity, pressed or not, from its own style. */
    const pressedOpacity = (label: string, pressed: boolean): unknown => {
      let fiber: Fiber | null = fiberOf(tab(label))
      while (fiber != null && typeof fiber.memoizedProps?.style !== 'function')
        fiber = fiber.return
      const style = fiber!.memoizedProps!.style as (state: {
        pressed: boolean
      }) => unknown
      return (
        StyleSheet.flatten(style({ pressed }) as never) as {
          opacity?: number
        }
      ).opacity
    }
    expect(pressedOpacity('All', false)).equals(undefined)
    expect(pressedOpacity('All', true)).equals(0.85)
    // The selected tab answers with its pill's lift instead.
    expect(pressedOpacity('Past', true)).equals(undefined)
  })

  it('lifts the pill while the selected tab is held, and settles it after', async function () {
    onIos()
    await render(<Harness />)
    await layOut()
    const press = (key: 'onPressIn' | 'onPressOut', label: string): void => {
      ;(propsWith(tab(label), key)[key] as () => void)()
    }
    await act(async () => {
      press('onPressIn', 'Past')
    })
    await settle(300)
    expect(pill().style.transform).equals('translateX(0px) scale(1.12)')
    expect(glassOf(pill())?.tint).equals(`${tsBallpark.pillActiveBackground}33`)
    await act(async () => {
      press('onPressOut', 'Past')
    })
    await settle(400)
    expect(pill().style.transform).equals('translateX(0px) scale(1)')
    expect(glassOf(pill())?.tint).equals(`${tsBallpark.pillActiveBackground}8C`)
    // Holding a tab that is not selected leaves the pill where it is.
    await act(async () => {
      press('onPressIn', 'All')
    })
    expect(glassOf(pill())?.tint).equals(`${tsBallpark.pillActiveBackground}8C`)
  })

  it('is interactive Liquid Glass tinted the strip’s green on iOS, and a filled green pill elsewhere', async function () {
    await render(<Harness />)
    expect(glassOf(pill())).equals(undefined)
    expect(getComputedStyle(pill()).backgroundColor).equals(
      hexToRgb(tsBallpark.pillActiveBackground)
    )
    await act(async () => {
      root?.unmount()
    })
    onIos()
    await render(<Harness />)
    const glass = glassOf(pill())!
    expect(glass.interactive).equals(true)
    expect(glass.tint).equals(`${tsBallpark.pillActiveBackground}8C`)
    expect(glass.radius).equals(tsBallpark.rem(2.25) / 2)
    // On a phone the idle face is text the phone measures.
    const idle = tab('Past').querySelectorAll('[aria-hidden="true"] div[dir]')
    expect([...idle].map(n => n.textContent)).deep.equals(['Past'])
    expect(getComputedStyle(pill()).backgroundColor).not.equals(
      hexToRgb(tsBallpark.pillActiveBackground)
    )
    // The label colours are the filled pill's, on every platform.
    const label = (name: string, which: 'active' | 'idle'): string =>
      getComputedStyle(face(name, which).querySelector('div[dir]')!).color
    expect(label('Past', 'active')).equals(
      hexToRgb(tsBallpark.pillActiveTextColor)
    )
    expect(label('All', 'idle')).equals(hexToRgb(tsBallpark.pillTextColor))
    // Once laid out the pill is under Past, whose label shows its active face.
    await layOut()
    expect(opacity(face('Past', 'active'))).equals(1)
    expect(opacity(face('All', 'active'))).equals(0)
  })

  it('starts the selected pill, not its label, on the strip’s edge', async function () {
    for (const props of [{}, { dense: true }, { size: 'small' as const }]) {
      await render(<Harness {...props} />)
      const row = slots()[0].parentElement!
      const xs = await layOut()
      // The row moves by what the pill reaches past its target's side, so
      // the pill's left edge, row and all, is the strip's content edge.
      const left = parseFloat(getComputedStyle(row).marginLeft)
      expect(left + parseFloat(pill().style.left) - xs[0]).equals(0)
      await act(async () => {
        root?.unmount()
      })
      root = undefined
      host?.remove()
    }
  })

  it('cross-fades the old label to idle as the pill leaves it and the new one to active as the pill covers it', async function () {
    await render(<Harness />)
    const xs = await layOut()
    expect(opacity(face('Past', 'active'))).equals(1)
    expect(opacity(face('Past', 'idle'))).equals(0)
    expect(opacity(face('All', 'active'))).equals(0)
    expect(opacity(face('All', 'idle'))).equals(1)
    // Sampled on a held clock: a loaded machine would otherwise skip the
    // frames where the labels are between their faces.
    const clock = holdClock()
    await act(async () => {
      tab('All').click()
    })
    // The new label's box, two tabs on: its active face never runs ahead of
    // the pill's leading edge, and the tab passed over stays idle.
    const from = xs[2] + side
    const to = xs[2] + WIDTHS[2] - side
    const arriving: number[] = []
    const leaving: number[] = []
    for (let i = 0; i < 25; i++) {
      await clock.tick(16)
      const pillRight =
        parseFloat(pill().style.left) + parseFloat(pill().style.width)
      const shown = opacity(face('All', 'active'))
      const covered = Math.min(1, Math.max(0, (pillRight - from) / (to - from)))
      expect(shown).at.most(covered + 0.01)
      expect(opacity(face('All', 'idle'))).closeTo(1 - shown, 0.01)
      expect(opacity(face('Upcoming', 'active'))).equals(0)
      arriving.push(shown)
      leaving.push(opacity(face('Past', 'active')))
    }
    // Neither label swapped in one frame: each passed between its faces.
    expect(arriving.some(value => value > 0 && value < 1)).equals(true)
    expect(leaving.some(value => value > 0 && value < 1)).equals(true)
    for (let i = 0; i < 20; i++) await clock.tick(16)
    expect(opacity(face('All', 'active'))).equals(1)
    expect(opacity(face('All', 'idle'))).equals(0)
    expect(opacity(face('Past', 'active'))).equals(0)
    expect(opacity(face('Past', 'idle'))).equals(1)
  })

  it('shows both labels part way, never whole in one frame, though the page a tap changes is slow to draw', async function () {
    await render(<Harness />)
    await layOut()
    await settle()
    const clock = installFrameClock(performance.now())
    restore.push(clock.restore)
    await act(async () => {
      tab('All').click()
    })
    const seen: Array<{ arriving: number; leaving: number }> = []
    const look = (): void => {
      seen.push({
        arriving: opacity(face('All', 'active')),
        leaving: opacity(face('Past', 'active'))
      })
    }
    look()
    // What the tap changes takes longer to lay out than the whole ease, and
    // every frame after it is late.
    for (const late of [250, ...Array<number>(40).fill(80)]) {
      await act(async () => {
        clock.frame(late)
        await Promise.resolve()
      })
      look()
    }
    expect(seen[0]).deep.equals({ arriving: 0, leaving: 1 })
    expect(seen.at(-1)).deep.equals({ arriving: 1, leaving: 0 })
    const part = (value: number): boolean => value > 0.02 && value < 0.95
    const what = JSON.stringify(seen)
    expect(
      seen.some(({ arriving }) => part(arriving)),
      `arriving, ${what}`
    ).equals(true)
    expect(
      seen.some(({ leaving }) => part(leaving)),
      `leaving, ${what}`
    ).equals(true)
    clock.restore()
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    host?.remove()
  })

  it('eases the pill to the new tab and its lift back to 1, never past either', async function () {
    await render(<Harness />)
    const xs = await layOut()
    const [endLeft] = under(xs[2], WIDTHS[2]).map(parseFloat)
    await act(async () => {
      tab('All').click()
    })
    const lefts: number[] = []
    const scales: number[] = []
    const look = (): void => {
      lefts.push(parseFloat(pill().style.left))
      const scale = /scale\(([\d.]+)\)/.exec(pill().style.transform)
      scales.push(scale == null ? 1 : parseFloat(scale[1]))
    }
    for (let i = 0; i < 30; i++) {
      await settle(20)
      look()
    }
    await settle()
    look()
    // Left only grows toward its end, and stops on it.
    for (let i = 1; i < lefts.length; i++)
      expect(lefts[i]).at.least(lefts[i - 1])
    expect(Math.max(...lefts)).at.most(endLeft)
    expect(lefts[lefts.length - 1]).equals(endLeft)
    // The lift rises and settles without dipping under 1.
    expect(Math.max(...scales)).greaterThan(1)
    expect(Math.min(...scales)).at.least(1)
    expect(scales[scales.length - 1]).equals(1)
  })

  describe('on the steady clock', function () {
    // A suite, not `steadily`: `freshStrips` keeps the `Date.now` it finds, and
    // `afterEach` must put it back while the clock is still on.
    onSteadyClock()

    it('turns the selected label to the tab bar’s clear-glass colour while the iOS pill is lifted, and back as it settles', async function () {
      freshStrips()
      const white = hexToRgb(tsBallpark.pillActiveTextColor)
      const forest = hexToRgb(tsBallpark.navTabActiveColor)
      const lifted = `${tsBallpark.pillActiveBackground}33`
      const resting = `${tsBallpark.pillActiveBackground}8C`
      const activeColor = (label: string): string =>
        rgbOf(
          getComputedStyle(face(label, 'active').querySelector('div[dir]')!)
            .color
        )
      const tint = (): unknown => glassOf(pill())?.tint
      const press = (key: 'onPressIn' | 'onPressOut', label: string): void => {
        ;(propsWith(tab(label), key)[key] as () => void)()
      }
      /** The colours a label passes through until `done`, a frame apart. */
      const until = async (
        label: string,
        done: () => boolean
      ): Promise<string[]> => {
        const seen = [activeColor(label)]
        for (let i = 0; i < 120 && !done(); i++) {
          await settle(16)
          seen.push(activeColor(label))
        }
        return seen
      }
      // A filled pill never clears: its label keeps the filled pill's colour.
      await render(<Harness />)
      await layOut()
      await act(async () => {
        press('onPressIn', 'Past')
      })
      await settle(400)
      expect(activeColor('Past'), 'filled, held').equals(white)
      await act(async () => {
        root?.unmount()
      })
      // Before iOS 26 the glass is washed green at a fixed strength and never
      // clears either.
      onIos('18.6')
      await render(<Harness />)
      await layOut()
      await act(async () => {
        press('onPressIn', 'Past')
      })
      await settle(400)
      expect(activeColor('Past'), 'iOS 18, held').equals(white)
      await act(async () => {
        press('onPressOut', 'Past')
      })
      await act(async () => {
        root?.unmount()
      })
      onIos()
      await render(<Harness />)
      await layOut()
      expect(activeColor('Past'), 'glass, at rest').equals(white)
      // Held: it eases across to the clear-glass colour with the glass's tint.
      await act(async () => {
        press('onPressIn', 'Past')
      })
      const holding = await until(
        'Past',
        () => tint() === lifted && activeColor('Past') === forest
      )
      expect(activeColor('Past'), 'glass, held').equals(forest)
      expect(
        holding.some(color => color !== white && color !== forest),
        'held: a colour between the two'
      ).equals(true)
      // Let go: back to the filled pill's colour as the tint returns.
      await act(async () => {
        press('onPressOut', 'Past')
      })
      const letting = await until(
        'Past',
        () => tint() === resting && activeColor('Past') === white
      )
      expect(tint()).equals(resting)
      expect(activeColor('Past'), 'glass, let go').equals(white)
      expect(
        letting.some(color => color !== white && color !== forest),
        'let go: a colour between the two'
      ).equals(true)
      // Travelling, lifted: the arriving label is the clear-glass colour too,
      // and the filled pill's once the pill settles.
      await act(async () => {
        tab('All').click()
      })
      await until('All', () => activeColor('All') === forest)
      expect(tint()).equals(lifted)
      expect(activeColor('All'), 'glass, travelling').equals(forest)
      await until(
        'All',
        () => tint() === resting && activeColor('All') === white
      )
      expect(tint()).equals(resting)
      expect(activeColor('All'), 'glass, arrived').equals(white)
    })
  })

  it('eases a label the pill already covers into its active face when a second tap retargets the pill onto it', async function () {
    freshStrips()
    await render(<Harness />)
    const xs = await layOut()
    await act(async () => {
      tab('All').click()
    })
    // The pill, on its way to All, is over Upcoming when Upcoming is tapped.
    const from = xs[1] + side
    const to = xs[1] + WIDTHS[1] - side
    const over = (): number => {
      const pillLeft = parseFloat(pill().style.left)
      const pillRight = pillLeft + parseFloat(pill().style.width)
      return (Math.min(pillRight, to) - Math.max(pillLeft, from)) / (to - from)
    }
    for (let look = 0; look < 100 && over() < 0.6; look++) await settle(10)
    const covered = over()
    expect(covered, 'Upcoming covered at the second tap').at.least(0.6)
    expect(opacity(face('Upcoming', 'active'))).equals(0)
    const pastBefore = opacity(face('Past', 'active'))
    await act(async () => {
      tab('Upcoming').click()
    })
    const upcoming = [0]
    const past = [pastBefore]
    for (let i = 0; i < 20; i++) {
      await settle(16)
      upcoming.push(opacity(face('Upcoming', 'active')))
      past.push(opacity(face('Past', 'active')))
    }
    // Neither label jumps: each eases a fraction of the way a frame.
    const steps = (values: number[]): number[] =>
      values.slice(1).map((value, i) => Math.abs(value - values[i]))
    // Snapping, Upcoming's first frame would show at least the share the
    // pill already covered; easing, it shows well under it.
    expect(upcoming[1], 'Upcoming, first frame').lessThan(0.75 * covered)
    expect(Math.max(...steps(past)), 'Past per frame').lessThan(0.5)
    expect(upcoming.some(value => value > 0 && value < covered)).equals(true)
    await settle(1000)
    expect(opacity(face('Upcoming', 'active'))).equals(1)
    expect(opacity(face('Past', 'active'))).equals(0)
    expect(opacity(face('All', 'active'))).equals(0)
  })

  describe('with tabs that move (easesTabs)', function () {
    /** Each label's width, as its target reports it. */
    const WIDTH_OF: Record<string, number> = {
      Recap: 90,
      Past: 80,
      Upcoming: 120,
      All: 60,
      Plays: 70
    }
    const RECAP: PillTab = { id: 'recap', label: 'Recap' }
    const PLAYS: PillTab = { id: 'plays', label: 'Plays' }
    const [PAST, UPCOMING, ALL] = TABS

    /** The strip with these tabs, `selected` chosen by the screen. */
    const strip = (
      tabs: PillTab[],
      selected: string,
      { key, ...props }: Partial<PillTabsProps> & { key?: string } = {}
    ): React.ReactElement => (
      <PillTabs
        key={key}
        tabs={tabs}
        selected={selected}
        onSelect={id => {
          selections.push(id)
        }}
        accessibilityLabel="Game sections"
        easesTabs
        {...props}
      />
    )
    /** Every target says how wide it is, as each does once it is laid out. */
    async function measure(): Promise<void> {
      await act(async () => {
        for (const target of drawnTabs()) {
          const width = WIDTH_OF[target.getAttribute('aria-label')!]
          ;(target as LayoutTarget).__reactLayoutHandler({
            nativeEvent: { layout: { x: 0, y: 0, width, height: 48 } }
          })
        }
      })
    }
    interface Seen {
      left: number
      width: number
      opacity: number
    }
    const placeOf = (label: string): HTMLElement =>
      tab(label).closest<HTMLElement>('[data-testid="glass-tab-place"]')!
    function seen(label: string): Seen {
      const { left, width } = placeOf(label).style
      return {
        left: parseFloat(left),
        width: parseFloat(width),
        opacity: opacity(placeOf(label))
      }
    }
    const labels = (): string[] =>
      drawnTabs().map(target => target.getAttribute('aria-label')!)
    /** Where the tabs rest, side by side in this order. */
    function resting(tabs: PillTab[]): Record<string, Seen> {
      let left = 0
      const at: Record<string, Seen> = {}
      for (const { label } of tabs) {
        at[label] = { left, width: WIDTH_OF[label], opacity: 1 }
        left += WIDTH_OF[label]
      }
      return at
    }
    function expectAt(tabs: PillTab[], why: string): void {
      expect(labels(), why).deep.equals(tabs.map(({ label }) => label))
      // A place cuts off what is outside it: it spans the row, or it would
      // cut off its whole label.
      for (const { label } of tabs) {
        const { position, top, bottom } = getComputedStyle(placeOf(label))
        expect([position, top, bottom], `${why}: ${label}`).deep.equals([
          'absolute',
          '0px',
          '0px'
        ])
      }
      for (const [label, at] of Object.entries(resting(tabs)))
        expect(seen(label), `${why}: ${label}`).deep.equals(at)
    }
    /** The fill lies on its label, whatever is moving. */
    function expectFilled(label: string, why: string): void {
      const at = seen(label)
      const [left, width] = placed().map(parseFloat)
      expect(left, `${why}: fill`).closeTo(at.left + side - pad, 0.02)
      expect(width, `${why}: fill`).closeTo(at.width - 2 * side + 2 * pad, 0.02)
    }
    /** Samples `label` while the strip goes to `tabs`, frame by frame. */
    async function follow(
      clock: ReturnType<typeof holdClock>,
      watched: string[],
      selected: string,
      frames = 16
    ): Promise<Array<Record<string, Seen>>> {
      const samples: Array<Record<string, Seen>> = []
      for (let i = 0; i < frames; i++) {
        await clock.tick(16)
        expectFilled(selected, `frame ${i}`)
        samples.push(
          Object.fromEntries(
            watched
              .filter(label => labels().includes(label))
              .map(label => [label, seen(label)])
          )
        )
      }
      return samples
    }
    /** Values that go one way only, a part of the way each frame. */
    function expectEased(values: number[], to: number, why: string): void {
      const way = Math.sign(to - values[0])
      for (let i = 1; i < values.length; i++) {
        const step = (values[i] - values[i - 1]) * way
        expect(step, `${why}: ${values.join(' ')}`).at.least(-0.01)
        expect(Math.abs(step), `${why}: ${values.join(' ')}`).lessThan(
          0.6 * Math.abs(to - values[0]) + 0.01
        )
      }
      expect(values.at(-1), why).closeTo(to, 0.01)
    }

    beforeEach(function () {
      freshStrips()
    })

    it('opens a place for a tab that comes, the others and the fill travelling with it from the first frame', async function () {
      await render(strip(TABS, 'upcoming'))
      await measure()
      await settle(60)
      expectAt(TABS, 'before')
      const clock = holdClock()
      const next = [RECAP, ...TABS]
      await rerender(strip(next, 'upcoming'))
      // Not measured yet: it is there, unseen, and nothing has moved.
      expect(seen('Upcoming').left).equals(80)
      await measure()
      await clock.tick(0)
      const first = seen('Upcoming').left
      const samples = [
        { Recap: seen('Recap'), Upcoming: seen('Upcoming') },
        ...(await follow(clock, ['Recap', 'Upcoming'], 'Upcoming'))
      ]
      expect(first).closeTo(80, 1)
      expectEased(
        samples.map(at => at.Recap.width),
        90,
        'Recap opens'
      )
      expectEased(
        samples.map(at => at.Recap.opacity),
        1,
        'Recap shows'
      )
      expectEased(
        samples.map(at => at.Upcoming.left),
        170,
        'Upcoming travels'
      )
      expectAt(next, 'after')
      clock.release()
    })

    it('closes the place of a tab that has gone, still drawn, which takes no press and is not read', async function () {
      const tabs = [RECAP, ...TABS]
      await render(strip(tabs, 'recap'))
      await measure()
      await settle(60)
      const clock = holdClock()
      // The section it was takes over in the same update.
      await rerender(strip(TABS, 'past'))
      expect(labels()).deep.equals(['Recap', 'Past', 'Upcoming', 'All'])
      expect(placeOf('Recap').getAttribute('aria-hidden')).equals('true')
      // No longer one of the strip's tabs.
      expect(targets()).does.not.include(tab('Recap'))
      await act(async () => {
        tab('Recap').click()
      })
      expect(selections).deep.equals([])
      await clock.tick(0)
      const samples: Array<Record<string, Seen>> = [
        { Recap: seen('Recap'), Past: seen('Past') }
      ]
      for (let i = 0; i < 7; i++) {
        await clock.tick(16)
        samples.push({ Recap: seen('Recap'), Past: seen('Past') })
      }
      expectEased([...samples.map(at => at.Recap.width), 0], 0, 'Recap closes')
      expectEased([...samples.map(at => at.Past.left), 0], 0, 'Past travels')
      await clock.tick(200)
      await clock.tick(16)
      clock.release()
      await settle(60)
      expectAt(TABS, 'after')
      expectFilled('Past', 'after')
    })

    it('carries every tab to a new order, with one that comes and one that goes, in one update', async function () {
      const before = [RECAP, PAST, UPCOMING, ALL]
      const after = [UPCOMING, PLAYS, ALL, PAST]
      await render(strip(before, 'all'))
      await measure()
      await settle(60)
      const clock = holdClock()
      await rerender(strip(after, 'all'))
      await measure()
      await clock.tick(0)
      const watched = ['Past', 'Upcoming', 'All', 'Plays']
      const start = Object.fromEntries(watched.map(name => [name, seen(name)]))
      const samples = [start, ...(await follow(clock, watched, 'All'))]
      const rest = resting(after)
      for (const name of watched)
        expectEased(
          samples.map(at => at[name].left),
          rest[name].left,
          name
        )
      clock.release()
      await settle(60)
      expectAt(after, 'after')
    })

    it('turns from where everything stands when the tabs change again midway', async function () {
      await render(strip(TABS, 'all'))
      await measure()
      await settle(60)
      const clock = holdClock()
      await rerender(strip([RECAP, ...TABS], 'all'))
      await measure()
      await clock.tick(0)
      await clock.tick(64)
      const midway = { recap: seen('Recap'), all: seen('All') }
      expect(midway.recap.width).greaterThan(0).and.lessThan(90)
      await rerender(strip(TABS, 'all'))
      await clock.tick(0)
      expect(seen('Recap').width).closeTo(midway.recap.width, 1)
      expect(seen('All').left).closeTo(midway.all.left, 1)
      expectFilled('All', 'turned')
      await follow(clock, ['All'], 'All', 6)
      await clock.tick(200)
      clock.release()
      await settle(60)
      expectAt(TABS, 'after')
    })

    it('goes on easing when a tab is measured again on the way', async function () {
      await render(strip(TABS, 'all'))
      await measure()
      await settle(60)
      const clock = holdClock()
      await rerender(strip([RECAP, ...TABS], 'all'))
      await measure()
      await clock.tick(0)
      await clock.tick(48)
      const midway = seen('All').left
      await act(async () => {
        ;(tab('Recap') as LayoutTarget).__reactLayoutHandler({
          nativeEvent: { layout: { x: 0, y: 0, width: 100, height: 48 } }
        })
      })
      await clock.tick(0)
      expect(seen('All').left).closeTo(midway, 2)
      for (let i = 0; i < 16; i++) await clock.tick(16)
      expect(seen('All').left).equals(300)
      expectFilled('All', 'after')
      clock.release()
    })

    it('scrolls a narrow strip with its tabs, keeping the selected one whole in view', async function () {
      const scrolled = scrolls()
      const before = [PAST, ALL, UPCOMING, PLAYS]
      await render(strip(before, 'past'))
      await stripOf(120)
      await measure()
      await settle(60)
      await swipeTo(0)
      const clock = holdClock()
      const count = scrolled.length
      await rerender(strip([UPCOMING, PLAYS, ALL, PAST], 'past'))
      await clock.tick(0)
      const lefts: number[] = []
      const shows: number[] = []
      for (let i = 0; i < 16; i++) {
        await clock.tick(16)
        expectFilled('Past', `frame ${i}`)
        const at = scrolled.at(-1)!
        lefts.push(at.left ?? 0)
        shows.push(rowAt + seen('Past').left - (at.left ?? 0))
      }
      expect(scrolled.length).greaterThan(count + 5)
      expect(
        scrolled.slice(count).some(call => call.behavior === 'smooth')
      ).equals(false)
      // Past goes from the first place to the last, at 250: the strip ends
      // as far on as it goes, with Past whole in it.
      for (let i = 1; i < lefts.length; i++)
        expect(lefts[i]).at.least(lefts[i - 1] - 0.01)
      const end = lefts.at(-1)!
      expect(rowAt + 250).at.least(end)
      expect(rowAt + 250 + 80).at.most(end + 120)
      for (const left of shows) {
        expect(left, shows.join(' ')).at.least(-1)
        expect(left + 80, shows.join(' ')).at.most(121)
      }
      clock.release()
    })

    it('leaves the scroll to a finger that lands on the strip as it moves', async function () {
      const scrolled = scrolls()
      await render(strip([PAST, ALL, UPCOMING, PLAYS], 'past'))
      await stripOf(120)
      await measure()
      await settle(60)
      await swipeTo(0)
      const clock = holdClock()
      await rerender(strip([UPCOMING, PLAYS, ALL, PAST], 'past'))
      await clock.tick(0)
      await clock.tick(48)
      await act(async () => {
        list().dispatchEvent(
          new window.Event('touchstart', { bubbles: true, cancelable: true })
        )
      })
      await clock.tick(16)
      const count = scrolled.length
      for (let i = 0; i < 14; i++) await clock.tick(16)
      expect(scrolled.length).equals(count)
      // The tabs go on to their places all the same.
      expect(seen('Past').left).equals(250)
      // It drags and lifts: a touch left down has every later press ignored.
      await act(async () => {
        for (const type of ['touchmove', 'touchend'])
          list().dispatchEvent(
            new window.Event(type, { bubbles: true, cancelable: true })
          )
      })
      clock.release()
    })

    it('takes over by handover from where the other strip stands, a gone tab among them', async function () {
      const before = [RECAP, ...TABS]
      await render(strip(before, 'recap', { handover: 'moving', key: 'a' }))
      await measure()
      await settle(60)
      const clock = holdClock()
      // The other layout's strip replaces this one as Recap goes.
      await rerender(strip(TABS, 'past', { handover: 'moving', key: 'b' }))
      expect(labels()).deep.equals(['Recap', 'Past', 'Upcoming', 'All'])
      expect(seen('Recap')).deep.equals({ left: 0, width: 90, opacity: 1 })
      expect(seen('Past').left).equals(90)
      expect(placed()).deep.equals(under(0, 90))
      expect(opacity(face('Recap', 'active'))).equals(1)
      await measure()
      await clock.tick(0)
      await clock.tick(48)
      const midway = seen('Recap').width
      expect(midway).greaterThan(0).and.lessThan(90)
      // Midway, a third takes over from the second.
      await rerender(strip(TABS, 'past', { handover: 'moving', key: 'c' }))
      expect(seen('Recap').width).closeTo(midway, 1)
      await measure()
      await clock.tick(0)
      expect(seen('Recap').width).closeTo(midway, 2)
      for (let i = 0; i < 16; i++) await clock.tick(16)
      clock.release()
      await settle(60)
      expectAt(TABS, 'after')
      expectFilled('Past', 'after')
      await act(async () => {
        root?.unmount()
      })
    })

    it('opens a strip that takes over a scrolled one where that was scrolled to', async function () {
      const scrolled = scrolls()
      await render(strip(TABS, 'all', { handover: 'scrolled', key: 'a' }))
      await stripOf(120)
      await measure()
      await swipeTo(100)
      await rerender(strip(TABS, 'all', { handover: 'scrolled', key: 'b' }))
      expect(scrolled.at(-1)).deep.equals({ left: 100, behavior: 'auto' })
      await act(async () => {
        root?.unmount()
      })
    })

    it('fades out and back in under Reduce Motion, nothing seen to move', async function () {
      const scrolled = scrolls()
      await render(strip([PAST, ALL, UPCOMING, PLAYS], 'past'), true)
      await stripOf(120)
      await measure()
      await settle(60)
      await swipeTo(0)
      const clock = holdClock()
      const count = scrolled.length
      const row = (): HTMLElement => placeOf('Past').parentElement!
      await rerender(strip([UPCOMING, ALL, PAST], 'past'))
      const frames: Array<{ left: number; opacity: number }> = []
      for (let i = 0; i < 16; i++) {
        await clock.tick(16)
        frames.push({ left: seen('Past').left, opacity: opacity(row()) })
      }
      for (const { left } of frames) expect([0, 180]).includes(left)
      const moved = frames.findIndex(({ left }) => left === 180)
      expect(moved).greaterThan(0)
      expect(frames[moved].opacity).lessThan(0.3)
      expect(frames.at(-1)!.opacity).equals(1)
      expect(scrolled.length).greaterThan(count)
      clock.release()
      await settle(60)
      expectAt([UPCOMING, ALL, PAST], 'after')
      expectFilled('Past', 'after')
    })

    it('fades its fill away while the selection is none of its tabs, as the tabs move', async function () {
      await render(strip(TABS, 'all'))
      await measure()
      await settle(60)
      await rerender(strip([PAST, UPCOMING], 'all'))
      await settle(500)
      expect(opacity(pill())).equals(0)
      expect(labels()).deep.equals(['Past', 'Upcoming'])
      await rerender(strip([UPCOMING, PAST], 'past'))
      await settle(500)
      expect(opacity(pill())).equals(1)
      expectAt([UPCOMING, PAST], 'after')
      expectFilled('Past', 'after')
    })

    it('travels its fill to a tab that is tapped, and puts its tabs in no places of their own where it is not asked to', async function () {
      await render(strip(TABS, 'past'))
      await measure()
      await settle(60)
      await rerender(strip(TABS, 'all'))
      await settle()
      expect(placed()).deep.equals(under(200, WIDTHS[2]))
      expectAt(TABS, 'still')
      await act(async () => {
        root?.unmount()
      })
      await render(strip(TABS, 'past', { easesTabs: undefined }))
      await measure()
      await settle(60)
      expect(placeOf('Past')).equals(null)
      await rerender(strip([UPCOMING, PAST], 'past', { easesTabs: undefined }))
      expect(slots()).length(3)
      await settle(300)
      expect(labels()).deep.equals(['Upcoming', 'Past'])
      expect(placed()).deep.equals(under(120, WIDTHS[0]))
    })
  })
})
