/**
 * The stack's request log (`GET /__e2e/requests`), read for the offline
 * specs, pure: what the phone asked the API for while one screen was open,
 * and the order its queued writes arrived in. A row is what the fault
 * server forwarded, as it reached the proxy: its time, method and path. The
 * log names no query today; a row that carries one (`query`) is judged by
 * it, and one that does not is never taken for a read it cannot be told
 * from.
 */

export interface LoggedRequest {
  at: number
  method: string
  path: string
  /** The query string without its `?`, when the log carries it. */
  query?: string
}

const API = '/api/v1'

/** The rows as the control route answers them, each checked. */
export function requestRows(reply: unknown): LoggedRequest[] {
  const rows = (reply as { requests?: unknown } | null)?.requests
  if (!Array.isArray(rows)) throw new Error('the request log has no requests')
  return rows.map((row: Record<string, unknown>) => {
    if (
      typeof row.at !== 'number' ||
      typeof row.method !== 'string' ||
      typeof row.path !== 'string'
    )
      throw new Error(`a request log row is not one: ${JSON.stringify(row)}`)
    const [path, query] = row.path.split('?')
    const given = typeof row.query === 'string' ? row.query : query
    return {
      at: row.at,
      method: row.method,
      path,
      ...(given == null ? {} : { query: given })
    }
  })
}

/** The rows from `from` to `to` (both included), in the order they came. */
export function between(
  rows: LoggedRequest[],
  from: number,
  to = Infinity
): LoggedRequest[] {
  return rows
    .filter(row => row.at >= from && row.at <= to)
    .sort((a, b) => a.at - b.at)
}

/** The rows whose path starts with `prefix`, in entry order. */
export function underPrefix(
  rows: LoggedRequest[],
  prefix: string
): LoggedRequest[] {
  return rows.filter(row => row.path.startsWith(prefix))
}

/**
 * A schedule read other than Upcoming's: a team's games or videos, any
 * videos read but a still, or an `/events` read for Past or All (a `when`
 * other than `upcoming`, or none, or `hasVideo`). An `/events` row whose
 * query the log does not carry is not one: it cannot be told from
 * Upcoming's own.
 */
export function otherScheduleRead(row: LoggedRequest): boolean {
  if (row.method !== 'GET') return false
  const route = row.path
  if (new RegExp(`^${API}/teams/[^/]+/(games|videos)`).test(route)) return true
  if (/\/videos(\/|$)/.test(route) && !/\/videos\/[^/]+\/stills\//.test(route))
    return true
  if (route !== `${API}/events` || row.query == null) return false
  const params = new URLSearchParams(row.query)
  if (params.has('division')) return false
  return params.get('when') !== 'upcoming' || params.get('hasVideo') === '1'
}

/** Reads of a team's games or schedule: a path naming it and one of those. */
export function teamGameReads(
  rows: LoggedRequest[],
  teamId: string
): LoggedRequest[] {
  return rows.filter(
    row =>
      row.method === 'GET' &&
      row.path.includes(teamId) &&
      /games|schedule|events/.test(row.path)
  )
}

export type WriteKind = 'pitch' | 'swap'

const WRITE = /^(POST|PUT|PATCH|DELETE)$/

/** The game's writes, in arrival order: a swap of sides, or a save of plays. */
export function gameWrites(
  rows: LoggedRequest[],
  gameId: string
): Array<LoggedRequest & { kind: WriteKind | 'other' }> {
  const prefix = `${API}/games/${gameId}/`
  return between(rows, -Infinity)
    .filter(row => WRITE.test(row.method) && row.path.startsWith(prefix))
    .map(row => ({
      ...row,
      kind: row.path.endsWith('/swap-sides')
        ? 'swap'
        : row.path.endsWith('/events')
          ? 'pitch'
          : 'other'
    }))
}

/** Repeats merged: saves that follow each other may arrive as one. */
export function merged<T>(kinds: T[]): T[] {
  return kinds.filter((kind, i) => i === 0 || kind !== kinds[i - 1])
}

export interface WriteOrder {
  ok: boolean
  detail: string
}

/**
 * Whether the game's writes arrived in the order they were entered: with
 * repeats merged, the arrivals through the last swap are the entries
 * through the last swap, and only pitches come after it.
 */
export function writeOrder(
  entered: WriteKind[],
  arrived: WriteKind[]
): WriteOrder {
  const enteredMerged = merged(entered)
  const expected = enteredMerged.slice(0, enteredMerged.lastIndexOf('swap') + 1)
  const arrivedMerged = merged(arrived)
  const lastSwap = arrivedMerged.lastIndexOf('swap')
  const order = arrivedMerged.slice(0, lastSwap + 1)
  const after = arrivedMerged.slice(lastSwap + 1)
  const ok =
    expected.length > 0 &&
    order.join(',') === expected.join(',') &&
    after.every(kind => kind === 'pitch')
  return {
    ok,
    detail: `entered ${entered.join(',')}; arrived ${arrived.join(',')} (through the last swap: arrived ${order.join(',')}, entered ${expected.join(',')}; after it: ${after.length === 0 ? 'nothing' : after.join(',')})`
  }
}

/** The roster adds to a team: `POST /teams/<id>/roster-players`. */
export function rosterAdds(
  rows: LoggedRequest[],
  teamId: string
): LoggedRequest[] {
  return rows.filter(
    row =>
      row.method === 'POST' &&
      row.path === `${API}/teams/${teamId}/roster-players`
  )
}

/** How long the log has had no new row at `now`, or Infinity when empty. */
export function quietFor(rows: LoggedRequest[], now: number): number {
  if (rows.length === 0) return Infinity
  return now - Math.max(...rows.map(row => row.at))
}
