import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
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

/** Draws as `ios` for the rest of the test. */
/**
 * What the system answers for Reduce Motion: off, unless a case turns it on.
 * The test page itself prefers reduced motion.
 */
let reduce = false
// eslint-disable-next-line @typescript-eslint/unbound-method -- Restored after the suite.
const reduceQuery = AccessibilityInfo.isReduceMotionEnabled
function reduceMotion(): void {
  reduce = true
  restore.push(() => {
    reduce = false
  })
}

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

async function render(element: React.ReactElement): Promise<HTMLElement> {
  selections = []
  AccessibilityInfo.isReduceMotionEnabled = async () => reduce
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

function tab(label: string): HTMLElement {
  return targets().find(n => n.getAttribute('aria-label') === label)!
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
    for (const reduced of [false, true]) {
      if (reduced) reduceMotion()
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
      expect(glassOf(pill())?.tint).equals(
        `${tsBallpark.pillActiveBackground}8C`
      )
      await act(async () => {
        root?.unmount()
      })
      root = undefined
      host?.remove()
    }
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
    for (const reduced of [false, true]) {
      if (reduced) reduceMotion()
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
    }
  })

  it('under Reduce Motion, cross-fades the tabs after one that goes to their places, the pill with its label', async function () {
    reduceMotion()
    const seen: number[] = []
    await render(<Harness initial="all" />)
    await layOut()
    await settle()
    expect(placed()).deep.equals(under(200, WIDTHS[2]))
    await rerender(<Harness tabs={[TABS[0], TABS[2]]} />)
    // Its room is held until it has faded.
    expect(placed()).deep.equals(under(200, WIDTHS[2]))
    for (let look = 0; look < 60 && slots().length === 3; look++)
      await settle(10)
    // Out where it stood, and in at its label's new place.
    for (let look = 0; look < 40; look++) {
      await settle(10)
      seen.push(opacity(pill()))
    }
    expect(Math.min(...seen)).lessThan(0.5)
    await settle()
    expect(opacity(pill())).equals(1)
    expect(placed()).deep.equals(under(WIDTHS[0], WIDTHS[2]))
  })

  it('fades a joining and a leaving tab where they stand under Reduce Motion', async function () {
    reduceMotion()
    await render(<Harness initial="all" tabs={[TABS[0], TABS[2]]} />)
    await layOut(document, [80, 60])
    await settle()
    await rerender(<Harness tabs={TABS} />)
    // No width easing: it takes its room at once and fades in.
    expect(['', 'auto']).includes(slotOf('Upcoming').style.width)
    expect(opacity(slotOf('Upcoming'))).lessThan(1)
    await settle()
    expect(opacity(slotOf('Upcoming'))).equals(1)
    await rerender(<Harness tabs={[TABS[0], TABS[2]]} />)
    expect(['', 'auto']).includes(slotOf('Upcoming').style.width)
    await settle()
    expect(slots()).length(2)
    expect(driftOf(pill())).equals(0)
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
    for (const reduced of [false, true]) {
      if (reduced) reduceMotion()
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
      const what = `reduced ${String(reduced)}: ${JSON.stringify(seen)}`
      expect(
        seen.some(({ arriving }) => part(arriving)),
        `arriving, ${what}`
      ).equals(true)
      expect(
        seen.some(({ leaving }) => part(leaving)),
        `leaving, ${what}`
      ).equals(true)
      // Under Reduce Motion the pill is unseen as it goes across.
      if (reduced)
        expect(
          seen.every(({ arriving, leaving }) => arriving === 0 || leaving === 0)
        ).equals(true)
      clock.restore()
      await act(async () => {
        root?.unmount()
      })
      root = undefined
      host?.remove()
    }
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

  it('under Reduce Motion fades the pill from the old tab to the new, with no travel or lift', async function () {
    reduceMotion()
    onIos()
    await render(<Harness />)
    const xs = await layOut()
    await settle(50)
    // Sampled on a held clock: a loaded machine would otherwise skip the
    // frames where the pill has faded out.
    const clock = holdClock()
    await act(async () => {
      tab('All').click()
    })
    const frames: Array<{
      left: string
      opacity: number
      transform: string
      leaving: number
      arriving: number
    }> = []
    for (let i = 0; i < 12; i++) {
      await clock.tick(16)
      frames.push({
        left: pill().style.left,
        opacity: opacity(pill()),
        transform: pill().style.transform,
        leaving: opacity(face('Past', 'active')),
        arriving: opacity(face('All', 'active'))
      })
    }
    const [from] = under(xs[0], WIDTHS[0])
    const [to] = under(xs[2], WIDTHS[2])
    // Only ever under one tab or the other, never between them, and never
    // under the new tab before it has faded out under the old one.
    for (const frame of frames) expect([from, to]).includes(frame.left)
    const moved = frames.findIndex(frame => frame.left === to)
    expect(moved).greaterThan(0)
    expect(Math.min(...frames.slice(0, moved).map(f => f.opacity))).lessThan(
      0.5
    )
    // The labels cross-fade with the pill: the old one out as it fades under
    // it, the new one in as it fades in under that.
    for (const frame of frames.slice(0, moved)) {
      expect(frame.leaving).closeTo(frame.opacity, 0.01)
      expect(frame.arriving).equals(0)
    }
    for (const frame of frames.slice(moved)) {
      expect(frame.arriving).closeTo(frame.opacity, 0.01)
      expect(frame.leaving).equals(0)
    }
    // Faded out under the old tab and in under the new.
    expect(Math.min(...frames.map(frame => frame.opacity))).lessThan(0.5)
    clock.release()
    await settle(300)
    expect(placed()[0]).equals(to)
    expect(opacity(pill())).equals(1)
    for (const frame of frames)
      expect(frame.transform).equals('translateX(0px) scale(1)')
    // No lift, and no lifted glass, while a tab is held either.
    ;(propsWith(tab('All'), 'onPressIn').onPressIn as () => void)()
    await settle(200)
    expect(pill().style.transform).equals('translateX(0px) scale(1)')
    expect(glassOf(pill())?.tint).equals(`${tsBallpark.pillActiveBackground}8C`)
    // The labels still cross-fade.
    expect(opacity(face('All', 'active'))).equals(1)
    expect(opacity(face('Past', 'active'))).equals(0)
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
})
