/**
 * The team and player screens' pinned-head checks, as values in and values
 * out: layouts read from a page or a hierarchy are handed in, and nothing
 * here reaches a device, a page or maestro-d. The drivers that read and
 * move the screens stay in `e2e/tests/people/team-screen/*.e2e.ts`, and
 * the phone app's shared ones in `pinnedHeadPhone.ts`.
 */

/** Two points either way: iOS rounds accessibility frames outward. */
export const TOLERANCE = 2

/** The team's name on its card, its rows and the header. */
export const TEAM_NAME = 'Mudcats'
/** The player's name as his page's title writes it: the short name. */
export const PLAYER_NAME = 'Mookie B'
/** The row the schedule opens on, and the one just above it. */
export const NEXT_ROW = 'vs Falcons'
export const PREVIOUS_ROW = '@ Owls'
/** The first game of the division, the top of the list. */
export const FIRST_ROW = 'vs Cranes'
/** The row a finished division opens on: its last game. */
export const LAST_ROW = '@ Marlins'

/**
 * The team card's own line under its name, its record: `5–3 · 8 played`.
 * Nothing else on the screen draws it.
 */
export const TEAM_CARD_LINE = /^\d+–\d+(–\d+)? · \d+ played$/
/** The same, as a maestro-d text selector. */
export const TEAM_CARD_SELECTOR = '\\d+–\\d+(–\\d+)? · \\d+ played'
/** The player card's own line, how they bat and throw. */
export const PLAYER_CARD_LINE = 'B: R · T: R'

export const near = (
  a: number | undefined,
  b: number | undefined,
  tolerance = TOLERANCE
): boolean => a != null && b != null && Math.abs(a - b) <= tolerance

/** Where a page's scroller stands at its end, as the browser checks read it. */
export interface PageEnd {
  /** The room after the tab's content. */
  spacer: number
  atEnd: boolean
}

/**
 * Where a schedule opens on its anchored row: right under the pills, or,
 * when there is not that much schedule after it, at the page's natural end
 * with no room added after the last row and the anchored row still showing
 * below the pills.
 */
export function anchoredUnder(
  page: PageEnd,
  top: number | undefined,
  start: number,
  tolerance = TOLERANCE
): boolean {
  return (
    near(top, start, tolerance) ||
    (page.atEnd && page.spacer <= 1 && top != null && top >= start - tolerance)
  )
}

/**
 * The room, in points, a page's end keeps between its last row and the nav
 * bar: one card margin, as from the window's sides (#532), not room added to
 * let the pills pin.
 */
export const END_MARGIN = 16

/** The floating capsule's height, in points (`tabBarDimensions.json`). */
const CAPSULE_HEIGHT = 62

/**
 * A phone's real units per point, from the capsule it draws 62 points tall,
 * where it draws one: a phone with display zoom has more units per point
 * than its width says. Nothing for iOS's own tab bar, which reads in points.
 */
export function barScale(nodes: HierarchyNode[]): number | undefined {
  const capsule = nodes.find(n => n.id === 'tab-bar-capsule')?.bounds
  return capsule == null || capsule.height <= 0
    ? undefined
    : capsule.height / CAPSULE_HEIGHT
}

/** The points between `row`'s bottom and the nav bar's top, `nav`. */
export function gapAbove(
  nav: number,
  row: Bounds | undefined,
  scale: number
): number | undefined {
  return row == null ? undefined : (nav - (row.y + row.height)) / scale
}

/**
 * Whether a finished division's last game stands where the page's end puts
 * it, or still lower on its way there: its card's room over the bar `nav`
 * is at most the end's `gap` (points) and `slack`. A last game stopped
 * higher, with room left under it, is a page its anchor never moved.
 */
export function atOrPastEnd(
  card: Bounds | undefined,
  nav: number,
  scale: number,
  gap: number,
  slack: number
): boolean {
  const room = gapAbove(nav, card, scale)
  return room != null && room <= gap + slack
}

/**
 * Where the nav bar starts: the top of the app's floating capsule and its
 * tabs (`tab-bar-capsule`, `tab-home`, …), or of iOS's own "Tab Bar", or
 * the screen's foot without either.
 */
export function navTop(nodes: HierarchyNode[], height: number): number {
  const tops = nodes
    .filter(n => /^(tab-|Tab Bar$)/.test(n.id ?? '') && n.bounds != null)
    .map(n => n.bounds!.y)
  return tops.length === 0 ? height : Math.min(...tops)
}

