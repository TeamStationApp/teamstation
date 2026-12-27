import { randomUUID } from 'node:crypto'

import {
  type Kysely,
  type Selectable,
  type SelectQueryBuilder,
  sql
} from 'kysely'

import type { TessChange, TessChatChange } from '../../common/api'
import {
  badRequest,
  conflict,
  HttpError,
  notFound,
  updateRequired
} from '../../common/errors'
import { isRecord } from '../../common/groupCreation'
import { adminScopes } from '../access'
import { skipWhileRunning } from '../backgroundJobs'
import { anyOf } from '../db/anyOf'
import type { Database, TessChangesTable } from '../db/database'
import { OPEN_SIDES_UPDATE, scoresOpenSides } from '../games/openSides'
import { canAdminister, currentActor } from '../groups/rights'
import { CONFIRM_REFILL_SECONDS } from '../middleware/apiRateLimits'
import { isUuid, playsText } from './attachments'
import {
  askApp,
  type AskOutcome,
  canAsk,
  type ChatApp,
  type ChatChangeEnd,
  chatChangeEnd,
  deletePastAsks
} from './chatAsks'
import { type ApiMethod, type ApiPath, checkApiRequest } from './denyList'
import { whileLive } from './liveUser'
import {
  apiCall,
  type ApiCallOptions,
  type Credentials,
  LOOPBACK_DEADLINE_MS
} from './loopback'
import { openSidesFilled } from './openSideChanges'
import {
  CLEARED,
  hideFields,
  holdsSecret,
  safeAnswer,
  Secrets,
  secretsOf
} from './secrets'

/**
 * The changes Tess proposes. She never runs one: `confirmChange` stores the
 * request as she wrote it, with what it sets in plain words (`details`), the
 * app shows a reply's changes as a table with each request folded under it,
 * and they run only when the person holds Confirm, with their own
 * credentials, through the same API and the same permission checks as a
 * tap. A change not confirmed within 30 minutes, or before the person's next
 * message, expires.
 *
 * A body can hold what must not outlive its change: a one-time code, an API
 * key (`secrets.ts`), or a whole game's plays. Such a change is marked
 * `clears`, and the update that ends it clears the body (`CLEARED`); one
 * that nobody confirms or answers is cleared by a sweep once its time is up.
 * So does the text of a chat message, and the whole body of any change
 * proposed after Tess read a chat, which may quote one.
 *
 * A change of kind `chat` is never sent to the API: the app of the person
 * who confirms it seals what its card shows and posts that (`chatAsks.ts`),
 * and only how it went is stored.
 */

export const CHANGE_TTL_MS = 30 * 60 * 1000

/** How much of the server's answer to a change is kept and reported. */
export const MAX_CHANGE_RESULT = 4000

/**
 * A change still running this long after it began was lost with its worker
 * or its last update: its request had long since had its answer or given
 * up. Whether it happened is unknown.
 */
export const LOST_AFTER_MS = LOOPBACK_DEADLINE_MS + 30000

/** The most changes one hold confirms. */
export const MAX_BATCH = 50

export const UNKNOWN_CHANGE =
  'This change may or may not have run. Check whether it happened before asking Tess again.'

type ChangeRow = Selectable<TessChangesTable>

/**
 * A change as every read but the run itself takes it: a whole game's body
 * stays in the database, since `plays` says all that is shown of it.
 */
const SHOWN = [
  'id',
  'user_id',
  'method',
  'path',
  sql`case when plays is null then body end`.as('body'),
  'summary',
  'status',
  'result',
  'created_at',
  'expires_at',
  'started_at',
  'details',
  'plays',
  'clears',
  'kind',
  'after_chat'
] as const
export type WriteMethod = Exclude<ApiMethod, 'GET'>

export interface ProposedChange {
  /** `chat` for one the person's app makes; `api` unless said. */
  kind?: 'api' | 'chat'
  /** For an `api` change: a chat was read earlier in the same turn. */
  afterChat?: boolean
  method: WriteMethod
  /** The checked path, below `/api/v1`, with any query. */
  path: string
  body?: unknown
  /** How many plays the body holds, when it is a whole game's. */
  plays?: number
  summary: string
  /** What it sets, label by label, in plain words, in the model's order. */
  details?: ChangeDetail[]
}

export interface ChangeDetail {
  label: string
  value: string
}

/**
 * Stores a change to be confirmed, and answers its id; once the person's
 * account is deleted, 410. A code or a key its body holds is hidden, in the
 * same transaction, wherever else the conversation is stored.
 */
