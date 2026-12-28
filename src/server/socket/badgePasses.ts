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
