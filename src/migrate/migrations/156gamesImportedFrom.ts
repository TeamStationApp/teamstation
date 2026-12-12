import type { Migration } from '../runner'

/**
 * `games.imported_from`: which outside app an import brought the game from,
 * and what that import wrote, as
 * `{ system, eventId, plays, writtenAt, mutation, lineups }`: the game's
 * event-row count and their latest `updated_at` once the import's rows were
 * written, and the game's scoring mutation and lineups digest as it left
 * them (the at-bat in progress is on the game row, not in its rows). Only an import (import API v1) writes it, and no rule of
 * the app reads it: the box score, stats, replay, board, highlights and
 * permissions behave the same with or without it. An importer reads it back
 * to tell its own games from games scored in TeamStation, and to see a game
 * a scorer has changed since (`changedSinceImport`).
 *
 * Games imported before v1 are marked here: every game with a play stored as
 * `external` and none as `teamstation` was the GameChanger importer's, the
 * only outside poster. Its `eventId` is the game's GameChanger team event id
 * (`external_ids`, `gamechanger`, `teamEvent`), or null when it has none;
 * `plays` and `writtenAt` are read from its rows, and `mutation` and
 * `lineups` from the game, as they stand. Adding the
 * column is catalog-only; the backfill is one statement.
 */
export const migration156GamesImportedFrom: Migration = {
  name: '156gamesImportedFrom',
  up: `
alter table games add column imported_from jsonb;

update games
set imported_from = jsonb_build_object(
  'system', 'gamechanger',
  'eventId', (
    select x.external_id from external_ids x
    where x.entity_type = 'game'
      and x.entity_id = games.id
      and x.system = 'gamechanger'
      and x.kind = 'teamEvent'
    order by x.external_id
    limit 1
  ),
  'plays', counted.plays,
  'writtenAt', to_jsonb(counted.written_at),
  'mutation', games.scoring_mutation,
  'lineups', games.lineups_digest
)
from (
  select e."gameId" as game_id,
    count(*)::int as plays,
    max(e."updatedAt") as written_at
  from events e
  group by e."gameId"
  having bool_or(e.source = 'external')
    and not bool_or(e.source = 'teamstation')
) counted
where counted.game_id = games.id;
`,
  down: `
alter table games drop column imported_from;
`
}
