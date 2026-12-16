import type { CompiledQuery } from 'kysely'

import { weeklyWindow } from '../common/windowPeriods'
import type { ClaimRow } from '../server/venues/ownership'

/**
 * One venue, `venue`, with one field, `field`, held in memory for the claim
 * writes and a league's times for the field: its claims, each league's row
 * for the field, and the order things happened in. `reply` answers the
 * statements those paths send, as `withQueryReplies` asks.
 */
export interface VenueClaimsStore {
  claims: ClaimRow[]
  /** Each league's row for the field, its windows and timed blackouts parsed. */
  rows: Map<string, StoredRow>
  /** What happened, in order: locks, settles, freezes, copies, role reads. */
  log: string[]
  reply: (query: CompiledQuery) => unknown[]
}

export interface StoredRow {
  windows: unknown
  blackouts: string[]
  timed_blackouts: unknown
}

/** Saturday 8:00 AM to 7:00 PM, the field's own times, from March to June. */
export const FIELD_HOURS = [{ weekday: 6, start: '08:00', end: '19:00' }]

export function venueClaimsStore(
  now: Date,
  claims: ClaimRow[] = [],
  rows: Record<string, StoredRow> = {}
): VenueClaimsStore {
  const store: VenueClaimsStore = {
    claims: claims.map(claim => ({ ...claim })),
    rows: new Map(
      Object.entries(rows).map(([league, row]) => [league, { ...row }])
    ),
    log: [],
    reply: query => answer(store, now, query)
  }
  return store
}

const parsed = (value: unknown): unknown =>
  typeof value === 'string' ? JSON.parse(value) : value

function answer(
  store: VenueClaimsStore,
  now: Date,
  query: CompiledQuery
): unknown[] {
  const sql = query.sql
  const p = query.parameters as unknown[]
  const live = (): ClaimRow[] =>
    store.claims
      .filter(
        claim => claim.status === 'pending' || claim.status === 'approved'
      )
      .sort((a, b) => +a.requested_at - +b.requested_at)
  const matured = (): ClaimRow[] =>
    store.claims.filter(
      claim => claim.status === 'pending' && +claim.approves_at <= +now
    )
  if (sql.includes('pg_advisory_xact_lock')) {
    store.log.push(`lock ${(p[0] as string[]).join(' ')}`)
    return []
  }
  if (sql.startsWith('select "id" from "venues"')) return [{ id: 'venue' }]
  if (sql.startsWith('select "id" from "leagues"')) return [{ id: p[0] }]
  if (sql.startsWith('select "venue_id" from "venue_fields"'))
    return [{ venue_id: 'venue' }]
  if (sql.startsWith('select "id" from "venue_fields"'))
    return [{ id: 'field' }]
  if (
    sql.includes('from "venue_fields"') &&
    sql.includes('inner join "venues"')
  )
    return [
      {
        id: 'venue',
        field_id: 'field',
        field_name: 'Diamond',
        name: 'Park',
        sizes: ['50/70'],
        timezone: 'UTC',
        size_switch_minutes: 0,
        default_windows: weeklyWindow(FIELD_HOURS),
        default_hours: FIELD_HOURS,
        default_blackouts: ['2027-04-03'],
        starts_on: '2027-03-01',
        ends_on: '2027-06-30'
      }
    ]
  if (sql.startsWith('select "id" from "venue_claims"'))
    return matured().slice(0, 1)
  if (
    sql.startsWith('update "venue_claims"') &&
    sql.includes('"approves_at"')
  ) {
    store.log.push('settle')
    const settled = matured()
    for (const claim of settled) {
      claim.status = 'approved'
      claim.decided_at = claim.approves_at
    }
    return settled.map(claim => ({ ...claim }))
  }
  if (sql.startsWith('update "venue_claims"')) {
    const claim = store.claims.find(each => each.id === p[3])!
    claim.status = p[0] as ClaimRow['status']
    claim.decided_by = p[1] as string
    claim.decided_at = p[2] as Date
    store.log.push(`${claim.status} ${claim.league_id}`)
    return [{ ...claim }]
  }
  if (sql.startsWith('insert into "venue_claims"')) {
    const claim: ClaimRow = {
      id: p[0] as string,
      venue_id: p[1] as string,
      league_id: p[2] as string,
      kind: p[3] as ClaimRow['kind'],
      requested_by: p[4] as string,
      status: 'pending',
      requested_at: p[5] as Date,
      approves_at: p[6] as Date,
      decided_by: null,
      decided_at: null
    }
    store.claims.push(claim)
    store.log.push(`filed ${claim.kind} ${claim.league_id}`)
    return [{ ...claim }]
  }
  if (sql.startsWith('select * from "venue_claims" where "id"'))
    return store.claims.filter(claim => claim.id === p[0])
  if (sql.startsWith('select * from "venue_claims"')) {
    store.log.push('claims read')
    return live().map(claim => ({ ...claim }))
  }
  if (sql.includes('from "league_field_windows"')) {
    const of = (league: string): unknown[] => {
      const row = store.rows.get(league)
      return row == null
        ? []
        : [{ league_id: league, field_id: 'field', ...row }]
    }
    // The rows a claim write freezes, by league.
    if (sql.includes('inner join "venue_fields"'))
      return p.slice(1).flatMap(league => of(league as string))
    return of(p[0] as string)
  }
  if (sql.startsWith('update "league_field_windows"')) {
    if (sql.includes('"windows" is null')) {
      const row = store.rows.get(p[4] as string)
      if (row == null || row.windows != null) return []
      row.windows = parsed(p[0])
      row.blackouts = p[1] as string[]
      row.timed_blackouts = parsed(p[2])
      store.log.push(`filled ${p[4] as string}`)
      return [{ field_id: 'field' }]
    }
    store.rows.set(p[4] as string, {
      windows: parsed(p[0]),
      blackouts: p[1] as string[],
      timed_blackouts: parsed(p[2])
    })
    store.log.push(`froze ${p[4] as string}`)
    return []
  }
  if (sql.startsWith('insert into "league_field_windows"')) {
    const league = p[0] as string
    const upsert = sql.includes('do update')
    if (store.rows.has(league) && !upsert) return []
    store.rows.set(league, {
      windows: parsed(p[2]),
      blackouts: p[3] as string[],
      timed_blackouts: parsed(p[4])
    })
    store.log.push(`${upsert ? 'saved' : 'copied'} ${league}`)
    return [{ field_id: 'field' }]
  }
  throw new Error('Unexpected SQL: ' + sql)
}
