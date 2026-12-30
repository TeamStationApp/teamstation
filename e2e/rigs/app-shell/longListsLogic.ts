import { expect } from 'chai'

import { screenBox } from './screenBox'

/**
 * What the long lists phone scenarios (`app-shell/lists/long-lists-*`) read
 * from a maestro-d hierarchy, as values: rows, pills, places and travel. No
 * device here; `longListsPhone.ts` drives the phone.
 *
 * A hierarchy's numbers are the device's own: points on iOS, pixels on
 * Android. `scaleOf` turns the legacy's points into those units, by the
 * screen's width over a phone's 402 points.
 */

export interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

/** A node of maestro-d's `hierarchy()`. */
export interface ViewNode {
  id?: string
  text?: string
  type?: string
  bounds?: Bounds
  children?: ViewNode[]
}

/** A schedule row in a hierarchy. */
export interface ScreenRow {
  y: number
  /** The game's own id, for a row with replies, as a date may be two games'. */
  name: string | undefined
  /** What its counts say, in words. */
  replies: string
  ids: string[]
  words: string
}

/** A phone's width in points, the unit the legacy's distances are in. */
export const PHONE_WIDTH = 402
/** How far the pills may stand from where they pinned, in points. */
export const PINNED_SLACK = 2
/** The umpire schedule's second sort wheel under Date: Division and Certification. */
export const THEN_BY = [
  'Division · A to Z',
  'Division · Z to A',
  'Division · league order',
  'Division · reverse order',
  'Certification · A to Z',
  'Certification · Z to A'
]

/** Every node of a tree, the root first. */
export function flatten(tree: ViewNode): ViewNode[] {
  const flat: ViewNode[] = []
  const walk = (node: ViewNode): void => {
    flat.push(node)
    for (const child of node.children ?? []) walk(child)
  }
  walk(tree)
  return flat
}

/** The screen: the root's bounds. */
export function screenOf(nodes: ViewNode[]): Bounds {
  const root = screenBox(nodes)
  if (root == null) expect.fail('No screen in the hierarchy')
  return root
}

/** Device units per legacy point. */
export function scaleOf(nodes: ViewNode[]): number {
  return screenOf(nodes).width / PHONE_WIDTH
}

/** A point of the screen as maestro-d's `"x%, y%"`. */
export function percentOf(x: number, y: number, screen: Bounds): string {
  const share = (value: number, of: number): number =>
    Math.round((value / of) * 1000) / 10
  return `${share(x - screen.x, screen.width)}%, ${share(y - screen.y, screen.height)}%`
}

/** A maestro-d step: its command and what it takes. */
export interface Step {
  command: 'swipe'
  options: Record<string, unknown>
}

/**
 * The stroke of a slow drag from `from` to `to` over `ms`, the finger moving
 * at that pace to the end. A swipe moves over its duration and stops with the
 * finger on both platforms: on Android as `input swipe` always has, and on
 * iOS since Mason 2.1.0, whose WebDriverAgent swipe holds the finger at the
 * end instead of letting go moving (before it, a 342 pt iOS swipe flung the
 * page 499). Not every Android driver has a path to drag along (Device
 * Farm's answers dragPath UNSUPPORTED), so a swipe serves both.
 */
export function dragStep(from: string, to: string, ms: number): Step {
  return { command: 'swipe', options: { start: from, end: to, duration: ms } }
}

/** The middle of a box, as maestro-d's `tapOnPoint` takes it. */
export function centre(bounds: Bounds): string {
  return `${Math.round(bounds.x + bounds.width / 2)},${Math.round(bounds.y + bounds.height / 2)}`
}

export function byId(nodes: ViewNode[], id: string): ViewNode | undefined {
  return nodes.find(node => node.id === id && node.bounds != null)
}

/** The highest node reading `text`: a pill above the tab bar's item. */
export function highest(nodes: ViewNode[], text: string): ViewNode | undefined {
  return nodes
    .filter(node => node.text === text && node.bounds != null)
    .sort((one, other) => one.bounds!.y - other.bounds!.y)[0]
}

