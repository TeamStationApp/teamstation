import type { Kysely } from 'kysely'

import { asPostEventsBody } from '../../common/gumboPlay'
import type { Database } from '../db/database'
import { type PostedPlays, postGamePlays } from '../events/postPlays'

/**
 * Stores a game as the importer's posts were stored before import API v1:
 * an outside body (`source.system` anything but `teamstation`, or none) is
 * kept as `external` plays (a person typing, `manual`), its credits and
 * typed names as given, with no records. For fixtures and tests that need a
 * game shaped like the stored legacy games, whose reads the server keeps.
 * No route, and nothing under `src/server/import/`, calls it.
 */
export async function storeLegacyGame(
  db: Kysely<Database>,
  gameId: string,
  body: unknown
): Promise<PostedPlays> {
  return await postGamePlays(
    db,
    gameId,
    asPostEventsBody(body),
    undefined,
    undefined,
    { legacyOutside: true }
  )
}