export async function proposeChange(
  db: Kysely<Database>,
  userId: string,
  change: ProposedChange,
  now: Date
): Promise<string> {
  const id = randomUUID()
  await whileLive(db, userId, async trx => {
    await trx
      .insertInto('tess_changes')
      .values({
        id,
        user_id: userId,
        method: change.method,
        path: change.path,
        body: change.body === undefined ? null : JSON.stringify(change.body),
        plays: change.plays ?? null,
        clears:
          change.plays != null ||
          change.afterChat === true ||
          holdsSecret(change.body) ||
          (change.kind === 'chat' && chatText(change.body) != null),
        kind: change.kind ?? 'api',
        after_chat: change.afterChat ?? false,
        summary: change.summary,
        details: change.details == null ? null : JSON.stringify(change.details),
        expires_at: new Date(now.getTime() + CHANGE_TTL_MS)
      })
      .execute()
    if (change.plays == null)
      await new Secrets(secretsOf(change.body)).hideStored(trx, userId)
  })
  return id
}

/** What a chat change's body says: its message, new wording or emoji. */
function chatText(body: unknown): string | undefined {
  const text = (body as { text?: unknown } | null)?.text
  return typeof text === 'string' ? text : undefined
}

/**
 * Expires every change the person has not confirmed: they moved on. Answers
 * the ids it expired. Their bodies stay until the message that expired them
 * stands (`clearExpiredChanges`): one taken back makes them pending again.
 */
export async function expirePendingChanges(
  db: Kysely<Database>,
  userId: string
): Promise<string[]> {
  const rows = await db
    .updateTable('tess_changes')
    .set({ status: 'expired' })
    .where('user_id', '=', userId)
    .where('status', '=', 'pending')
    .returning('id')
    .execute()
  return rows.map(row => row.id)
}

/**
 * Makes pending again the changes a message expired, when that message was
 * taken back: the person did not move on after all. Their own time limit
 * still holds when one is confirmed.
 */
export async function restoreExpiredChanges(
  db: Kysely<Database>,
  userId: string,
  ids: readonly string[]
): Promise<void> {
  if (ids.length === 0) return
  await db
    .updateTable('tess_changes')
    .set({ status: 'pending' })
    .where('user_id', '=', userId)
    .where('id', 'in', ids)
    .where('status', '=', 'expired')
    .execute()
}

/** Clears the changes a message expired, once that message stands. */
export async function clearExpiredChanges(
  db: Kysely<Database>,
  userId: string,
  ids: readonly string[]
): Promise<void> {
  if (ids.length === 0) return
  await db
    .updateTable('tess_changes')
    .set(CLEARED)
    .where('user_id', '=', userId)
    .where('id', 'in', ids)
    .where('status', '=', 'expired')
    .where('clears', '=', true)
    .execute()
}

/** How often the background jobs clear what is past its time. */
export const CLEAR_INTERVAL_MS = 60 * 1000
/** The most changes one update of the sweep clears. */
export const CLEAR_BATCH = 500

/**
 * The next changes the sweep clears: marked, past their time, and not of a
 * person whose turn is running, since a batch confirmed in time may still be
 * running past it. Read through `tess_changes_clears`, which a cleared
 * change has left.
 */
export function changesToClear(
  db: Kysely<Database>,
  limit = CLEAR_BATCH
): SelectQueryBuilder<Database, 'tess_changes', { id: string }> {
  return (
    db
      .selectFrom('tess_changes')
      .select('id')
      .where('clears', '=', sql.lit(true))
      .where('expires_at', '<', sql<Date>`now()`)
      // One read by its key for each change, however many people there are.
      .where(
        sql<boolean>`coalesce((
        select c.turn_until from tess_conversations c
        where c.user_id = tess_changes.user_id
      ) <= now(), true)`
      )
      .orderBy('expires_at')
      .limit(limit)
      .forUpdate()
      .skipLocked()
  )
}

/**
 * Clears every change past its time, and expires one still pending. Answers
 * how many. A turn that starts meanwhile finds its change expired by its own
 * clock, or already so.
 */
export async function clearPastChanges(
  db: Kysely<Database>,
  batch = CLEAR_BATCH
): Promise<number> {
  let cleared = 0
  for (;;) {
    const { numUpdatedRows } = await db
      .updateTable('tess_changes')
      .set({
        ...CLEARED,
        status: sql<
          ChangeRow['status']
        >`case status when 'pending' then 'expired' when 'running' then 'unknown' else status end`
      })
      .where('id', 'in', changesToClear(db, batch))
      .executeTakeFirstOrThrow()
    cleared += Number(numUpdatedRows)
    if (Number(numUpdatedRows) < batch) return cleared
  }
}

