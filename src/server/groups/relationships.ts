import { isDeepStrictEqual } from 'node:util'

import type { Kysely } from 'kysely'

import { conflict, forbidden, notFound } from '../../common/errors'
import { calendarDateText, type GroupRef } from '../../common/groupCreation'
import {
  groupKey,
  type ParentAction,
  type ParentEffect,
  type ParentPreview
} from '../../common/groupLinks'
import { formatDateRange } from '../../common/seasonTimeFrames'
import type { Actor } from '../auth/sessions'
import { lockKeys } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { supersedeDatedRequests } from '../seasons/dates'
import { refuseSeasonConflict } from '../seasons/divisionConflict'
import { groupScopeIds, noteScopeChange } from '../socket/syncRevision'
import { effectiveAdminIds, requireAdministrator } from './adminGuard'
import { canAdminister, currentActor } from './rights'

interface Graph {
  teams: Map<string, { leagueId: string | null; parents: Set<string> }>
  divisions: Map<string, string | null>
  ranges: Map<
    string,
    { startsOn: string | null; endsOn: string | null; timezone: string }
  >
  leagues: Set<string>
  /** Each season: its league, and the dates a division joining it takes. */
  seasons: Map<
    string,
    {
      leagueId: string
      name: string
      startsOn: string | null
      endsOn: string | null
      timezone: string
    }
  >
}
async function graph(db: Kysely<Database>): Promise<Graph> {
  const teams = await db
    .selectFrom('teams')
    .select(['id', 'league_id'])
    .where('kind', '=', 'full')
    .where('merged_into', 'is', null)
    .execute()
  const divisions = await db
    .selectFrom('divisions')
    .select(['id', 'league_id', 'starts_on', 'ends_on', 'timezone'])
    .execute()
  const leagues = await db.selectFrom('leagues').select('id').execute()
  const seasons = await db
    .selectFrom('seasons')
    .select(['id', 'league_id', 'name', 'starts_on', 'ends_on', 'timezone'])
    .execute()
  const parents = await db
    .selectFrom('division_team_parents')
    .innerJoin('teams', 'teams.id', 'division_team_parents.team_id')
    .select(['team_id', 'division_id'])
    .where('teams.kind', '=', 'full')
    .execute()
  return {
    teams: new Map(
      teams.map(row => [
        row.id,
        {
          leagueId: row.league_id,
          parents: new Set(
            parents
              .filter(edge => edge.team_id === row.id)
              .map(edge => edge.division_id)
          )
        }
      ])
    ),
    divisions: new Map(divisions.map(row => [row.id, row.league_id])),
    ranges: new Map(
      divisions.map(row => [
        row.id,
        {
          startsOn: calendarDateText(row.starts_on),
          endsOn: calendarDateText(row.ends_on),
          timezone: row.timezone
        }
      ])
    ),
    leagues: new Set(leagues.map(row => row.id)),
    seasons: new Map(
      seasons.map(row => [
        row.id,
        {
          leagueId: row.league_id,
          name: row.name,
          startsOn: calendarDateText(row.starts_on),
          endsOn: calendarDateText(row.ends_on),
          timezone: row.timezone
        }
      ])
    )
  }
}
/**
 * A season a division joins, as a preview holds it: its league and the dates
 * the division takes. Undefined once it is deleted.
 */
function seasonState(value: Graph, id: string): string | undefined {
  const season = value.seasons.get(id)
  return season == null
    ? undefined
    : JSON.stringify([
        season.leagueId,
        season.startsOn,
        season.endsOn,
        season.timezone
      ])
}
function state(value: Graph, ref: GroupRef): string {
  if (ref.kind === 'team') {
    const team = value.teams.get(ref.id)
    if (team == null) throw notFound()
    return JSON.stringify([team.leagueId, [...team.parents].sort()])
  }
  if (ref.kind === 'division') {
    if (!value.divisions.has(ref.id)) throw notFound()
    return JSON.stringify([
      value.divisions.get(ref.id),
      value.ranges.get(ref.id)
    ])
  }
  if (!value.leagues.has(ref.id)) throw notFound()
  return 'league'
}
function validate(value: Graph): void {
  for (const team of value.teams.values()) {
    if (team.parents.size > 1 && team.leagueId == null)
      throw conflict(
        'Two or more parent divisions must share a league. Attach both divisions to one league in an explicit batch.'
      )
    for (const divisionId of team.parents)
      if (value.divisions.get(divisionId) !== team.leagueId)
        throw conflict(
          'Every parent division must have the same league as its team. Review a consistent batch or use competition membership.'
        )
  }
}

