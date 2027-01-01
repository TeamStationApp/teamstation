import { expect } from 'chai'

import { screenBox } from '../app-shell/screenBox'

/**
 * The pure half of the restored team page's phone steps
 * (`e2e/tests/people/team-page/restored-device.e2e.ts`): reading the
 * maestro-d hierarchy to decide where a control or a field is, and how to
 * bring it clear of the header, the tab bar and the keyboard before a tap.
 */

export interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

export interface Node {
  type?: string
  text?: string
  accessibilityText?: string
  value?: string
  bounds?: Bounds
  children?: Node[]
}

/** Where the app's header ends: a control above it is under the header. */
export const HEADER_BOTTOM = 112

export function flatten(node: Node): Node[] {
  return [node, ...(node.children ?? []).flatMap(flatten)]
}

/**
 * The screen a tree is drawn on: an iOS tree's Application (or Window), whose
 * scroll content can run far past it, else its largest box. A tree can start
 * at an unbounded root (a cloud iPhone's `AppiumAUT`, a hub's `Root`) whose
 * first bounded child is a system bar; an Android tree holds only what is on
 * screen, so its largest box is the screen.
 */
export function viewportOf(tree: Node): Bounds | undefined {
  return screenBox(flatten(tree))
}

/** A node labelled exactly `text`, by its text or its accessibility label. */
function labelled(node: Node, text: string): boolean {
  return node.text === text || node.accessibilityText === text
}

/**
 * A node named `text`: labelled so, or (iOS reads a row as one button) with
 * a label that leads with it and a detail after a comma, as "Demo Eagles X,
 * Away" is the row of Demo Eagles X.
 */
export function named(node: Node, text: string): boolean {
  if (labelled(node, text)) return true
  const lead = `${text}, `
  return (
    (node.text ?? '').startsWith(lead) ||
    (node.accessibilityText ?? '').startsWith(lead)
  )
}

export function isButton(node: Node): boolean {
  return node.type === 'Button' || (node.type ?? '').endsWith('.Button')
}

export function isKeyboard(node: Node): boolean {
  return node.type === 'Keyboard'
}

export function isTextField(node: Node): boolean {
  return (
    node.type === 'TextField' ||
    node.type === 'SecureTextField' ||
    node.type === 'EditText' ||
    (node.type ?? '').endsWith('.EditText')
  )
}

/** `y` as a percentage of the screen's height, for a swipe's point. */
export function percentOf(y: number, height: number): number {
  return (100 * y) / height
}

/** The point at a box's middle, as maestro-d's `point` takes it. */
export function middleOf(bounds: Bounds): string {
  return `${Math.round(bounds.x + bounds.width / 2)},${Math.round(
    bounds.y + bounds.height / 2
  )}`
}

/** What the next step towards tapping a control is. */
export type TapStep =
  | { kind: 'hide-keyboard' }
  /** A button: maestro-d's own text tap, which targets it as WDA does. */
  | { kind: 'tap-text' }
  /** A section tab shares its name with the tab bar's: tap where it is. */
  | { kind: 'tap-point'; point: string }
  | { kind: 'swipe'; start: string; end: string }
  /** Nothing named so on screen: scroll until it is. */
  | { kind: 'scroll' }

/**
 * The next step to tap the control named `text`: a tap once it is clear of
 * the header, the bottom 15% (the tab bar) and the screen's sides, else a
 * swipe that brings it there, sideways in a row that runs off the screen.
 * `before` is where it was before the last swipe, if one was made.
 */
