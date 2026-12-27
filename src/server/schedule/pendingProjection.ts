import { type Kysely, type RawBuilder, sql } from 'kysely'

import { HttpError } from '../../common/errors'
import type { GameRequestTerms } from '../../common/gameApprovals'
import type { GroupRef } from '../../common/groupCreation'
import {
  namedTeamIds,
  OPEN_SIDE_NAME,
  wireSideId
} from '../../common/openSides'
import { roleScopes, type VisibleScopes, visibleScopes } from '../access'
import type { Actor } from '../auth/sessions'
import { anyOf } from '../db/anyOf'
import type { Database } from '../db/database'
import { currentActor } from '../groups/rights'

export interface PendingSchedule {
  existingGameId: string | null
  id: string
  affectedTeamIds: string[]
  /** The divisions whose schedules show it (`proposalDivisions`). */
  hostDivisionIds: string[]
  pendingRequestId: string | null
  homeTeamId: string
  awayTeamId: string
  homeTeamName: string
  awayTeamName: string
  homeTeamExternal: boolean
  awayTeamExternal: boolean
  homeLogoPath: string | null
  awayLogoPath: string | null
  divisionId: string | null
  startAt: string
  venue: string | null
  endAt?: string | null
  address?: string | null
  notes?: string | null
  arrivalTimeDelta?: number | null
  latitude?: number | null
  longitude?: number | null
  exhibition: boolean
  timezone: string
}

/**
 * The divisions whose schedules show a proposal: those that host it, and the
 * away team's for a crossover that counts in both.
 */
export function proposalDivisions(terms: GameRequestTerms): string[] {
  const { hostDivisionIds, crossDivisionId, countsInBoth, game } = terms
  return [
    ...(hostDivisionIds ?? (game.divisionId == null ? [] : [game.divisionId])),
    ...(crossDivisionId == null || countsInBoth !== true
      ? []
      : [crossDivisionId])
  ]
}

export interface PendingLookup {
  /** Published rows already selected by the caller, including retained revisions. */
  publishedGameIds?: string[]
  teamId?: string
  divisionIds?: string[]
  visible?: VisibleScopes
  includeNew?: boolean
}

/** An open side as a pending row names it: TBD, external, with no logo. */
const OPEN_TEAM = {
  id: wireSideId(null),
  name: OPEN_SIDE_NAME,
  kind: 'external' as 'external' | 'full',
  logo_path: null as string | null
}

