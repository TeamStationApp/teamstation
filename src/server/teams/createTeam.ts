import { type Kysely, sql, type Transaction } from 'kysely'

import type {
  CreatedTeamDivision,
  CreateTeamBody,
  CreateTeamResponse
} from '../../common/createTeam'
import {
  conflict,
  forbidden,
  notFound,
  unauthorized
} from '../../common/errors'
import { makeId } from '../../common/ids'
import {
  type AdminScopes,
  adminScopes,
  canManageTeam,
  canSeeTeam,
  visibleScopes
} from '../access'
import { lockKeys } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import {
  type ExternalIdKey,
  externalIdLockKey,
  recordExternalId
} from '../db/externalIds'
import { inheritedAdminIds } from '../groups/inheritedAdmins'
import { withDivisionConflict } from '../seasons/divisionConflict'
import { noteScopeChange } from '../socket/syncRevision'
import { followMerges } from './followMerges'

/** Who is making the team. */
export interface TeamCreator {
  userId: string
  isAdmin: boolean
}

/** What the caller may do with a team or division, read under the locks. */
interface CreatorAccess {
  maySee: (teamId: string) => Promise<boolean>
  mayManage: (teamId: string) => Promise<boolean>
  administersDivision: (divisionId: string) => Promise<boolean>
}

/**
 * The caller's access, read in the transaction and only when a question is
 * asked: a site administrator's never, and their visible teams only when a
 * held team needs it. Read after the locks, a team or division another post
 * made for them while this one waited is already theirs.
 */
function creatorAccess(
  trx: Transaction<Database>,
  creator: TeamCreator
): CreatorAccess {
  let admin: Promise<AdminScopes> | undefined
  const adminOf = async (): Promise<AdminScopes> => {
    admin ??= adminScopes(trx, creator.userId, creator.isAdmin)
    return await admin
  }
  const mayManage = async (teamId: string): Promise<boolean> =>
    creator.isAdmin || canManageTeam(await adminOf(), teamId)
  return {
    mayManage,
    // An administrator of a team knows it is there, member of it or not.
    maySee: async teamId =>
      (await mayManage(teamId)) ||
      canSeeTeam(
        await visibleScopes(trx, creator.userId, creator.isAdmin),
        teamId
      ),
    administersDivision: async divisionId =>
      creator.isAdmin || (await adminOf()).divisionIds.has(divisionId)
  }
}

/**
 * Makes a full team, puts it in a division when one is asked for, and records
 * the ids another system knows it by — or, when one of those ids already
 * names a team the caller can see, makes no team and answers with that one,
 * recording on it the body's ids nothing holds yet. It is not moved into the
 * asked division. An id on a team the caller cannot see is a conflict, and
 * nothing is made.
 *
 * Anybody may make a standalone team. Putting it in a division takes an
 * administrator of that division or of its league; a division asked for by name
 * is one the caller administers, else a new one. The caller administers a
 * division this call makes, and owns the team unless they are a site
 * administrator. The team joins its division as a competition, which is a
 * permission parent only before the ownership cutover: until then a division or
 * league role that covers the team spares an owner the explicit team grant,
 * and after it every creator gets one.
 *
 * All in one transaction. Each external id, and a division asked for by name,
 * is locked first, so two posts of the same team at once make one team and
 * one division rather than two.
 */
export async function createTeam(
  db: Kysely<Database>,
  body: CreateTeamBody,
  creator: TeamCreator
): Promise<CreateTeamResponse> {
  return await atomic(db, async trx => {
    // Use the same authority lock as suspension, person merge and role changes,
    // before external-ID locks so every writer keeps one lock order.
    await lockKeys(trx, ['creation:parent-graph'])
    const keys = body.externalIds.map(externalIdLockKey)
    if (body.division != null && 'name' in body.division) {
      keys.push(
        `division:${body.division.name.toLowerCase()}:${String(body.division.year)}`
      )
    }
    await lockKeys(trx, keys)
    const user = await trx
      .selectFrom('users')
      .select(['is_admin', 'disabled_at', 'merged_into', 'login_enabled'])
      .where('id', '=', creator.userId)
      .executeTakeFirst()
    if (
      user == null ||
      user.disabled_at != null ||
      user.merged_into != null ||
      !user.login_enabled
    )
      throw unauthorized()
    creator = { ...creator, isAdmin: user.is_admin }
    const access = creatorAccess(trx, creator)
    const { held, orphans } = await heldTeam(trx, body, access)
    if (held != null) return held

    const division =
      body.division == null
        ? null
        : await resolveDivision(trx, body.division, access)
    const teamId = makeId('team')
    await trx
      .insertInto('teams')
      .values({
        id: teamId,
        name: body.name,
        kind: 'full',
        created_from: 'api'
      })
      .execute()
    if (division != null) {
      // A new team plays nowhere else, so this is only a backstop.
      await withDivisionConflict(
        async () =>
          await trx
            .insertInto('division_teams')
            .values({ division_id: division.id, team_id: teamId })
            .onConflict(oc =>
              oc.columns(['division_id', 'team_id']).doNothing()
            )
            .execute()
      )
    }
    if (orphans.length > 0) {
      await trx
        .updateTable('external_ids')
        .set({ entity_id: teamId })
        .where('id', 'in', orphans)
        .execute()
    }
    for (const externalId of body.externalIds) {
      await recordExternalId(trx, 'team', teamId, externalId)
    }
    if (division?.created === true)
      await makeAdmin(trx, creator.userId, 'division', division.id)
    // The team has no league and joins its division as a competition, so only
    // that division's coverage before the ownership cutover can reach it. The
    // owner membership written below is then a direct administrator the
    // cutover cannot take away; a site administrator gets none, so keeps the
    // grant.
    if (
      creator.isAdmin ||
      (
        await inheritedAdminIds(
          trx,
          { kind: 'team', id: teamId },
          { userId: creator.userId }
        )
      ).length === 0
    )
      await makeAdmin(trx, creator.userId, 'team', teamId)
    // Their own team is one they belong to, so it lists among their teams.
    // A site administrator sees every team already, and belongs to none.
    if (!creator.isAdmin) {
      await trx
        .insertInto('memberships')
        .values({
          id: makeId('membership'),
          user_id: creator.userId,
          team_id: teamId,
          role: 'owner',
          joined_at: new Date()
        })
        .execute()
    }
    noteScopeChange(trx, {
      userId: creator.userId,
      teamId,
      ...(division == null ? {} : { divisionId: division.id })
    })
    return { id: teamId, name: body.name, created: true, division }
  })
}

