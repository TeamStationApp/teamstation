import type { FieldSize } from '../venues'

/**
 * Field priorities: a number a division has on each field, one set for games
 * and one for practices. The higher number has the first claim on the field.
 * They are compared, never summed, and worked out in whole tenths.
 */

/** Which of a division's two sets of numbers. */
export const RANK_KINDS = ['games', 'practices'] as const
export type RankKind = (typeof RANK_KINDS)[number]

/** A division's numbers by field id; a field it leaves out has 1. */
export type FieldRanks = Record<string, number>

export const FIELD_RANK = { min: 1, max: 99 } as const

/** The most priority levels a build solves, each one a whole solve. */
export const MAX_PRIORITY_LEVELS = 6

const FLOOR = FIELD_RANK.min * 10

/** A priority in whole tenths. */
export function rankTenths(rank: number): number {
  return Math.round(rank * 10)
}

/** Whether it is from 1 to 99 with at most one decimal. */
function isRank(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    value >= FIELD_RANK.min &&
    value <= FIELD_RANK.max &&
    rankTenths(value) / 10 === value
  )
}

export const RANK_REFUSED = `Choose a priority from ${FIELD_RANK.min} to ${FIELD_RANK.max}, with at most one decimal`

/** A division's stored or sent numbers, each checked. */
export function asFieldRanks(raw: unknown): FieldRanks {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw))
    throw new TypeError('Choose the field priorities')
  return Object.fromEntries(
    Object.entries(raw).map(([fieldId, rank]: [string, unknown]) => {
      if (fieldId.trim() === '')
        throw new TypeError('Choose the field of each priority')
      if (!isRank(rank)) throw new TypeError(RANK_REFUSED)
      return [fieldId, rank]
    })
  )
}

/** Whether a cell may hold this while it is typed: digits and one point. */
export function acceptsRank(text: string): boolean {
  return /^\d{0,2}(\.\d?)?$/.test(text)
}

/** The number typed, or undefined when it is none a field may have. */
export function parseRank(text: string): number | undefined {
  const typed = text.trim()
  if (!/^\d{1,2}(\.\d?)?$/.test(typed)) return undefined
  const rank = Number(typed)
  return isRank(rank) ? rank : undefined
}

/** What a division may use fields for, as the league's setup lists it. */
export interface RankedDivision {
  settings: { fieldIds?: string[]; fieldSize: string }
  practices?: { fieldIds: string[] }
}

interface RankedField {
  id: string
  sizes: readonly FieldSize[]
  deleted: boolean
}

/**
 * The fields a division can use, in their order: for games those it chose
 * that have its size, for practices those it practises on.
 */
export function usableFields<F extends RankedField>(
  division: RankedDivision,
  fields: readonly F[],
  kind: RankKind
): F[] {
  const { fieldIds = [], fieldSize } = division.settings
  const chosen = new Set(
    kind === 'games' ? fieldIds : division.practices?.fieldIds
  )
  return fields.filter(
    field =>
      !field.deleted &&
      chosen.has(field.id) &&
      (kind === 'practices' || field.sizes.some(size => size === fieldSize))
  )
}

/**
 * The fields a priority table of these divisions has a column for: every
 * field with a game size that one of them chose for games, or that one of
 * them practises on.
 */
export function rankedFields<F extends RankedField>(
  divisions: readonly RankedDivision[],
  fields: readonly F[],
  kind: RankKind
): F[] {
  const chosen = new Set(
    divisions.flatMap(division =>
      kind === 'games'
        ? (division.settings.fieldIds ?? [])
        : (division.practices?.fieldIds ?? [])
    )
  )
  return fields.filter(
    field =>
      !field.deleted &&
      chosen.has(field.id) &&
      (kind === 'practices' || field.sizes.length > 0)
  )
}