/** Minimal published schedule information; request terms never leave this helper. */
export async function pendingSchedule(
  db: Kysely<Database>,
  actor?: Actor,
  now = new Date(),
  lookup: PendingLookup = {}
): Promise<PendingSchedule[]> {
  const visible =
    lookup.visible ??
    (actor != null &&
    lookup.publishedGameIds == null &&
    lookup.teamId == null &&
    lookup.divisionIds == null
      ? await visibleScopes(db, actor.userId, actor.isAdmin)
      : undefined)
  const proposed: Array<RawBuilder<boolean>> = []
  const existing: Array<RawBuilder<boolean>> = []
  const oldId = sql<
    string | null
  >`coalesce(group_requests.terms->>'gameId', group_requests.game_id)`
  const home = sql<string>`group_requests.terms->'game'->>'homeTeamId'`
  const away = sql<string>`group_requests.terms->'game'->>'awayTeamId'`
  // `proposalDivisions` in SQL.
  const hosts = sql`(coalesce(group_requests.terms->'hostDivisionIds', jsonb_build_array(group_requests.terms->'game'->>'divisionId')) ||
    case when (group_requests.terms->>'countsInBoth')::boolean then jsonb_build_array(group_requests.terms->>'crossDivisionId') else '[]'::jsonb end)`
  if (lookup.teamId != null) {
    proposed.push(
      sql<boolean>`(${home} = ${lookup.teamId} or ${away} = ${lookup.teamId})`
    )
    existing.push(
      sql<boolean>`(games.home_team_id = ${lookup.teamId} or games.away_team_id = ${lookup.teamId})`
    )
  }
  if (lookup.divisionIds != null) {
    if (lookup.divisionIds.length === 0) return []
    proposed.push(sql<boolean>`${hosts} ?| ${lookup.divisionIds}::text[]`)
    existing.push(
      sql<boolean>`(games.division_id = any(${lookup.divisionIds}::text[]) or (games.cross_division_id = any(${lookup.divisionIds}::text[]) and games.counts_in_both))`
    )
  }
  if (visible != null && !visible.isAdmin) {
    const teams = [...visible.teamIds]
    const divisions = [...visible.divisionIds]
    proposed.push(
      sql<boolean>`(${home} = any(${teams}::text[]) or ${away} = any(${teams}::text[]) or ${hosts} ?| ${divisions}::text[])`
    )
    existing.push(
      sql<boolean>`(games.home_team_id = any(${teams}::text[]) or games.away_team_id = any(${teams}::text[]) or games.division_id = any(${divisions}::text[]) or (games.cross_division_id = any(${divisions}::text[]) and games.counts_in_both))`
    )
  }
  const alternatives: Array<RawBuilder<boolean>> = []
  if (lookup.publishedGameIds == null)
    alternatives.push(
      sql<boolean>`${oldId} is not null and exists(select 1 from games where games.id = ${oldId} ${existing.length === 0 ? sql`` : sql`and ${sql.join(existing, sql` and `)}`})`
    )
  else if (lookup.publishedGameIds.length > 0)
    alternatives.push(
      sql<boolean>`${oldId} = any(${lookup.publishedGameIds}::text[])`
    )
  if (lookup.includeNew !== false)
    alternatives.push(
      sql<boolean>`${oldId} is null ${proposed.length === 0 ? sql`` : sql`and ${sql.join(proposed, sql` and `)}`}`
    )
  if (alternatives.length === 0) return []
  const requests = await db
    .selectFrom('group_requests')
    .select(['id', 'terms', 'game_id', 'sender_scope_type', 'sender_scope_id'])
    .where('kind', '=', 'game')
    .where('held', '=', false)
    .where('status', '=', 'pending')
    .where('expires_at', '>', now)
    .where(sql<boolean>`(${sql.join(alternatives, sql` or `)})`)
    .orderBy('sent_at')
    .orderBy('id')
    .execute()
  if (requests.length === 0) return []
  const ids = [
    ...new Set(
      requests.flatMap(request => {
        const terms = request.terms as GameRequestTerms
        return [
          ...namedTeamIds(terms.game.homeTeamId, terms.game.awayTeamId),
          ...(request.sender_scope_type === 'team'
            ? [request.sender_scope_id!]
            : [])
        ]
      })
    )
  ]
  const columns = [
    'id',
    'name',
    'kind',
    'logo_path',
    'custodian_type',
    'custodian_id'
  ] as const
  const teams = await db
    .selectFrom('teams')
    .select(columns)
    // None for a division's proposal with both sides open.
    .where('id', '=', anyOf(ids))
    .execute()
  const names = new Map(teams.map(team => [team.id, team]))
  const owners = [
    ...new Set(
      teams
        .filter(
          team =>
            team.kind === 'external' &&
            team.custodian_type === 'team' &&
            team.custodian_id != null &&
            !names.has(team.custodian_id)
        )
        .map(team => team.custodian_id!)
    )
  ]
  if (owners.length > 0)
    for (const team of await db
      .selectFrom('teams')
      .select(columns)
      .where('id', 'in', owners)
      .execute())
      names.set(team.id, team)
  const permissions = new Map<string, boolean>()
  let scopes: Awaited<ReturnType<typeof roleScopes>> | undefined
  if (actor != null && actor.apiTokenId == null) {
    try {
      const fresh = await currentActor(db, actor)
      scopes = await roleScopes(db, fresh.userId, fresh.isAdmin)
    } catch (error) {
      if (
        !(error instanceof HttpError) ||
        !['unauthorized', 'forbidden', 'notFound'].includes(error.code)
      )
        throw error
    }
  }
  const administers = (ref: GroupRef): boolean => {
    const key = `${ref.kind}:${ref.id}`
    const cached = permissions.get(key)
    if (cached != null) return cached
    let result = false
    if (scopes != null) {
      const team = ref.kind === 'team' ? names.get(ref.id) : undefined
      if (team?.kind === 'external') {
        if (
          team.custodian_type != null &&
          team.custodian_id != null &&
          (team.custodian_type !== 'team' ||
            names.get(team.custodian_id)?.kind === 'full')
        )
          result =
            scopes.isAdmin ||
            (team.custodian_type === 'team'
              ? scopes.admin.teamIds
              : team.custodian_type === 'division'
                ? scopes.admin.divisionIds
                : scopes.admin.leagueIds
            ).has(team.custodian_id)
      } else
        result =
          scopes.isAdmin ||
          (ref.kind === 'league'
            ? scopes.admin.leagueIds
            : ref.kind === 'division'
              ? scopes.admin.divisionIds
              : scopes.admin.teamIds
          ).has(ref.id) ||
          (ref.kind === 'team' &&
            (scopes.coach.teamIds.has(ref.id) ||
              scopes.assistant.teamIds.has(ref.id)))
    }
    permissions.set(key, result)
    return result
  }
  const result: PendingSchedule[] = []
  for (const request of requests) {
    const terms = request.terms as GameRequestTerms
    // An open side is named TBD, with no team to look up.
    const sideTeam = (id: string | null): typeof OPEN_TEAM | undefined =>
      id == null ? OPEN_TEAM : names.get(id)
    const home = sideTeam(terms.game.homeTeamId)
    const away = sideTeam(terms.game.awayTeamId)
    if (home == null || away == null) continue
    const authorized = [
      ...namedTeamIds(terms.game.homeTeamId, terms.game.awayTeamId).map(id => ({
        kind: 'team' as const,
        id
      })),
      { kind: request.sender_scope_type!, id: request.sender_scope_id! }
    ].some(administers)
    result.push({
      existingGameId: terms.gameId ?? request.game_id,
      id: terms.proposedGameId ?? `pending:${request.id}`,
      affectedTeamIds:
        terms.affectedTeamIds ??
        namedTeamIds(terms.game.homeTeamId, terms.game.awayTeamId),
      hostDivisionIds: proposalDivisions(terms),
      pendingRequestId: authorized ? request.id : null,
      homeTeamId: home.id,
      awayTeamId: away.id,
      homeTeamName: home.name,
      awayTeamName: away.name,
      homeTeamExternal: home.kind === 'external',
      awayTeamExternal: away.kind === 'external',
      homeLogoPath: home.logo_path,
      awayLogoPath: away.logo_path,
      divisionId: terms.game.divisionId,
      startAt: terms.game.startAt,
      venue: terms.game.venue,
      endAt: terms.game.endAt,
      address: terms.game.address,
      notes: terms.game.notes,
      arrivalTimeDelta: terms.game.arrivalTimeDelta,
      latitude: terms.game.latitude,
      longitude: terms.game.longitude,
      exhibition: terms.game.exhibition ?? false,
      timezone: terms.game.timezone ?? 'UTC'
    })
  }
  return result
}

/** A canceled original stays canceled; a revision retains all approved fields. */
export function annotatePending<T extends { id: string; status: string }>(
  rows: T[],
  pending: PendingSchedule[]
): Array<T & { pendingApproval: boolean; pendingRequestId: string | null }> {
  return rows.map(row => {
    const proposal =
      row.status === 'cancelled'
        ? undefined
        : pending.find(item => item.existingGameId === row.id)
    return {
      ...row,
      pendingApproval: proposal != null,
      pendingRequestId: proposal?.pendingRequestId ?? null
    }
  })
}
