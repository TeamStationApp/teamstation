import type { Kysely } from 'kysely'

import { roleScopesForUsers } from '../access'
import { anyOf } from '../db/anyOf'
import type { Database } from '../db/database'
import { requestAnswerers } from '../notifications/inbox'
import type { BadgeAudience, UserNoticePayload } from './userNotices'

/** Somebody whose socket holds the bell. */
export interface BadgeHolder {
  actor: { userId: string; isAdmin: boolean }
}

type Side = NonNullable<BadgeAudience['sides']>[number]

/** What a bell notice names: people, a request, and the scopes its sides ask. */
export type BadgeNotice = Partial<Pick<UserNoticePayload, 'u' | 'r' | 's'>>

/** Everybody these notices name between them: each person, side and request once. */
export function badgeAudienceOf(
  notices: readonly BadgeNotice[]
): Required<BadgeAudience> {
  const users = new Set<string>()
  const sides = new Map<string, Side>()
  const requests = new Set<string>()
  for (const { u, s, r } of notices) {
    for (const userId of u ?? []) users.add(userId)
    for (const side of s ?? []) sides.set(side.join(':'), side)
    if (r != null) requests.add(r)
  }
  return {
    users: [...users],
    sides: [...sides.values()],
    requests: [...requests]
  }
}

/**
 * Tells each holder of the bell this audience reaches, once, in one set of
 * reads however many requests and sides it names.
 *
 * A request reaches whoever may answer it: the staff of its sides (a team's
 * admins and coaches, or the admins of the team, division or league that
 * keeps an external one; a division's or a league's admins), a person it
 * names, and every site admin. Not everybody who can see a side: a member's
 * bell reads nothing for a request they cannot answer.
 *
 * `holders` is asked once, after the requests are read, so a socket that took
 * the bell meanwhile is told too. The people named are told then, before
 * anybody's roles are read.
 */
export async function badgeReach<T extends BadgeHolder>(
  db: Kysely<Database>,
  audience: BadgeAudience,
  holders: () => readonly T[],
  tell: (holder: T) => void
): Promise<void> {
  const named = new Set(audience.users)
  const sides = [...(audience.sides ?? [])]
  const requests = audience.requests ?? []
  // A request also reaches the people it names beyond its sides' staff.
  if (requests.length > 0) {
    const more = await requestAnswerers(db, requests)
    for (const userId of more.userIds) named.add(userId)
    for (const divisionId of more.divisionIds)
      sides.push(['division', divisionId])
  }
  const rest: T[] = []
  for (const holder of holders())
    if (named.has(holder.actor.userId)) tell(holder)
    else rest.push(holder)
  if (sides.length === 0 || rest.length === 0) return

  const teamSides = sides
    .filter(([kind]) => kind === 'team')
    .map(([, id]) => id)
  const custodians =
    teamSides.length === 0
      ? []
      : await db
          .selectFrom('teams')
          .select(['custodian_type', 'custodian_id'])
          .distinct()
          .where('id', '=', anyOf(teamSides))
          .where('custodian_type', 'is not', null)
          .execute()
  const roles = await roleScopesForUsers(db, [
    ...new Set(rest.map(holder => holder.actor.userId))
  ])
  for (const holder of rest) {
    const { userId, isAdmin } = holder.actor
    const held = roles.get(userId)
    if (
      isAdmin ||
      held?.isAdmin === true ||
      sides.some(([kind, id]) =>
        kind === 'user'
          ? id === userId
          : held != null &&
            (kind === 'team'
              ? held.admin.teamIds.has(id) ||
                held.coach.teamIds.has(id) ||
                held.assistant.teamIds.has(id)
              : kind === 'division'
                ? held.admin.divisionIds.has(id)
                : held.admin.leagueIds.has(id))
      ) ||
      (held != null &&
        custodians.some(({ custodian_type: kind, custodian_id: id }) =>
          id == null
            ? false
            : kind === 'team'
              ? held.admin.teamIds.has(id)
              : kind === 'division'
                ? held.admin.divisionIds.has(id)
                : held.admin.leagueIds.has(id)
        ))
    )
      tell(holder)
  }
}

/** The most notices one pass answers, which bounds what it reads. */
export const PASS_NOTICES = 1000

/** How long a failed pass's notices wait for their second try, unless given. */
export const BADGE_RETRY_MS = 1000

/**
 * How long a pass may take before it counts as failed, unless given. The
 * deadline is for a read that never answers, as on a connection whose other
 * end has gone. A pass makes up to 15 reads, and each may wait up to 5 s for a
 * connection of a busy pool, so this is over any likely slow pass, not every
 * possible one.
 */
export const PASS_DEADLINE_MS = 60_000

/** How many of the requests a failed pass dropped its log line names. */
const DROPPED_NAMED = 5

