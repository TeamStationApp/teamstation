/**
 * What the game page's hero must look like, as values: which actions a
 * person is offered, and whether a measured row of them, a row of pills or
 * the hero card holds what it should. The drivers in `gameHero.ts` measure;
 * this judges.
 */

/** The hero's actions, in the order the app lays them out (`gameActions`). */
export const HERO_ACTIONS = ['Score', 'Record', 'Coach', 'DJ'] as const

/** What the device the page runs on can do: the web records no video and plays no music. */
export interface HeroDevice {
  canRecord: boolean
  canDj: boolean
}

export const WEB_DEVICE: HeroDevice = { canRecord: false, canDj: false }

/**
 * The actions a person holding `roles` on the game's team is offered: none
 * on a final game, and on one that can be scored Score for a scorekeeper, Record for a
 * videographer where the device records, Coach for a coach or assistant, DJ
 * for a songkeeper where the device plays music. An administrator alone is
 * offered nothing: administration is not a role the hero acts on.
 */
export function heroLabels(
  roles: readonly string[],
  device: HeroDevice,
  status: 'scheduled' | 'inProgress' | 'final' = 'scheduled'
): string[] {
  if (status === 'final') return []
  const labels: string[] = []
  if (roles.includes('scorekeeper')) labels.push('Score')
  if (device.canRecord && roles.includes('videographer')) labels.push('Record')
  if (roles.includes('coach') || roles.includes('assistant'))
    labels.push('Coach')
  if (device.canDj && roles.includes('songkeeper')) labels.push('DJ')
  return labels
}

/** The colours the two coloured actions must keep. */
export const ACTION_COLOURS: Record<string, string> = {
  DJ: 'rgb(91, 33, 182)',
  Record: 'rgb(210, 43, 43)'
}

/** The hero's action row as a browser measures it (`gameHero.ts`). */
export interface RowMeasurement {
  /** The window's inner width. */
  width: number
  /** The row's left edge in the window. */
  left: number
  rowWidth: number
  /** The row's own left padding, the same as its right. */
  padding: number
  gap: number
  /** Every child of the row, in order: the buttons, and nothing else. */
  slots: Array<{ top: number; width: number }>
  buttons: Array<{
    label: string
    /** The button's left edge and top in the window. */
    left: number
    top: number
    width: number
    /** The label's own text, as laid out. */
    textWidth: number
    /** The pill's left padding, the same as its right. */
    padding: number
    color: string
  }>
}

/** How many lines `tops` fall on, two tops within a pixel being one line. */
export function lineCount(tops: readonly number[]): number {
  return linesOf(tops.map(top => ({ top }))).length
}

/** `items` by line, top to bottom, two tops within a pixel being one line. */
function linesOf<T extends { top: number }>(items: readonly T[]): T[][] {
  const lines: T[][] = []
  for (const item of items) {
    const line = lines.find(found => Math.abs(found[0].top - item.top) <= 1)
    if (line == null) lines.push([item])
    else line.push(item)
  }
  return lines.sort((a, b) => a[0].top - b[0].top)
}

/**
 * The narrowest pill four actions to a row may have: 4.5 rem, the longest
 * label and its half-height padding. `GameScreen` puts the actions two to
 * a row where four of these and their gaps do not fit.
 */
export const ACTION_MIN_WIDTH = 72

/**
 * Each action's width in `row`, and how many go to a line: a quarter of the
 * row inside its padding, less the gaps, the share each of all four takes;
 * or, where four cannot fit, half the row less half the gap, two to a line.
 */
export function actionShare(row: RowMeasurement): {
  width: number
  perLine: number
} {
  const inside = row.rowWidth - 2 * row.padding
  return inside >= 4 * ACTION_MIN_WIDTH + 3 * row.gap
    ? { width: (inside - 3 * row.gap) / 4, perLine: 4 }
    : { width: (inside - row.gap) / 2, perLine: 2 }
}

/**
 * What is wrong with a measured action row that should hold `labels`: the
 * actions, in order, and nothing else in the row; each the share one of
 * all four takes (`actionShare`), however few there are; as many to a line
 * as fit, each line a group centred in the row; the whole label inside its
 * pill's padding; and the coloured actions in their colours.
 */