/**
 * Clears what is past its time on the way up and then every `intervalMs`, as
 * one of the background jobs, so only one node does it. Answers what stops
 * it.
 */
export function startTessClearing(
  db: Kysely<Database>,
  log: (message: string) => void,
  intervalMs = CLEAR_INTERVAL_MS
): () => void {
  const clear = skipWhileRunning(async () => {
    try {
      const cleared = await clearPastChanges(db)
      if (cleared > 0) log(`cleared ${cleared} of Tess's unconfirmed changes`)
      await deletePastAsks(db)
    } catch (error) {
      log(`clearing Tess's changes: ${String(error)}`)
    }
  })
  clear()
  const timer = setInterval(clear, intervalMs)
  ;(timer as { unref?: () => void }).unref?.()
  return () => {
    clearInterval(timer)
  }
}

/** Whether a change has been running so long at `now` that it was lost. */
function lost(row: ChangeRow, now: Date): boolean {
  return (
    row.status === 'running' &&
    row.started_at != null &&
    now.getTime() - new Date(row.started_at).getTime() > LOST_AFTER_MS
  )
}

/** The stored details, as pairs of strings, or none. */
function storedDetails(value: unknown): ChangeDetail[] | undefined {
  if (!Array.isArray(value)) return undefined
  const details = value.flatMap((item: unknown): ChangeDetail[] => {
    const { label, value } = (item ?? {}) as Record<string, unknown>
    return typeof label === 'string' && typeof value === 'string'
      ? [{ label, value }]
      : []
  })
  return details.length === 0 ? undefined : details
}

const registrationTitle = 'Review player registration'

/** What a registration belongs to: a league, or a season of one. */
export type RegistrationPlace = { leagueId: string } | { seasonId: string }

/** Whether a stored body adds a player by name with a birth date. */
function namesBirthDate(body: unknown): boolean {
  return (
    isRecord(body) &&
    isRecord(body.name) &&
    Object.hasOwn(body.name, 'birthDate')
  )
}

/**
 * The league or the season whose registration details this stored request may
 * reveal, by its route and its body alone. A request whose body is no longer
 * kept is known by its summary, which every proposed registration has: its
 * details still name the birth date.
 */
function registrationPlace(row: ChangeRow): RegistrationPlace | undefined {
  const path = row.path.split('?')[0]
  const cleared = row.body == null && row.summary === registrationTitle
  const season = /^\/seasons\/([^/]+)\/players\/?$/i.exec(path)
  if (season != null)
    return row.method === 'POST' && (cleared || namesBirthDate(row.body))
      ? { seasonId: decodeURIComponent(season[1]) }
      : undefined
  const match =
    /^\/leagues\/([^/]+)\/(player-registrations\/[^/]+|assessments\/[^/]+\/enrollment\/commit|drafts\/[^/]+)\/?$/i.exec(
      path
    )
  if (match == null) return
  const place = { leagueId: decodeURIComponent(match[1]) }
  if (cleared) return place
  if (
    match[2].toLowerCase().startsWith('assessments/') &&
    !(
      isRecord(row.body) &&
      Array.isArray(row.body.rows) &&
      row.body.rows.some(
        entry => isRecord(entry) && Object.hasOwn(entry, 'birthDate')
      )
    )
  )
    return
  if (
    match[2].toLowerCase().startsWith('drafts/') &&
    !(
      isRecord(row.body) &&
      row.body.action === 'addPlayer' &&
      namesBirthDate(row.body)
    )
  )
    return
  return place
}

/**
 * The league of each place, a season's from one read however many seasons
 * there are, and no read for none. A season that is not found, such as one
 * deleted since, has none, and nobody administers it.
 */
export async function leaguesOf(
  db: Kysely<Database>,
  places: readonly RegistrationPlace[]
): Promise<(place: RegistrationPlace) => string | undefined> {
  const seasons = new Set(
    places.flatMap(place => ('seasonId' in place ? [place.seasonId] : []))
  )
  const rows =
    seasons.size === 0
      ? []
      : await db
          .selectFrom('seasons')
          .select(['id', 'league_id'])
          .where('id', '=', anyOf([...seasons]))
          .execute()
  const held = new Map(rows.map(row => [row.id, row.league_id]))
  return place =>
    'leagueId' in place ? place.leagueId : held.get(place.seasonId)
}

