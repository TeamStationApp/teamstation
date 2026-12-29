import { type Kysely, sql } from 'kysely'

import { hierarchyReady } from '../access'
import { lockKeys } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { withDivisionConflict } from '../seasons/divisionConflict'
import { addManagement } from './participation'

export interface OwnershipInput {
  teams: Array<{
    id: string
    kind: 'full' | 'external'
    leagueId?: string | null
    custodianId?: string | null
    custodianType?: 'league' | 'division' | 'team' | null
  }>
  /**
   * `seasonId` is the division's season, given before the cutover only: a
   * parent division is one its team plays in, and a team plays in one
   * division of a season. After it no choice applies any more, so none is
   * asked for.
   */
  divisions: Array<{
    id: string
    leagueId: string | null
    seasonId?: string | null
  }>
  leagues: Array<{ id: string }>
  /**
   * `active` is whether the team plays in the division, or only used to. It
   * is given before the cutover only: after it these are the team's parents.
   */
  memberships: Array<{ teamId: string; divisionId: string; active?: boolean }>
  directAdmins: Array<{ kind: 'team' | 'division' | 'league'; id: string }>
}

export interface OwnershipChoice {
  teamId: string
  parentDivisionIds: string[]
}

export interface OwnershipReport {
  ready: boolean
  conflicts: Array<{ kind: string; id: string; reason: string }>
  parents: Array<{
    teamId: string
    divisionId: string
    leagueId: string | null
  }>
  /**
   * The teams that have left every division they played in, with those
   * divisions, for which `choices` says nothing: the cutover gives them no
   * parent. The list holds nothing up, and is empty after the cutover. A team
   * in it with no administrator, its own or its league's, is a conflict.
   */
  leftDivisions: Array<{ teamId: string; divisionIds: string[] }>
  alreadyApplied?: boolean
}

/**
 * A division that manages a team that does not play in it. A managed team
 * always plays there, so only those the upgrade skipped are left
 * (`165managedTeamsPlay`): `playsInDivisionIds` holds the division of the same
 * season the team plays in, and is empty where two divisions of that season
 * manage it and it plays in neither.
 */
export interface ManagedOnly {
  teamId: string
  divisionId: string
  playsInDivisionIds: string[]
}

export interface NodeOwnership extends OwnershipReport {
  /** For an administrator to settle. It holds nothing up: `ready` ignores it. */
  managedOnly: ManagedOnly[]
}

/**
 * What the cutover makes of each team. With no choice, a team's parents are
 * the divisions it plays in: a managed team plays there, so one it has left
 * is its parent, and has it play again, only when `choices` names it. A team
 * that has left every division it played in gets none, and `leftDivisions`
 * lists it.
 *
 * A report contains identifiers, not names, emails or credentials. Keep it private.
 */