export interface BadgePassesOptions {
  /** Tells everybody a pass's notices reach. */
  answer: (audience: BadgeAudience) => Promise<void>
  log: (message: string) => void
  /** `BADGE_RETRY_MS` unless given. */
  retryMs?: number
  /** `PASS_DEADLINE_MS` unless given. */
  deadlineMs?: number
}

interface Waiting {
  notice: BadgeNotice
  /** The pass it was in failed, so its next is its last. */
  failed: boolean
}

/** The first few requests these notices name, for the log. */
function requestsNamed(notices: readonly Waiting[]): string {
  const { requests } = badgeAudienceOf(notices.map(({ notice }) => notice))
  if (requests.length === 0) return ''
  const more = requests.length - DROPPED_NAMED
  return ` (requests ${requests.slice(0, DROPPED_NAMED).join(', ')}${more > 0 ? ` and ${more} more` : ''})`
}

/**
 * Answers the bell notices that need reads, all that have arrived together
 * and one pass at a time, so a write of many requests costs a worker a few
 * passes on one connection, not a set of reads each across its whole pool.
 *
 * A notice that arrives during a pass waits for the next: what the running one
 * has read may be older than the change. A failed pass's notices are tried
 * once more, in the pass after, then dropped. That pass waits `retryMs`, so
 * both tries do not fall inside one short loss of the database, and takes
 * what arrives meanwhile. It tells again, in a frame of its own, whoever the
 * failed one had told, so they read their bell once more.
 *
 * A pass past its deadline has failed too, so a read that never answers holds
 * up no later notice. It is left to itself: until its read ends it keeps its
 * connection beside the next pass's, and whoever it still tells is told again
 * too.
 */
export class BadgePasses {
  private readonly options: BadgePassesOptions
  private readonly retryMs: number
  private readonly deadlineMs: number
  private waiting: Waiting[] = []
  private running = false
  private closed = false
  /** Ends the wait for a second try, while there is one. */
  private endWait: (() => void) | undefined
  /** The running pass's deadline. */
  private deadline: NodeJS.Timeout | undefined

  constructor(options: BadgePassesOptions) {
    this.options = options
    this.retryMs = options.retryMs ?? BADGE_RETRY_MS
    this.deadlineMs = options.deadlineMs ?? PASS_DEADLINE_MS
  }

  add(notice: BadgeNotice): void {
    if (this.closed) return
    this.waiting.push({ notice, failed: false })
    if (this.running) return
    this.running = true
    this.run().catch((error: unknown) => {
      this.options.log(`bell notices: ${String(error)}`)
    })
  }

  /** Forgets what waits. A pass under way finishes, and is the last. */
  close(): void {
    this.closed = true
    this.waiting = []
    clearTimeout(this.deadline)
    this.endWait?.()
  }

  private async run(): Promise<void> {
    // The feed hands over every notice of a packet in one turn: all of them
    // are in the first pass.
    await Promise.resolve()
    try {
      while (this.waiting.length > 0) {
        const answered = await this.pass(this.waiting.splice(0, PASS_NOTICES))
        if (!answered && this.waiting.length > 0) await this.wait()
      }
    } finally {
      this.running = false
    }
  }

  /** Lets `retryMs` pass, or less when closed. It does not keep the process up. */
  private async wait(): Promise<void> {
    await new Promise<void>(resolve => {
      const timer = setTimeout(resolve, this.retryMs)
      timer.unref()
      this.endWait = () => {
        clearTimeout(timer)
        resolve()
      }
    })
    this.endWait = undefined
  }

  /**
   * Answers these, or fails at the deadline, whose timer does not keep the
   * process up. The race handles the rejection of either, so a pass that fails
   * after its deadline does so quietly.
   */
  private async answer(notices: Waiting[]): Promise<void> {
    const late = new Promise<never>((_resolve, reject) => {
      this.deadline = setTimeout(() => {
        reject(new Error(`no answer within ${this.deadlineMs} ms`))
      }, this.deadlineMs)
      this.deadline.unref()
    })
    try {
      await Promise.race([
        this.options.answer(
          badgeAudienceOf(notices.map(({ notice }) => notice))
        ),
        late
      ])
    } finally {
      clearTimeout(this.deadline)
    }
  }

  /** Whether these were answered. When not, those with a try left wait again. */
  private async pass(notices: Waiting[]): Promise<boolean> {
    try {
      await this.answer(notices)
      return true
    } catch (error) {
      const kept = this.closed ? [] : notices.filter(({ failed }) => !failed)
      const dropped = this.closed
        ? notices
        : notices.filter(({ failed }) => failed)
      this.options.log(
        `bell notices: ${kept.length} to try again, ${dropped.length} dropped${requestsNamed(dropped)}: ${String(error)}`
      )
      this.waiting = [
        ...kept.map(({ notice }) => ({ notice, failed: true })),
        ...this.waiting
      ]
      return false
    }
  }
}
