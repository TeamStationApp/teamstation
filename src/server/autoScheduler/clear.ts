import { type Kysely, sql } from 'kysely'

import { badRequest } from '../../common/errors'
import type { GameRequestTerms } from '../../common/gameApprovals'
import type { ClearCounts, ClearSelection } from '../../common/scheduleClearing'
import type { Actor } from '../auth/sessions'
import { anyOf } from '../db/anyOf'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { withRolesRead } from '../db/readOnce'
import { type Clock, realClock } from '../groups/requests'
import { canScheduleFor } from '../groups/rights'
import { noteProposalScheduleScopes } from '../schedule/gameApprovals'
import { seasonRows } from '../scheduler/setup'
import { noteScopeChange } from '../socket/syncRevision'
import { refreshFieldWarnings } from '../venues/fieldWarnings'
import { cancelAsRescheduled } from './cancel'
import { lockScheduleForWrite } from './previews'
import { resolveListed } from './publish'
import { markSchedulesChanged } from './scheduleChanges'

type Db = Kysely<Database>

/** Count or clear the chosen seasons using the calendar day at the event. */
export async function clearSchedule(
  db: Db,
  actor: Actor,
  leagueId: string,
  choice: ClearSelection,
  dryRun = false,
  clock: Clock = realClock
): Promise<ClearCounts> {
  return await atomic(db, async trx => {
    await lockScheduleForWrite(trx, actor, leagueId)
    const seasons = await seasonRows(trx, choice.seasonIds)
    if (
      seasons.length !== choice.seasonIds.length ||
      seasons.some(s => s.league_id !== leagueId)
    )
      throw badRequest('Choose seasons of this league')
    const counts: ClearCounts = {
      games: { cleared: 0, kept: 0 },
      practices: { deleted: 0 }
    }
    const changedSeasons = new Set<string>()
    const now = clock.now()
    if (choice.games) {
      const games = await trx
        .selectFrom('games')
        .innerJoin('seasons', 'seasons.id', 'games.season_id')
        .select([
          'games.id',
          'games.season_id',
          'games.start_at',
          'games.status'
        ])
        .where('games.season_id', 'in', choice.seasonIds)
        .where('games.status', '!=', 'cancelled')
        .where(
          sql<boolean>`(games.start_at at time zone coalesce(games.timezone,seasons.timezone,'UTC'))::date between ${choice.from}::date and ${choice.until}::date`
        )
        .orderBy('games.id')
        .forNoKeyUpdate('games')
        .execute()
      const upcoming = games
        .filter(g => g.status === 'scheduled' && g.start_at > now)
        .map(g => g.id)
      counts.games.kept = games.length - upcoming.length
      const requests = await trx
        .selectFrom('group_requests')
        .select([
          'id',
          'held',
          'terms',
          sql<string | null>`terms->'game'->>'seasonId'`.as(
            'proposal_season_id'
          )
        ])
        .where('kind', '=', 'game')
        .where('status', '=', 'pending')
        .where(eb =>
          eb.or([
            eb.and([
              eb(
                sql<string>`terms->'game'->>'seasonId'`,
                'in',
                choice.seasonIds
              ),
              sql<boolean>`((terms->'game'->>'startAt')::timestamptz at time zone coalesce(terms->'game'->>'timezone',(select timezone from seasons where id=terms->'game'->>'seasonId'),'UTC'))::date between ${choice.from}::date and ${choice.until}::date`
            ]),
            ...(upcoming.length === 0
              ? []
              : [eb('game_id', '=', anyOf(upcoming))])
          ])
        )
        .orderBy('id')
        .forNoKeyUpdate()
        .execute()
      counts.games.cleared = upcoming.length
      if (!dryRun) {
        const removed = await cancelAsRescheduled(
          trx,
          upcoming,
          clock,
          actor.userId,
          new Map(),
          'cleared'
        )
        const removedIds = new Set(removed)
        for (const game of games)
          if (game.season_id != null && removedIds.has(game.id))
            changedSeasons.add(game.season_id)
        for (const request of requests) {
          if (!request.held)
            noteProposalScheduleScopes(trx, request.terms as GameRequestTerms)
          if (
            request.proposal_season_id != null &&
            choice.seasonIds.includes(request.proposal_season_id)
          )
            changedSeasons.add(request.proposal_season_id)
        }
        counts.games.cleared = removed.length
        if (removed.length > 0)
          await trx
            .deleteFrom('umpire_assignments')
            .where('game_id', '=', anyOf(removed))
            .execute()
        const requestIds = requests.map(r => r.id)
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
    }
    if (choice.practices) {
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
      counts.practices.deleted = practices.length
      if (!dryRun && practices.length > 0) {
        await trx
          .deleteFrom('team_events')
          .where('id', '=', anyOf(practices.map(p => p.id)))
          .execute()
        for (const practice of practices)
          if (practice.season_id != null) changedSeasons.add(practice.season_id)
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
        await refreshFieldWarnings(
          trx,
          practices.map(p => p.field_id),
          clock,
          [],
          false
        )
        for (const teamId of new Set(practices.map(p => p.team_id)))
          noteScopeChange(trx, { teamId })
      }
    }
    await markSchedulesChanged(trx, changedSeasons, now)
    return counts
  })
}