/** The room left between the header and what is to be pressed below it, in points. */
const PRESS_ROOM = 12

/**
 * How much farther a page has to scroll, in the tree's units, for the highest
 * node reading `text` to stand just below the header, still clear of it.
 */
export function belowHeader(nodes: ViewNode[], text: string): number {
  const header = byId(nodes, 'app-header')?.bounds
  const target = highest(nodes, text)?.bounds
  if (header == null || target == null)
    expect.fail(`No header, or no ${text}, on the screen`)
  return target.y - header.y - header.height - PRESS_ROOM * scaleOf(nodes)
}

/** Whether a list was replaced: it shows rows, none of which it showed `before`. */
export function replaced(before: string[], now: string[]): boolean {
  return now.length > 0 && now.every(row => !before.includes(row))
}

/** How far down a phone's screen the glass header reaches, at most, in points. */
export const HEADER_BOTTOM = 112

/**
 * The place of a game in the world's seed, from any id that holds the
 * world's game id (`schedule-rsvps-<game>`, `umpire-game-<game>`), or NaN.
 */
export function placeOf(id: string | undefined, prefix: string): number {
  if (id == null) return Number.NaN
  const at = id.indexOf(prefix)
  if (at < 0) return Number.NaN
  const digits = /^\d+/.exec(id.slice(at + prefix.length))
  return digits == null ? Number.NaN : Number(digits[0])
}

/**
 * Each schedule row drawn: its top, and what lies within it. Android's tree
 * names every text; iOS's only its `StaticText`s.
 */
export function rowsOf(nodes: ViewNode[], everyText: boolean): ScreenRow[] {
  return nodes
    .filter(node => node.id === 'scheduleGame' && node.bounds != null)
    .map(({ bounds }) => {
      const { x, y, width, height } = bounds!
      const inside = nodes.filter(
        ({ bounds: at }) =>
          at != null &&
          at.x >= x - 1 &&
          at.y >= y - 1 &&
          at.x + at.width <= x + width + 1 &&
          at.y + at.height <= y + height + 1
      )
      return {
        y,
        name: inside.find(
          node => node.id?.startsWith('schedule-rsvps-') === true
        )?.id,
        replies: inside
          .filter(node => node.id?.startsWith('player-rsvp-count-') === true)
          .map(node => node.text)
          .join(', '),
        ids: inside.flatMap(node => (node.id == null ? [] : [node.id])),
        // In no order: the same row can be read in another.
        words: [
          ...new Set(
            inside.flatMap(node =>
              (everyText || node.type === 'StaticText') && node.text != null
                ? [node.text]
                : []
            )
          )
        ]
          .sort()
          .join(' ')
      }
    })
    .sort((a, b) => a.y - b.y)
}

/** The first game drawn, by its place in the seed. */
export function gameAt(
  nodes: ViewNode[],
  prefix: string,
  everyText: boolean
): number {
  return (
    rowsOf(nodes, everyText)
      .map(({ name }) => placeOf(name, prefix))
      .find(place => !Number.isNaN(place)) ?? Number.NaN
  )
}

/** The team page's tab content, which grows as rows land. */
export function contentOf(nodes: ViewNode[]): Bounds {
  const content = nodes.find(node => node.id === 'teamTabContent')
  if (content?.bounds == null) expect.fail('No tab content')
  return content.bounds
}

/** The team's or the division's section pills, by the strip's Stats pill. */
export function statsPill(nodes: ViewNode[]): ViewNode {
  const stats = nodes.find(
    node =>
      node.text === 'Stats' && node.type !== 'StaticText' && node.bounds != null
  )
  const found =
    stats ?? nodes.find(node => node.text === 'Stats' && node.bounds != null)
  if (found?.bounds == null) expect.fail('No section pills on the screen')
  return found
}

export function pillsBottom(nodes: ViewNode[]): number {
  const { y, height } = statsPill(nodes).bounds!
  return y + height
}

