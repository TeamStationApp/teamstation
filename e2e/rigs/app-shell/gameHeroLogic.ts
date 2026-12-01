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
 * The actions a person holding `roles` on the game's team is offered, on a
 * game that can be scored: Score for a scorekeeper, Record for a
 * videographer where the device records, Coach for a coach or assistant, DJ
 * for a songkeeper where the device plays music. An administrator alone is
 * offered nothing: administration is not a role the hero acts on.
 */
export function heroLabels(
  roles: readonly string[],
  device: HeroDevice
): string[] {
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
  rowWidth: number
  /** The row's own left padding, the same as its right. */
  padding: number
  gap: number
  /** Every slot of the row, buttons and the spaces that keep four, in order. */
  slots: Array<{ top: number; width: number }>
  buttons: Array<{
    label: string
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
  const lines: number[] = []
  for (const top of tops)
    if (!lines.some(line => Math.abs(line - top) <= 1)) lines.push(top)
  return lines.length
}

/**
 * What is wrong with a measured action row that should hold `labels`: the
 * actions, in order; each slot an equal share of the row inside its padding
 * (four to a line, or two to a line where four cannot fit); the whole label
 * inside its pill's padding; and the coloured actions in their colours.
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
  const lines = Math.max(1, lineCount(row.slots.map(slot => slot.top)))
  const perLine = Math.ceil(row.slots.length / lines)
  const slot =
    perLine === 0
      ? 0
      : (row.rowWidth - 2 * row.padding - (perLine - 1) * row.gap) / perLine
  for (const button of row.buttons) {
    if (Math.abs(button.width - slot) >= 1)
      problems.push(
        `${button.label} is ${button.width} wide, not an equal share (${slot.toFixed(1)}) of the row`
      )
    if (button.textWidth + 2 * button.padding > button.width + 1)
      problems.push(`${button.label} does not fit inside its pill's padding`)
    const colour = ACTION_COLOURS[button.label]
    if (colour != null && button.color !== colour)
      problems.push(`${button.label} is ${button.color}, not ${colour}`)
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

/**
 * The hero's actions in a phone browser's hierarchy, by their names, in
 * reading order. A name can be on the button and on its text; the larger
 * of the two is the button.
 */
export function shownActions(tree: TreeNode | undefined): ShownAction[] {
  const found = new Map<string, Rect>()
  for (const node of flattenTree(tree)) {
    const label = (node.accessibilityText ?? node.text ?? '').trim()
    if (!(HERO_ACTIONS as readonly string[]).includes(label)) continue
    const rect = rectOf(node)
    if (rect == null || rect.width <= 0 || rect.height <= 0) continue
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
 * wide, and all of one width (`width` when given, another person's).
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
    if (reference != null && Math.abs(rect.width - reference) >= 1)
      problems.push(`${label} is ${rect.width} wide, not ${reference}`)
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