/**
 * Changes as the app shows them at `now`, in order: a registration's details
 * only to somebody who administers its league. `openSides` is how many sides
 * of its game each would fill, by its id (`openSidesOfPending`).
 */
async function currentViews(
  db: Kysely<Database>,
  rows: readonly ChangeRow[],
  now = new Date(),
  openSides?: ReadonlyMap<string, number>
): Promise<TessChange[]> {
  const places = rows.map(registrationPlace)
  const leagueOf = await leaguesOf(
    db,
    places.flatMap(place => place ?? [])
  )
  const permissions = new Map<string, Promise<boolean>>()
  return await Promise.all(
    rows.map(async (row, i) => {
      const place = places[i]
      if (place === undefined)
        return changeView(row, now, true, openSides?.get(row.id))
      const league = leagueOf(place)
      if (league === undefined) return changeView(row, now, false)
      const allowed =
        permissions.get(league) ??
        canAdminister(
          db,
          { userId: row.user_id, isAdmin: false, scopes: [] },
          { kind: 'league', id: league }
        )
      permissions.set(league, allowed)
      return changeView(row, now, await allowed)
    })
  )
}

async function currentView(
  db: Kysely<Database>,
  row: ChangeRow,
  now?: Date,
  openSides?: ReadonlyMap<string, number>
): Promise<TessChange> {
  const [view] = await currentViews(db, [row], now, openSides)
  return view
}

/**
 * Which of `leagues` the person administers now, and so may read the private
 * registration dates of: `canAdminister`'s answer for each, from one read of
 * the account and one of its scopes however many leagues there are, and no
 * read for none. An account that may no longer act administers none.
 */
export async function administeredLeagues(
  db: Kysely<Database>,
  userId: string,
  leagues: ReadonlySet<string>
): Promise<Set<string>> {
  if (leagues.size === 0) return new Set()
  let scopes: Awaited<ReturnType<typeof adminScopes>>
  try {
    const fresh = await currentActor(db, {
      userId,
      isAdmin: false,
      scopes: []
    })
    scopes = await adminScopes(db, fresh.userId, fresh.isAdmin)
  } catch (error) {
    if (error instanceof HttpError) return new Set()
    throw error
  }
  return new Set(
    [...leagues].filter(id => scopes.isAdmin || scopes.leagueIds.has(id))
  )
}

/**
 * A change as the app shows it at `now`: one lost mid-run is unknown. Its
 * details, when Tess gave any, are its row of the table. A pending one says
 * when it expires, and how long it has left as of `now`, which the app
 * counts from when it receives it, so it stops waiting for its hold then
 * whatever its own clock says. Its body is the request, but for what a card
 * never shows: a code or a key is hidden, and a whole game is its number of
 * plays, before the change runs and after. A chat change's text is beside its
 * body, never in it, and only while the row has it. One proposed after a chat
 * was read says so once its body is gone (`notKept`). `openSides` is how many
 * sides of its game it would fill (`openSidesFilled`), which only one still
 * waiting says.
 */
export function changeView(
  row: ChangeRow,
  now = new Date(),
  allowed = false,
  openSides = 0
): TessChange {
  const redacted = !allowed && registrationPlace(row) !== undefined
  const details = redacted ? undefined : storedDetails(row.details)
  const retryAt = (row.result as { retryAt?: number } | null)?.retryAt
  const status = lost(row, now) ? 'unknown' : row.status
  return {
    id: row.id,
    summary: redacted ? registrationTitle : row.summary,
    method: row.method,
    path: redacted ? row.path.split('?')[0] : row.path,
    body: redacted
      ? null
      : row.plays == null
        ? (hideFields(row.kind === 'chat' ? untold(row.body) : row.body) ??
          null)
        : { plays: playsText(row.plays) },
    status,
    ...(status === 'pending' && openSides > 0 ? { openSides } : {}),
    ...(row.kind === 'chat' ? { chat: chatOf(row) } : {}),
    ...(row.after_chat && !row.clears ? { notKept: true } : {}),
    ...(details == null ? {} : { details }),
    ...(status === 'pending' && retryAt != null && retryAt > now.getTime()
      ? { retryAfterSec: Math.ceil((retryAt - now.getTime()) / 1000) }
      : {}),
    ...(status === 'pending'
      ? {
          expiresAt: new Date(row.expires_at).toISOString(),
          expiresInMs: Math.max(
            0,
            new Date(row.expires_at).getTime() - now.getTime()
          )
        }
      : {})
  }
}

