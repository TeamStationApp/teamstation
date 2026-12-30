import { createHash } from 'node:crypto'

import { type Kysely, type Selectable, sql } from 'kysely'

import { badRequest, conflict } from '../../common/errors'
import type { GameRequestTerms } from '../../common/gameApprovals'
import { namedTeamIds } from '../../common/openSides'
import type { ClearReview, ClearSelection } from '../../common/scheduleClearing'
import { adminScopes } from '../access'
import type { Actor } from '../auth/sessions'
import { anyOf } from '../db/anyOf'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { withRolesRead } from '../db/readOnce'
import { runsOf } from '../db/runs'
import { settlePlaceholders } from '../games/openSides'
import { type Clock, realClock } from '../groups/requests'
import { canScheduleFor } from '../groups/rights'
import { divisionGameConsent } from '../schedule/divisionGameConsent'
import {
  approvingTeams,
  canWithdrawGameRequest
} from '../schedule/gameApprovals'
import {
  noteProposalScheduleScopes,
  requestedSides
} from '../schedule/supersedeGameRequests'
import { divisionRows } from '../scheduler/setup'
import { noteScopeChange } from '../socket/syncRevision'
import { refreshFieldWarnings } from '../venues/fieldWarnings'
import { cancelAsRescheduled, type Tallies, tally } from './cancel'
import { lockLeaguesForWrite } from './previews'
import { resolveListed } from './publish'
import { markSchedulesChanged } from './scheduleChanges'

type Db = Kysely<Database>

/** Whether the actor schedules for a named team of the game; an open side has none. */
async function schedulesNamedTeam(
  trx: Db,
  actor: Actor,
  game: { home_team_id: string | null; away_team_id: string | null }
): Promise<boolean> {
  for (const id of namedTeamIds(game.home_team_id, game.away_team_id))
    if (await canScheduleFor(trx, actor, { kind: 'team', id })) return true
  return false
}

/** A crossover that is not this person's to clear, and the other league. */
interface Left {
  id: string
  leagueName: string
}

/**
 * The chosen divisions' games in the range, and their proposals still waiting,
 * a crossover filed in another division for its away team here included, and
 * what the person may clear of them. A crossover on the schedule with a league
 * they do not administer is left. A waiting request their own side sent or
 * already accepted is withdrawn, whichever league it is with or filed it:
 * anyone may take their side's word back without approval
 * (`canWithdrawGameRequest`), and it would otherwise put a game on the schedule
 * just cleared. Any other waiting one with such a league is left.
 */