/** Preview effects sort by identity, so consent terms are stable. */
function byIdentity(a: ParentEffect, b: ParentEffect): number {
  return `${groupKey(a.child)}:${groupKey(a.parent)}:${a.operation}`.localeCompare(
    `${groupKey(b.child)}:${groupKey(b.parent)}:${b.operation}`
  )
}

/** Preview includes every implied removal/adoption; no competition or game table is touched. */
export async function previewParents(
  db: Kysely<Database>,
  actions: ParentAction[]
): Promise<ParentPreview> {
  const original = await graph(db)
  // A copy, never a second read: a group made between two reads would be in
  // one and not the other.
  const proposed = structuredClone(original)
  const affected = new Map<string, GroupRef>()
  // A season a division joins, held at its league and its dates: deleted,
  // moved or dated otherwise before the apply, the preview no longer stands.
  const seasons = new Map<string, string>()
  /** Each division joining a season here, with that season's id. */
  const joining = new Map<string, string>()
  for (const action of actions) {
    state(original, action.child)
    state(original, action.parent)
    affected.set(groupKey(action.child), action.child)
    affected.set(groupKey(action.parent), action.parent)
    if (action.seasonId != null) {
      const season = original.seasons.get(action.seasonId)
      if (season == null) throw notFound('Choose a season of this league')
      if (season.leagueId !== action.parent.id)
        throw conflict('That season belongs to another league')
      seasons.set(
        `season:${action.seasonId}`,
        seasonState(original, action.seasonId)!
      )
      joining.set(action.child.id, action.seasonId)
    }
    if (action.child.kind === 'division') {
      const before = proposed.divisions.get(action.child.id)!
      if (action.operation === 'attach') {
        if (before != null && before !== action.parent.id)
          throw conflict(
            'Break the current league relationship before moving this division'
          )
        proposed.divisions.set(action.child.id, action.parent.id)
        for (const [id, team] of proposed.teams)
          if (team.parents.has(action.child.id)) {
            affected.set(`team:${id}`, { kind: 'team', id })
            team.leagueId ??= action.parent.id
            for (const divisionId of team.parents)
              affected.set(`division:${divisionId}`, {
                kind: 'division',
                id: divisionId
              })
          }
      } else if (before === action.parent.id) {
        proposed.divisions.set(action.child.id, null)
        for (const [id, team] of proposed.teams)
          if (team.parents.has(action.child.id) && team.leagueId != null) {
            team.parents.delete(action.child.id)
            affected.set(`team:${id}`, { kind: 'team', id })
          }
      }
    } else {
      const team = proposed.teams.get(action.child.id)!
      if (action.parent.kind === 'division') {
        if (action.operation === 'attach') {
          const league = proposed.divisions.get(action.parent.id)!
          team.leagueId ??= league
          team.parents.add(action.parent.id)
        } else team.parents.delete(action.parent.id)
      } else if (action.operation === 'attach') {
        if (team.leagueId != null && team.leagueId !== action.parent.id)
          throw conflict(
            'Break the current league relationship before moving this team'
          )
        team.leagueId = action.parent.id
      } else if (team.leagueId === action.parent.id) {
        team.leagueId = null
        for (const divisionId of [...team.parents])
          if (proposed.divisions.get(divisionId) != null) {
            team.parents.delete(divisionId)
            affected.set(`division:${divisionId}`, {
              kind: 'division',
              id: divisionId
            })
          }
      }
      for (const divisionId of team.parents)
        affected.set(`division:${divisionId}`, {
          kind: 'division',
          id: divisionId
        })
    }
  }
  validate(proposed)
  const effects: ParentEffect[] = []
  const diff = (
    child: GroupRef,
    before: Set<string>,
    after: Set<string>,
    parentKind: 'league' | 'division'
  ): void => {
    for (const id of before)
      if (!after.has(id))
        effects.push({
          child,
          parent: { kind: parentKind, id },
          operation: 'detach'
        })
    for (const id of after)
      if (!before.has(id))
        effects.push({
          child,
          parent: { kind: parentKind, id },
          operation: 'attach'
        })
  }
  for (const [id, team] of proposed.teams) {
    const before = original.teams.get(id)!
    diff({ kind: 'team', id }, before.parents, team.parents, 'division')
    diff(
      { kind: 'team', id },
      new Set(before.leagueId == null ? [] : [before.leagueId]),
      new Set(team.leagueId == null ? [] : [team.leagueId]),
      'league'
    )
  }
  for (const [id, league] of proposed.divisions) {
    const before = original.divisions.get(id)!
    diff(
      { kind: 'division', id },
      new Set(before == null ? [] : [before]),
      new Set(league == null ? [] : [league]),
      'league'
    )
  }
  effects.sort(byIdentity)
  const groupName = async (ref: GroupRef): Promise<string> =>
    (
      await db
        .selectFrom(
          ref.kind === 'league'
            ? 'leagues'
            : ref.kind === 'division'
              ? 'divisions'
              : 'teams'
        )
        .select('name')
        .where('id', '=', ref.id)
        .executeTakeFirstOrThrow()
    ).name
  const descriptions = await Promise.all(
    effects.map(
      async effect =>
        `${effect.operation === 'detach' ? 'Remove' : 'Add'} ${await groupName(effect.parent)} as parent of ${await groupName(effect.child)}`
    )
  )
  const periods = await Promise.all(
    [...affected.values()]
      .filter(ref => ref.kind === 'division')
      .map(async ref => {
        // One joining a season takes its dates, which accepting gives it.
        const seasonId = joining.get(ref.id)
        if (seasonId != null) {
          const season = original.seasons.get(seasonId)!
          return `${await groupName(ref)} takes ${season.name}’s dates: ${formatDateRange(season.startsOn, season.endsOn)} (${season.timezone}).`
        }
        const range = original.ranges.get(ref.id)!
        return `${await groupName(ref)} reference time frame: ${formatDateRange(range.startsOn, range.endsOn)} (${range.timezone}).`
      })
  )
  return {
    actions,
    effects,
    expected: Object.fromEntries(
      [
        ...[...affected].map(([key, ref]) => [key, state(original, ref)]),
        ...seasons
      ].sort(([a], [b]) => a.localeCompare(b))
    ),
    // One line per effect first, in effect order: the app shows exactly
    // `effects.length` leading lines as the changes being decided.
    explanation: [
      ...descriptions,
      ...(effects.some(
        effect =>
          effect.child.kind === 'division' && effect.parent.kind === 'league'
      )
        ? [
            'Changing a division’s league clears its umpire requirements, assignments, credits and custom umpire notes. Competition memberships, rosters, games and results are preserved.'
          ]
        : [
            'Only management permissions change. Competition memberships, rosters, games and results are preserved.'
          ]),
      ...periods
    ]
  }
}

