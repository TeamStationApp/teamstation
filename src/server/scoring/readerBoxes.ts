import type { GameStatistics } from '../../common/gameStatistics'
import type { ReplayBoxScore } from '../../common/replay/replayBoxScore'
import type { StoredGame } from '../../common/scoring/session'

/**
 * One fold of a game's public boxes, answered to each reader with the names
 * he may read in full: what a fold of `withReaderNames(source, names)` gives,
 * byte for byte, without folding again for him.
 */

export type Boxes = Pick<GameStatistics, 'initial' | 'boxes'>

/** Folds the game's boxes with these names given to its players. */
export type NamedFold = (names: Record<string, string>) => Boxes

/** Which rows of a game's public boxes a reader's names can change. */
export interface NameReach {
  /**
   * What the source calls each player where `withReaderNames` renames him or
   * an action adds him. One name for each in every game the server names;
   * a player it calls two things has his readers' boxes folded for them.
   */
  labels: ReadonlyMap<number, ReadonlySet<string>>
  /**
   * The players of a box whose rows no reader's name changes: an imported
   * play's references name them, and those stay public. A box with none is
   * not listed.
   */
  fixed: ReadonlyMap<ReplayBoxScore, ReadonlySet<number>>
}

/** A name no person can have, which says whose row it came out on. */
const placeholder = (id: number): string => `\u0000${id}`

/**
 * What names can change in `boxes`, the public fold of `source`, found with
 * one more fold: everyone in them is given a placeholder, and a row that comes
 * out without it takes its name from something no reader's name reaches.
 */
export function nameReachOf(
  source: StoredGame,
  boxes: Boxes,
  fold: NamedFold
): NameReach {
  const labels = labelsOf(source)
  const ids = new Set(labels.keys())
  for (const box of boxesOf(boxes))
    for (const row of rowsOf(box)) ids.add(row.id)
  const marked = boxesOf(
    fold(Object.fromEntries([...ids].map(id => [id, placeholder(id)])))
  )
  const fixed = new Map<ReplayBoxScore, ReadonlySet<number>>()
  for (const [index, box] of boxesOf(boxes).entries()) {
    const held = rowsOf(marked[index])
      .filter(row => row.name !== placeholder(row.id))
      .map(row => row.id)
    if (box != null && held.length > 0) fixed.set(box, new Set(held))
  }
  return { labels, fixed }
}

/**
 * The names of `names` that change a box, or undefined when only a fold of
 * the game under them can say. A name that is the player's label already
 * changes nothing (`readerPlayer`), and his row stays as the public reads it:
 * `Mary Jane S` in full is his label too, which the box writes `Mary S`.
 */
export function namesToWrite(
  reach: NameReach,
  names: Readonly<Record<string, string>>
): ReadonlyMap<number, string> | undefined {
  const written = new Map<number, string>()
  for (const [key, name] of Object.entries(names)) {
    const labels = reach.labels.get(Number(key))
    if (labels?.has(name) !== true) written.set(Number(key), name.trim())
    else if (labels.size > 1) return undefined
  }
  return written
}

/** `box` with `names` on the rows they reach; itself when they reach none. */
function namedBox(
  box: ReplayBoxScore | null,
  reach: NameReach,
  names: ReadonlyMap<number, string>
): ReplayBoxScore | null {
  if (box == null) return box
  const fixed = reach.fixed.get(box)
  const nameOf = (id: number): string | undefined =>
    fixed?.has(id) === true ? undefined : names.get(id)
  if (rowsOf(box).every(row => nameOf(row.id) == null)) return box
  const named = <R extends { id: number; name: string }>(rows: R[]): R[] =>
    rows.map(row => {
      const name = nameOf(row.id)
      return name == null ? row : { ...row, name }
    })
  const side = (which: 'away' | 'home'): ReplayBoxScore['away'] => ({
    ...box[which],
    batting: named(box[which].batting),
    pitching: named(box[which].pitching)
  })
  return { ...box, away: side('away'), home: side('home') }
}

/** `boxes` with `names` on the rows they reach (`namedBox`). */
export function readerBoxes(
  { initial, boxes }: Boxes,
  reach: NameReach,
  names: ReadonlyMap<number, string>
): Boxes {
  return {
    initial: namedBox(initial, reach, names),
    boxes: boxes.map(step => {
      const box = namedBox(step.box, reach, names)
      return box === step.box ? step : { ...step, box }
    })
  }
}

function boxesOf({ initial, boxes }: Boxes): Array<ReplayBoxScore | null> {
  return [initial, ...boxes.map(step => step.box)]
}

function rowsOf(
  box: ReplayBoxScore | null
): Array<{ id: number; name: string }> {
  return box == null
    ? []
    : [box.away, box.home].flatMap(side => [...side.batting, ...side.pitching])
}

function object(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Every name the source has for each player where the fold can take it from a
 * record `withReaderNames` renames in: the setups' players and the players an
 * `addPlayer` action names by id. It leaves a version 1 record as it is.
 */
function labelsOf(source: StoredGame): Map<number, Set<string>> {
  const labels = new Map<number, Set<string>>()
  const add = (id: unknown, name: unknown): void => {
    if (typeof id !== 'number' || typeof name !== 'string') return
    const held = labels.get(id)
    if (held == null) labels.set(id, new Set([name]))
    else held.add(name)
  }
  const addSetup = (setup: unknown): void => {
    if (!object(setup) || !object(setup.players)) return
    for (const player of Object.values(setup.players))
      if (object(player)) add(player.id, player.fullName)
  }
  for (const play of [...source.plays, source.currentPlay]) {
    const record = (play as { teamStation?: unknown } | null)?.teamStation
    if (!object(record) || record.version === 1) continue
    addSetup(record.setupBefore)
    if (!Array.isArray(record.actions)) continue
    for (const action of record.actions) {
      if (!object(action)) continue
      addSetup(action.setup)
      if (action.kind === 'addPlayer') add(action.player, action.name)
    }
  }
  return labels
}