/** The creator, as administrator of what this call made. */
async function makeAdmin(
  trx: Transaction<Database>,
  userId: string,
  scopeType: 'division' | 'team',
  scopeId: string
): Promise<void> {
  await trx
    .insertInto('scope_roles')
    .values({
      id: makeId('scopeRole'),
      user_id: userId,
      scope_type: scopeType,
      scope_id: scopeId,
      role: 'admin',
      granted_by: userId,
      granted_at: new Date()
    })
    .execute()
}

/**
 * The team one of the body's external ids already names, as the answer to
 * give instead of making one, with the body's unheld ids recorded on it when
 * the caller administers that team; a caller who can only see it is answered
 * the team and records nothing. An id held by something other than a team is
 * a conflict, wherever it is in the body: the table holds each id once,
 * whatever it is on. So is an id on a team the caller cannot see, before
 * anything is recorded on it.
 *
 * `orphans` are the `external_ids` rows of asked ids whose team row is gone.
 * They name nothing, so a team made now takes them over.
 */
async function heldTeam(
  trx: Transaction<Database>,
  body: CreateTeamBody,
  caller: CreatorAccess
): Promise<{ held?: CreateTeamResponse; orphans: string[] }> {
  const orphans: string[] = []
  if (body.externalIds.length === 0) return { orphans }
  const rows = await trx
    .selectFrom('external_ids')
    .select(['id', 'entity_type', 'entity_id', 'system', 'kind', 'external_id'])
    .where(eb =>
      eb.or(
        body.externalIds.map(one =>
          eb.and([
            eb('system', '=', one.system),
            eb('kind', '=', one.kind),
            eb('external_id', '=', one.id)
          ])
        )
      )
    )
    .execute()

  const find = (one: ExternalIdKey): (typeof rows)[number] | undefined =>
    rows.find(
      held =>
        held.system === one.system &&
        held.kind === one.kind &&
        held.external_id === one.id
    )
  for (const one of body.externalIds) {
    const row = find(one)
    if (row != null && row.entity_type !== 'team') {
      throw conflict(
        `${one.system} ${one.kind} ${one.id} is already on a ${row.entity_type}`
      )
    }
  }

  // In the order the body gave them, so the answer does not depend on how
  // the database happened to return the rows.
  for (const one of body.externalIds) {
    const row = find(one)
    if (row == null) continue
    const teamId = await followMerges(trx, row.entity_id)
    const team = await trx
      .selectFrom('teams')
      .select(['id', 'name'])
      .where('id', '=', teamId)
      .executeTakeFirst()
    if (team == null) {
      orphans.push(row.id)
      continue
    }
    if (!(await caller.maySee(team.id))) {
      throw conflict('That id is already on a team you cannot see')
    }
    // The ids the body names that nothing holds yet are this team's too,
    // and its administrators' to record on it rather than drop.
    if (await caller.mayManage(team.id)) {
      for (const other of body.externalIds) {
        if (find(other) == null) {
          await recordExternalId(trx, 'team', team.id, other)
        }
      }
    }
    return {
      held: { id: team.id, name: team.name, created: false, division: null },
      orphans
    }
  }
  return { orphans }
}

/**
 * The division named by id, which must exist and which the caller must
 * administer, as a division or league administrator; or by name and year: the
 * first one called that in that year, ignoring case and outer spaces, that
 * the caller administers, else a new one in no league.
 */
async function resolveDivision(
  trx: Transaction<Database>,
  asked: NonNullable<CreateTeamBody['division']>,
  caller: CreatorAccess
): Promise<CreatedTeamDivision> {
  if ('id' in asked) {
    const division = await trx
      .selectFrom('divisions')
      .select(['id', 'name', 'year'])
      .where('id', '=', asked.id)
      .executeTakeFirst()
    if (division == null) throw notFound(`No division ${asked.id}`)
    if (!(await caller.administersDivision(division.id))) {
      throw forbidden(
        'Only an administrator of the division or its league may add a team to it'
      )
    }
    return { ...division, created: false }
  }

  const named = await trx
    .selectFrom('divisions')
    .select(['id', 'name', 'year'])
    .where(sql<boolean>`lower(btrim(name)) = lower(${asked.name})`)
    .where('year', '=', asked.year)
    .orderBy('created_at')
    .orderBy('id')
    .execute()
  for (const held of named) {
    if (await caller.administersDivision(held.id)) {
      return { ...held, created: false }
    }
  }

  const id = makeId('division')
  await trx
    .insertInto('divisions')
    .values({
      id,
      // Null on purpose: a league is something a person makes and moves
      // divisions into, not something a team implies.
      league_id: null,
      name: asked.name,
      year: asked.year,
      starts_on: `${asked.year}-03-01`,
      ends_on: `${asked.year}-05-31`
    })
    .execute()
  return { id, name: asked.name, year: asked.year, created: true }
}
