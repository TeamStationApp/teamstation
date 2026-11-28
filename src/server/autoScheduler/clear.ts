import { createHash } from 'node:crypto'

import { type Kysely, type Selectable, sql } from 'kysely'

import { badRequest, conflict } from '../../common/errors'
import type { GameRequestTerms } from '../../common/gameApprovals'
import { namedTeamIds } from '../../common/openSides'
import type { ClearReview, ClearSelection } from '../../common/scheduleClearing'
import type { Actor } from '../auth/sessions'
import { anyOf } from '../db/anyOf'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { withRolesRead } from '../db/readOnce'
import { runsOf } from '../db/runs'
import { type Clock, realClock } from '../groups/requests'
import { canScheduleFor } from '../groups/rights'
import { canWithdrawGameRequest } from '../schedule/gameApprovals'
import { seasonGameConsent } from '../schedule/seasonGameConsent'
import { noteProposalScheduleScopes } from '../schedule/supersedeGameRequests'
import { seasonRows } from '../scheduler/setup'
import { noteScopeChange } from '../socket/syncRevision'
import { refreshFieldWarnings } from '../venues/fieldWarnings'
import { cancelAsRescheduled, type Tallies, tally } from './cancel'
import { lockScheduleForWrite } from './previews'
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

async function selectedGames(
  trx: Db,
  choice: ClearSelection,
  actor: Actor,
  now: Date
): Promise<{
  games: Array<{ id: string; season_id: string | null }>
  upcoming: string[]
  requests: Array<
    Pick<
      Selectable<Database['group_requests']>,
      'id' | 'held' | 'kind' | 'terms'
    > & { proposal_season_id: string | null }
  >
}> {
  const games = await trx
    .selectFrom('games')
    .innerJoin('seasons', 'seasons.id', 'games.season_id')
    .select([
      'games.id',
      'games.season_id',
      'games.start_at',
      'games.status',
      'games.home_team_id',
      'games.away_team_id'
    ])
    .where('games.season_id', 'in', choice.seasonIds)
    .where('games.status', '!=', 'cancelled')
    .where(
      sql<boolean>`(games.start_at at time zone coalesce(games.timezone,seasons.timezone,'UTC'))::date between ${choice.from}::date and ${choice.until}::date`
    )
    .orderBy('games.id')
    .forNoKeyUpdate('games')
    .execute()
  const upcoming = await withRolesRead(trx, async () => {
    const ids: string[] = []
    for (const game of games) {
      if (game.status !== 'scheduled' || game.start_at <= now) continue
      const sides = {
        seasonId: game.season_id,
        homeTeamId: game.home_team_id,
        awayTeamId: game.away_team_id
      }
      if (
        (await seasonGameConsent(trx, actor, sides)) ||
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
      sql<string | null>`terms->'game'->>'seasonId'`.as('proposal_season_id')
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
          eb(sql<string>`terms->'game'->>'seasonId'`, 'in', choice.seasonIds),
          sql<boolean>`((terms->'game'->>'startAt')::timestamptz at time zone coalesce(terms->'game'->>'timezone',(select timezone from seasons where id=terms->'game'->>'seasonId'),'UTC'))::date between ${choice.from}::date and ${choice.until}::date`
        ]),
        ...(upcoming.length === 0 ? [] : [eb('game_id', '=', anyOf(upcoming))])
      ])
    )
    .orderBy('id')
    .forNoKeyUpdate()
    .execute()

  const clearing = new Set(upcoming)
  const requests = await withRolesRead(trx, async () => {
    const allowed = []
    for (const request of candidates)
      if (
        (request.game_id != null && clearing.has(request.game_id)) ||
        (await canWithdrawGameRequest(trx, actor, request))
      )
        allowed.push(request)
    return allowed
  })
  return { games, upcoming, requests }
}

