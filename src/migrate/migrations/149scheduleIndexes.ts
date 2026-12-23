import type { Migration } from '../runner'

/**
 * The indexes games are looked up by across divisions: a game between two
 * divisions by its away team's, and a published game that may need
 * rescheduling by its division. They are apart from 148's columns so that
 * its lock, which reads of `games` wait for too, is gone before `games` is
 * scanned: building an index alone lets them through.
 */
export const migration149ScheduleIndexes: Migration = {
  name: '149scheduleIndexes',
  up: `
create index games_cross_division_id_idx on games (cross_division_id)
  where cross_division_id is not null;
create index schedule_preview_games_division on schedule_preview_games (division_id)
  where resolved_at is null;
`,
  down: `
drop index schedule_preview_games_division;
drop index games_cross_division_id_idx;
`
}