/** A chat change's body without its text. */
function untold(body: unknown): unknown {
  const rest = { ...(body as Record<string, unknown>) }
  delete rest.text
  return rest
}

/** What a chat change does, with its text while the row still has it. */
function chatOf(row: ChangeRow): TessChatChange {
  const { action, messageId } = row.body as TessChatChange
  const text = chatText(row.body)
  return {
    // The path is `/chat/conversations/{conversationId}/messages`.
    conversationId: row.path.split('/')[3],
    action,
    ...(messageId == null ? {} : { messageId }),
    ...(text == null ? {} : { text })
  }
}

/** The person's changes with these ids, as the app shows them, by id. */
export async function changesById(
  db: Kysely<Database>,
  userId: string,
  ids: readonly string[],
  now = new Date()
): Promise<Map<string, TessChange>> {
  if (ids.length === 0) return new Map()
  const rows = await db
    .selectFrom('tess_changes')
    .select(SHOWN)
    .where('user_id', '=', userId)
    .where('id', 'in', [...ids])
    .execute()
  const openSides = await openSidesOfPending(db, rows)
  const views = await currentViews(db, rows, now, openSides)
  return new Map(views.map(view => [view.id, view]))
}

/** The open sides each change still waiting would fill, by its id. */
async function openSidesOfPending(
  db: Kysely<Database>,
  rows: readonly ChangeRow[]
): Promise<Map<string, number>> {
  const waiting = rows.filter(
    row => row.status === 'pending' && row.kind !== 'chat'
  )
  const filled = await openSidesFilled(db, waiting)
  return new Map(waiting.map((row, at) => [row.id, filled[at]]))
}

/**
 * Refuses to confirm the first scoring write on a game with an open side
 * from an app that does not handle one, as its own such write is refused: its
 * card cannot say what `openSides` says, and there is no way back.
 */
async function requireOpenSidesShown(
  deps: ConfirmDeps,
  rows: readonly ChangeRow[]
): Promise<void> {
  if (scoresOpenSides(deps.features)) return
  const openSides = await openSidesOfPending(deps.db, rows)
  if ([...openSides.values()].some(sides => sides > 0))
    throw updateRequired(OPEN_SIDES_UPDATE)
}

export interface ConfirmDeps {
  db: Kysely<Database>
  origin: () => string
  now?: () => Date
  /** The loopback's `fetch` and deadline, replaced in tests. */
  loopback?: ApiCallOptions
  /** The app that held Confirm, when it can do chat. */
  chat?: ChatApp
  /** The scoring features that app names, by which it shows `openSides`. */
  features?: string
}

export const CONFIRM_NEEDS_APP =
  'A chat message is sent by the TeamStation app itself. Update the app, keep it open and confirm again.'
export const STOPPED_BEFORE_SENT =
  'You stopped Tess before this was sent. Confirm it again to send it.'

/**
 * How a change is named in a note for the model. One proposed after a chat
 * was read is named by its summary alone, since its path may hold a few words
 * of a message, and a registration by neither, since both may name a player
 * whose private birth date it sets.
 */
function named(row: ChangeRow): string {
  if (registrationPlace(row) !== undefined)
    return `the change ${registrationTitle}`
  return row.after_chat
    ? `the change "${row.summary}"`
    : `the change "${row.summary}" (${row.method} ${row.path})`
}

/**
 * Runs one of the person's pending changes, once. Another person's change,
 * or none, is not found; one that is not pending, or has expired, is a
 * conflict, and one lost mid-run is stored as `unknown` and refused with a
 * note to check it. Setting `running` only where the change is still
 * `pending` is what makes two confirms run it once. A change the server
 * gave no answer to (out of time, or unreachable) is `unknown` too: giving
 * up on the request does not undo a write it may already have made, so the
 * table and Tess both say to check. Answers the change as it ended, and the
 * note Tess is told it with. `batchNow`, for one of a batch, is the moment
 * the batch was confirmed, against which its time is checked; it is still
 * marked as starting when it does start, so a long batch's later changes are
 * not taken for lost while they run.
 *
 * A chat change goes to the app that held Confirm, and stays pending when
 * that app cannot do chat, or was closed or stopped before it was asked.
 */
