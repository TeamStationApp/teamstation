import type { Transaction } from 'kysely'

import { calendarDateText } from '../../common/groupCreation'
import { compareNames } from '../../common/nameOrder'
import type { Database } from '../db/database'

/**
 * One order for a league's divisions: the umpire priority order
 * (`division_umpire_priorities`), which is also the order of the divisions
 * within each season. The umpire priority screen and every season read show
 * it, and the Season screen's Sort writes it as the umpire screen's save does.
 */

/**
 * A division as the order reads it: its position, null for none or left out
 * by a list positions do not order, and its start date, which orders those
 * with none.
 */
export interface OrderedDivision {
  id: string
  name: string
  position?: number | null
  starts_on?: Date | string | null
}

/**
 * A start date as `YYYY-MM-DD`, a `Date` and a string alike; empty for none,
 * which sorts after every date when the newest comes first.
 */
function startKey(value: Date | string | null | undefined): string {
  return calendarDateText(value) ?? ''
}

/**
 * The league's division order: divisions with a position (a manual sort's)
 * first, by position; then the rest by start date, newest first, one with no
 * start date last; then by name (`compareNames`, as the umpire schedule's
 * Division priority sort breaks the same tie), then id. A new array; `rows`
 * is left as it was.
 */
export function orderDivisions<T extends OrderedDivision>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    if (a.position != null && b.position != null && a.position !== b.position)
      return a.position - b.position
    if (a.position == null && b.position != null) return 1
    if (a.position != null && b.position == null) return -1
    const aStart = startKey(a.starts_on)
    const bStart = startKey(b.starts_on)
    if (aStart !== bStart) return aStart < bStart ? 1 : -1
    const name = compareNames(a.name, b.name)
    if (name !== 0) return name
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })
}

/**
 * The positions `sent` takes, in the order sent: the slots those divisions
 * already hold (`held`), plus one new slot after `lastPosition`, the league's
 * last, for each that holds none, sorted and handed out first to last. A
 * division with no position sent first takes the first slot. No other
 * division's slot moves, so a season sorted alone keeps its place among the
 * league's other divisions.
 */
export function reorderSlots(
  held: ReadonlyMap<string, number>,
  sent: readonly string[],
  lastPosition: number
): Array<{ divisionId: string; position: number }> {
  let next = lastPosition
  const slots = sent.map(id => held.get(id) ?? ++next).sort((a, b) => a - b)
  return sent.map((divisionId, i) => ({ divisionId, position: slots[i] }))
}

/**
 * Writes `divisionIds`' new positions in the league's order, as
 * `reorderSlots` gives them, and leaves every other division's.
 */
export async function reorderDivisions(
  trx: Transaction<Database>,
  leagueId: string,
  divisionIds: readonly string[]
): Promise<void> {
  if (divisionIds.length === 0) return
  const rows = await trx
    .selectFrom('division_umpire_priorities as p')
    .innerJoin('divisions', 'divisions.id', 'p.division_id')
    .select(['p.division_id', 'p.position'])
    .where('divisions.league_id', '=', leagueId)
    .execute()
  const held = new Map(rows.map(row => [row.division_id, row.position]))
  const last = Math.max(0, ...rows.map(row => row.position))
  await trx
    .insertInto('division_umpire_priorities')
    .values(
      reorderSlots(held, divisionIds, last).map(slot => ({
        division_id: slot.divisionId,
        position: slot.position
      }))
    )
    .onConflict(oc =>
      oc
        .column('division_id')
        .doUpdateSet(eb => ({ position: eb.ref('excluded.position') }))
    )
    .execute()
}
