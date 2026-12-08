import {
  asArray,
  asBoolean,
  asObject,
  asOptional,
  asString,
  asTuple
} from 'cleaners'
import { type Kysely, sql, type Transaction } from 'kysely'

import { asLiteral } from '../../common/asLiteral'
import type { UserTopic } from '../../common/gameSocket'
import type { ChangeFeed } from '../changeFeed/feed'
import type { Database } from '../db/database'

export const USER_NOTICES_CHANNEL = 'user_notices'

const asTopic = asLiteral('badge', 'offlineSet', 'tess')

/**
 * What a person's user topic should read again, as the database triggers
 * (`130refreshNotices`) and the server's own notices say it: whom by their
 * ids (`u`), by the scopes a request's sides ask (`s`), or by the teams of a
 * game or a division link (`g`, `l` when roles carried down may have moved).
 * `at` makes it a moment, not a change: when the topic next changes with
 * nothing written.
 */
export const asUserNoticePayload = asObject({
  t: asTopic,
  u: asOptional(asArray(asString)),
  s: asOptional(
    asArray(asTuple(asLiteral('league', 'division', 'team', 'user'), asString))
  ),
  g: asOptional(asArray(asString)),
  l: asOptional(asBoolean),
  /** A request whose people beyond its sides' staff are told too. */
  r: asOptional(asString),
  at: asOptional(asString)
})
export type UserNoticePayload = ReturnType<typeof asUserNoticePayload>

export interface UserNoticeListenerOptions {
  feed: ChangeFeed
  deliver: (payload: UserNoticePayload) => Promise<void>
  /** Notices may have gone unheard: every topic is read once. */
  onResync: () => void
  log?: (message: string) => void
}

/** Hears `user_notices` and hands each notice that reads to `deliver`. */
export class UserNoticeListener {
  readonly listening: Promise<void>
  private readonly stop: () => void

  constructor(options: UserNoticeListenerOptions) {
    const log =
      options.log ??
      ((message: string) => {
        console.error(`user notices: ${message}`)
      })
    const subscription = options.feed.subscribe(USER_NOTICES_CHANNEL, {
      onPayload: raw => {
        if (raw == null) return
        let payload: UserNoticePayload
        try {
          payload = asUserNoticePayload(JSON.parse(raw))
        } catch {
          log(`ignoring a notice that does not read: ${raw}`)
          return
        }
        options.deliver(payload).catch((error: unknown) => {
          log(`delivering ${raw}: ${String(error)}`)
        })
      },
      onListening: first => {
        if (!first) options.onResync()
      }
    })
    this.listening = subscription.listening
    this.stop = subscription.stop
  }

  close(): void {
    this.stop()
  }
}

/** Postgres refuses a NOTIFY payload of 8000 bytes or more. */
const NOTICE_MAX_BYTES = 7900

/** People a notice names at most, as the triggers' `notify_users` sends them. */
const NOTICE_MAX_USERS = 100

/**
 * Tells these people's sockets, on every worker, to read a topic again, or
 * (with `at`) when it next changes with nothing written, a hundred people a
 * notice as the triggers' `notify_users` names them. Outside any
 * transaction: a moment is a schedule, and the change it follows has
 * committed.
 */
export async function publishUserNotice(
  db: Kysely<Database>,
  userIds: readonly string[],
  topic: UserTopic,
  at?: Date
): Promise<void> {
  const users = [...userIds]
  for (let first = 0; first < users.length; first += NOTICE_MAX_USERS) {
    const payload = JSON.stringify({
      t: topic,
      u: users.slice(first, first + NOTICE_MAX_USERS),
      ...(at == null ? {} : { at: at.toISOString() })
    })
    await sql`select pg_notify(${USER_NOTICES_CHANNEL}, ${payload})`.execute(db)
  }
}

/** What `133badgeNoticesHold`'s triggers read. */
const BADGE_NOTICES_HELD = 'teamstation.badge_notices_held'

/** Whom a held write tells once: people by id, the staff of the scopes a request's sides ask, and each request's own people. */
export interface BadgeAudience {
  users: readonly string[]
  sides?: ReadonlyArray<
    readonly ['league' | 'division' | 'team' | 'user', string]
  >
  /**
   * Requests whose people beyond their sides' staff are told too, as each
   * request's own trigger notice (`r`) tells them. Each costs every API
   * worker a lookup of who answers it, so name a few here, never a bulk
   * write's every request: name those people in `users` instead.
   */
  requests?: readonly string[]
}

/**
 * The holds open on a transaction: how many, and once the first has read it,
 * what the setting was before it. The last to end puts that back.
 */
const openHolds = new WeakMap<
  Transaction<Database>,
  { depth: number; before: Promise<string> }
