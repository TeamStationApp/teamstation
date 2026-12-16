import {
  asArray,
  asBoolean,
  asEither,
  asNull,
  asNumber,
  asObject,
  asString,
  type Cleaner
} from 'cleaners'

import type { LineupPlayer } from './api'
import { BASEBALL_GAME_RULES } from './gameRules/forGame'
import type { GameRules } from './gameRules/types'
import {
  type GamePlayer,
  type GameSide,
  isPosition,
  type Position,
  positionsFor
} from './scoring/state'
import { asGumboId } from './userId'

/**
 * A coach's per-inning game plan: one row per batter, in batting order, and
 * one cell per inning naming where that batter plays it. A field position
 * fields; DH and EH bat without fielding; a blank sits. An inning whose
 * column holds no field position is not planned yet, blanks and all.
 */
export const PLAN_CELLS = [
  'P',
  'C',
  '1B',
  '2B',
  '3B',
  'SS',
  'LF',
  'CF',
  'RF',
  'DH',
  'EH'
] as const
/**
 * Every cell a stored plan can hold: the baseball cells with softball's short
 * fielder and extra fielder after RF. A team's grid offers `planCellsFor`.
 */
export const STORED_PLAN_CELLS = [
  'P',
  'C',
  '1B',
  '2B',
  '3B',
  'SS',
  'LF',
  'CF',
  'RF',
  'SF',
  'EF',
  'DH',
  'EH'
] as const
/** `''` is an inning on the bench. */
export type PlanCell = (typeof STORED_PLAN_CELLS)[number] | ''

/** The cells a team's plan offers: its fielders' positions, then DH and EH. */
export function planCellsFor(
  rules: Pick<GameRules, 'fielders'>
): readonly PlanCell[] {
  const positions = positionsFor(rules)
  return STORED_PLAN_CELLS.filter(
    cell => !isPosition(cell) || positions.includes(cell)
  )
}
export const DEFAULT_PLAN_INNINGS = 5
export const MAX_PLAN_INNINGS = 12

export interface GamePlanRow {
  player: LineupPlayer
  /** One per inning: `cells.length === innings`. */
  cells: PlanCell[]
}

export interface GamePlan {
  /**
   * Whether the scorekeeper's game moves the defence at each inning's end:
   * whether any cell holds a field position (`planHasPositions`), which the
   * server stores whatever a save sends.
   */
  enabled: boolean
  innings: number
  rows: GamePlanRow[]
}

export const OUTFIELD_POSITIONS = ['LF', 'CF', 'RF'] as const

const isPlanCell = (
  raw: string,
  cells: readonly PlanCell[] = STORED_PLAN_CELLS
): raw is PlanCell => raw === '' || cells.includes(raw as PlanCell)

/** The bench as plans saved before it was blank wrote it. */
const LEGACY_BENCH = '-'

/**
 * What a cell's text means: a value of `cells` (the baseball cells unless a
 * team's are given) in any case, or `''`, once trimmed. Anything else is
 * null, which the plan never takes. A cell holds two characters, so longer
 * text (`SSS`, or `LF ` with its space) is null before it is trimmed.
 */
export function planCellOf(
  text: string,
  cells: readonly PlanCell[] = PLAN_CELLS
): PlanCell | null {
  if (text.length > 2) return null
  const cell = text.trim().toUpperCase()
  return isPlanCell(cell, cells) ? cell : null
}

const asPlanCell: Cleaner<PlanCell> = raw => {
  if (raw === LEGACY_BENCH) return ''
  if (typeof raw === 'string' && isPlanCell(raw)) return raw
  throw new TypeError(
    `Expected a plan cell (${STORED_PLAN_CELLS.join(', ')} or blank), got ${JSON.stringify(raw)}`
  )
}

const asPlanPlayer = asObject({
  gumboId: asEither(asNull, asGumboId),
  fullName: asString,
  jersey: asString
})