/** A section pill by its name: the one nearest the strip's line. */
export function sectionPill(nodes: ViewNode[], name: string): ViewNode {
  const strip = statsPill(nodes).bounds!
  const pill = nodes
    .filter(node => node.text === name && node.bounds != null)
    .sort(
      (a, b) =>
        Math.abs(a.bounds!.y - strip.y) - Math.abs(b.bounds!.y - strip.y)
    )[0]
  if (pill == null) expect.fail(`No ${name} pill`)
  return pill
}

/** The top of the When pills, by their Past. */
export function pillsTop(nodes: ViewNode[]): number {
  const past = nodes.find(node => node.text === 'Past' && node.bounds != null)
  if (past?.bounds == null) expect.fail('No Past pill on the screen')
  return past.bounds.y
}

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec'
]

/** Whether `inner` lies wholly in `outer`, a point either way. */
const inBox = (outer: Bounds, inner: Bounds): boolean =>
  inner.x >= outer.x - 1 &&
  inner.y >= outer.y - 1 &&
  inner.x + inner.width <= outer.x + outer.width + 1 &&
  inner.y + inner.height <= outer.y + outer.height + 1

/**
 * The latest date the screen's schedule rows draw (each row's
 * `schedule-date`: its month and its day), as a day count in which a month
 * before `fromMonth` (0 to 11, this month) is next year's, as an upcoming
 * list's is; -Infinity with none drawn.
 */
export function lastDay(nodes: ViewNode[], fromMonth: number): number {
  let latest = -Infinity
  for (const box of nodes) {
    if (box.id !== 'schedule-date' || box.bounds == null) continue
    const texts = nodes
      .filter(node => node.bounds != null && inBox(box.bounds!, node.bounds))
      .map(node => (node.text ?? '').trim())
    const month = texts
      .map(text => MONTHS.indexOf(text))
      .find(index => index >= 0)
    const day = texts.find(text => /^\d{1,2}$/.test(text))
    if (month == null || day == null) continue
    const ahead = month < fromMonth ? month + 12 : month
    latest = Math.max(latest, ahead * 32 + Number(day))
  }
  return latest
}

/** The schedule rows on the screen, by label, where the screen shows a label once. */
function rowsOnScreen(nodes: ViewNode[]): Map<string, Bounds> {
  const screen = screenOf(nodes)
  const seen = new Map<string, Bounds | undefined>()
  for (const node of nodes) {
    const b = node.bounds
    if (node.id !== 'schedule-display-row' || b == null || node.text == null)
      continue
    // Legend List parks the containers it isn't using off the screen.
    if (b.y + b.height <= screen.y || b.y >= screen.y + screen.height) continue
    seen.set(node.text, seen.has(node.text) ? undefined : b)
  }
  const once = new Map<string, Bounds>()
  for (const [text, b] of seen) if (b != null) once.set(text, b)
  return once
}

/** The tallest schedule row on the screen; 0 with none. */
export function tallestRow(nodes: ViewNode[]): number {
  return Math.max(0, ...[...rowsOnScreen(nodes).values()].map(b => b.height))
}

/**
 * How far the list's failed end ("Could not load more" and its Retry, in a
 * box an iPhone lists without their texts) reaches below the last schedule
 * row on the screen; nothing without one.
 */
export function footerHeight(nodes: ViewNode[]): number | undefined {
  const end = nodes.find(
    node => node.id === 'paged-list-end-failed' && node.bounds != null
  )?.bounds
  const rows = [...rowsOnScreen(nodes).values()]
  if (end == null || rows.length === 0) return undefined
  return end.y + end.height - Math.max(...rows.map(b => b.y + b.height))
}

/**
 * How far the schedule rows on the screen moved from `before` to `after`,
 * down positive: the middle of the moves of the rows shown once on both.
 * Nothing when no row is.
 */
