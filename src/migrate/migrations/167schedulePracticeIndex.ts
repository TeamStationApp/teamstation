import type { Migration } from '../runner'

/**
 * The index a deleted schedule preview's practices are looked up by. It is
 * apart from 166's column so that its lock, which reads of `team_events` wait
 * for too, is gone before the table is scanned.
 */
export const migration167SchedulePracticeIndex: Migration = {
  name: '167schedulePracticeIndex',
  up: `
create index team_events_schedule_preview on team_events (schedule_preview_id)
  where schedule_preview_id is not null;
`,
  down: `
drop index team_events_schedule_preview;
`
}