const asPlanShape = asObject({
  enabled: asBoolean,
  innings: asNumber,
  rows: asArray(
    asObject({
      player: asPlanPlayer,
      cells: asArray(asPlanCell)
    })
  )
})

/**
 * One row of an inning's column, as `GET /games/:gameId/plans/:teamId/
 * innings/:inning` answers a scorer: the player and that inning's cell, a
 * blank being the bench.
 */
export interface PlanColumnCell {
  player: LineupPlayer
  cell: PlanCell
}

export const asPlanColumnCell: Cleaner<PlanColumnCell> = asObject({
  player: asPlanPlayer,
  cell: asPlanCell
})

/**
 * A plan's column for `inning`: every row, with that inning's cell, sorted
 * by jersey and then name so the batting order is not told. Empty when the
 * plan holds no position anywhere or has no such inning.
 */
export function planColumn(
  plan: Pick<GamePlan, 'innings' | 'rows'>,
  inning: number,
  rules: Pick<GameRules, 'fielders'> = BASEBALL_GAME_RULES.rules
): PlanColumnCell[] {
  if (inning < 1 || inning > plan.innings || !planHasPositions(plan, rules))
    return []
  return plan.rows
    .map(row => ({ player: row.player, cell: row.cells[inning - 1] }))
    .sort((a, b) => {
      const byJersey = a.player.jersey.localeCompare(
        b.player.jersey,
        undefined,
        { numeric: true }
      )
      return byJersey !== 0
        ? byJersey
        : a.player.fullName.localeCompare(b.player.fullName)
    })
}

/**
 * An inning's column as a plan of that one inning, which `inningDefense`
 * reads at inning 1.
 */
export function columnPlan(
  column: readonly PlanColumnCell[],
  rules: Pick<GameRules, 'fielders'> = BASEBALL_GAME_RULES.rules
): GamePlan {
  const rows = column.map(({ player, cell }) => ({ player, cells: [cell] }))
  return { enabled: planHasPositions({ rows }, rules), innings: 1, rows }
}

/**
 * Whether any cell of the plan holds a position the team fields under
 * `rules`: whether it is on. A Baseball plan holding only SF is off.
 */
export function planHasPositions(
  plan: Pick<GamePlan, 'rows'>,
  rules: Pick<GameRules, 'fielders'> = BASEBALL_GAME_RULES.rules
): boolean {
  const positions: readonly string[] = positionsFor(rules)
  return plan.rows.some(row => row.cells.some(cell => positions.includes(cell)))
}

/**
 * Cleans a plan as it is saved and stored: whole innings from 1 to
 * `MAX_PLAN_INNINGS`, and in every row exactly one cell per inning, each a
 * value of `STORED_PLAN_CELLS` as it is stored (upper case, untrimmed) or blank. A
 * `-`, the bench of plans saved before it was blank, reads as blank. Anything
 * else is a `TypeError`, which the server answers with 400. `enabled` is
 * whatever the cells make it (`planHasPositions`, by Baseball's nine: no
 * rules reach the cleaner; the server's save passes the game's), not what
 * was sent.
 */
export const asGamePlan: Cleaner<GamePlan> = raw => {
  const plan = asPlanShape(raw)
  if (
    !Number.isInteger(plan.innings) ||
    plan.innings < 1 ||
    plan.innings > MAX_PLAN_INNINGS
  )
    throw new TypeError(
      `Expected 1 to ${MAX_PLAN_INNINGS} innings, got ${plan.innings}`
    )
  plan.rows.forEach((row, at) => {
    if (row.cells.length !== plan.innings)
      throw new TypeError(
        `Row ${at + 1} has ${row.cells.length} cells for ${plan.innings} innings`
      )
  })
  return { ...plan, enabled: planHasPositions(plan) }
}

/**
 * The value each first key completes to on the web: the one value it
 * starts, or for P and C the one-letter value itself.
 */