export async function runChange(
  deps: ConfirmDeps,
  userId: string,
  credentials: Credentials,
  changeId: string,
  batchNow?: Date
): Promise<{ change: TessChange; note: string }> {
  const now = batchNow ?? deps.now?.() ?? new Date()
  if (!isUuid(changeId)) throw notFound('No such change')
  const found = await deps.db
    .selectFrom('tess_changes')
    .select(SHOWN)
    .where('id', '=', changeId)
    .where('user_id', '=', userId)
    .executeTakeFirst()
  if (found == null) throw notFound('No such change')
  if (found.status === 'pending' && new Date(found.expires_at) <= now) {
    await deps.db
      .updateTable('tess_changes')
      .set({ status: 'expired', ...CLEARED })
      .where('id', '=', changeId)
      .where('status', '=', 'pending')
      .execute()
    throw conflict('This change has expired. Ask Tess again.')
  }
  if (lost(found, now)) {
    await deps.db
      .updateTable('tess_changes')
      .set({ status: 'unknown', ...CLEARED })
      .where('id', '=', changeId)
      .where('status', '=', 'running')
      .execute()
    throw conflict(UNKNOWN_CHANGE)
  }
  if (found.status === 'unknown') throw conflict(UNKNOWN_CHANGE)
  const app = deps.chat
  if (found.kind === 'chat' && found.status === 'pending') {
    if (!canAsk(app)) throw conflict(CONFIRM_NEEDS_APP)
    if (app.stopped.aborted) throw conflict(STOPPED_BEFORE_SENT)
  }
  await requireOpenSidesShown(deps, [found])
  const running = await deps.db
    .updateTable('tess_changes')
    .set({
      status: 'running',
      started_at: batchNow == null ? now : (deps.now?.() ?? new Date())
    })
    .where('id', '=', changeId)
    .where('user_id', '=', userId)
    .where('status', '=', 'pending')
    .where('expires_at', '>', now)
    .returningAll()
    .executeTakeFirst()
  if (running == null) throw conflict(`This change is already ${found.status}`)
  if (running.kind === 'chat')
    return await runChatChange(deps.db, userId, running, app!)

  // Checked again, as it was when proposed: the list may have grown since.
  const checked = checkApiRequest(running.method, running.path)
  const answer =
    typeof checked === 'string'
      ? { status: 403, body: checked, truncated: false }
      : await apiCall(
          deps.origin(),
          credentials,
          running.method,
          `${checked.path}${checked.search}`,
          answerQuery(running.method, checked, running.body),
          running.body ?? undefined,
          deps.loopback
        )
  if (answer.retryAfterSec != null) {
    const at = deps.now?.() ?? new Date()
    const retryAfterSec = answer.retryAfterSec + CONFIRM_REFILL_SECONDS
    const retryAt = at.getTime() + retryAfterSec * 1000
    const expiresBeforeRetry = retryAt >= new Date(running.expires_at).getTime()
    const saved = await deps.db
      .updateTable('tess_changes')
      .set({
        // Pending again, it still needs its body.
        ...(expiresBeforeRetry ? CLEARED : {}),
        status: expiresBeforeRetry ? 'expired' : 'pending',
        started_at: null,
        result: expiresBeforeRetry ? null : JSON.stringify({ retryAt })
      })
      .where('id', '=', changeId)
      .where('status', '=', 'running')
      .returning(SHOWN)
      .executeTakeFirstOrThrow()
    const openSides = await openSidesOfPending(deps.db, [saved])
    const change = await currentView(deps.db, saved, at, openSides)
    return {
      change,
      note: expiresBeforeRetry
        ? `The change "${change.summary}" did not run. Its confirmation expires before the allowance refills. Ask Tess for a fresh proposal.`
        : `The change "${change.summary}" did not run. It can be confirmed again after ${retryAfterSec} seconds.`
    }
  }
  const unanswered = answer.status === 0
  const superseded = answer.superseded === true
  const succeeded = answer.status >= 200 && answer.status < 300 && !superseded
  // The answer to a change that may quote a chat may repeat it, and the
  // answer to a registration its private birth date: neither is kept, nor
  // told to the model.
  const result = running.after_chat
    ? null
    : superseded
      ? { superseded }
      : registrationPlace(running) !== undefined
        ? undefined
        : resultOf(
            safeAnswer(
              running.path,
              answer.body,
              new Secrets(running.plays == null ? secretsOf(running.body) : [])
            )
          )
  const ended = await deps.db
    .updateTable('tess_changes')
    .set({
      ...CLEARED,
      status: unanswered ? 'unknown' : succeeded ? 'done' : 'failed',
      result: running.after_chat
        ? null
        : JSON.stringify({ status: answer.status, body: result })
    })
    .where('id', '=', changeId)
    .returning(SHOWN)
    .executeTakeFirstOrThrow()
  const text = typeof result === 'string' ? result : JSON.stringify(result)
  const confirmed = `The user confirmed ${named(running)}`
  return {
    change: await currentView(deps.db, ended),
    note: unanswered
      ? `${confirmed}; the server gave no answer, so it may or may not have happened. Tell them to check whether it did before asking for it again.`
      : superseded
        ? `${confirmed}; ${SUPERSEDED}`
        : running.after_chat || text === undefined
          ? `${confirmed}; the server answered ${answer.status}.`
          : `${confirmed}; the server answered ${answer.status}: ${text}`
  }
}

