/**
 * The admin analytics query the observability scenarios send, and what they
 * make of its rows. Pure: `analyticsQuery.ts` sends the query and hands the
 * rows here.
 *
 * The query is the admin route's small grammar (`src/server/observability/query.ts`):
 * one SELECT on `analytics.events`, `properties->>` only for the members it
 * allows, parameters for every value.
 */

/** The app labels the stored events carry. */
export const WEB_APP = 'TS web'
export const PHONE_APP = 'TS'

/** One stored event, as the query selects it. */
export interface AnalyticsRow {
  /** The id the app gave it, as the query answers it. */
  event_id?: string
  event_name: string
  user_id: string | null
  session_id: string | null
  properties: Record<string, unknown>
  /** When it happened, as the query answers it (an ISO time). */
  occurred_at?: string
}

/** What the admin route takes: `{ sql, parameters }`. */
export interface AnalyticsQuery {
  sql: string
  parameters: Array<string | number | boolean | null>
}

/** The events a signup on the web leaves, in no particular order. */
export const WEB_FUNNEL_EVENTS = [
  'signup_started',
  'signup_step_completed',
  'account_created',
  'onboarding_completed',
  'page_viewed',
  'search_submitted',
  'follow_changed',
  'join_requested',
  'invite_accepted',
  'event_created',
  'logout',
  'login_succeeded'
] as const

/** The events a signup in the phone apps leaves. */
export const PHONE_FUNNEL_EVENTS = [
  'signup_started',
  'signup_step_completed',
  'account_created',
  'onboarding_completed',
  'page_viewed',
  'search_submitted',
  'follow_changed',
  'logout',
  'login_succeeded'
] as const

/** The events a watched, paused, sought and left video leaves on the web. */
export const WEB_VIDEO_EVENTS = [
  'video_started',
  'video_paused',
  'video_resumed',
  'video_seeked',
  'video_left',
  'watch_progress'
] as const

/** The events a watched video leaves in the apps, played to its end. */
export const PHONE_VIDEO_EVENTS = [
  'video_started',
  'video_paused',
  'video_resumed',
  'video_seeked',
  'video_completed',
  'watch_progress'
] as const

/**
 * One app's events since `since` (an ISO time), oldest first; with
 * `videoId`, only that video's.
 */
export function eventsQuery(options: {
  since: string
  app: string
  videoId?: string
}): AnalyticsQuery {
  const columns =
    'SELECT event_id, event_name, properties, user_id, session_id, occurred_at'
  const where = 'FROM analytics.events WHERE occurred_at >= $1 AND app = $2'
  if (options.videoId == null) {
    return {
      sql: `${columns} ${where} ORDER BY occurred_at`,
      parameters: [options.since, options.app]
    }
  }
  return {
    sql: `${columns} ${where} AND properties->>'vi' = $3 ORDER BY occurred_at`,
    parameters: [options.since, options.app, options.videoId]
  }
}

/**
 * The rows that are these people's: theirs, and the ones of any analytics
 * session one of theirs is in, which holds what they did before the
 * account existed (the signup's first steps). Other scenarios' rows on the
 * same stack are left out.
 */
export function rowsOf(
  rows: AnalyticsRow[],
  userIds: readonly string[]
): AnalyticsRow[] {
  const sessions = new Set(
    rows
      .filter(row => row.user_id != null && userIds.includes(row.user_id))
      .map(row => row.session_id)
      .filter((id): id is string => id != null)
  )
  return rows.filter(
    row =>
      (row.user_id != null && userIds.includes(row.user_id)) ||
      (row.session_id != null && sessions.has(row.session_id))
  )
}

/**
 * The signed-out rows of `names` stored from `from` to `to` (ISO times):
 * what a signup does before its account exists. The app starts a new
 * analytics session when the person signs in (`analyticsClient.ts`
 * `identify`), so these share no session with the account's own rows; the
 * window, the scenario's own sign-up, is what ties them to it.
 */
export function signedOutBetween(
  rows: AnalyticsRow[],
  names: readonly string[],
  from: string,
  to: string
): AnalyticsRow[] {
  const start = Date.parse(from)
  const end = Date.parse(to)
  return rows.filter(row => {
    if (row.user_id != null || !names.includes(row.event_name)) return false
    const at = Date.parse(String(row.occurred_at))
    return at >= start && at <= end
  })
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

/**
 * The sessions a signed-out app started, with a random UUID for the event
 * and for the session: what an app that can make ids sends first.
 */
export function sessionsStarted(rows: AnalyticsRow[]): AnalyticsRow[] {
  return rows.filter(
    row =>
      row.event_name === 'session_started' &&
      row.user_id == null &&
      UUID.test(row.event_id ?? '') &&
      UUID.test(row.session_id ?? '')
  )
}

/** The events in `names` no row has. */
export function missingEvents(
  rows: AnalyticsRow[],
  names: readonly string[]
): string[] {
  const seen = new Set(rows.map(row => row.event_name))
  return names.filter(name => !seen.has(name))
}

/** Whether some row is `event` by `userId`. */
export function hasEventBy(
  rows: AnalyticsRow[],
  event: string,
  userId: string
): boolean {
  return rows.some(row => row.event_name === event && row.user_id === userId)
}

/**
 * The private values (form entries, codes, names typed) found anywhere in
 * the rows. Empty values are never searched for.
 */
export function leakedValues(
  rows: AnalyticsRow[],
  values: readonly string[]
): string[] {
  const text = JSON.stringify(rows)
  return values.filter(value => value !== '' && text.includes(value))
}

/** The watched milliseconds the `watch_progress` rows add up to. */
export function watchedMs(rows: AnalyticsRow[]): number {
  return rows
    .filter(row => row.event_name === 'watch_progress')
    .reduce((total, row) => {
      const ms = Number(row.properties.ms)
      return total + (Number.isFinite(ms) ? ms : 0)
    }, 0)
}

/**
 * How many player sessions (`ps`) the rows come from. A row naming none
 * counts for no session, so rows without one cannot pass for a playback.
 */
export function playerSessions(rows: AnalyticsRow[]): number {
  const sessions = rows
    .map(row => row.properties.ps)
    .filter(ps => typeof ps === 'string' && ps !== '')
  return new Set(sessions).size
}

/** The rows' users other than `userId`, signed out included as null. */
export function otherViewers(
  rows: AnalyticsRow[],
  userId: string
): Array<string | null> {
  return [...new Set(rows.map(row => row.user_id).filter(id => id !== userId))]
}
