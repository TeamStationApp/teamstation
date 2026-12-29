import { isDeepStrictEqual } from 'node:util'

import type { Kysely } from 'kysely'

import { conflict, forbidden, notFound } from '../../common/errors'
import { calendarDateText, type GroupRef } from '../../common/groupCreation'
import {
  groupKey,
  type ParentAction,
  type ParentEffect,
  type ParentPreview,
  startsPlaying
} from '../../common/groupLinks'
import { formatDateRange } from '../../common/seasonTimeFrames'
import type { Actor } from '../auth/sessions'
import { lockKeys } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { noteUnlockedGamesBelow } from '../gameRules/unlockedGames'
import { supersedeDatedRequests } from '../seasons/dates'
import { refuseSeasonConflict } from '../seasons/divisionConflict'
import { groupScopeIds, noteScopeChange } from '../socket/syncRevision'
import {
  effectiveAdminIds,
  leftWithoutAdministrator,
  requireAdministrator
} from './adminGuard'
import {
  addManagement,
  refuseManagementConflict,
  type TeamDivision
} from './participation'
import { canAdminister, currentActor } from './rights'

interface Graph {
  teams: Map<string, { leagueId: string | null; parents: Set<string> }>
  divisions: Map<string, string | null>
  /** The season each division is in, null for none. */
  divisionSeasons: Map<string, string | null>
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
    .select([
      'id',
      'league_id',
      'starts_on',
      'ends_on',
      'timezone',
      'season_id'
    ])
    .execute()
  const leagues = await db.selectFrom('leagues').select('id').execute()
  const seasons = await db
    .selectFrom('seasons')
    .select(['id', 'league_id', 'name', 'starts_on', 'ends_on', 'timezone'])
    .execute()
  const parents = await db
    .selectFrom('division_team_parents')
    .select(['team_id', 'division_id'])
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
    divisionSeasons: new Map(divisions.map(row => [row.id, row.season_id])),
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
const STOPS_PLAYING = 'stopsPlaying'
/** The participations a review says will end, as `expected` holds them. */
function endings(expected: Record<string, string>): string[] {
  return Object.keys(expected)
    .filter(key => key.startsWith(`${STOPS_PLAYING}:`))
    .sort()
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

/** The groups' names, by `groupKey`: one query for each kind. */
async function groupNames(
  db: Kysely<Database>,
  refs: readonly GroupRef[]
): Promise<Map<string, string>> {
  const names = new Map<string, string>()
  for (const [kind, table] of [
    ['league', 'leagues'],
    ['division', 'divisions'],
    ['team', 'teams']
  ] as const) {
    const ids = refs.filter(ref => ref.kind === kind).map(ref => ref.id)
    if (ids.length === 0) continue
    const rows = await db
      .selectFrom(table)
      .select(['id', 'name'])
      .where('id', 'in', ids)
      .execute()
    for (const { id, name } of rows) names.set(groupKey({ kind, id }), name)
  }
  return names
}

/**
 * The season a batch puts a division in as this effect brings it into a
 * league: the one its attach names, or none.
 */
function seasonJoined(
  actions: readonly ParentAction[],
  { child, parent }: ParentEffect
): string | null {
  return (
    actions.find(
      action =>
        action.operation === 'attach' &&
        action.child.id === child.id &&
        action.parent.id === parent.id
    )?.seasonId ?? null
  )
}

/** A batch of parent changes worked out: its preview, and what it means for play. */
interface ParentPlan {
  preview: ParentPreview
  /**
   * The teams and divisions an attach joins, and still does once the whole
   * batch is applied. Each team plays in its division from then on, also
   * where the division managed it before and it did not play.
   */
  managed: TeamDivision[]
  /**
   * The participations that end: the batch takes the team out of the division
   * and attaches it to another of the same season.
   */
  left: TeamDivision[]
}

/**
 * The preview includes every implied removal and adoption, and refuses a
 * batch that would have a team play in two divisions of one season. It
 * writes nothing.
 */
export async function previewParents(
  db: Kysely<Database>,
  actions: ParentAction[]
): Promise<ParentPreview> {
  return (await planParents(db, actions)).preview
}

async function planParents(
  db: Kysely<Database>,
  actions: ParentAction[]
): Promise<ParentPlan> {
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
  /** Each team and division an attach joins, whatever comes after it. */
  const attached = new Map<string, TeamDivision>()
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
          attached.set(`${action.child.id} ${action.parent.id}`, {
            teamId: action.child.id,
            divisionId: action.parent.id
          })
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
  const { managed, left, joined, seasonsChanged } = await planPlay(db, {
    actions,
    effects,
    // Those the team still has once every action is applied, in order.
    managed: [...attached.values()].filter(({ teamId, divisionId }) =>
      proposed.teams.get(teamId)!.parents.has(divisionId)
    ),
    seasons: original.divisionSeasons
  })
  const divisionsAffected = [...affected.values()].filter(
    ref => ref.kind === 'division'
  )
  // Every team and division that starts or stops playing is in the batch.
  const names = await groupNames(db, [
    ...effects.flatMap(effect => [effect.child, effect.parent]),
    ...affected.values()
  ])
  const groupName = (ref: GroupRef): string => names.get(groupKey(ref))!
  const pairNames = (pair: TeamDivision): [team: string, division: string] => [
    groupName({ kind: 'team', id: pair.teamId }),
    groupName({ kind: 'division', id: pair.divisionId })
  ]
  const descriptions = effects.map(
    effect =>
      `${effect.operation === 'detach' ? 'Remove' : 'Add'} ${groupName(effect.parent)} as parent of ${groupName(effect.child)}`
  )
  const plays = [
    ...left.map(pair => {
      const [team, division] = pairNames(pair)
      return `${team} stops playing in ${division}.`
    }),
    ...joined.map(pair => startsPlaying(...pairNames(pair)))
  ]
  const periods = divisionsAffected.map(ref => {
    // One joining a season takes its dates, which accepting gives it.
    const seasonId = joining.get(ref.id)
    if (seasonId != null) {
      const season = original.seasons.get(seasonId)!
      return `${groupName(ref)} takes ${season.name}’s dates: ${formatDateRange(season.startsOn, season.endsOn)} (${season.timezone}).`
    }
    const range = original.ranges.get(ref.id)!
    return `${groupName(ref)} reference time frame: ${formatDateRange(range.startsOn, range.endsOn)} (${range.timezone}).`
  })
  const preview: ParentPreview = {
    actions,
    effects,
    expected: Object.fromEntries(
      [
        ...[...affected].map(([key, ref]) => [key, state(original, ref)]),
        ...seasons,
        ...left.map(({ teamId, divisionId }) => [
          `${STOPS_PLAYING}:${teamId}:${divisionId}`,
          'yes'
        ])
      ].sort(([a], [b]) => a.localeCompare(b))
    ),
    // One line per effect first, in effect order: the app shows exactly
    // `effects.length` leading lines as the changes being decided.
    explanation: [
      ...descriptions,
      ...notes(seasonsChanged.size > 0, plays),
      ...periods
    ]
  }
  return { preview, managed, left }
}

/**
 * What a batch does to who plays where. Refuses one that would have a team
 * play in two divisions of a season.
 */
async function planPlay(
  db: Kysely<Database>,
  batch: {
    actions: readonly ParentAction[]
    effects: readonly ParentEffect[]
    managed: TeamDivision[]
    /** The season each division is in before the batch. */
    seasons: ReadonlyMap<string, string | null>
  }
): Promise<
  Pick<ParentPlan, 'managed' | 'left'> & {
    /** The managed teams that do not play in their division yet. */
    joined: TeamDivision[]
    /** Each division whose league changes, with the season it will have. */
    seasonsChanged: ReadonlyMap<string, string | null>
  }
> {
  const { actions, effects, managed, seasons } = batch
  const seasonsChanged = new Map<string, string | null>()
  for (const effect of effects)
    if (effect.child.kind === 'division') {
      // One that changes leagues has a removal here too: the attach decides.
      if (effect.operation === 'attach')
        seasonsChanged.set(effect.child.id, seasonJoined(actions, effect))
      else if (!seasonsChanged.has(effect.child.id))
        seasonsChanged.set(effect.child.id, null)
    }
  const seasonOf = (divisionId: string): string | null | undefined =>
    seasonsChanged.has(divisionId)
      ? seasonsChanged.get(divisionId)
      : seasons.get(divisionId)
  const playing = await activeDivisions(
    db,
    managed.map(pair => pair.teamId)
  )
  const plays = ({ teamId, divisionId }: TeamDivision): boolean =>
    playing.get(teamId)?.has(divisionId) === true
  // The seasons each team is attached in: leaving a division of one is a move.
  const attachedSeasons = new Set(
    managed.map(pair => `${pair.teamId} ${seasonOf(pair.divisionId) ?? ''}`)
  )
  const left = effects
    .filter(
      effect =>
        effect.parent.kind === 'division' && effect.operation === 'detach'
    )
    .map(effect => ({ teamId: effect.child.id, divisionId: effect.parent.id }))
    .filter(pair => {
      const season = seasonOf(pair.divisionId)
      return (
        season != null &&
        plays(pair) &&
        attachedSeasons.has(`${pair.teamId} ${season}`)
      )
    })
  await refuseManagementConflict(db, managed, {
    leaving: left,
    seasons: seasonsChanged
  })
  return {
    managed,
    left,
    joined: managed.filter(pair => !plays(pair)),
    seasonsChanged
  }
}

const LEAGUE_NOTE =
  'Changing a division’s league clears its umpire requirements, assignments, credits and custom umpire notes.'

/**
 * What a batch leaves as it is, after what it does to who plays where: `plays`,
 * a line for each participation it ends or starts. A batch that does neither
 * says that memberships are preserved.
 */
function notes(leagueChanges: boolean, plays: readonly string[]): string[] {
  if (plays.length > 0)
    return [
      ...(leagueChanges ? [LEAGUE_NOTE] : []),
      ...plays,
      'Rosters, games and results are preserved.'
    ]
  return [
    `${leagueChanges ? LEAGUE_NOTE : 'Only management permissions change.'} Competition memberships, rosters, games and results are preserved.`
  ]
}

/** The divisions each of the teams plays in. */
async function activeDivisions(
  db: Kysely<Database>,
  teamIds: readonly string[]
): Promise<Map<string, Set<string>>> {
  const playing = new Map<string, Set<string>>()
  if (teamIds.length === 0) return playing
  const rows = await db
    .selectFrom('division_teams')
    .select(['team_id', 'division_id'])
    .where('team_id', 'in', teamIds)
    .where('active', '=', true)
    .execute()
  for (const row of rows) {
    const divisions = playing.get(row.team_id) ?? new Set<string>()
    playing.set(row.team_id, divisions.add(row.division_id))
  }
  return playing
}

/**
 * Applies a preview the actors may make. A team that gets a division for its
 * parent plays in it from then on, and one moved between two divisions of a
 * season stops playing in the one it leaves. A division joining a league's season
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
      // What will end is compared below, once these actions are planned again.
      if (kind === STOPS_PLAYING) continue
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
    const {
      preview: current,
      managed,
      left
    } = await planParents(trx, preview.actions)
    // Stored effects keep the order they were stored in: a request from
    // before the rename to divisions sorted a team's league effect first.
    if (
      !isDeepStrictEqual(current.effects, [...preview.effects].sort(byIdentity))
    )
      throw conflict(
        'The affected parent links changed. Review the updated consequences.'
      )
    // Nobody stops playing whom the review did not name, whichever changed
    // since: a division's season, or where a team plays.
    if (
      !isDeepStrictEqual(endings(current.expected), endings(preview.expected))
    )
      throw conflict(
        'Which teams stop playing has changed. Review the updated consequences.'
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
    // Before any division's league or season is written: a team that moves
    // between two divisions of a season never plays in both.
    if (left.length > 0)
      await trx
        .updateTable('division_teams')
        .set({ active: false })
        .where(eb =>
          eb.or(
            left.map(pair =>
              eb.and([
                eb('team_id', '=', pair.teamId),
                eb('division_id', '=', pair.divisionId)
              ])
            )
          )
        )
        .execute()
    for (const pair of left) noteScopeChange(trx, pair)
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
            ? seasonJoined(preview.actions, effect)
            : null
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
    await addManagement(trx, managed)
    // Where each of them plays, or the league above it, decides the rules of
    // its games that are not locked yet.
    await noteUnlockedGamesBelow(
      trx,
      [
        ...new Map(
          [
            ...current.effects.map(({ child }) => child),
            ...[...managed, ...left].map(({ teamId }) => ({
              kind: 'team' as const,
              id: teamId
            }))
          ].map(ref => [groupKey(ref), ref])
        ).values()
      ],
      at
    )
    // A group administered only through a parent loses it with that link.
    for (const ref of administered)
      await requireAdministrator(trx, ref, leftWithoutAdministrator(ref.kind))
    // Who sees which team moved: told to those who see either side.
    for (const effect of current.effects)
      noteScopeChange(trx, {
        ...groupScopeIds(effect.parent.kind, effect.parent.id),
        ...groupScopeIds(effect.child.kind, effect.child.id)
      })
  }
  await atomic(db, run)
}