export function tapStep(tree: Node, text: string, before?: Bounds): TapStep {
  const viewport = viewportOf(tree)
  if (viewport == null) expect.fail('Missing native viewport')
  const all = flatten(tree)
  const nodes = all.filter(n => named(n, text) && n.bounds != null)
  const target = nodes.find(n => {
    const b = n.bounds!
    return (
      b.y >= HEADER_BOTTOM &&
      b.y + b.height <= viewport.height * 0.85 &&
      b.x >= 0 &&
      b.x + b.width <= viewport.width
    )
  })
  if (target?.bounds != null) {
    // A button labelled exactly so takes maestro-d's text tap; one whose
    // label only leads with the name is tapped where it is.
    if (isButton(target) && labelled(target, text))
      return all.some(isKeyboard)
        ? { kind: 'hide-keyboard' }
        : { kind: 'tap-text' }
    return { kind: 'tap-point', point: middleOf(target.bounds) }
  }
  const node = nodes[0]?.bounds
  if (node == null) return { kind: 'scroll' }
  // A swipe that left it where it was (the foot of a modal with no tab bar,
  // a list at its end): on screen, it is tapped where it is.
  if (
    node.x === before?.x &&
    node.y === before.y &&
    node.y >= HEADER_BOTTOM &&
    node.y + node.height <= viewport.height &&
    node.x >= 0 &&
    node.x + node.width <= viewport.width
  )
    return { kind: 'tap-point', point: middleOf(node) }
  if (
    node.x + node.width > viewport.width &&
    node.y >= HEADER_BOTTOM &&
    node.y < viewport.height * 0.85
  ) {
    const y = percentOf(node.y + node.height / 2, viewport.height)
    return { kind: 'swipe', start: `90%,${y}%`, end: `35%,${y}%` }
  }
  // A tab its sideways row has scrolled past the left edge.
  if (
    node.x < 0 &&
    node.y >= HEADER_BOTTOM &&
    node.y < viewport.height * 0.85
  ) {
    const y = percentOf(node.y + node.height / 2, viewport.height)
    return { kind: 'swipe', start: `35%,${y}%`, end: `90%,${y}%` }
  }
  const above = node.y < HEADER_BOTTOM
  return {
    kind: 'swipe',
    start: above ? '50%,30%' : '50%,70%',
    end: above ? '50%,70%' : '50%,30%'
  }
}

/**
 * The text field labelled `label`. iOS names the field by its label; an
 * Android EditText reads as its value (or placeholder) instead, so there the
 * field is the first one after its caption, which `TextField` draws as the
 * label in capitals above it.
 */
export function fieldOf(tree: Node, label: string): Node | undefined {
  const all = flatten(tree)
  const own = all.find(n => isTextField(n) && named(n, label))
  if (own != null) return own
  const caption = all.findIndex(
    n => !isTextField(n) && n.text === label.toUpperCase()
  )
  if (caption < 0) return undefined
  return all.slice(caption + 1).find(isTextField)
}

/** What the next step towards typing into a field is. */
export type FieldStep =
  /**
   * A tap on the field: by its label where the field bears it (iOS), else
   * at a point left of its middle, clear of its Clear button.
   */
  | { kind: 'tap'; byLabel: boolean; point: string }
  | { kind: 'swipe'; start: string; end: string }

/**
 * The next step to type into the field labelled `label`: a tap once it sits
 * below the header and above both the screen's lower fifth and the
 * keyboard, else a swipe that moves it there.
 */
export function fieldStep(tree: Node, label: string): FieldStep {
  const field = fieldOf(tree, label)
  const screen = viewportOf(tree)
  if (field?.bounds == null || screen == null)
    expect.fail('Input field missing: ' + label)
  const { x, y, width, height } = field.bounds
  const keyboardTop = flatten(tree).find(isKeyboard)?.bounds?.y
  const bottom = Math.min(
    screen.height * 0.8,
    keyboardTop == null ? Infinity : keyboardTop - 12
  )
  if (
    y >= HEADER_BOTTOM &&
    y + height <= bottom &&
    x >= 0 &&
    x + width <= screen.width
  )
    return {
      kind: 'tap',
      byLabel: named(field, label),
      point: `${Math.round(x + width * 0.4)},${Math.round(y + height / 2)}`
    }
  const start = y < HEADER_BOTTOM ? 150 : bottom - 24
  const end = y < HEADER_BOTTOM ? bottom - 24 : 150
  return {
    kind: 'swipe',
    start: `50%,${percentOf(start, screen.height)}%`,
    end: `50%,${percentOf(end, screen.height)}%`
  }
}

/**
 * Whether to put the keyboard away, given whether the device says one is up.
 * Only a definite yes hides it: on Android hiding a keyboard that is gone is
 * a Back, which navigates, and a Samsung keyboard can leave the answer
 * unknown.
 */