/**
 * Where a phone's page stands after a drag read `before` and then `after`,
 * as the browser checks read a page's scroller: at its end when the drag
 * moved nothing (the pills, the card and every row read both times stayed
 * put), and the room under its lowest row down to the nav bar's top `nav`,
 * less the page's bottom margin, as its spacer.
 */
export function phonePageEnd(
  before: DeviceLayout,
  after: DeviceLayout,
  nav: number,
  scale: number,
  tolerance = TOLERANCE,
  /**
   * The rows' cards, where the tree lists a row by words inside its card
   * (an iPhone's): the room is under the lowest of them.
   */
  cards: Bounds[] = [],
  /** The margin the page keeps over the bar it reports, in points. */
  margin = END_MARGIN
): PageEnd {
  const names = Object.keys(after.rows)
  const atEnd =
    near(before.pill.y, after.pill.y, tolerance) &&
    (before.card == null) === (after.card == null) &&
    (after.card == null || near(before.card?.y, after.card.y, tolerance)) &&
    names.length > 0 &&
    names.length === Object.keys(before.rows).length &&
    names.every(name =>
      near(before.rows[name]?.y, after.rows[name].y, tolerance)
    )
  const bottoms = (cards.length > 0 ? cards : Object.values(after.rows)).map(
    row => row.y + row.height
  )
  const spacer =
    bottoms.length === 0
      ? Infinity
      : Math.max(0, nav - Math.max(...bottoms) - margin * scale)
  return { atEnd, spacer }
}

/**
 * The card a row's words sit in (`scheduleGame`): an iPhone lists a game by
 * its pressable, inside the card's padding, so the card's edges are not the
 * words'. Nothing when no card holds them.
 */
export function cardOf(
  nodes: HierarchyNode[],
  row: Bounds | undefined
): Bounds | undefined {
  if (row == null) return undefined
  return nodes.find(
    n => n.id === 'scheduleGame' && n.bounds != null && inside(n.bounds, row)
  )?.bounds
}

/** Every game card on the screen (`scheduleGame`). */
export function cardsOf(nodes: HierarchyNode[]): Bounds[] {
  return nodes
    .filter(n => n.id === 'scheduleGame' && n.bounds != null)
    .map(n => n.bounds!)
}

/** Whether any row seen in both reads moved up by more than the tolerance. */
export function rowsRose(
  before: Record<string, { top: number }>,
  after: Record<string, { top: number }>,
  tolerance = TOLERANCE
): boolean {
  return Object.entries(after).some(
    ([name, box]) =>
      before[name] != null && box.top < before[name].top - tolerance
  )
}

/** A phone's rows by their tops, for `rowsRose`. */
export function topsOf(
  rows: Record<string, Bounds>
): Record<string, { top: number }> {
  return Object.fromEntries(
    Object.entries(rows).map(([name, box]) => [name, { top: box.y }])
  )
}

/** A hierarchy node as maestro-d returns it. */
export interface HierarchyNode {
  id?: string
  text?: string
  accessibilityText?: string
  bounds?: Bounds
  children?: HierarchyNode[]
}

export interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

export const flatten = (node: HierarchyNode): HierarchyNode[] => [
  node,
  ...(node.children ?? []).flatMap(flatten)
]

export const label = (node: HierarchyNode): string =>
  node.accessibilityText ?? node.text ?? ''

/** Whether `inner` lies within `outer`, a point either way. */
export function inside(outer: Bounds, inner: Bounds): boolean {
  return (
    inner.x >= outer.x - 1 &&
    inner.y >= outer.y - 1 &&
    inner.x + inner.width <= outer.x + outer.width + 1 &&
    inner.y + inner.height <= outer.y + outer.height + 1
  )
}

/** Where everything that matters is on a phone, in one read. */
export interface DeviceLayout {
  /** The card's own line: the team's record, or how a player bats and throws. */
  card?: Bounds
  pill: Bounds
  content?: Bounds
  rows: Record<string, Bounds>
  /** Everything written in each `scheduleGame` row in view under the pills. */
  rowTexts: string[]
}

/** The strip's place when Android leaves it out, being off screen: above the top. */
export const OFF_SCREEN: Bounds = { x: 0, y: -10000, width: 0, height: 0 }

