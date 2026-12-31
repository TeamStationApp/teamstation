import { Platform } from 'react-native'
import Animated, { type BaseAnimationBuilder } from 'react-native-reanimated'

import { standing } from './fadingCopy'
import { propsAbove, propsOf } from './fiberProps'

/** What the suites that draw a people list read of its sections and rows. */

/** Whether a text is on show as `name`: not one that is leaving. */
const shows = (node: HTMLElement, name: string): boolean =>
  node.textContent === name && node.closest('[aria-hidden="true"]') == null

/** The name `name` as its row shows it now, but for one that is leaving. */
export function nameNode(name: string): HTMLElement {
  const found = standing('[dir="auto"]').find(node => shows(node, name))
  if (found == null) throw new Error(`no row shows "${name}"`)
  return found
}

const BOX = '[data-testid="person-row"]'

/** The box of the row named: the view that eases, slides and is cut. */
export const boxOf = (name: string): HTMLElement =>
  nameNode(name).closest<HTMLElement>(BOX)!

/** The view in a row's box that holds what the row shows now. */
export const contentOf = (box: Element): HTMLElement =>
  box.children[0] as HTMLElement

/** The copies of old looks drawn over a row. */
export const copiesOf = (box: Element): HTMLElement[] =>
  [...box.children].slice(1) as HTMLElement[]

/** How strong a view is drawn, 1 where nothing says. */
export const strengthOf = (view: HTMLElement): number =>
  view.style.opacity === '' ? 1 : Number(view.style.opacity)

interface ViewProps {
  testID?: string
  layout?: BaseAnimationBuilder
  exiting?: unknown
  entering?: unknown
  style?: unknown
}

/** What the box of the row named was last drawn with. */
export const boxProps = (name: string): ViewProps =>
  propsAbove<ViewProps>(nameNode(name), Animated.View).find(
    props => props.testID === 'person-row'
  )!

/**
 * Whether each row named slides, or fades, to a new place in this render. The
 * page is read once for all of them: once a row takes seconds of a long card.
 */
export function moves(names: readonly string[]): boolean[] {
  const texts = standing('[dir="auto"]')
  const boxes = [...document.querySelectorAll(BOX)]
  const drawn = propsOf<ViewProps>(Animated.View).filter(
    props => props.testID === 'person-row'
  )
  if (drawn.length !== boxes.length)
    throw new Error(`${boxes.length} rows, drawn by ${drawn.length} views`)
  return names.map(name => {
    const box = texts.find(node => shows(node, name))?.closest(BOX)
    if (box == null) throw new Error(`no row shows "${name}"`)
    return drawn[boxes.indexOf(box)].layout != null
  })
}

/** The same for each line between two rows, in order. */
export const linesMove = (): boolean[] =>
  propsOf<ViewProps>(Animated.View)
    .filter(props => props.testID === 'person-line')
    .map(props => props.layout != null)

/** A row of one line, one with its badge under a long name, and a line. */
export const [LINE, UNDER, DIVIDER] = [72, 83, 1]

/** The height of what a row shows now. */
const natural = (view: Element): number => {
  const words = view.textContent ?? ''
  return words.includes('League admin') &&
    words.length > 'BRBabe RuthLeague admin'.length
    ? UNDER
    : LINE
}

/**
 * Whether views of these classes, and with this position of their own, are
 * out of the flow: jsdom is slow to work out a style, and a row's place asks
 * for that of every row above it.
 */
const outOfFlow = new Map<string, boolean>()

/** The view in a row's box that gives it its height: what is in the flow. */
const inFlow = (box: Element): HTMLElement =>
  ([...box.children] as HTMLElement[]).find(view => {
    const look = `${view.className} ${view.style.position}`
    const known = outOfFlow.get(look)
    if (known != null) return !known
    const out = getComputedStyle(view).position === 'absolute'
    outOfFlow.set(look, out)
    return !out
  })!

/** What a row's box is drawn at: the height given to it, or its content's. */
export const drawnAt = (box: HTMLElement): number => {
  const given = Number.parseFloat(box.style.height)
  return Number.isNaN(given) ? natural(inFlow(box)) : given
}