export function analyzeOwnership(
  input: OwnershipInput,
  choices: OwnershipChoice[] = []
): OwnershipReport {
  const conflicts: Array<{ kind: string; id: string; reason: string }> = []
  const parents: Array<{
    teamId: string
    divisionId: string
    leagueId: string | null
  }> = []
  const leftDivisions: OwnershipReport['leftDivisions'] = []
  const selected = new Map(
    choices.map(choice => [choice.teamId, choice.parentDivisionIds])
  )
  const divisions = new Map(
    input.divisions.map(division => [division.id, division])
  )
  for (const choice of choices) {
    if (!input.teams.some(team => team.id === choice.teamId))
      conflicts.push({
        kind: 'team',
        id: choice.teamId,
        reason: 'Unknown team decision'
      })
  }
  for (const team of input.teams) {
    if (team.kind === 'external') {
      const scopes =
        team.custodianType === 'league'
          ? input.leagues
          : team.custodianType === 'division'
            ? input.divisions
            : team.custodianType === 'team'
              ? input.teams.filter(row => row.kind === 'full')
              : []
      if (
        team.custodianId == null ||
        !scopes.some(row => row.id === team.custodianId)
      )
        conflicts.push({
          kind: 'team',
          id: team.id,
          reason: 'Assign an explicit placeholder custodian'
        })
      continue
    }
    const candidates = input.memberships.filter(row => row.teamId === team.id)
    const playing = candidates.filter(row => row.active !== false)
    const choice = selected.get(team.id)
    if (choice == null && candidates.length > 0 && playing.length === 0)
      leftDivisions.push({
        teamId: team.id,
        divisionIds: candidates.map(row => row.divisionId).sort()
      })
    const wanted = choice ?? playing.map(row => row.divisionId)
    if (new Set(wanted).size !== wanted.length) {
      conflicts.push({
        kind: 'team',
        id: team.id,
        reason: 'Duplicate parent decision'
      })
      continue
    }
    if (
      wanted.some(
        id =>
          !candidates.some(row => row.divisionId === id) || !divisions.has(id)
      )
    ) {
      conflicts.push({
        kind: 'team',
        id: team.id,
        reason: 'Parent decision is not an existing division membership'
      })
      continue
    }
    const leagues = wanted.map(id => divisions.get(id)!.leagueId)
    if (
      new Set(leagues).size > 1 ||
      (wanted.length > 1 && leagues.includes(null))
    ) {
      conflicts.push({
        kind: 'team',
        id: team.id,
        reason:
          'Choose one standalone parent or one shared non-null league lineage'
      })
      continue
    }
    const seasonOf = (id: string): string | null =>
      divisions.get(id)?.seasonId ?? null
    const seasons = wanted.flatMap(id => seasonOf(id) ?? [])
    if (new Set(seasons).size !== seasons.length) {
      conflicts.push({
        kind: 'team',
        id: team.id,
        reason:
          'Choose one parent division of each season: a team plays in one division of a season'
      })
      continue
    }
    if (
      candidates.some(
        row =>
          row.active === true &&
          !wanted.includes(row.divisionId) &&
          seasons.some(season => season === seasonOf(row.divisionId))
      )
    ) {
      conflicts.push({
        kind: 'team',
        id: team.id,
        reason:
          'Choose the division the team plays in, or no division of that season'
      })
      continue
    }
    for (const divisionId of wanted)
      parents.push({
        teamId: team.id,
        divisionId,
        leagueId: divisions.get(divisionId)!.leagueId
      })
  }
  const direct = (kind: 'league' | 'division' | 'team', id: string): boolean =>
    input.directAdmins.some(admin => admin.kind === kind && admin.id === id)
  const leagueAdmin = (id: string | null | undefined): boolean =>
    id != null && direct('league', id)
  const divisionAdmin = (id: string): boolean =>
    direct('division', id) || leagueAdmin(divisions.get(id)?.leagueId)
  const requireAdmin = (
    kind: 'league' | 'division' | 'team',
    id: string,
    covered: boolean
  ): void => {
    if (!covered)
      conflicts.push({ kind, id, reason: 'Assign an active administrator' })
  }
  for (const league of input.leagues)
    requireAdmin('league', league.id, direct('league', league.id))
  for (const division of input.divisions)
    requireAdmin('division', division.id, divisionAdmin(division.id))
  for (const team of input.teams) {
    // A rejected parent decision has no chosen parents to judge coverage by.
    if (
      team.kind === 'external' ||
      conflicts.some(row => row.kind === 'team' && row.id === team.id)
    )
      continue
    const chosen = parents.filter(parent => parent.teamId === team.id)
    // Cutover adopts the selected parent league, or retains a direct league
    // when there are no selected parents. After cutover the direct edge stays.
    const leagueId = chosen.length > 0 ? chosen[0].leagueId : team.leagueId
    requireAdmin(
      'team',
      team.id,
      direct('team', team.id) ||
        leagueAdmin(leagueId) ||
        chosen.some(parent => divisionAdmin(parent.divisionId))
    )
  }
  return { ready: conflicts.length === 0, conflicts, parents, leftDivisions }
}

/** The managed teams that do not play in their division, as they are now. */
async function managedOnly(db: Kysely<Database>): Promise<ManagedOnly[]> {
  const { rows } = await sql<ManagedOnly>`
    select p.team_id as "teamId", p.division_id as "divisionId",
      array(
        select plays.division_id
        from division_teams plays
        join divisions o on o.id = plays.division_id
        where plays.team_id = p.team_id and plays.active
          and o.season_id = d.season_id
        order by plays.division_id
      ) as "playsInDivisionIds"
    from division_team_parents p
    join teams t on t.id = p.team_id
      and t.kind = 'full' and t.merged_into is null
    join divisions d on d.id = p.division_id
    where not exists (
      select 1 from division_teams mine
      where mine.division_id = p.division_id
        and mine.team_id = p.team_id and mine.active
    )
    order by p.team_id, p.division_id`.execute(db)
  return rows
}

