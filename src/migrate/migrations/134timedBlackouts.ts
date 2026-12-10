import type { Migration } from '../runner'

export const migration134TimedBlackouts: Migration = {
  name: '134timedBlackouts',
  up: `
alter table venues add column default_timed_blackouts jsonb not null default '[]';
alter table venue_fields add column timed_blackouts jsonb not null default '[]';
alter table season_schedule_settings add column timed_blackouts jsonb not null default '[]';
`,
  down: `
alter table season_schedule_settings drop column timed_blackouts;
alter table venue_fields drop column timed_blackouts;
alter table venues drop column default_timed_blackouts;
`
}