export function heroRowProblems(
  row: RowMeasurement,
  labels: readonly string[]
): string[] {
  const problems: string[] = []
  const shown = row.buttons.map(button => button.label)
  if (JSON.stringify(shown) !== JSON.stringify(labels))
    problems.push(
      `the actions are ${JSON.stringify(shown)}, not ${JSON.stringify(labels)}`
    )
  if (row.slots.length !== row.buttons.length)
    problems.push(
      `the row holds ${row.slots.length} slots for ${row.buttons.length} actions`
    )
  const share = actionShare(row)
  const name = share.perLine === 4 ? 'a quarter' : 'half'
  for (const button of row.buttons) {
    if (Math.abs(button.width - share.width) >= 1)
      problems.push(
        `${button.label} is ${button.width} wide, not ${name} (${share.width.toFixed(1)}) of the row`
      )
    if (button.textWidth + 2 * button.padding > button.width + 1)
      problems.push(`${button.label} does not fit inside its pill's padding`)
    const colour = ACTION_COLOURS[button.label]
    if (colour != null && button.color !== colour)
      problems.push(`${button.label} is ${button.color}, not ${colour}`)
  }
  const lines = linesOf(row.buttons)
  const sizes = lines.map(line => line.length)
  const wanted: number[] = []
  for (let left = row.buttons.length; left > 0; left -= share.perLine)
    wanted.push(Math.min(left, share.perLine))
  if (JSON.stringify(sizes) !== JSON.stringify(wanted))
    problems.push(
      `the actions lie ${JSON.stringify(sizes)} to a line, not ${JSON.stringify(wanted)}`
    )
  const start = row.left + row.padding
  const end = row.left + row.rowWidth - row.padding
  for (const line of lines) {
    const ordered = [...line].sort((a, b) => a.left - b.left)
    const first = ordered[0]
    const last = ordered[ordered.length - 1]
    const before = first.left - start
    const after = end - (last.left + last.width)
    if (Math.abs(before - after) >= 1)
      problems.push(
        `${ordered.map(button => button.label).join(', ')} sit ${before.toFixed(1)} from the row's left and ${after.toFixed(1)} from its right, not centred`
      )
  }
  return problems
}

/** One action pill as a browser measures it, for the width sweep. */
export interface PillFit {
  label: string
  /** The button's accessible name. */
  name: string
  left: number
  right: number
  height: number
  shellHeight: number
  /** The pill's left padding. */
  padding: number
  /** The pill's width inside its padding. */
  contentWidth: number
  /** The label's width in its own font. */
  textWidth: number
}

/**
 * What is wrong with the action pills at a window `innerWidth` wide: each is
 * a 48-point target inside the window, reads in full what it is named, its
 * label fits inside the padding, and the padding is at least half the
 * pill's height. `wanted` must all be there.
 */
export function pillFitProblems(
  innerWidth: number,
  pills: readonly PillFit[],
  wanted: readonly string[]
): string[] {
  const problems: string[] = []
  for (const label of wanted)
    if (!pills.some(pill => pill.name === label))
      problems.push(`no ${label} at ${innerWidth}`)
  for (const pill of pills) {
    const at = `${pill.name} at ${innerWidth}`
    if (pill.height < 48) problems.push(`${at} is ${pill.height} high`)
    if (pill.left < 0 || pill.right > innerWidth)
      problems.push(`${at} leaves the window`)
    if (pill.label !== pill.name) problems.push(`${at} reads "${pill.label}"`)
    if (pill.textWidth > pill.contentWidth)
      problems.push(`${at} does not fit its label`)
    if (pill.padding < pill.shellHeight / 2)
      problems.push(`${at} has less than half-height padding`)
  }
  return problems
}

/** The window widths the sweep takes: phones, and across the compact breakpoint. */
export const SWEEP_WIDTHS = [320, 375, 390, 399, 400, 401, 414, 419, 420]

/** A box, as a hierarchy or a browser gives it. */
export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** A node of maestro-d's hierarchy, which some drivers place by x and y. */
export interface TreeNode extends Partial<Rect> {
  /** The element's kind: `Button`, Safari's `Link`, `StaticText`, … */
  type?: string
  text?: string
  accessibilityText?: string
  bounds?: Rect
  children?: TreeNode[]
}

/** Every node of a hierarchy, in document order. */
export function flattenTree(node: TreeNode | undefined): TreeNode[] {
  if (node == null) return []
  return [node, ...(node.children ?? []).flatMap(flattenTree)]
}

/** Where a node is, from its bounds or its x and y. */
export function rectOf(node: TreeNode): Rect | undefined {
  if (node.bounds != null) return node.bounds
  if (node.x == null || node.y == null) return undefined
  return {
    x: node.x,
    y: node.y,
    width: node.width ?? 0,
    height: node.height ?? 0
  }
}

/** A hero action on a phone's screen. */
export interface ShownAction {
  label: string
  rect: Rect
}

/** The game's section pills, which the hero and its actions are above. */
const SECTIONS = 'Game sections'

/**
 * Whether a hierarchy node is something a person presses: a button, or
 * what Safari reads a pressable element as, a link.
 */
function pressable(node: TreeNode): boolean {
  return /button|link/i.test(node.type ?? '')
}

/**
 * The hero's actions in a phone browser's hierarchy, by their names, in
 * reading order. Only buttons count, never a text that reads the same, and
 * only those on the screen: the hierarchy reaches above and below it. Only what is
 * above the game's section pills is the hero card's: the page under them
 * names people's roles, a coach "Coach". A name can be on two nodes; the
 * larger of the two is the button.
 */