export function rowShift(
  before: ViewNode[],
  after: ViewNode[]
): number | undefined {
  const then = rowsOnScreen(before)
  const moves: number[] = []
  for (const [text, b] of rowsOnScreen(after)) {
    const was = then.get(text)
    if (was != null) moves.push(b.y - was.y)
  }
  if (moves.length === 0) return undefined
  moves.sort((a, b) => a - b)
  return moves[Math.floor(moves.length / 2)]
}

/**
 * Whether a scroll from `before` to `after` went past the stored page's
 * end, `storedEnd`, where an iPhone's tree dates no row and lists Legend
 * List's whole pool of them: the rows rose by more than a row, and the row
 * last on the screen is one the stored end did not show. A footer that grows
 * when the network is back raises the same rows, with the stored page's last
 * still last.
 */
export function movedPast(
  storedEnd: ViewNode[],
  before: ViewNode[],
  after: ViewNode[]
): boolean {
  const shown = rowsOnScreen(after)
  const shift = rowShift(before, after)
  if (shift == null || shift >= -tallestRow(after)) return false
  let last: string | undefined
  let lowest = -Infinity
  for (const [text, b] of shown)
    if (b.y > lowest) {
      lowest = b.y
      last = text
    }
  return last != null && !rowsOnScreen(storedEnd).has(last)
}

/**
 * Whether the screen draws a row dated after `storedLast` (a `lastDay`), the
 * last a stored page held: one a read after it brought. First-page rows that
 * a collapsing footer uncovers are not.
 */
export function pastStored(
  nodes: ViewNode[],
  fromMonth: number,
  storedLast: number
): boolean {
  return lastDay(nodes, fromMonth) > storedLast
}

/** Games with no seeded place of their own, standing just before `place`. */
export interface Tie {
  place: number
  games: number
}

/**
 * How far down the list the second reading stands from the first. Measured
 * at the list's foot, which rows landing above it leave where the reader's
 * rows are. An Android tree stops at the screen, so there it is in games
 * passed: their seeded places, and the `tie`'s games when the move crossed
 * them, as they have none.
 */
export function travel(
  from: ViewNode[],
  to: ViewNode[],
  android: boolean,
  prefix: string,
  tie?: Tie
): number {
  if (android) {
    const a = gameAt(from, prefix, true)
    const b = gameAt(to, prefix, true)
    const low = Math.min(a, b)
    const high = Math.max(a, b)
    const crossed = tie != null && low < tie.place && tie.place <= high
    return high - low + (crossed ? tie.games : 0)
  }
  const a = contentOf(from)
  const b = contentOf(to)
  return Math.abs(a.y + a.height - (b.y + b.height))
}

/**
 * `travel` in points. An Android tree's rows are counted in games, so they
 * are measured by the screen's: its rows' spread over the games they span.
 */
export function travelPoints(
  from: ViewNode[],
  to: ViewNode[],
  android: boolean,
  prefix: string,
  scale: number
): number {
  if (!android) return travel(from, to, android, prefix)
  const placed = rowsOf(from, true).flatMap(({ y, name }) => {
    const place = placeOf(name, prefix)
    return Number.isNaN(place) ? [] : [{ y, place }]
  })
  const first = placed[0]
  const last = placed.at(-1)
  if (first == null || last == null || last.place === first.place)
    expect.fail('Two games on the screen to measure a game by')
  const perGame = Math.abs((last.y - first.y) / (last.place - first.place))
  return Math.round((travel(from, to, android, prefix) * perGame) / scale)
}

/**
 * Where the list opens, under the pills: the next game's row, or the week's
 * practice when one falls just before it, or a game not yet asking. The
 * distance is from the pills' foot to that row's top, in device units;
 * undefined when the next game's row is not drawn.
 */