async function selectedGames(
  trx: Db,
  choice: ClearSelection,
  actor: Actor,
  now: Date
): Promise<{
  games: Array<{
    id: string
    division_id: string | null
    cross_division_id: string | null
  }>
  upcoming: string[]
  left: Left[]
  leftRequests: Left[]
  requests: Array<
    Pick<
      Selectable<Database['group_requests']>,
      'id' | 'held' | 'kind' | 'terms'
    > & { proposal_division_id: string | null }
  >
}> {
  const games = await trx
    .selectFrom('games')
    .innerJoin('divisions', 'divisions.id', 'games.division_id')
    // A crossover's other division: the one that was not chosen.
    .leftJoin('divisions as other_division', join =>
      join.on(
        'other_division.id',
        '=',
        sql<string>`case when games.division_id in (${sql.join(choice.divisionIds)}) then games.cross_division_id else games.division_id end`
      )
    )
    .leftJoin(
      'leagues as other_league',
      'other_league.id',
      'other_division.league_id'
    )
    .select([
      'games.id',
      'games.division_id',
      'games.cross_division_id',
      'games.start_at',
      'games.status',
      'games.home_team_id',
      'games.away_team_id',
      'other_division.league_id as other_league_id',
      'other_league.name as other_league_name'
    ])
    .where(eb =>
      eb.or([
        eb('games.division_id', 'in', choice.divisionIds),
        eb('games.cross_division_id', 'in', choice.divisionIds)
      ])
    )
    .where('games.status', '!=', 'cancelled')
    .where(
      sql<boolean>`(games.start_at at time zone coalesce(games.timezone,divisions.timezone,'UTC'))::date between ${choice.from}::date and ${choice.until}::date`
    )
    .orderBy('games.id')
    .forNoKeyUpdate('games')
    .execute()
  // Read once, and only for a crossover, whichever league filed it.
  let scopes: Awaited<ReturnType<typeof adminScopes>> | undefined
  const administers = async (leagueId: string): Promise<boolean> => {
    scopes ??= await adminScopes(trx, actor.userId, actor.isAdmin)
    return scopes.isAdmin || scopes.leagueIds.has(leagueId)
  }
  const left: Left[] = []
  const upcoming = await withRolesRead(trx, async () => {
    const ids: string[] = []
    for (const game of games) {
      if (game.status !== 'scheduled' || game.start_at <= now) continue
      if (
        game.other_league_id != null &&
        !(await administers(game.other_league_id))
      ) {
        left.push({ id: game.id, leagueName: game.other_league_name ?? '' })
        continue
      }
      const sides = {
        divisionId: game.division_id,
        crossDivisionId: game.cross_division_id,
        homeTeamId: game.home_team_id,
        awayTeamId: game.away_team_id
      }
      if (
        (await divisionGameConsent(trx, actor, sides)) ||
        (await schedulesNamedTeam(trx, actor, game))
      )
        ids.push(game.id)
    }
    return ids
  })
  const candidates = await trx
    .selectFrom('group_requests')
    .select([
      'id',
      'game_id',
      'sender_id',
      'sender_scope_type',
      'sender_scope_id',
      'held',
      'kind',
      'terms',
      sql<string | null>`terms->'game'->>'divisionId'`.as(
        'proposal_division_id'
      ),
      sql<string | null>`terms->>'crossDivisionId'`.as(
        'proposal_cross_division_id'
      )
    ])
    .where('kind', 'in', ['game', 'gameChange'])
    .where('status', '=', 'pending')
    // A sent request past its expiry is over, though still stored as pending.
    // A held one gets its seven days when it is sent, so its expiry says nothing.
    .where(eb => eb.or([eb('held', '=', true), eb('expires_at', '>', now)]))
    .where(eb =>
      eb.or([
        eb.and([
          eb('kind', '=', 'game'),
          eb.or([
            eb(
              sql<string>`terms->'game'->>'divisionId'`,
              'in',
              choice.divisionIds
            ),
            eb(sql<string>`terms->>'crossDivisionId'`, 'in', choice.divisionIds)
          ]),
          sql<boolean>`((terms->'game'->>'startAt')::timestamptz at time zone coalesce(terms->'game'->>'timezone',(select timezone from divisions where id=terms->'game'->>'divisionId'),'UTC'))::date between ${choice.from}::date and ${choice.until}::date`
        ]),
        ...(upcoming.length === 0 ? [] : [eb('game_id', '=', anyOf(upcoming))])
      ])
    )
    .orderBy('id')
    .forNoKeyUpdate()
    .execute()

  const clearing = new Set(upcoming)
  const clearsWithGame = (request: { game_id: string | null }): boolean =>
    request.game_id != null && clearing.has(request.game_id)
  const chosen = new Set(choice.divisionIds)
  /** A waiting crossover's other division: the one that was not chosen. */
  const otherOf = (request: (typeof candidates)[number]): string | null => {
    const home = request.proposal_division_id
    return home != null && chosen.has(home)
      ? request.proposal_cross_division_id
      : home
  }
  const otherIds = new Set(
    candidates.flatMap(request => {
      const other = otherOf(request)
      return clearsWithGame(request) || other == null || chosen.has(other)
        ? []
        : [other]
    })
  )
  const others = new Map(
    otherIds.size === 0
      ? []
      : (
          await trx
            .selectFrom('divisions')
            .innerJoin('leagues', 'leagues.id', 'divisions.league_id')
            .select(['divisions.id', 'leagues.id as league_id', 'leagues.name'])
            .where('divisions.id', 'in', [...otherIds])
            .execute()
        ).map(other => [other.id, other] as const)
  )
  const leftGames = new Set(left.map(game => game.id))
  const leftRequests: Left[] = []
  // Read once for them all, and only when one has to be asked about.
  let approved: Promise<Map<string, string[]>> | undefined
  const approvals = async (): Promise<Map<string, string[]>> =>
    await (approved ??= approvingTeams(
      trx,
      candidates.filter(each => !clearsWithGame(each)).map(({ id }) => id)
    ))
  const requests = await withRolesRead(trx, async () => {
    const allowed = []
    for (const request of candidates) {
      if (
        clearsWithGame(request) ||
        (await canWithdrawGameRequest(trx, actor, request, approvals))
      ) {
        allowed.push(request)
        continue
      }
      const other = others.get(otherOf(request) ?? '')
      if (
        other != null &&
        !(await administers(other.league_id)) &&
        // A change to a game that is left is counted with the game.
        (request.game_id == null || !leftGames.has(request.game_id))
      )
        leftRequests.push({ id: request.id, leagueName: other.name })
    }
    return allowed
  })
  return { games, upcoming, left, leftRequests, requests }
}