/** Cutover is explicit and atomic; ambiguous lineages never get guessed. */
export async function ownershipPreflight(
  db: Kysely<Database>,
  options: { dryRun: boolean; choices?: OwnershipChoice[] }
): Promise<NodeOwnership> {
  return await atomic(db, async trx => {
    const report = await cutOver(trx, options)
    return { ...report, managedOnly: await managedOnly(trx) }
  })
}

async function cutOver(
  db: Kysely<Database>,
  options: { dryRun: boolean; choices?: OwnershipChoice[] }
): Promise<OwnershipReport> {
  return await atomic(db, async trx => {
    await lockKeys(trx, ['creation:ownership-cutover', 'creation:parent-graph'])
    const teams = await trx
      .selectFrom('teams')
      .select(['id', 'kind', 'league_id', 'custodian_id', 'custodian_type'])
      .where('merged_into', 'is', null)
      .execute()
    const divisions = await trx
      .selectFrom('divisions')
      .select(['id', 'league_id', 'season_id'])
      .execute()
    const leagues = await trx.selectFrom('leagues').select(['id']).execute()
    const alreadyReady = await hierarchyReady(trx)
    const memberships = alreadyReady
      ? (
          await trx
            .selectFrom('division_team_parents')
            .select(['team_id', 'division_id'])
            .execute()
        ).map(row => ({ ...row, active: undefined }))
      : await trx
          .selectFrom('division_teams')
          .select(['team_id', 'division_id', 'active'])
          .execute()
    const admins = await trx
      .selectFrom('scope_roles')
      .innerJoin('users', 'users.id', 'scope_roles.user_id')
      .select(['scope_roles.scope_type', 'scope_roles.scope_id'])
      .where('role', '=', 'admin')
      .where('users.login_enabled', '=', true)
      .where('users.disabled_at', 'is', null)
      .where('users.merged_into', 'is', null)
      .execute()
    const owners = await trx
      .selectFrom('memberships')
      .innerJoin('users', 'users.id', 'memberships.user_id')
      .select('team_id')
      .where('role', 'in', ['owner', 'manager'])
      .where('users.login_enabled', '=', true)
      .where('users.disabled_at', 'is', null)
      .where('users.merged_into', 'is', null)
      .execute()
    const report = analyzeOwnership(
      {
        teams: teams.map(team => ({
          id: team.id,
          kind: team.kind,
          leagueId: team.league_id,
          custodianId: team.custodian_id,
          custodianType: team.custodian_type
        })),
        divisions: divisions.map(division => ({
          id: division.id,
          leagueId: division.league_id,
          ...(alreadyReady ? {} : { seasonId: division.season_id })
        })),
        leagues,
        memberships: memberships.map(row => ({
          teamId: row.team_id,
          divisionId: row.division_id,
          active: row.active
        })),
        directAdmins: [
          ...admins.map(row => ({ kind: row.scope_type, id: row.scope_id })),
          ...owners.map(row => ({ kind: 'team' as const, id: row.team_id }))
        ]
      },
      options.choices
    )
    if (options.dryRun || !report.ready) return report
    if (alreadyReady) return { ...report, alreadyApplied: true }
    await lockKeys(
      trx,
      teams.map(team => `group:team:${team.id}`)
    )
    for (const team of teams) {
      const chosen = report.parents.filter(parent => parent.teamId === team.id)
      if (chosen.length === 0) continue
      await trx
        .updateTable('teams')
        .set({ league_id: chosen[0].leagueId })
        .where('id', '=', team.id)
        .execute()
    }
    await withDivisionConflict(async () => {
      await addManagement(trx, report.parents)
    })
    await trx
      .insertInto('system_settings')
      .values({ key: 'creation.hierarchyReady', value: true })
      .onConflict(oc => oc.column('key').doUpdateSet({ value: true }))
      .execute()
    return { ...report, alreadyApplied: false }
  })
}