/**
 * For `revealDom`'s `layOutEach`: a view as tall as its style has it, or else as what is in
 * it needs, side by side in a row and one under another anywhere else.
 */
export function stackedHeight(node: Element): number {
  const style = getComputedStyle(node)
  const px = (value: string): number => {
    const given = Number.parseFloat(value)
    return Number.isNaN(given) ? 0 : given
  }
  const own = Number.parseFloat(style.height)
  if (!Number.isNaN(own)) return own
  const parts = [...node.children].flatMap(child => {
    const { position, marginTop, marginBottom } = getComputedStyle(child)
    return position === 'absolute'
      ? []
      : [stackedHeight(child) + px(marginTop) + px(marginBottom)]
  })
  const inside =
    style.flexDirection === 'row'
      ? Math.max(0, ...parts)
      : parts.reduce((sum, part) => sum + part, 0) +
        px(style.gap) * Math.max(0, parts.length - 1)
  return Math.max(
    px(style.minHeight),
    inside + px(style.paddingTop) + px(style.paddingBottom)
  )
}

/** The height a header that `easesHeight` is held at by its strut now, in px. */
export const strutHeight = (header: Element): number =>
  stackedHeight(header.querySelector('[data-testid="section-header-strut"]')!)

/** A row's box as Reanimated measures it for a slide. */
export interface Measured {
  name: string
  top: number
  height: number
}

/**
 * Has the page lay out the rows of every `PeopleCard` as a browser does, in
 * the commit that draws them; jsdom lays out nothing. `measured` hears each
 * box whose place is read. A card stands at `cardTop` in the window: above it,
 * less than 0, once the page has scrolled. The function returned puts jsdom's
 * own back.
 */
export function layOutRows(
  measured: (row: Measured) => void = () => undefined,
  cardTop = 0
): () => void {
  const proto = window.HTMLElement.prototype
  const parent = Object.getOwnPropertyDescriptor(proto, 'offsetParent')!
  const height = Object.getOwnPropertyDescriptor(proto, 'offsetHeight')!
  const heightOf = (node: HTMLElement): number | undefined => {
    if (node.matches(BOX)) return drawnAt(node)
    const box = node.parentElement
    if (box?.matches(BOX) !== true || box.children[0] !== node) return undefined
    // On the phones a text in a box of a set height is laid out no taller
    // than the box, unless the box scrolls (Yoga's own rule).
    return Platform.OS === 'web' || box.style.overflowY === 'scroll'
      ? natural(node)
      : Math.min(natural(node), drawnAt(box))
  }
  Object.defineProperty(proto, 'offsetParent', {
    configurable: true,
    get(this: HTMLElement) {
      return heightOf(this) == null ? null : document.body
    }
  })
  Object.defineProperty(proto, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return Math.round(heightOf(this) ?? 0)
    }
  })
  Object.defineProperty(proto, 'getBoundingClientRect', {
    configurable: true,
    value(this: HTMLElement) {
      const rect = (top: number, size: number): object => ({
        x: 0,
        y: top,
        top,
        left: 0,
        width: 300,
        height: size
      })
      const isLine = this.matches('[data-testid="person-line"]')
      const size = isLine ? DIVIDER : heightOf(this)
      if (!isLine && !this.matches(BOX))
        return rect(
          this.firstElementChild?.matches(BOX) === true ? cardTop : 0,
          size ?? 0
        )
      const before = [...this.parentElement!.children] as HTMLElement[]
      const top = before
        .slice(0, before.indexOf(this))
        .reduce(
          (sum, each) => sum + (each.matches(BOX) ? drawnAt(each) : DIVIDER),
          cardTop
        )
      if (isLine) return rect(top, DIVIDER)
      const name =
        [...contentOf(this).querySelectorAll('[dir="auto"]')].find(
          node => node.closest('[data-testid="emblem"]') == null
        )?.textContent ?? ''
      measured({ name, top, height: size! })
      return rect(top, size!)
    }
  })
  return () => {
    Object.defineProperty(proto, 'offsetParent', parent)
    Object.defineProperty(proto, 'offsetHeight', height)
    Reflect.deleteProperty(proto, 'getBoundingClientRect')
  }
}