/** What becomes of a chat change that broke off before the app was asked. */
const UNASKED: ChatChangeEnd = {
  status: 'failed',
  words:
    'nothing was sent: something went wrong before the app was asked. You may propose it again.'
}

/**
 * Has the person's app make a chat change that is now `running`: it is asked
 * by the change's id, and seals the words on the card the person confirmed.
 * Only how it went is stored, and the note says no more than that. An error
 * before the ask left the server ends the change as not sent; one after it
 * breaks the run off, since the app may have been asked.
 */
async function runChatChange(
  db: Kysely<Database>,
  userId: string,
  running: ChangeRow,
  app: ChatApp
): Promise<{ change: TessChange; note: string }> {
  let asked = false
  const asking: ChatApp = {
    ...app,
    send: async ask => {
      asked = true
      await app.send(ask)
    }
  }
  let end = UNASKED
  let outcome: AskOutcome = 'failed'
  try {
    const answer = await askApp(db, userId, asking, {
      do: 'change',
      changeId: running.id
    })
    outcome = answer.outcome
    end = chatChangeEnd(outcome)
  } catch (error) {
    if (asked || error instanceof HttpError) throw error
  }
  const { status, words } = end
  const ended = await db
    .updateTable('tess_changes')
    .set({ ...CLEARED, status, result: JSON.stringify({ outcome }) })
    .where('id', '=', running.id)
    .returning(SHOWN)
    .executeTakeFirstOrThrow()
  return {
    change: changeView(ended),
    note: `The user confirmed ${named(running)}; ${words}`
  }
}

/**
 * Runs a batch of the person's pending changes, the ones a reply proposed,
 * held as one: each once, in the order given. The batch is looked at whole
 * first, and nothing runs unless it all can: one named twice is a bad
 * request, one that is not the person's (or no change) is not found, and one
 * no longer pending, past its time or lost mid-run is a conflict, the last
 * two stored as `expired` and `unknown`, as `runChange` stores them, and so
 * is one to a chat from an app that cannot do chat. Then
 * each runs, its time checked at the batch's `now`, so a batch accepted
 * whole runs whole however long its requests take; one that fails, on the
 * server or (one taken meanwhile) before it ran, does not stop the rest, nor
 * does one whose run breaks off with an error of the server's own
 * (`brokenOff`). Answers each change as it ended, and the note Tess is told
 * it with.
 */