export function keyboardAwayStep(
  showing: boolean | undefined,
  where: { android: boolean; modal: boolean } = {
    android: false,
    modal: false
  }
): 'hide' | 'leave' {
  // Over an Android modal a Back the keyboard does not take closes the
  // modal, and the device's yes has been seen to be one (the team selector
  // on a Galaxy S23): the keyboard stays, and a tap scrolls past it.
  if (where.android && where.modal) return 'leave'
  return showing === true ? 'hide' : 'leave'
}

/** Swipes a field search makes up the page, and twice that down, before it fails. */
export const FIELD_SEARCH_EACH_WAY = 4

/** What the next step towards having the field labelled `label` on screen is. */
export type FieldSearchStep =
  { kind: 'found' } | { kind: 'swipe'; start: string; end: string }

/**
 * The next step to bring the field labelled `label` onto the screen, after
 * `swipes` swipes of this search: found once fieldOf reads it, else a swipe
 * up the page (forms start at the top) for FIELD_SEARCH_EACH_WAY swipes,
 * then down for twice as many, back past where it began. Fails naming the
 * field when it is nowhere. An Android tree holds only what is on screen, so
 * a field off it can only be looked for.
 */
export function fieldSearchStep(
  tree: Node,
  label: string,
  swipes: number
): FieldSearchStep {
  if (fieldOf(tree, label) != null) return { kind: 'found' }
  if (swipes < FIELD_SEARCH_EACH_WAY)
    return { kind: 'swipe', start: '50%,30%', end: '50%,70%' }
  if (swipes < 3 * FIELD_SEARCH_EACH_WAY)
    return { kind: 'swipe', start: '50%,70%', end: '50%,30%' }
  return expect.fail(
    `Input field missing: ${label}, after ${FIELD_SEARCH_EACH_WAY} swipes up and ${2 * FIELD_SEARCH_EACH_WAY} down`
  )
}

/** The bounds of the first node named `text`. */
export function boundsOf(tree: Node, text: string): Bounds | undefined {
  return flatten(tree).find(n => named(n, text))?.bounds
}

/**
 * The button drawn around the text `text`, and that text, as boxes: a row and
 * the badge in it. Undefined where the tree has no node of its own for the
 * text, as on iOS, which reads a row as one button.
 */
export function buttonAround(
  tree: Node,
  text: string
): { button: Bounds; text: Bounds } | undefined {
  const inner = flatten(tree).find(n => labelled(n, text))?.bounds
  if (inner == null) return undefined
  const holds = (outer: Bounds): boolean =>
    outer.x <= inner.x &&
    outer.y <= inner.y &&
    outer.x + outer.width >= inner.x + inner.width &&
    outer.y + outer.height >= inner.y + inner.height
  const around = flatten(tree)
    .filter(n => isButton(n) && !labelled(n, text))
    .flatMap(n => (n.bounds != null && holds(n.bounds) ? [n.bounds] : []))
    .sort((a, b) => a.width * a.height - b.width * b.height)
  return around.length === 0 ? undefined : { button: around[0], text: inner }
}

/**
 * Every `Leave` button of a list of relationships, by its label, and how far
 * its middle is below that of its row's tile, which stands on the row's own
 * middle: the tile is the one with two capitals nearest to it, up or down.
 */
export function leavesOffMiddle(
  tree: Node
): Array<{ label: string; off: number }> {
  const nodes = flatten(tree)
  const middle = ({ y, height }: Bounds): number => y + height / 2
  const said = (node: Node): string => node.accessibilityText ?? node.text ?? ''
  const tiles = nodes.flatMap(n =>
    n.bounds != null && /^[A-Z]{2}$/.test(said(n)) ? [middle(n.bounds)] : []
  )
  return nodes.flatMap(n => {
    if (!isButton(n) || n.bounds == null || !said(n).startsWith('Leave '))
      return []
    const at = middle(n.bounds)
    const [off = Infinity] = tiles
      .map(tile => at - tile)
      .sort((a, b) => Math.abs(a) - Math.abs(b))
    return [{ label: said(n), off }]
  })
}
