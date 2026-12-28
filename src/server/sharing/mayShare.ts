import type { Kysely } from 'kysely'

import { ROLES } from '../../common/roles'
import {
  guardedPeopleOfEach,
  hasRole,
  type RoleScopes,
  roleScopes,
  teamsPlayedOnNow
} from '../access'
import { onePerson } from '../admin/people'
import type { Database } from '../db/database'

/**
 * Whether this person may make a game's links: whoever holds any role on
 * either team, given there or inherited, whoever plays on one of them now,
 * and whoever is guardian of somebody who does. Somebody who follows a team,
 * played on one before or was let into the one game may not.
 *
 * Asked in that order and answered at the first that holds, so a team's staff
 * cost one read of roles, or none when the caller hands over `roles` it has
 * read already.
 */
export async function mayShareGame(
  db: Kysely<Database>,
  actor: { userId: string; isAdmin: boolean } | undefined,
  game: { homeTeamId: string; awayTeamId: string },
  roles?: RoleScopes
): Promise<boolean> {
  if (actor == null) return false
  const teams = [game.homeTeamId, game.awayTeamId]
  const held = roles ?? (await roleScopes(db, actor.userId, actor.isAdmin))
  if (teams.some(teamId => ROLES.some(role => hasRole(held, role, teamId))))
    return true

  const playsHere = async (userIds: readonly string[]): Promise<boolean> =>
    (await teamsPlayedOnNow(db, userIds)).some(id => teams.includes(id))
  const person = await onePerson(db, actor.userId)
  if (await playsHere(person.userIds)) return true
  const guarded = await guardedPeopleOfEach(
    db,
    new Map([[person.userId, person]])
  )
  return await playsHere(
    [...guarded.values()].flat().flatMap(child => child.userIds)
  )
}