>()

/**
 * The restore the last hold on a transaction sent, until it is answered. The
 * next first hold waits for it before it reads the setting, whatever order
 * the connection takes its waiting statements in.
 */
const restores = new WeakMap<Transaction<Database>, Promise<void>>()

/**
 * Runs writes of many requests, request sides or notification events with
 * their row-by-row bell notices (`130refreshNotices`) held back, then tells
 * `audience` once, as the triggers would: when the transaction commits, and
 * never when it rolls back. `audience` names everybody the held rows would
 * have. Holds on one transaction may nest or overlap: the setting stays on
 * until the last of them ends, then is put back as it was, so the rest of the
 * transaction tells as usual. Work that throws still tells its audience,
 * since what it wrote commits if the caller goes on; a rollback drops those
 * notices with the rows. Work must not leave a savepoint open: rolling back
 * to it later would put the hold back on.
 */
export async function holdingBadgeNotices<T>(
  trx: Transaction<Database>,
  audience: BadgeAudience,
  work: () => Promise<T>
): Promise<T> {
  let open = openHolds.get(trx)
  if (open == null) {
    open = {
      depth: 0,
      before: (async () => {
        await restores.get(trx)
        const earlier = await sql<{ held: string | null }>`
          select current_setting(${BADGE_NOTICES_HELD}, true) as held
        `.execute(trx)
        await sql`select set_config(${BADGE_NOTICES_HELD}, 'on', true)`.execute(
          trx
        )
        return earlier.rows[0]?.held ?? ''
      })()
    }
    openHolds.set(trx, open)
  }
  const hold = open
  hold.depth++
  // What the setting was before the first hold, once this hold has it.
  let before: string | undefined
  // One step: the count, the entry and the restore go together. A hold
  // starting before it keeps the setting on; one starting after it waits for
  // the restore's answer before it reads the setting. A hold that could not
  // start has nothing to put back, and leaves no entry behind.
  const end = async (): Promise<void> => {
    hold.depth--
    if (hold.depth > 0) return
    openHolds.delete(trx)
    if (before == null) return
    const restore =
      sql`select set_config(${BADGE_NOTICES_HELD}, ${before}, true)`
        .execute(trx)
        .then(() => undefined)
    // What a later hold waits for never rejects; this hold hears a failure.
    const answered = restore.catch(() => undefined)
    restores.set(trx, answered)
    try {
      await restore
    } finally {
      if (restores.get(trx) === answered) restores.delete(trx)
    }
  }
  const tell = async (): Promise<void> => {
    for (const payload of badgeNotices(audience))
      await sql`select pg_notify(${USER_NOTICES_CHANNEL}, ${payload})`.execute(
        trx
      )
  }
  let result: T
  try {
    before = await hold.before
    result = await work()
  } catch (error) {
    // A transaction a statement aborted refuses even these, and its rollback
    // drops what they would say: what work threw is what the caller hears.
    const started = before != null
    await end().catch(() => undefined)
    // Work that never ran wrote nothing to tell of.
    if (started) await tell().catch(() => undefined)
    throw error
  }
  await end()
  await tell()
  return result
}

/**
 * The notices that tell `audience` its badges changed: its people at most a
 * hundred a notice, its sides (each once) packed beside them under Postgres's
 * NOTIFY limit, and a notice of its own for each request.
 */
export function badgeNotices(audience: BadgeAudience): string[] {
  const users = [...new Set(audience.users)]
  const seen = new Set<string>()
  const sides = (audience.sides ?? []).filter(([kind, id]) => {
    const key = `${kind}:${id}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  type Notice = Pick<UserNoticePayload, 't'> &
    Partial<Pick<UserNoticePayload, 'u' | 's' | 'r'>>
  const fits = (notice: Notice): boolean =>
    Buffer.byteLength(JSON.stringify(notice), 'utf8') <= NOTICE_MAX_BYTES
  const notices: Notice[] = []
  for (let first = 0; first < users.length; first += NOTICE_MAX_USERS)
    notices.push({
      t: 'badge',
      u: users.slice(first, first + NOTICE_MAX_USERS)
    })
  let open = notices[0]
  for (const side of sides) {
    const asked: NonNullable<Notice['s']> = [
      ...(open?.s ?? []),
      [side[0], side[1]]
    ]
    if (open != null && fits({ ...open, s: asked })) {
      open.s = asked
      continue
    }
    open = { t: 'badge', s: [[side[0], side[1]]] }
    notices.push(open)
  }
  for (const request of new Set(audience.requests ?? []))
    notices.push({ t: 'badge', r: request })
  return notices.map(notice => JSON.stringify(notice))
}