async function selectedPractices(
  trx: Db,
  choice: ClearSelection,
  actor: Actor
): Promise<{
  practices: Array<
    Pick<
      Selectable<Database['team_events']>,
      'id' | 'team_id' | 'field_id' | 'division_id'
    >
  >
  manageable: Set<string>
}> {
  const inRange = await trx
    .selectFrom('team_events')
    .select(['id', 'team_id', 'field_id', 'division_id'])
    .where('event_type', '=', 'practice')
    .where(eb =>
      eb.or([
        eb('division_id', 'in', choice.divisionIds),
        eb.and([
          eb('division_id', 'is', null),
          eb(
            'team_id',
            'in',
            trx
              .selectFrom('division_teams')
              .select('team_id')
              .where('division_id', 'in', choice.divisionIds)
              .where('active', '=', true)
          )
        ])
      ])
    )
    .where(
      sql<boolean>`(start_at at time zone timezone)::date between ${choice.from}::date and ${choice.until}::date`
    )
    .orderBy('id')
    .forNoKeyUpdate()
    .execute()
  const manualTeams = new Set(
    inRange.filter(p => p.division_id == null).map(p => p.team_id)
  )
  const manageable = await withRolesRead(trx, async () => {
    const allowed = new Set<string>()
    for (const id of manualTeams)
      if (await canScheduleFor(trx, actor, { kind: 'team', id }))
        allowed.add(id)
    return allowed
  })
  const practices = inRange.filter(
    p => p.division_id != null || manageable.has(p.team_id)
  )
  return { practices, manageable }
}