const COMPLETIONS: Readonly<Record<string, PlanCell>> = {
  P: 'P',
  C: 'C',
  '1': '1B',
  '2': '2B',
  '3': '3B',
  S: 'SS',
  L: 'LF',
  R: 'RF',
  D: 'DH',
  E: 'EH'
}

/**
 * What a key typed into a highlighted web cell writes, in either case:
 * `1` → 1B, `2` → 2B, `3` → 3B, `S` → SS, `L` → LF, `R` → RF, `D` → DH,
 * `E` → EH, `P` → P and `C` → C, of the baseball cells unless a team's
 * `cells` are given. Null for any other key, and for a key that starts two
 * of `cells` and is not one itself: with SF, `S` is no longer SS alone.
 */
export function completeCell(
  first: string,
  cells: readonly PlanCell[] = PLAN_CELLS
): PlanCell | null {
  const key = first.toUpperCase()
  const cell = COMPLETIONS[key]
  if (cell == null || !cells.includes(cell)) return null
  if (cell === key) return cell
  return cells.some(other => other !== cell && other.startsWith(key))
    ? null
    : cell
}

export type PlanCellEntry =
  { commit: PlanCell } | { pending: string } | { refuse: true }

/**
 * A key typed into a highlighted web cell, where `editing` is what the cell
 * is being given so far ('' before the first key), of the baseball cells
 * unless a team's `cells` are given. A first key commits its completion
 * (`completeCell`) at once, except C: C then F is CF, so C is held pending,
 * and F after it commits CF. A first key that starts two cells and is
 * neither (`S` with SS and SF) is held pending too. Anything else is refused.
 */
export function planCellEntry(
  editing: string,
  key: string,
  cells: readonly PlanCell[] = PLAN_CELLS
): PlanCellEntry {
  if (editing === '') {
    const cell = completeCell(key, cells)
    if (cell == null) {
      const typed = key.toUpperCase()
      return typed !== '' && cells.some(value => value.startsWith(typed))
        ? { pending: typed }
        : { refuse: true }
    }
    return cell === 'C' ? { pending: cell } : { commit: cell }
  }
  const cell = planCellOf(`${editing}${key}`, cells)
  return cell == null || cell === editing ? { refuse: true } : { commit: cell }
}

const fitted = (cells: readonly PlanCell[], innings: number): PlanCell[] =>
  Array.from({ length: innings }, (_, inning) => {
    const cell = cells[inning] ?? ''
    // A plan held from before the bench was blank may still say `-`.
    return (cell as string) === LEGACY_BENCH ? '' : cell
  })

/**
 * Which stored row each batter keeps, in batting order: the row of his
 * `gumboId`, else the row of his name and jersey. A row goes to one batter.
 */
function matchedRows(
  rows: readonly GamePlanRow[],
  lineup: readonly LineupPlayer[]
): Array<GamePlanRow | undefined> {
  const taken = new Set<GamePlanRow>()
  const matched = lineup.map(player => {
    if (player.gumboId == null) return undefined
    const row = rows.find(
      candidate =>
        !taken.has(candidate) && candidate.player.gumboId === player.gumboId
    )
    if (row != null) taken.add(row)
    return row
  })
  return lineup.map((player, at) => {
    if (matched[at] != null) return matched[at]
    const row = rows.find(
      candidate =>
        !taken.has(candidate) &&
        candidate.player.fullName === player.fullName &&
        candidate.player.jersey === player.jersey
    )
    if (row != null) taken.add(row)
    return row
  })
}

/**
 * The plan for the lineup as it stands: one row per batter in its batting
 * order, each with his stored cells (blank when he has none, and a `-` read
 * as blank), padded or cut to the plan's innings. A stored row nobody bats
 * in is dropped.
 */
export function alignPlan(
  plan: GamePlan,
  lineup: readonly LineupPlayer[]
): GamePlan {
  const rows = matchedRows(plan.rows, lineup)
  return {
    enabled: plan.enabled,
    innings: plan.innings,
    rows: lineup.map((player, at) => ({
      player,
      cells: fitted(rows[at]?.cells ?? [], plan.innings)
    }))
  }
}

