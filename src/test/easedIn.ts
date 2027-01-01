import { expect } from 'chai'
import { act } from 'react'

/** Lets `ms` pass, and what they bring be drawn. */
export async function pass(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}

/** Waits for what `label` names to have left the page, its way out included. */
export async function untilGone(label: string): Promise<void> {
  const there = (): Element | null =>
    document.querySelector(`[aria-label="${label}"]`)
  for (let turn = 0; turn < 200 && there() != null; turn++) await pass(20)
  expect(there(), `${label} gone`).equals(null)
}

/**
 * Lays every element out `height` tall, as a browser does and jsdom does not:
 * what grows in then has a height to grow to. The function returned puts
 * jsdom's own back.
 */
export function layOutAll(height = 40): () => void {
  const proto = window.HTMLElement.prototype
  const parent = Object.getOwnPropertyDescriptor(proto, 'offsetParent')!
  const tall = Object.getOwnPropertyDescriptor(proto, 'offsetHeight')!
  Object.defineProperty(proto, 'offsetParent', {
    configurable: true,
    get: () => document.body
  })
  Object.defineProperty(proto, 'offsetHeight', {
    configurable: true,
    get: () => height
  })
  return () => {
    Object.defineProperty(proto, 'offsetParent', parent)
    Object.defineProperty(proto, 'offsetHeight', tall)
  }
}

/**
 * Ends the fade a node is drawn leaving with, as a browser does and jsdom
 * does not: Reanimated draws a copy of what left until its fade has ended.
 */
export function endFades(leaving: Element | null): void {
  // jsdom knows no `onanimationend`, so an event sent there is not heard.
  for (let node = leaving; node != null;) {
    const over: Element | null = node.parentElement
    const { onanimationend } = node as HTMLElement
    onanimationend?.call(
      node as HTMLElement,
      new window.Event('animationend') as AnimationEvent
    )
    node = over
  }
}

/** The `Reveal` around a node that carries this gap on that side. */
export function revealOf(
  node: Element,
  side: 'marginTop' | 'marginBottom',
  gap: number
): HTMLElement {
  let over = node.parentElement
  while (over != null && over.style[side] !== `-${gap}px`)
    over = over.parentElement
  expect(over, `a Reveal carrying ${gap}`).not.equals(null)
  return over!
}

/**
 * Expects what `show` brings and `hide` takes away to grow in and shrink out
 * with its column's gap. On its way out it takes no taps. Everything must be laid out (`layOutAll`).
 */
export async function expectEases({
  find,
  side,
  gap,
  show,
  hide
}: {
  find: () => Element | null
  side: 'marginTop' | 'marginBottom'
  gap: number
  show: () => Promise<void>
  hide: () => Promise<void>
}): Promise<void> {
  expect(find(), 'not there yet').equals(null)
  await show()
  const coming = revealOf(find()!, side, gap)
  expect(parseFloat(coming.style.height)).lessThan(40)
  await pass(350)
  expect(coming.style.height).equals('auto')
  await hide()
  const going = find()
  expect(going, 'on its way out').not.equals(null)
  const box = revealOf(going!, side, gap)
  expect(box.getAttribute('aria-hidden')).equals('true')
  expect(window.getComputedStyle(box).pointerEvents).equals('none')
  await pass(350)
  expect(find(), 'gone').equals(null)
}

/**
 * Expects `change` to take a look (a colour, an opacity) to another by way of
 * one between them, never in one frame. On a steady clock.
 */
export async function expectCrosses(
  look: () => string,
  change: () => Promise<void>
): Promise<void> {
  const from = look()
  await change()
  await pass(48)
  const midway = look()
  await pass(300)
  const to = look()
  expect(to, 'changed').not.equals(from)
  expect(midway, 'part-way').not.equals(from)
  expect(midway, 'part-way').not.equals(to)
}

/** An element's own opacity, 1 where none is set. */
export function opacityOf(node: Element): number {
  const { opacity } = window.getComputedStyle(node)
  return opacity === '' ? 1 : Number(opacity)
}

/**
 * How strongly a view is drawn: its opacity times that of all around it, up
 * to `within` and without it, where one is given.
 */
export function strengthOf(node: Element, within?: Element): number {
  let strength = 1
  for (
    let view: Element | null = node;
    view != null && view !== within;
    view = view.parentElement
  )
    strength *= opacityOf(view)
  return strength
}

/**
 * What `read` gives at each of the next looks. They are further apart than
 * the frames of a steady clock, which are drawn after a wait due with them.
 */
export async function framesOf(
  read: () => number,
  looks = 25
): Promise<number[]> {
  const seen: number[] = []
  for (let n = 0; n < looks; n++) {
    await pass(20)
    seen.push(read())
  }
  return seen
}