/** Count or clear the chosen divisions using the calendar day at the event. */
export async function clearSchedule(
  db: Db,
  actor: Actor,
  leagueId: string,
  choice: ClearSelection,
  reviewed: string | undefined,
  clock: Clock = realClock
): Promise<ClearReview> {
  return await atomic(db, async trx => {
    await lockLeaguesForWrite(trx, actor, [leagueId])
    const divisions = await divisionRows(trx, choice.divisionIds)
    if (
      divisions.length !== choice.divisionIds.length ||
      divisions.some(s => s.league_id !== leagueId)
    )
      throw badRequest('Choose divisions of this league')

    const now = clock.now()
    const { games, upcoming, left, leftRequests, requests } = choice.games
      ? await selectedGames(trx, choice, actor, now)
      : { games: [], upcoming: [], left: [], leftRequests: [], requests: [] }
    const leftBehind = [...left, ...leftRequests]
    const { practices, manageable } = choice.practices
      ? await selectedPractices(trx, choice, actor)
      : { practices: [], manageable: new Set<string>() }
    const requestIds = requests.map(r => r.id)
    const practiceIds = practices.map(r => r.id)
    // Each selection is ordered by id under row locks. Compare identities as
    // well as counts, so replacing one practice or pending move needs a review.
    const reviewToken = createHash('sha256')
      .update(
        JSON.stringify([
          leagueId,
          actor.userId,
          [...choice.divisionIds].sort(),
          choice.from,
          choice.until,
          choice.games,
          choice.practices,
          games.map(g => g.id),
          upcoming,
          leftBehind.map(g => g.id),
          requestIds,
          practiceIds
        ])
      )
      .digest('hex')
    const counts: ClearReview = {
      games: {
        cleared: upcoming.length,
        kept: games.length - upcoming.length - left.length
      },
      practices: { deleted: practices.length },
      pendingRequests: requests.length,
      interleagueLeft: {
        games: leftBehind.length,
        leagueNames: [
          ...new Set(leftBehind.map(game => game.leagueName))
        ].sort()
      },
      reviewToken
    }
    if (reviewed === undefined) return counts
    if (reviewed !== reviewToken)
      throw conflict(
        'The schedule changed. Review the clearing again before confirming.'
      )
    const changedDivisions = new Set<string>()
    const affectedFields = new Set<string>()
    const affectedGames = new Set<string>()
    if (choice.games) {
      const tallies: Tallies = new Map()
      const removed = await cancelAsRescheduled(
        trx,
        upcoming,
        clock,
        actor.userId,
        tallies,
        'cleared'
      )
      const removedIds = new Set(removed)
      for (const game of games)
        if (removedIds.has(game.id))
          for (const id of [game.division_id, game.cross_division_id])
            if (id != null) changedDivisions.add(id)
      for (const request of requests) {
        if (request.kind === 'game') {
          const terms = request.terms as GameRequestTerms
          if (!request.held) {
            noteProposalScheduleScopes(trx, terms)
            if (
              terms.game.status !== 'cancelled' &&
              terms.game.divisionId != null
            ) {
              const { homeTeamId, awayTeamId, divisionId } = terms.game
              if (homeTeamId != null) tally(tallies, homeTeamId, divisionId)
              if (awayTeamId != null)
                tally(tallies, awayTeamId, terms.crossDivisionId ?? divisionId)
            }
          }
          if (terms.game.fieldId != null) affectedFields.add(terms.game.fieldId)
          if (terms.previous?.fieldId != null)
            affectedFields.add(terms.previous.fieldId)
          if (terms.gameId != null) affectedGames.add(terms.gameId)
          // A crossover's two divisions both lose it, as with a game.
          for (const id of [terms.game.divisionId, terms.crossDivisionId])
            if (id != null) changedDivisions.add(id)
        }
      }
      // A visitor whose last game or proposal was cleared still needs its next summary.
      const recipients = [...tallies].flatMap(([teamId, tally]) =>
        [...tally.divisionIds].map(divisionId => ({
          division_id: divisionId,
          team_id: teamId
        }))
      )
      for (const run of runsOf(recipients))
        await trx
          .insertInto('pending_schedule_summary_teams')
          .values(run)
          .onConflict(oc => oc.columns(['division_id', 'team_id']).doNothing())
          .execute()
      counts.games.cleared = removed.length
      if (removed.length > 0)
        await trx
          .deleteFrom('umpire_assignments')
          .where('game_id', '=', anyOf(removed))
          .execute()
      if (requestIds.length > 0)
        await trx
          .updateTable('group_requests')
          .set({
            status: 'superseded',
            resolved_at: now,
            resolved_by: actor.userId
          })
          .where('id', '=', anyOf(requestIds))
          .where('status', '=', 'pending')
          .execute()
      await settlePlaceholders(trx, requestedSides(requests), clock)
      if (removed.length > 0 || requestIds.length > 0) {
        const listed = await trx
          .selectFrom('schedule_preview_games')
          .select(['preview_id', 'game_key'])
          .where('resolved_at', 'is', null)
          .where(eb =>
            eb.or([
              ...(removed.length === 0
                ? []
                : [eb('game_id', '=', anyOf(removed))]),
              ...(requestIds.length === 0
                ? []
                : [eb('request_id', '=', anyOf(requestIds))])
            ])
          )
          .execute()
        await resolveListed(
          trx,
          listed.map(r => ({ previewId: r.preview_id, gameKey: r.game_key })),
          clock
        )
      }
    }
    if (practices.length > 0) {
      await trx
        .deleteFrom('team_events')
        .where('id', '=', anyOf(practiceIds))
        .execute()
      // A team that left the division still needs its next summary once its last practice goes.
      const recipients = new Map<
        string,
        { division_id: string; team_id: string }
      >()
      for (const { division_id: divisionId, team_id: teamId } of practices)
        if (divisionId != null) {
          changedDivisions.add(divisionId)
          recipients.set(divisionId + ' ' + teamId, {
            division_id: divisionId,
            team_id: teamId
          })
        }
      for (const run of runsOf([...recipients.values()]))
        await trx
          .insertInto('pending_schedule_summary_teams')
          .values(run)
          .onConflict(oc => oc.columns(['division_id', 'team_id']).doNothing())
          .execute()
      if (manageable.size > 0) {
        const memberships = await trx
          .selectFrom('division_teams')
          .select('division_id')
          .distinct()
          .where('team_id', '=', anyOf([...manageable]))
          .where('active', '=', true)
          .where('division_id', 'in', choice.divisionIds)
          .execute()
        for (const membership of memberships)
          changedDivisions.add(membership.division_id)
      }
      for (const practice of practices)
        if (practice.field_id != null) affectedFields.add(practice.field_id)
      for (const teamId of new Set(practices.map(p => p.team_id)))
        noteScopeChange(trx, { teamId })
    }
    if (affectedFields.size > 0 || affectedGames.size > 0)
      await refreshFieldWarnings(
        trx,
        [...affectedFields],
        clock,
        [...affectedGames],
        'ignore'
      )
    await markSchedulesChanged(trx, changedDivisions, now)
    return counts
  })
}