/** One more inning, blank in every row, up to `MAX_PLAN_INNINGS`. */
export function addInning(plan: GamePlan): GamePlan {
  if (plan.innings >= MAX_PLAN_INNINGS) return plan
  const innings = plan.innings + 1
  return {
    ...plan,
    innings,
    rows: plan.rows.map(row => ({ ...row, cells: fitted(row.cells, innings) }))
  }
}

/**
 * One of the innings added past `DEFAULT_PLAN_INNINGS` deleted, every row's
 * cell with it, so the innings after it move up one. Innings 1 to
 * `DEFAULT_PLAN_INNINGS`, and an inning the plan does not have, stay.
 */
export function removeInning(plan: GamePlan, inning: number): GamePlan {
  if (inning <= DEFAULT_PLAN_INNINGS || inning > plan.innings) return plan
  return {
    ...plan,
    innings: plan.innings - 1,
    rows: plan.rows.map(row => ({
      ...row,
      cells: row.cells.filter((_, at) => at !== inning - 1)
    }))
  }
}

/**
 * The plan's contents blanked, which turns it off: its innings and rows
 * stay.
 */
export function clearPlan(plan: GamePlan): GamePlan {
  return {
    ...plan,
    enabled: false,
    rows: plan.rows.map(row => ({
      ...row,
      cells: fitted([], plan.innings)
    }))
  }
}

/**
 * Who a plan's row is across games: `g:<gumboId>`, or `n:<fullName>#<jersey>`
 * for a player made up at the field. History and same-day loads are keyed by
 * it.
 */
export function planPlayerKey(player: LineupPlayer): string {
  return player.gumboId != null
    ? `g:${player.gumboId}`
    : `n:${player.fullName}#${player.jersey}`
}

/**
 * Which of the plan's innings are planned, one flag per inning: those whose
 * column holds a position the team fields under `rules`. A column of blanks,
 * DH and EH gives no instruction yet, so its blanks are not sits.
 */
export function plannedInnings(
  plan: Pick<GamePlan, 'innings' | 'rows'>,
  rules: Pick<GameRules, 'fielders'> = BASEBALL_GAME_RULES.rules
): boolean[] {
  const positions: readonly string[] = positionsFor(rules)
  return Array.from({ length: plan.innings }, (_, inning) =>
    plan.rows.some(row => positions.includes(row.cells[inning]))
  )
}

/**
 * What keeps one inning of a plan from being a complete, unique field: the
 * required positions nobody holds, and the positions two or more players
 * hold, each in the order of the team's cells (`planCellsFor`).
 */
export interface PlanPositionError {
  /** From 1. */
  inning: number
  missing: PlanCell[]
  duplicated: PlanCell[]
}

/** The values held by two or more of one inning's cells: EH never is. */
function duplicatedIn(
  column: readonly PlanCell[],
  cells: readonly PlanCell[]
): PlanCell[] {
  return cells.filter(
    value => value !== 'EH' && column.filter(cell => cell === value).length > 1
  )
}

/**
 * The position errors of each inning that holds an assignment (any cell but
 * the bench, DH and EH included) and is not a complete, unique field, in
 * inning order. An inning with nothing assigned has none. `innings` stops it
 * short of the plan's last inning: a final game is judged on the innings it
 * reached, as its playing-time warnings are. The field is the one the team
 * fields under `rules`.
 */
export function planPositionErrors(
  plan: Pick<GamePlan, 'innings' | 'rows'>,
  innings = plan.innings,
  rules: Pick<GameRules, 'fielders'> = BASEBALL_GAME_RULES.rules
): PlanPositionError[] {
  const cells = planCellsFor(rules)
  const required = cells.filter(cell => isPosition(cell))
  const errors: PlanPositionError[] = []
  for (let inning = 0; inning < Math.min(innings, plan.innings); inning++) {
    const column = plan.rows.map(row => row.cells[inning] ?? '')
    if (column.every(cell => cell === '')) continue
    const missing = required.filter(position => !column.includes(position))
    const duplicated = duplicatedIn(column, cells)
    if (missing.length > 0 || duplicated.length > 0)
      errors.push({ inning: inning + 1, missing, duplicated })
  }
  return errors
}

