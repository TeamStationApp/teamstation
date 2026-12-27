import { act } from 'react'

const LINE = 20

const px = (value: string): number => {
  const read = parseFloat(value)
  return Number.isNaN(read) ? 0 : read
}

/** Out of the page's flow: a copy that is leaving, or one that is measured. */
const floats = (node: Element): boolean =>
  getComputedStyle(node).position === 'absolute'

/**
 * How tall a view lays out: at the height its style gives it, else at what is
 * in its flow, a row's tallest child or a column's sum, a text a line of 20,
 * and never less than its style's least.
 */
export function heightOf(node: Element): number {
  const style = getComputedStyle(node)
  if (style.height.endsWith('px')) return px(style.height)
  const least = px(style.minHeight)
  const padding = px(style.paddingTop) + px(style.paddingBottom)
  if (node.children.length === 0)
    return Math.max(least, padding + (node.textContent === '' ? 0 : LINE))
  const heights = [...node.children]
    .filter(child => !floats(child))
    .map(child => {
      const { marginTop, marginBottom } = getComputedStyle(child)
      return heightOf(child) + px(marginTop) + px(marginBottom)
    })
  return Math.max(
    least,
    padding +
      (style.flexDirection === 'row'
        ? Math.max(0, ...heights)
        : heights.reduce((sum, height) => sum + height, 0))
  )
}

/**
 * Lays out what is inside `scope`, which jsdom does not: each view is as tall
 * as `heightOf` it, and as wide as `widthOf` says, else 100. The app reads
 * that in the commit that draws a view; `tell` then gives every view its
 * layout event, as a browser does after.
 */
export function layOutInside(
  scope: () => Element | null,
  widthOf: (node: HTMLElement) => number | undefined = () => undefined
): { tell: () => Promise<void>; restore: () => void } {
  const proto = window.HTMLElement.prototype
  const names = ['offsetParent', 'offsetWidth', 'offsetHeight'] as const
  const saved = names.map(name => Object.getOwnPropertyDescriptor(proto, name)!)
  const inside = (node: Element): boolean => scope()?.contains(node) === true
  const width = (node: HTMLElement): number => widthOf(node) ?? 100
  const define = (
    name: (typeof names)[number],
    read: (node: HTMLElement) => unknown,
    otherwise: unknown
  ): void => {
    Object.defineProperty(proto, name, {
      configurable: true,
      get(this: HTMLElement) {
        return inside(this) ? read(this) : otherwise
      }
    })
  }
  define('offsetParent', () => document.body, null)
  define('offsetWidth', width, 0)
  define('offsetHeight', heightOf, 0)
  return {
    async tell() {
      await act(async () => {
        for (const node of scope()?.querySelectorAll('div') ?? []) {
          const { __reactLayoutHandler: hear } = node as HTMLElement & {
            __reactLayoutHandler?: (event: unknown) => void
          }
          hear?.({
            nativeEvent: {
              layout: { x: 0, y: 0, width: width(node), height: heightOf(node) }
            }
          })
        }
      })
    },
    restore() {
      for (const [index, name] of names.entries())
        Object.defineProperty(proto, name, saved[index])
    }
  }
}

/**
 * A hero card's top row, for `widthOf`: the row, what the name has beside the
 * controls, and the name's widest word at `letter` a letter.
 */
export function heroTopWidths(
  card: number,
  room: () => number,
  letter = 10
): (node: HTMLElement) => number | undefined {
  return node => {
    // The name's words, one to a line.
    if (node.textContent?.endsWith('\n') === true && floats(node))
      return (
        letter *
        Math.max(...node.textContent.split('\n').map(word => word.length))
      )
    const controls = document.querySelector(
      '[data-testid="hero-stack"]'
    )?.parentElement
    if (controls == null) return undefined
    if (node === controls.previousElementSibling) return room()
    return node === controls.parentElement ? card : undefined
  }
}
