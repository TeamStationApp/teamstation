import type { Kysely, Selectable, Transaction } from 'kysely'

import { makeId } from '../../common/ids'
import type {
  Database,
  GamePlayArchivesTable,
  GamesTable
} from '../db/database'

/** The players a scorer added to a play by hand, which an archive keeps too. */
const HAND_ADDED = ['fielder', 'catcher', 'scorer'] as const

/** The game row an archive and an audit row are taken from, as locked. */
export type ArchivedGame = Selectable<GamesTable>

/** A game's stored plays with every column an archive keeps, in index order. */
export async function archivablePlays(
  trx: Kysely<Database>,
  gameId: string
): Promise<Array<Record<string, unknown> & { id: string; gumbo: unknown }>> {
  return await trx
    .selectFrom('events')
    .select([
      'id',
      'atBatIndex',
      'gumbo',
      'hidden',
      'titleOverride',
      'timeNudgeSec',
      'source',
      'startTime',
      'endTime',
      'createdAt'
    ])
    .where('gameId', '=', gameId)
    .orderBy('atBatIndex')
    .execute()
}

/**
 * Archives a game as it stands in `game_play_archives`, with `plays` (its
 * `archivablePlays`), the players added to them by hand and its tags, then
 * deletes the plays, whose credits and players go with them, and the tags.
 */
export async function archivePlays(
  trx: Transaction<Database>,
  archived: {
    game: ArchivedGame
    plays: Awaited<ReturnType<typeof archivablePlays>>
    actorUserId: string
    reason: GamePlayArchivesTable['reason']
  }
): Promise<void> {
  const { game, plays, actorUserId, reason } = archived
  const players =
    plays.length === 0
      ? []
      : await trx
          .selectFrom('event_players')
          .selectAll()
          .where(
            'event_id',
            'in',
            plays.map(play => play.id)
          )
          .where('role', 'in', HAND_ADDED)
          .execute()
  const tags = await trx
    .selectFrom('event_tags')
    .selectAll()
    .where('game_id', '=', game.id)
    .execute()
  await trx
    .insertInto('game_play_archives')
    .values({
      id: makeId('gamePlayArchive'),
      game_id: game.id,
      actor_user_id: actorUserId,
      reason,
      home_team_id: game.home_team_id,
      away_team_id: game.away_team_id,
      status: game.status,
      home_score: game.home_score,
      away_score: game.away_score,
      linescore: json(game.linescore),
      current_play: json(game.currentPlay),
      pregame: json(game.pregame),
      lineups_digest: game.lineups_digest,
      fence_distance_ft: game.fence_distance_ft,
      play_generation: game.play_generation,
      plays: json(plays),
      players: json(players),
      tags: json(tags)
    })
    .execute()
  await trx.deleteFrom('events').where('gameId', '=', game.id).execute()
  await trx.deleteFrom('event_tags').where('game_id', '=', game.id).execute()
}

/** What an audit row says of a game, before and after a reset or a reopen. */
export function gameFigures(
  game: Pick<
    ArchivedGame,
    | 'home_team_id'
    | 'away_team_id'
    | 'status'
    | 'home_score'
    | 'away_score'
    | 'play_generation'
  >,
  plays: number
): Record<string, unknown> {
  return {
    teams: { home: game.home_team_id, away: game.away_team_id },
    status: game.status,
    scores: { home: game.home_score, away: game.away_score },
    plays,
    generation: game.play_generation
  }
}

/** A value for a `jsonb` column: written as JSON, null kept as SQL null. */
function json(value: unknown): never {
  return (value == null ? null : JSON.stringify(value)) as never
}