/** Reads a phone's team or player screen from its hierarchy, flattened. */
export function deviceLayout(nodes: HierarchyNode[]): DeviceLayout {
  // The pills are the strip with Stats in it. Videos and Schedule are also
  // the names of two of the nav bar's destinations, at the bottom.
  const stats = nodes
    .filter(n => label(n) === 'Stats' && n.bounds != null)
    .sort((a, b) => a.bounds!.y - b.bounds!.y)
  const pill = stats[0]?.bounds ?? OFF_SCREEN
  const rows: Record<string, Bounds> = {}
  const rowTexts: string[] = []
  const games = nodes.filter(n => n.id === 'scheduleGame' && n.bounds != null)
  for (const game of games) {
    // A row's words are not always inside its node: iOS hands the
    // pressable's label up as a sibling. What lies within the row's box is
    // the row's.
    const words = nodes
      .filter(n => n.bounds != null && inside(game.bounds!, n.bounds))
      .map(label)
      .filter(text => text !== '')
    // Only rows in view below the pills: the held card lies over the rows
    // scrolled up under it, and its title is the team's name.
    if (game.bounds!.y >= pill.y + pill.height) rowTexts.push(words.join(' '))
    const line = words.find(text => /^(@|vs) /.test(text))
    if (line != null) rows[line.split(',')[0]] = game.bounds!
  }
  const card = nodes.find(
    n =>
      n.bounds != null &&
      (TEAM_CARD_LINE.test(label(n)) || label(n) === PLAYER_CARD_LINE)
  )?.bounds
  return {
    card,
    pill,
    content: nodes.find(
      n =>
        (n.id === 'teamTabContent' || n.id === 'playerTabContent') &&
        n.bounds != null
    )?.bounds,
    rows,
    rowTexts
  }
}

/** Where each highlight's date line is: the Videos list's own marks. */
export function highlightMarks(nodes: HierarchyNode[]): Record<string, number> {
  return Object.fromEntries(
    nodes
      .filter(n => n.bounds != null && /\d{4} · \d/.test(label(n)))
      .map(n => [label(n), n.bounds!.y])
  )
}

/**
 * The pill reading `name` in the `strip`, whose own box is any one pill's:
 * undefined where the strip has scrolled its middle off a screen `width`
 * wide (iOS still lists it there, Android does not), and never the nav bar's
 * destination of the same name.
 */
export function pillNamed(
  nodes: HierarchyNode[],
  name: string,
  strip: Bounds,
  width: number
): Bounds | undefined {
  return nodes
    .filter(
      n =>
        label(n) === name &&
        n.bounds != null &&
        Math.abs(n.bounds.y - strip.y) < Math.max(strip.height, 1) &&
        n.bounds.x + n.bounds.width / 2 > 0 &&
        n.bounds.x + n.bounds.width / 2 < width
    )
    .sort(
      (a, b) =>
        Math.abs(a.bounds!.y - strip.y) - Math.abs(b.bounds!.y - strip.y)
    )[0]?.bounds
}

/** The middle of a box, as a maestro-d point. */
export function centre(box: Bounds): string {
  return `${Math.round(box.x + box.width / 2)},${Math.round(
    box.y + box.height / 2
  )}`
}

/**
 * Hierarchy units per point: 1 on iOS, whose hierarchy is in points; on
 * Android, whose hierarchy is in pixels, the screen's width over a phone's
 * usual 411 dp, as near as can be told without the density.
 */
export function unitsPerPoint(ios: boolean, screenWidth: number): number {
  if (ios) return 1
  return Math.max(1, screenWidth / 411.43)
}

/**
 * A slow vertical drag of `dy` points on a screen `width` by `height`:
 * positive moves the content down (toward the top of the list), negative up.
 * It starts at 40% of the height going down, at 80% going up.
 */
export function dragLine(
  width: number,
  height: number,
  dy: number,
  scale: number
): { x: number; from: number; to: number } {
  const travel = dy * scale
  const from = Math.round(travel > 0 ? height * 0.4 : height * 0.8)
  return { x: Math.round(width / 2), from, to: Math.round(from + travel) }
}

/**
 * Whether the nav bar's schedule writes the two teams of a game on two
 * lines, `first` above `@ second`, or on one, as some platforms read a row.
 */
export function feedPairs(
  feed: string,
  first: string,
  second: string
): boolean {
  const escape = (text: string): string =>
    text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return (
    new RegExp(`${escape(first)}[\\s\\S]{0,4}@ ${escape(second)}`).test(feed) ||
    feed.includes(`${first} @ ${second}`)
  )
}

/**
 * A team's page in the `team-schedule` world, by its app link's path: the
 * `normal` division's team, or the `over` (finished) one's.
 */
export const teamPath = (
  world: { ids: Record<string, string> },
  division = 'normal'
): string => `teams/${world.ids[`${division}Team`]}`