async function selectedPractices(
  trx: Db,
  choice: ClearSelection,
  actor: Actor
): Promise<{
  practices: Array<
    Pick<
      Selectable<Database['team_events']>,
      'id' | 'team_id' | 'field_id' | 'season_id'
    >
  >
  manageable: Set<string>
}> {
  const inRange = await trx
    .selectFrom('team_events')
    .select(['id', 'team_id', 'field_id', 'season_id'])
    .where('event_type', '=', 'practice')
    .where(eb =>
      eb.or([
        eb('season_id', 'in', choice.seasonIds),
        eb.and([
          eb('season_id', 'is', null),
          eb(
            'team_id',
            'in',
            trx
              .selectFrom('season_teams')
              .select('team_id')
              .where('season_id', 'in', choice.seasonIds)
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
    inRange.filter(p => p.season_id == null).map(p => p.team_id)
  )
  const manageable = await withRolesRead(trx, async () => {
    const allowed = new Set<string>()
    for (const id of manualTeams)
      if (await canScheduleFor(trx, actor, { kind: 'team', id }))
        allowed.add(id)
    return allowed
  })
  const practices = inRange.filter(
    p => p.season_id != null || manageable.has(p.team_id)
  )
  return { practices, manageable }
}

/** Count or clear the chosen seasons using the calendar day at the event. */
export async function clearSchedule(
  db: Db,
  actor: Actor,
  leagueId: string,
  choice: ClearSelection,
  reviewed: string | undefined,
  clock: Clock = realClock
): Promise<ClearReview> {
  return await atomic(db, async trx => {
    await lockScheduleForWrite(trx, actor, leagueId)
    const seasons = await seasonRows(trx, choice.seasonIds)
    if (
      seasons.length !== choice.seasonIds.length ||
      seasons.some(s => s.league_id !== leagueId)
    )
      throw badRequest('Choose seasons of this league')

    const now = clock.now()
    const { games, upcoming, requests } = choice.games
      ? await selectedGames(trx, choice, actor, now)
      : { games: [], upcoming: [], requests: [] }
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
          [...choice.seasonIds].sort(),
          choice.from,
          choice.until,
          choice.games,
          choice.practices,
          games.map(g => g.id),
          upcoming,
          requestIds,
          practiceIds
        ])
      )
      .digest('hex')
    const counts: ClearReview = {
      games: { cleared: upcoming.length, kept: games.length - upcoming.length },
      practices: { deleted: practices.length },
      pendingRequests: requests.length,
      reviewToken
    }
    if (reviewed === undefined) return counts
    if (reviewed !== reviewToken)
      throw conflict(
        'The schedule changed. Review the clearing again before confirming.'
      )
    const changedSeasons = new Set<string>()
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
        if (game.season_id != null && removedIds.has(game.id))
          changedSeasons.add(game.season_id)
      for (const request of requests) {
        if (request.kind === 'game') {
          const terms = request.terms as GameRequestTerms
          if (!request.held) {
            noteProposalScheduleScopes(trx, terms)
            if (
              terms.game.status !== 'cancelled' &&
              terms.game.seasonId != null
            )
              for (const id of namedTeamIds(
                terms.game.homeTeamId,
                terms.game.awayTeamId
              ))
                tally(tallies, id, terms.game.seasonId)
          }
          if (terms.game.fieldId != null) affectedFields.add(terms.game.fieldId)
          if (terms.previous?.fieldId != null)
            affectedFields.add(terms.previous.fieldId)
          if (terms.gameId != null) affectedGames.add(terms.gameId)
        }
        if (
          request.proposal_season_id != null &&
          choice.seasonIds.includes(request.proposal_season_id)
        )
          changedSeasons.add(request.proposal_season_id)
      }
      // A visitor whose last game or proposal was cleared still needs its next summary.
      const recipients = [...tallies].flatMap(([teamId, tally]) =>
        [...tally.seasonIds].map(seasonId => ({
          season_id: seasonId,
          team_id: teamId
        }))
      )
      for (const run of runsOf(recipients))
        await trx
          .insertInto('pending_schedule_summary_teams')
          .values(run)
          .onConflict(oc => oc.columns(['season_id', 'team_id']).doNothing())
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
      // A team that left the season still needs its next summary once its last practice goes.
      const recipients = new Map<
        string,
        { season_id: string; team_id: string }
      >()
      for (const { season_id: seasonId, team_id: teamId } of practices)
        if (seasonId != null) {
          changedSeasons.add(seasonId)
          recipients.set(seasonId + ' ' + teamId, {
            season_id: seasonId,
            team_id: teamId
          })
        }
      for (const run of runsOf([...recipients.values()]))
        await trx
          .insertInto('pending_schedule_summary_teams')
          .values(run)
          .onConflict(oc => oc.columns(['season_id', 'team_id']).doNothing())
          .execute()
      if (manageable.size > 0) {
        const memberships = await trx
          .selectFrom('season_teams')
          .select('season_id')
          .distinct()
          .where('team_id', '=', anyOf([...manageable]))
          .where('active', '=', true)
          .where('season_id', 'in', choice.seasonIds)
          .execute()
        for (const membership of memberships)
          changedSeasons.add(membership.season_id)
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
    await markSchedulesChanged(trx, changedSeasons, now)
    return counts
  })
}