/** Expects values to end at `to`, going one way by way of some between. */
export function expectWay(values: number[], from: number, to: number): void {
  const said = `${from} to ${to}: ${values.join(' ')}`
  expect(values.at(-1), said).closeTo(to, 0.01)
  const low = Math.min(from, to) + 0.01
  const high = Math.max(from, to) - 0.01
  expect(
    values.filter(value => value > low && value < high).length,
    said
  ).greaterThan(2)
  const way = [from, ...values]
  for (let n = 1; n < way.length; n++)
    expect((way[n] - way[n - 1]) * (to - from), said).at.least(-0.01)
}

/** A line of text, in a page laid out by its content. */
const LINE = 20

/** A length in px, 0 for none and for one in words. */
const px = (length: string | undefined): number => {
  const read = Number.parseFloat(length ?? '')
  return Number.isNaN(read) ? 0 : read
}

/** A column's gap: jsdom keeps it on the element's own style alone. */
const gapOf = (node: Element): number => {
  const { rowGap, gap } = (node as HTMLElement).style
  return px(rowGap === '' ? gap : (rowGap ?? gap))
}

/** What measuring reads of a view's look: its own box, nothing it inherits. */
type BoxLook = Pick<
  CSSStyleDeclaration,
  | 'display'
  | 'flexDirection'
  | 'height'
  | 'marginBottom'
  | 'marginTop'
  | 'minHeight'
  | 'paddingBottom'
  | 'paddingTop'
  | 'position'
>

/** The look of each view with no view in it, by its markup. */
let textLooks = new Map<string, BoxLook>()

/**
 * A view's look. jsdom works one out anew each time the page has changed, and
 * for a line of text that takes milliseconds: it is most of what measuring a
 * page costs. Such a line's own box follows from its tag and its attributes,
 * so those marked up alike share one look.
 */
const lookOf = (node: Element): BoxLook => {
  if (node.children.length > 0) return window.getComputedStyle(node)
  const markup = (node.cloneNode(false) as Element).outerHTML
  const known = textLooks.get(markup)
  if (known != null) return known
  const look = window.getComputedStyle(node)
  textLooks.set(markup, look)
  return look
}

/** The views in a view's flow, each with its look. */
const inFlow = (node: Element): Array<[Element, BoxLook]> =>
  [...node.children]
    .map((child): [Element, BoxLook] => [child, lookOf(child)])
    .filter(
      ([, { display, position }]) =>
        display !== 'none' && position !== 'absolute'
    )

/** How tall a view stands, its margins left out. */
export function heightByContent(node: Element, look = lookOf(node)): number {
  if (look.height.endsWith('px')) return px(look.height)
  const parts = inFlow(node).map(
    ([child, its]) =>
      heightByContent(child, its) + px(its.marginTop) + px(its.marginBottom)
  )
  const held =
    node.children.length === 0
      ? node.textContent === ''
        ? 0
        : LINE
      : look.flexDirection === 'row'
        ? Math.max(0, ...parts)
        : parts.reduce((sum, part) => sum + part, 0) +
          gapOf(node) * Math.max(0, parts.length - 1)
  return Math.max(
    px(look.minHeight),
    held + px(look.paddingTop) + px(look.paddingBottom)
  )
}

/** How far below the top of `within` a view in its flow stands. */
export function topByContent(node: Element, within: Element): number {
  let top = 0
  for (let at = node; at !== within; at = at.parentElement!) {
    const over = at.parentElement!
    const look = window.getComputedStyle(over)
    top += px(look.paddingTop) + px(lookOf(at).marginTop)
    if (look.flexDirection === 'row') continue
    for (const [above, its] of inFlow(over)) {
      if (above === at) break
      top +=
        heightByContent(above, its) +
        px(its.marginTop) +
        px(its.marginBottom) +
        gapOf(over)
    }
  }
  return top
}

/**
 * Lays every element out as tall as what is in it, a line of text `LINE`
 * tall, so that what is under a box that grows has places to pass through.
 * The function returned puts jsdom's own back.
 */
export function layOutByContent(): () => void {
  const restore = layOutAll()
  textLooks = new Map()
  Object.defineProperty(window.HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return heightByContent(this)
    }
  })
  return () => {
    textLooks = new Map()
    restore()
  }
}

/** Whether neither `node` nor anything drawn in it would catch a tap. */
export const letsTapsBy = (node: Element): boolean =>
  [node, ...node.querySelectorAll('*')].every(
    part => getComputedStyle(part).pointerEvents === 'none'
  )