export async function runChanges(
  deps: ConfirmDeps,
  userId: string,
  credentials: Credentials,
  changeIds: readonly string[]
): Promise<Array<{ change: TessChange; note: string }>> {
  if (changeIds.length === 0 || changeIds.length > MAX_BATCH)
    throw badRequest(`Confirm 1 to ${MAX_BATCH} changes`)
  if (new Set(changeIds).size !== changeIds.length)
    throw badRequest('A change is named twice')
  if (!changeIds.every(isUuid)) throw notFound('No such change')
  const now = deps.now?.() ?? new Date()
  const rows = await deps.db
    .selectFrom('tess_changes')
    .select(SHOWN)
    .where('user_id', '=', userId)
    .where('id', 'in', [...changeIds])
    .execute()
  if (rows.length !== changeIds.length) throw notFound('No such change')
  const late = rows.filter(
    row => row.status === 'pending' && new Date(row.expires_at) <= now
  )
  if (late.length > 0) {
    await deps.db
      .updateTable('tess_changes')
      .set({ status: 'expired', ...CLEARED })
      .where(
        'id',
        'in',
        late.map(row => row.id)
      )
      .where('status', '=', 'pending')
      .execute()
    throw conflict('These changes have expired. Ask Tess again.')
  }
  const gone = rows.filter(row => lost(row, now))
  if (gone.length > 0) {
    await deps.db
      .updateTable('tess_changes')
      .set({ status: 'unknown', ...CLEARED })
      .where(
        'id',
        'in',
        gone.map(row => row.id)
      )
      .where('status', '=', 'running')
      .execute()
    throw conflict(UNKNOWN_CHANGE)
  }
  if (rows.some(row => row.status === 'unknown')) throw conflict(UNKNOWN_CHANGE)
  const settled = rows.find(row => row.status !== 'pending')
  if (settled != null) throw conflict(`A change is already ${settled.status}`)
  if (rows.some(row => row.kind === 'chat') && !canAsk(deps.chat))
    throw conflict(CONFIRM_NEEDS_APP)
  await requireOpenSidesShown(deps, rows)
  const byId = new Map(rows.map(row => [row.id, row]))
  const ran: Array<{ change: TessChange; note: string }> = []
  for (const changeId of changeIds) {
    try {
      ran.push(await runChange(deps, userId, credentials, changeId, now))
    } catch (error) {
      const row = byId.get(changeId)!
      ran.push(
        error instanceof HttpError
          ? {
              change:
                (await changesById(deps.db, userId, [changeId], now)).get(
                  changeId
                ) ?? changeView(row, now),
              note: `${sentence(named(row))} did not run: ${error.message}`
            }
          : await brokenOff(deps.db, userId, row, now)
      )
    }
  }
  return ran
}

/**
 * A change of a batch whose run broke off with an error of the server's own,
 * a database's say, rather than an answer: stored and told as `failed` when
 * it is still pending, so it provably never ran, and otherwise as `unknown`,
 * since its request may have gone out. Never throws, so the rest of the
 * batch runs and every change of it gets its note.
 */
async function brokenOff(
  db: Kysely<Database>,
  userId: string,
  row: ChangeRow,
  now: Date
): Promise<{ change: TessChange; note: string }> {
  const change = sentence(named(row))
  try {
    const failed = await db
      .updateTable('tess_changes')
      .set({ status: 'failed', ...CLEARED })
      .where('id', '=', row.id)
      .where('user_id', '=', userId)
      .where('status', '=', 'pending')
      .returning(SHOWN)
      .executeTakeFirst()
    if (failed != null)
      return {
        change: changeView(failed, now),
        note: `${change} did not run: something went wrong before it could.`
      }
    await db
      .updateTable('tess_changes')
      .set({ status: 'unknown', ...CLEARED })
      .where('id', '=', row.id)
      .where('user_id', '=', userId)
      .where('status', '=', 'running')
      .execute()
  } catch {
    // Unstored, it is told as unknown all the same.
  }
  return {
    change: { ...changeView(row, now), status: 'unknown' },
    note: `${change} may or may not have run: ${UNKNOWN_CHANGE}`
  }
}

/** What becomes of a post of plays that a newer one had overtaken. */
const SUPERSEDED =
  'nothing was recorded: the game was scored again after you read it. Read it again with `play=last`, and propose it again if it still applies.'

/** Whether a change posts or patches a game's plays. */
export function writesPlays(method: ApiMethod, path: string): boolean {
  return (
    (method === 'POST' || method === 'PATCH') &&
    /^\/games\/[^/]+\/events\/?$/i.test(decodeURIComponent(path))
  )
}

/**
 * The query a confirmed change is sent with besides its own. A live post of
 * plays is asked for what it wrote (`answer=edits`): without it the route
 * names and answers every play of the game, of which `MAX_CHANGE_RESULT`
 * characters are kept.
 */
export function answerQuery(
  method: ApiMethod,
  { path, search }: ApiPath,
  body: unknown
): Record<string, string> | undefined {
  if (
    writesPlays(method, path) &&
    method === 'POST' &&
    (body as { mode?: unknown } | null)?.mode === 'live' &&
    !new URLSearchParams(search).has('answer')
  )
    return { answer: 'edits' }
}

/** Words that start a sentence. */
function sentence(text: string): string {
  return `${text[0].toUpperCase()}${text.slice(1)}`
}

/** The server's answer, as JSON when it is JSON, cut to a few thousand characters. */
function resultOf(body: string): unknown {
  if (body.length > MAX_CHANGE_RESULT)
    return `${body.slice(0, MAX_CHANGE_RESULT)}… [cut]`
  if (body === '') return ''
  try {
    return JSON.parse(body) as unknown
  } catch {
    return body
  }
}