export function openingRow(
  nodes: ViewNode[],
  nextControl: string,
  everyText: boolean,
  slack: number
): { row: ScreenRow; under: number } | undefined {
  const rows = rowsOf(nodes, everyText)
  const game = rows.findIndex(({ ids }) => ids.includes(nextControl))
  if (game < 0) return undefined
  const bottom = pillsBottom(nodes)
  const standing = (row: ScreenRow): number => row.y - bottom
  // The list opens on the first thing not over: a practice under way, and a
  // game played this morning after it, are no longer asking. iOS names a
  // practice in its title's label alone, which the tree gives as its id.
  const practice = (row: ScreenRow): boolean =>
    row.words.includes('Practice') ||
    row.ids.some(id => id.startsWith('Practice,'))
  const opensOn = (at: number): boolean =>
    at > 0 &&
    standing(rows[at - 1]) >= -slack &&
    (practice(rows[at - 1]) ||
      !rows[at - 1].ids.some(id => id.startsWith('schedule-rsvp-control-')))
  let top = game
  while (game - top < 2 && opensOn(top)) top--
  return { row: rows[top], under: standing(rows[top]) }
}

/** What the division's hero says: its games and videos figures. */
export function heroCounts(nodes: ViewNode[]): string {
  // A tab and a section pill can carry the same word: the name is the one
  // with a figure under it.
  const figure = (label: string): string | undefined => {
    for (const { text: named, bounds: name } of nodes) {
      if (named?.toUpperCase() !== label || name == null) continue
      // The figure stands under its name, in the same column.
      const under = nodes.find(
        ({ text, bounds }) =>
          /^\d+$/.test(text ?? '') &&
          bounds != null &&
          bounds.y > name.y &&
          bounds.y - name.y < 60 &&
          Math.abs(bounds.x - name.x) < 60
      )?.text
      if (under != null) return under
    }
    return undefined
  }
  return `${figure('GAMES')} games, ${figure('VIDEOS')} videos`
}

/** Schedule dates on the screen. */
export function datesOnScreen(nodes: ViewNode[]): number {
  const screen = screenOf(nodes)
  return nodes.filter(
    node =>
      node.id === 'schedule-date' &&
      node.bounds != null &&
      node.bounds.y > screen.y &&
      node.bounds.y < screen.y + screen.height &&
      node.bounds.x >= screen.x &&
      node.bounds.x < screen.x + screen.width
  ).length
}

/** Whether the umpire schedule's second sort reads Certification. */
export function readsCertification(nodes: ViewNode[]): boolean {
  return nodes.some(
    node =>
      (node.text === 'Certification' ||
        node.text === 'Then by Certification, A to Z') &&
      node.bounds != null
  )
}

/**
 * The division-priority grips, as `Drag <division>`: a text node can show twice
 * in the tree. An Android tree reads a reorder row as one node, `Reorder
 * <division>`, which takes in its grip's label.
 */
export function grips(nodes: ViewNode[]): string[] {
  return [
    ...new Set(
      nodes
        .filter(
          node =>
            /^(Drag|Reorder) Demo /.test(node.text ?? '') && node.bounds != null
        )
        .map(node => node.text!.replace(/^Reorder /, 'Drag '))
    )
  ]
}

/**
 * A division's grip: its own `Drag <division>` node, or on Android the drawn
 * grip (≡) inside the row read as `Reorder <division>`.
 */
export function gripOf(
  nodes: ViewNode[],
  division: string
): ViewNode | undefined {
  const own = nodes.find(
    node => node.text === `Drag ${division}` && node.bounds != null
  )
  if (own != null) return own
  const row = nodes.find(
    node => node.text === `Reorder ${division}` && node.bounds != null
  )?.bounds
  if (row == null) return undefined
  return nodes.find(
    ({ text, bounds }) =>
      text === '≡' &&
      bounds != null &&
      bounds.y >= row.y &&
      bounds.y + bounds.height <= row.y + row.height &&
      bounds.x >= row.x &&
      bounds.x + bounds.width <= row.x + row.width
  )
}

/** The two divisions, top to bottom, as the requirements screen shows them. */
export function divisionOrder(nodes: ViewNode[]): string[] {
  const named = (text: string): ViewNode | undefined => highest(nodes, text)
  const regular = named('Demo Regular')
  const playoffs = named('Demo Playoffs')
  if (regular == null || playoffs == null) expect.fail('No two divisions')
  return regular.bounds!.y < playoffs.bounds!.y
    ? ['Demo Regular', 'Demo Playoffs']
    : ['Demo Playoffs', 'Demo Regular']
}