/**
 * The cells whose value another cell of their inning holds too, as
 * `<row>-<inning>`, both from 0: EH and the bench never are. Read from the
 * plan's position errors, worked out here when not given.
 */
export function duplicatedCells(
  plan: Pick<GamePlan, 'innings' | 'rows'>,
  errors: readonly PlanPositionError[] = planPositionErrors(plan)
): Set<string> {
  const cells = new Set<string>()
  for (const { inning, duplicated } of errors)
    plan.rows.forEach((row, at) => {
      if (duplicated.includes(row.cells[inning - 1] ?? ''))
        cells.add(`${at}-${inning - 1}`)
    })
  return cells
}

/**
 * Values as the plan's errors list them: "SS", "SS and 2B", and "SS, 1B,
 * CF, and C".
 */
export function positionList(values: readonly string[]): string {
  if (values.length < 3) return values.join(' and ')
  return `${values.slice(0, -1).join(', ')}, and ${values[values.length - 1]}`
}

/**
 * The defence the plan's column for `inning` (from 1) gives the side, or
 * null when there is no such column, it is not planned (none of the side's
 * batters has a field position in it), or it changes nothing. Each batter is
 * found in the plan as `alignPlan` finds him. A planned column applies whole:
 * - A batter planned at a field position takes it; when two are, the first
 *   in batting order does, and the other is read as unplanned.
 * - A batter planned at DH, EH or blank (the bench) leaves the field.
 * - A batter with no row is unplanned, and keeps his position if no planned
 *   batter takes it.
 * - A position nobody is given keeps its holder unless he was moved or left
 *   the field, and is otherwise empty.
 */
export function inningDefense(
  plan: GamePlan,
  inning: number,
  side: Pick<GameSide, 'battingOrder' | 'defense'>,
  players: Readonly<
    Record<number, Pick<GamePlayer, 'id' | 'fullName' | 'jersey' | 'local'>>
  >,
  rules: Pick<GameRules, 'fielders'> = BASEBALL_GAME_RULES.rules
): Partial<Record<Position, number | null>> | null {
  if (inning < 1 || inning > plan.innings) return null
  const order = side.battingOrder.filter(id => players[id] != null)
  // Keyed as the coach's screen stores them (`planLineup`): a player made up
  // at the field has no gumboId, so only his name and jersey find his row.
  const rows = matchedRows(
    plan.rows,
    order.map(id => ({
      gumboId: players[id].local ? null : players[id].id,
      fullName: players[id].fullName,
      jersey: players[id].jersey
    }))
  )
  // A cell outside the positions the team fields is not placed.
  const positions = positionsFor(rules)
  const fielded = (cell: PlanCell | undefined): cell is Position =>
    isPosition(cell) && positions.includes(cell)
  const next = Object.fromEntries(
    positions.map(position => [position, null])
  ) as Partial<Record<Position, number | null>>
  const column = rows.map(row => row?.cells[inning - 1])
  if (!column.some(fielded)) return null
  const placed = new Set<number>()
  const left = new Set<number>()
  order.forEach((id, at) => {
    const cell = column[at]
    if (cell == null) return
    if (fielded(cell)) {
      if (next[cell] != null) return
      next[cell] = id
      placed.add(id)
    } else left.add(id)
  })
  for (const position of positions) {
    const holder = side.defense[position]
    if (next[position] != null || holder == null) continue
    if (placed.has(holder) || left.has(holder)) continue
    next[position] = holder
  }
  return positions.every(
    position => next[position] === (side.defense[position] ?? null)
  )
    ? null
    : next
}