/**
 * Applies a preview the actors may make. A division joining a league's season
 * takes the season's dates, and the pending requests that carried its old
 * ones are superseded `at` the caller's time.
 */
export async function applyParents(
  db: Kysely<Database>,
  actors: Actor[],
  preview: ParentPreview,
  at: Date = new Date()
): Promise<void> {
  const run = async (trx: Kysely<Database>): Promise<void> => {
    await lockKeys(trx as Parameters<typeof lockKeys>[0], [
      'creation:parent-graph'
    ])
    const now = await graph(trx)
    for (const [key, expected] of Object.entries(preview.expected)) {
      const [kind, ...rest] = key.split(':')
      const id = rest.join(':')
      if (
        (kind === 'season'
          ? seasonState(now, id)
          : state(now, { kind: kind as GroupRef['kind'], id })) !== expected
      )
        throw conflict(
          'The parent relationships changed. Review a fresh invitation or preview.'
        )
    }
    const fresh = await Promise.all(
      actors.map(async actor => await currentActor(trx, actor))
    )
    for (const action of preview.actions) {
      const childRights = await Promise.all(
        fresh.map(async actor => await canAdminister(trx, actor, action.child))
      )
      const parentRights = await Promise.all(
        fresh.map(async actor => await canAdminister(trx, actor, action.parent))
      )
      if (
        action.operation === 'attach'
          ? !childRights.some(Boolean) || !parentRights.some(Boolean)
          : !childRights.some(Boolean) && !parentRights.some(Boolean)
      )
        throw forbidden(
          'This relationship needs current administrator authorization on its required sides'
        )
    }
    const current = await previewParents(trx, preview.actions)
    // Stored effects keep the order they were stored in: a request from
    // before the rename to divisions sorted a team's league effect first.
    if (
      !isDeepStrictEqual(current.effects, [...preview.effects].sort(byIdentity))
    )
      throw conflict(
        'The affected parent links changed. Review the updated consequences.'
      )
    const affected = new Map<string, GroupRef>()
    for (const effect of current.effects) {
      affected.set(groupKey(effect.child), effect.child)
      if (effect.child.kind === 'division')
        for (const [id, team] of now.teams)
          if (team.parents.has(effect.child.id)) {
            const ref = { kind: 'team' as const, id }
            affected.set(groupKey(ref), ref)
          }
    }
    const administered: GroupRef[] = []
    for (const ref of affected.values())
      if ((await effectiveAdminIds(trx, ref)).length > 0) administered.push(ref)
    for (const effect of current.effects.filter(
      effect =>
        effect.parent.kind === 'division' && effect.operation === 'detach'
    ))
      await trx
        .deleteFrom('division_team_parents')
        .where('team_id', '=', effect.child.id)
        .where('division_id', '=', effect.parent.id)
        .execute()
    // Preview effects sort by identity for stable consent terms. Apply league
    // removals before additions regardless of those identities' sort order.
    for (const operation of ['detach', 'attach'] as const)
      for (const effect of current.effects.filter(
        effect =>
          effect.parent.kind === 'league' && effect.operation === operation
      )) {
        if (effect.child.kind === 'division') {
          // Levels and certifications belong to the old league. Drop those
          // links before its administrators lose authority over this division.
          await trx
            .deleteFrom('game_umpire_notes')
            .where(
              'game_id',
              'in',
              trx
                .selectFrom('games')
                .select('id')
                .where('division_id', '=', effect.child.id)
            )
            .execute()
          await trx
            .deleteFrom('umpire_assignments')
            .where(
              'game_id',
              'in',
              trx
                .selectFrom('games')
                .select('id')
                .where('division_id', '=', effect.child.id)
            )
            .execute()
          await trx
            .deleteFrom('division_umpire_requirements')
            .where('division_id', '=', effect.child.id)
            .execute()
          // Its place in the old league's division order goes too: in the
          // new league's it comes after the divisions with a position, by
          // start date, newest first.
          await trx
            .deleteFrom('division_umpire_priorities')
            .where('division_id', '=', effect.child.id)
            .execute()
          const games = await trx
            .selectFrom('games')
            .select('id')
            .where('division_id', '=', effect.child.id)
            .execute()
          for (const game of games) noteScopeChange(trx, { gameId: game.id })
        }
        const seasonId =
          operation === 'attach' && effect.child.kind === 'division'
            ? preview.actions.find(
                action =>
                  action.operation === 'attach' &&
                  action.child.id === effect.child.id &&
                  action.parent.id === effect.parent.id
              )?.seasonId
            : undefined
        if (seasonId != null) {
          // Into a season the league already has: its league and its season
          // in one write, which gives it the season's dates.
          await refuseSeasonConflict(trx, effect.child.id, seasonId)
          const before = now.ranges.get(effect.child.id)!
          const after = await trx
            .updateTable('divisions')
            .set({ league_id: effect.parent.id, season_id: seasonId })
            .where('id', '=', effect.child.id)
            .returning(['starts_on', 'ends_on', 'timezone'])
            .executeTakeFirstOrThrow()
          if (
            calendarDateText(after.starts_on) !== before.startsOn ||
            calendarDateText(after.ends_on) !== before.endsOn ||
            after.timezone !== before.timezone
          )
            await supersedeDatedRequests(trx, [effect.child.id], at)
          continue
        }
        const table = effect.child.kind === 'team' ? 'teams' : 'divisions'
        await trx
          .updateTable(table)
          .set({ league_id: operation === 'attach' ? effect.parent.id : null })
          .where('id', '=', effect.child.id)
          .execute()
      }
    for (const effect of current.effects.filter(
      effect =>
        effect.parent.kind === 'division' && effect.operation === 'attach'
    ))
      await trx
        .insertInto('division_team_parents')
        .values({ team_id: effect.child.id, division_id: effect.parent.id })
        .onConflict(oc => oc.columns(['division_id', 'team_id']).doNothing())
        .execute()
    // A group administered only through a parent loses it with that link.
    for (const ref of administered)
      await requireAdministrator(
        trx,
        ref,
        `This change leaves the ${ref.kind} with no administrator, because its parent link carried their authority. Add a direct administrator to the ${ref.kind} first.`
      )
    // Who sees which team moved: told to those who see either side.
    for (const effect of current.effects)
      noteScopeChange(trx, {
        ...groupScopeIds(effect.parent.kind, effect.parent.id),
        ...groupScopeIds(effect.child.kind, effect.child.id)
      })
  }
  await atomic(db, run)
}