/** The number of every field the division can use, 1 where none is stored. */
export function effectiveRanks(
  fieldRanks: FieldRanks | undefined,
  usable: ReadonlyArray<{ id: string }>
): FieldRanks {
  return Object.fromEntries(
    usable.map(field => [field.id, fieldRanks?.[field.id] ?? FIELD_RANK.min])
  )
}

/**
 * The priority levels a build solves, highest first, each the numbers it
 * takes in, in tenths. Only numbers that compete count: those that differ
 * from another on the same field, or from another of the same division. The
 * highest five have a level each and all the lower ones share the sixth.
 */
export function priorityLevels(
  ranksByDivision: Iterable<FieldRanks>
): number[][] {
  const lines: number[][] = []
  const columns = new Map<string, number[]>()
  for (const ranks of ranksByDivision) {
    const row: number[] = []
    for (const [fieldId, rank] of Object.entries(ranks)) {
      const tenths = rankTenths(rank)
      row.push(tenths)
      const column = columns.get(fieldId)
      if (column == null) columns.set(fieldId, [tenths])
      else column.push(tenths)
    }
    lines.push(row)
  }
  const competing = new Set(
    [...lines, ...columns.values()].flatMap(line => {
      const numbers = new Set(line)
      return numbers.size > 1 ? [...numbers] : []
    })
  )
  const sorted = [...competing].sort((a, b) => b - a)
  const own = sorted.slice(0, MAX_PRIORITY_LEVELS - 1).map(tenths => [tenths])
  const shared = sorted.slice(MAX_PRIORITY_LEVELS - 1)
  return shared.length === 0 ? own : [...own, shared]
}

/** One field's column of a priority table: the divisions that can use it. */
export interface RankColumn {
  fieldName: string
  divisions: ReadonlyArray<{ id: string; name: string; rank: number }>
}

/**
 * A number typed for a division on a field, with the tie rule: each other
 * division it ties there moves 0.1 lower, and so does each one that then
 * ties. Divisions tied with each other move together and stay tied. Where
 * one would go below 1, nothing moves and the typed number takes the first
 * one above it that no division has. Answers every number that is new, by
 * division id, and the notice that says what moved.
 */
export function breakTies(
  column: RankColumn,
  placed: { id: string; rank: number }
): { ranks: Map<string, number>; notice?: string } {
  const others = column.divisions
    .filter(division => division.id !== placed.id)
    .map(division => ({ ...division, tenths: rankTenths(division.rank) }))
  const typed = rankTenths(placed.rank)
  const moved: Array<{ id: string; name: string; rank: number }> = []
  const taken = new Set(others.map(division => division.tenths))
  // Each run of taken numbers from the typed one down moves by one tenth.
  let last = typed
  while (taken.has(last)) last--
  if (last >= FLOOR) {
    for (let at = typed; at > last; at--)
      for (const division of others)
        if (division.tenths === at)
          moved.push({
            id: division.id,
            name: division.name,
            rank: (at - 1) / 10
          })
    return {
      ranks: new Map([
        [placed.id, placed.rank],
        ...moved.map(({ id, rank }): [string, number] => [id, rank])
      ]),
      ...(moved.length > 0 && {
        notice: moved
          .map(({ name, rank }) => `${name} moved to ${rank}`)
          .join(', ')
          .concat(` on ${column.fieldName}`)
      })
    }
  }
  let free = typed
  while (taken.has(free)) free++
  const name = column.divisions.find(({ id }) => id === placed.id)?.name
  return {
    ranks: new Map([[placed.id, free / 10]]),
    notice: `${name ?? 'It'} takes ${free / 10} on ${column.fieldName}, the first free number`
  }
}

/** The items by their numbers, highest first, equal ones as they were. */
export function focusOrder<T extends { id: string }>(
  items: readonly T[],
  ranks: FieldRanks
): T[] {
  const rank = (item: T): number => ranks[item.id] ?? FIELD_RANK.min
  return [...items].sort((a, b) => rank(b) - rank(a))
}