/** The rows of a list whose ids start with `prefix`, by id. */
export function idsWith(nodes: ViewNode[], prefix: string): string[] {
  return nodes.map(node => node.id ?? '').filter(id => id.startsWith(prefix))
}

/**
 * Whether a cell's middle lies within a row: a sign-up or a name on the
 * umpire table's game row.
 */
export function within(
  row: Bounds | undefined,
  cell: Bounds | undefined
): boolean {
  if (row == null || cell == null) return false
  const middle = cell.y + cell.height / 2
  return middle > row.y && middle < row.y + row.height
}

/** All of a cell in the screen's width, the table scrolling sideways. */
export function acrossScreen(cell: Bounds, screen: Bounds): boolean {
  return cell.x >= screen.x && cell.x + cell.width <= screen.x + screen.width
}

/** Whether enough of `part` is on the screen for Mason to find it: a tenth. */
export function reachesScreen(part: Bounds, screen: Bounds): boolean {
  const shared = (
    from: number,
    length: number,
    start: number,
    size: number
  ): number =>
    Math.max(0, Math.min(from + length, start + size) - Math.max(from, start))
  const area =
    shared(part.x, part.width, screen.x, screen.width) *
    shared(part.y, part.height, screen.y, screen.height)
  return area > 0 && area >= part.width * part.height * 0.1
}

/**
 * How many strokes of `reach` a page `distance` away from a row can go before
 * it is read again: one short of the row, so an error in the distance does not
 * pass it, and four at the most.
 */
export function strokesTo(distance: number, reach: number): number {
  return Math.max(1, Math.min(4, Math.floor(Math.abs(distance) / reach) - 1))
}

/**
 * The slides that bring a cell off the screen's side to its middle, as Mason's
 * `swipe` takes them. They are of one length, at most half the screen, so none
 * is short enough to be a press.
 */
export function slidesTo(
  cell: Bounds,
  screen: Bounds
): Array<{ start: string; end: string }> {
  if (acrossScreen(cell, screen)) return []
  const away =
    (cell.x + cell.width / 2 - (screen.x + screen.width / 2)) / screen.width
  const count = Math.max(1, Math.ceil(Math.abs(away) * 2))
  const length = Math.round((Math.abs(away) / count) * 100)
  const slide =
    away > 0
      ? { start: '80%, 60%', end: `${80 - length}%, 60%` }
      : { start: '30%, 60%', end: `${30 + length}%, 60%` }
  return Array.from({ length: count }, () => slide)
}

/** The first row of `prefix` at or below `top`. */
export function rowBelow(
  nodes: ViewNode[],
  prefix: string,
  top: number
): ViewNode | undefined {
  return nodes
    .filter(node => node.id?.startsWith(prefix) === true)
    .filter(node => node.bounds != null && node.bounds.y >= top)
    .sort((a, b) => a.bounds!.y - b.bounds!.y)[0]
}

/** The fewest place among rows of `rowPrefix` holding the world's games. */
export function leastPlace(
  nodes: ViewNode[],
  rowPrefix: string,
  gamePrefix: string
): number {
  const places = nodes
    .filter(node => node.id?.startsWith(rowPrefix) === true)
    .map(node => placeOf(node.id, gamePrefix))
    .filter(place => !Number.isNaN(place))
  return places.length === 0 ? Number.NaN : Math.min(...places)
}

/**
 * The row of an Android wheel (`ScrollWheel`) to tap on the way to `target`:
 * the column shows three rows of its options, each `<prefix>-<option>`, and
 * a tapped row comes to its middle. So the target when it is drawn, else the
 * drawn row nearest it, which brings the next one into view; undefined when
 * no row of the column is drawn.
 */
