import type { Migration } from '../runner'

/**
 * A schedule preview holds practices beside its games: what they were built
 * from, each option's own, and how many its publication replaced. A practice
 * published with one keeps the preview's id, until the preview is deleted.
 * 173 has the index they are looked up by.
 */
export const migration172SchedulePractices: Migration = {
  name: '172schedulePractices',
  up: `
alter table schedule_previews
  add column practice_input jsonb null,
  add column practices jsonb null,
  add column removed_practices integer null;
alter table team_events
  add column schedule_preview_id text null
    references schedule_previews(id) on delete set null;
`,
  down: `
alter table team_events drop column schedule_preview_id;
alter table schedule_previews
  drop column practice_input,
  drop column practices,
  drop column removed_practices;
`
}
