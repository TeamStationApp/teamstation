import type { Kysely } from 'kysely'

import { conflict, notFound } from '../../common/errors'
import { makeId } from '../../common/ids'
import type { Database } from '../db/database'
import { isOpenSideTeam } from '../games/namedSides'
import { requestedSides } from '../schedule/supersedeGameRequests'
import { addManagement } from './participation'

/**
 * Identity merging cannot silently choose a different management lineage.
 * Answers the sides of the game requests it closed (`requestedSides`).
 */
export async function mergeParents(
  db: Kysely<Database>,
  fromId: string,
  intoId: string,
  apply = false
): Promise<Array<string | null>> {
  const teams = await db
    .selectFrom('teams')
    .select(['id', 'kind', 'league_id', 'merged_into'])
    .select(isOpenSideTeam().as('openSide'))
    .where('id', 'in', [fromId, intoId])
    .execute()
  const from = teams.find(team => team.id === fromId)
  const into = teams.find(team => team.id === intoId)
  if (from == null || into == null) throw notFound()
  if (
    (await db
      .selectFrom('games')
      .select('id')
      .where(eb =>
        eb.or([
          eb.and([
            eb('home_team_id', '=', fromId),
            eb('away_team_id', '=', intoId)
          ]),
          eb.and([
            eb('home_team_id', '=', intoId),
            eb('away_team_id', '=', fromId)
          ])
        ])
      )
      .executeTakeFirst()) != null
  )
    throw conflict(
      'These teams have played each other; merging would make a team its own opponent'
    )
  if (from.merged_into != null || into.merged_into != null)
    throw conflict('Use the surviving team identity')
  if (from.kind === 'full' && into.kind !== 'full')
    throw conflict('A full team must remain a full team after merging')
  if (from.kind === 'full' && from.league_id !== into.league_id)
    throw conflict(
      'Resolve conflicting management parents before merging these teams'
    )
  // A placeholder's parent goes with it: only a full team's move to the
  // destination, and count there.
  const edges = await db
    .selectFrom('division_team_parents')
    .select(['division_id', 'team_id'])
    .where('team_id', 'in', from.kind === 'full' ? [fromId, intoId] : [intoId])
    .execute()
  const divisions = [...new Set(edges.map(row => row.division_id))]
  if (divisions.length > 1 && into.league_id == null)
    throw conflict(
      'Multiple parent divisions require one common non-null league'
    )
  if (!apply) return []
  await db
    .deleteFrom('division_team_parents')
    .where('team_id', '=', fromId)
    .execute()
  // The survivor's own among them, so it plays in every one. The placeholder
  // of an open side keeps its own as it is, and plays in none.
  if (!into.openSide)
    await addManagement(
      db,
      divisions.map(divisionId => ({ teamId: intoId, divisionId }))
    )
  if (from.kind === 'full') {
    const roles = await db
      .selectFrom('scope_roles')
      .selectAll()
      .where('scope_type', '=', 'team')
      .where('scope_id', '=', fromId)
      .execute()
    for (const role of roles)
      await db
        .insertInto('scope_roles')
        .values({
          ...role,
          id: makeId('scopeRole'),
          scope_id: intoId,
          is_head_coach: false
        })
        .onConflict(oc =>
          oc.columns(['user_id', 'scope_type', 'scope_id', 'role']).doNothing()
        )
        .execute()
  }
  const managers = await db
    .selectFrom('scope_roles')
    .select(['scope_id', 'user_id'])
    .where('scope_id', 'in', [fromId, intoId])
    .where('is_head_coach', '=', true)
    .execute()
  const [source] = managers
  // A placeholder grants no rights to the destination. It can pass its
  // designation to someone already coaching there if the position is vacant.
  if (managers.length === 1 && source.scope_id === fromId)
    await db
      .updateTable('scope_roles')
      .set({ is_head_coach: true })
      .where('scope_type', '=', 'team')
      .where('scope_id', '=', intoId)
      .where('role', '=', 'coach')
      .where('user_id', '=', source.user_id)
      .execute()
  await db
    .deleteFrom('scope_roles')
    .where('scope_type', '=', 'team')
    .where('scope_id', '=', fromId)
    .execute()
  await db
    .updateTable('teams')
    .set({ custodian_id: intoId })
    .where('custodian_type', '=', 'team')
    .where('custodian_id', '=', fromId)
    .execute()
  const closed = await db
    .updateTable('group_requests')
    .set({ status: 'superseded', resolved_at: new Date() })
    .where('status', '=', 'pending')
    .where(
      'id',
      'in',
      db
        .selectFrom('group_request_sides')
        .select('request_id')
        .where('scope_type', '=', 'team')
        .where('scope_id', '=', fromId)
    )
    .returning(['kind', 'terms'])
    .execute()
  return requestedSides(closed)
}