export function columnStep(
  nodes: ViewNode[],
  prefix: string,
  options: readonly string[],
  target: string
): ViewNode | undefined {
  const goal = options.indexOf(target)
  if (goal < 0) throw new Error(`${target} is not an option of ${prefix}`)
  return options
    .map((option, index) => ({
      index,
      node: byId(nodes, `${prefix}-${option}`)
    }))
    .filter(({ node }) => node != null)
    .sort((a, b) => Math.abs(a.index - goal) - Math.abs(b.index - goal))[0]
    ?.node
}

/**
 * The option an Android wheel stands on: its drawn row nearest the middle of
 * the column (`<prefix>`, padded a row at each end), where a tapped row comes
 * to rest; of the drawn rows when the column itself is not in the tree.
 * Undefined when no row of the column is drawn.
 */
export function columnValue(
  nodes: ViewNode[],
  prefix: string,
  options: readonly string[]
): string | undefined {
  const drawn = options
    .map(option => ({ option, at: byId(nodes, `${prefix}-${option}`)?.bounds }))
    .filter((row): row is { option: string; at: Bounds } => row.at != null)
  if (drawn.length === 0) return undefined
  const column = byId(nodes, prefix)?.bounds
  const top = column?.y ?? Math.min(...drawn.map(({ at }) => at.y))
  const bottom =
    column == null
      ? Math.max(...drawn.map(({ at }) => at.y + at.height))
      : column.y + column.height
  const middle = (top + bottom) / 2
  return drawn.sort(
    (a, b) =>
      Math.abs(a.at.y + a.at.height / 2 - middle) -
      Math.abs(b.at.y + b.at.height / 2 - middle)
  )[0].option
}

/**
 * How far a list's content must move up, in device units (negative: down),
 * to bring the row of place `target` to a quarter of the way from `top` to
 * `bottom`; 0 when its top already lies between them. From the rows drawn:
 * the row's own top when it is drawn, else the drawn row nearest it and the
 * rows between at the drawn rows' height, as an Android tree holds only the
 * rows on the screen. NaN when no row of the world's is drawn.
 */
export function rowDistance(
  nodes: ViewNode[],
  rowPrefix: string,
  gamePrefix: string,
  target: number,
  top: number,
  bottom: number
): number {
  const rows = nodes
    .filter(node => node.id?.startsWith(rowPrefix) === true)
    .filter(node => node.bounds != null)
    .map(node => ({ place: placeOf(node.id, gamePrefix), at: node.bounds! }))
    .filter(row => !Number.isNaN(row.place))
    .sort((a, b) => a.place - b.place)
  if (rows.length === 0) return Number.NaN
  const aim = top + (bottom - top) / 4
  const own = rows.find(row => row.place === target)
  if (own != null)
    return own.at.y >= top && own.at.y < bottom ? 0 : own.at.y - aim
  const height = rows.reduce((sum, row) => sum + row.at.height, 0) / rows.length
  const last = rows[rows.length - 1]
  const near = target > last.place ? last : rows[0]
  return near.at.y + (target - near.place) * height - aim
}

/**
 * Which way columns lie from what a table's header (`headerId`) draws, for a
 * cell of theirs the tree does not hold, as an Android tree holds only the
 * cells on the screen: `later` (to the right) while a heading of `before`
 * is drawn and none of `after`, `earlier` the other way round, undefined
 * while both or neither are, the columns then being on the screen.
 */
export function columnsSide(
  nodes: ViewNode[],
  headerId: string,
  before: readonly string[],
  after: readonly string[]
): 'later' | 'earlier' | undefined {
  const header = byId(nodes, headerId)?.bounds
  if (header == null) return undefined
  const screen = screenOf(nodes)
  const drawn = nodes
    .filter(
      node =>
        node.text != null &&
        node.bounds != null &&
        within(header, node.bounds) &&
        node.bounds.x < screen.x + screen.width &&
        node.bounds.x + node.bounds.width > screen.x
    )
    .map(node => node.text!)
  const left = drawn.some(text => before.includes(text))
  const right = drawn.some(text => after.includes(text))
  if (left === right) return undefined
  return left ? 'later' : 'earlier'
}