export function shownActions(tree: TreeNode | undefined): ShownAction[] {
  const nodes = flattenTree(tree)
  const sections = nodes.find(
    node => (node.accessibilityText ?? node.text ?? '').trim() === SECTIONS
  )
  const below = sections == null ? undefined : rectOf(sections)?.y
  const screen = tree == null ? undefined : rectOf(tree)
  const found = new Map<string, Rect>()
  for (const node of nodes) {
    const label = (node.accessibilityText ?? node.text ?? '').trim()
    if (!(HERO_ACTIONS as readonly string[]).includes(label)) continue
    if (!pressable(node)) continue
    const rect = rectOf(node)
    if (rect == null || rect.width <= 0 || rect.height <= 0) continue
    if (below != null && rect.y >= below) continue
    if (
      screen != null &&
      screen.height > 0 &&
      (rect.y < screen.y || rect.y + rect.height > screen.y + screen.height)
    )
      continue
    const held = found.get(label)
    if (held == null || rect.width * rect.height > held.width * held.height)
      found.set(label, rect)
  }
  return [...found.entries()]
    .map(([label, rect]) => ({ label, rect }))
    .sort((a, b) =>
      Math.abs(a.rect.y - b.rect.y) > 1
        ? a.rect.y - b.rect.y
        : a.rect.x - b.rect.x
    )
}

/**
 * What is wrong with the actions a phone browser shows, which should be
 * `labels`: in order, each a 48-point target on a screen `screenWidth`
 * wide, all of one width (`width` when given, another person's), and each
 * line of them a group centred on the screen, as the hero card is. Safari
 * lays the actions out in fractions of a point and rounds each edge on its
 * own, so a width can read up to a point and a half off another that is
 * the same, and a margin a point or two.
 */
export function shownActionProblems(
  actions: readonly ShownAction[],
  labels: readonly string[],
  screenWidth: number,
  width?: number
): string[] {
  const problems: string[] = []
  const shown = actions.map(action => action.label)
  if (JSON.stringify(shown) !== JSON.stringify(labels))
    problems.push(
      `the actions are ${JSON.stringify(shown)}, not ${JSON.stringify(labels)}`
    )
  const reference = width ?? actions[0]?.rect.width
  for (const { label, rect } of actions) {
    if (rect.height < 47) problems.push(`${label} is ${rect.height} high`)
    if (rect.x < 0 || rect.x + rect.width > screenWidth + 1)
      problems.push(`${label} leaves the screen`)
    if (reference != null && Math.abs(rect.width - reference) > 1.5)
      problems.push(`${label} is ${rect.width} wide, not ${reference}`)
  }
  for (const line of linesOf(
    actions.map(action => ({ ...action, top: action.rect.y }))
  )) {
    const ordered = [...line].sort((a, b) => a.rect.x - b.rect.x)
    const first = ordered[0].rect
    const last = ordered[ordered.length - 1].rect
    const before = first.x
    const after = screenWidth - (last.x + last.width)
    if (Math.abs(before - after) > 2)
      problems.push(
        `${ordered.map(action => action.label).join(', ')} sit ${before} from the screen's left and ${after} from its right, not centred`
      )
  }
  return problems
}

/** The hero card and the texts inside it, as a browser measures them. */
export interface HeroCard {
  box: Rect
  /** Everything the card says, nested runs included. */
  all: string
  texts: Array<{
    text: string
    x: number
    y: number
    right: number
    bottom: number
  }>
}

/**
 * What is wrong with the card's `wanted` texts: each is there, has a size,
 * and lies inside the card.
 */
export function cardTextProblems(
  card: HeroCard,
  wanted: readonly string[]
): string[] {
  const problems: string[] = []
  const { box } = card
  for (const text of wanted) {
    const found = card.texts.filter(item => item.text === text)
    if (found.length === 0) problems.push(`no "${text}" in the card`)
    for (const item of found) {
      if (item.right - item.x <= 0 || item.bottom - item.y <= 0)
        problems.push(`"${text}" has no size`)
      if (
        item.x < box.x ||
        item.right > box.x + box.width ||
        item.y < box.y ||
        item.bottom > box.y + box.height
      )
        problems.push(`"${text}" lies outside the card`)
    }
  }
  return problems
}

/** A side's team stats as the hero card prints them. */
export const STAT_LINE = /\d+ H · \d+ BB · \d+ K · \d+ HR · Def: \d+ E/

/** The hero's date line for a start, as the app writes it in `timeZone`. */
export function heroDateLine(startAt: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en', {
    timeZone,
    weekday: 'long',
    month: 'long',
    day: 'numeric'
  }).format(new Date(startAt))
}
