import type { Kysely } from 'kysely'

import { eventLocalRange, zoneName } from '../../common/eventTime'
import type { GameRequestTerms } from '../../common/gameApprovals'
import { wireSideId } from '../../common/openSides'
import type { Database } from '../db/database'
import { hasNamedSides } from '../games/namedSides'
import { adminRecipients } from '../groups/rights'
import { recordNotice } from '../venues/venueNotices'

/** Why a scheduler game stopped being scheduled. */
export type AttentionCause =
  'declined' | 'withdrawn' | 'replaced' | 'cancelled' | 'teamWithdrew'

const CAUSES: Record<AttentionCause, string> = {
  declined: 'was declined',
  withdrawn: 'was withdrawn',
  replaced: 'was cancelled',
  cancelled: 'was cancelled',
  teamWithdrew: 'was withdrawn'
}

interface AttentionGame {
  previewId: string
  gameId: string | null
  /** The division it is filed in, whose league places it again. */
  divisionId: string | null
  homeTeamId: string
  awayTeamId: string
  startAt: string
  endAt: string | null
  timezone: string | null
}

/**
 * Tells the admins of the game's league that a game the Auto-Scheduler
 * published needs rescheduling. It is then listed under Needs rescheduling
 * in that league, whichever league's run published it.
 */
async function notice(
  db: Kysely<Database>,
  game: AttentionGame,
  cause: AttentionCause,
  actorId: string | null
): Promise<void> {
  const preview = await db
    .selectFrom('schedule_previews')
    .leftJoin('divisions', join =>
      join.on('divisions.id', '=', game.divisionId)
    )
    .select([
      'schedule_previews.league_id as built_for',
      'divisions.league_id as league_id'
    ])
    .where('schedule_previews.id', '=', game.previewId)
    .executeTakeFirst()
  if (preview == null) return
  const leagueId = preview.league_id ?? preview.built_for
  const teams = new Map(
    (
      await db
        .selectFrom('teams')
        .select(['id', 'name'])
        .where('id', 'in', [game.homeTeamId, game.awayTeamId])
        .execute()
    ).map(team => [team.id, team.name])
  )
  await recordNotice(db, {
    type: 'scheduleNeedsAttention',
    actorId,
    recipients: await adminRecipients(db, [{ kind: 'league', id: leagueId }]),
    title: 'A scheduled game needs rescheduling',
    description: `${teams.get(game.awayTeamId) ?? 'Away'} at ${teams.get(game.homeTeamId) ?? 'Home'} ${CAUSES[cause]} (${eventLocalRange(game.startAt, game.endAt ?? undefined, game.timezone ?? 'UTC')} ${zoneName(game.startAt, game.timezone ?? 'UTC')}). Open the Auto-Scheduler to recalculate.`,
    // It opens the league's Auto-Scheduler, where the game is listed.
    metadata: { leagueId, previewId: game.previewId }
  })
}

/** For a game row the Auto-Scheduler published; nothing for another game. */
export async function gameNeedsAttention(
  db: Kysely<Database>,
  gameId: string,
  cause: AttentionCause,
  actorId: string | null
): Promise<void> {
  const game = await db
    .selectFrom('games')
    .select([
      'id',
      'schedule_preview_id',
      'division_id',
      'home_team_id',
      'away_team_id',
      'start_at',
      'end_at',
      'timezone'
    ])
    .where('id', '=', gameId)
    .executeTakeFirst()
  // A published game names both its teams; one with an open side was not.
  if (game?.schedule_preview_id == null || !hasNamedSides(game)) return
  await notice(
    db,
    {
      previewId: game.schedule_preview_id,
      gameId: game.id,
      divisionId: game.division_id,
      homeTeamId: game.home_team_id,
      awayTeamId: game.away_team_id,
      startAt: game.start_at.toISOString(),
      endAt: game.end_at?.toISOString() ?? null,
      timezone: game.timezone
    },
    cause,
    actorId
  )
}

/**
 * For a scheduler proposal that won't become a game: declined, withdrawn or
 * expired before its game row exists. A change to a game already published
 * leaves the game as it was, so it needs nothing.
 */
export async function requestNeedsAttention(
  db: Kysely<Database>,
  request: { terms: unknown; game_id: string | null },
  cause: AttentionCause,
  actorId: string | null
): Promise<void> {
  const terms = request.terms as GameRequestTerms
  if (terms.schedulePreviewId == null) return
  await notice(
    db,
    {
      previewId: terms.schedulePreviewId,
      gameId: request.game_id ?? terms.gameId,
      divisionId: terms.game.divisionId ?? null,
      // A scheduler proposal names both teams; `''` would name none.
      homeTeamId: wireSideId(terms.game.homeTeamId),
      awayTeamId: wireSideId(terms.game.awayTeamId),
      startAt: terms.game.startAt,
      endAt: terms.game.endAt ?? null,
      timezone: terms.game.timezone ?? null
    },
    cause,
    actorId
  )
}
