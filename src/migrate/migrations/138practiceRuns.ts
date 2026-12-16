import type { Migration } from '../runner'

export const migration138PracticeRuns: Migration = {
  name: '138practiceRuns',
  up: `
create table practice_previews (
  id text primary key,
  league_id text not null references leagues(id),
  created_by text not null references users(id),
  created_at timestamptz not null default now(),
  season_ids text[] not null,
  input jsonb not null,
  result jsonb,
  status text not null default 'building' check(status in ('building','open','published','discarded')),
  published_at timestamptz,
  check ((status='published') = (published_at is not null))
);
create index practice_previews_league on practice_previews(league_id, created_at);
alter table team_events add column field_id text references venue_fields(id);
alter table team_events add column season_id text references seasons(id);
alter table team_events add column practice_preview_id text references practice_previews(id);
create index team_events_season_start on team_events(season_id,start_at) where season_id is not null;
create index team_events_field_start on team_events(field_id,start_at) where field_id is not null;
alter table game_field_warnings drop constraint game_field_warnings_kind_check;
alter table game_field_warnings add constraint game_field_warnings_kind_check
  check(kind in ('conflict','outsideAvailability','fieldDeleted','sizeRemoved','practiceConflict','bookedOver','outsideOwnerTimes'));
alter table game_field_warnings add column other_later boolean not null default false;
`,
  down: `
delete from game_field_warnings where kind in ('practiceConflict','bookedOver','outsideOwnerTimes');
alter table game_field_warnings drop column other_later;
alter table game_field_warnings drop constraint game_field_warnings_kind_check;
alter table game_field_warnings add constraint game_field_warnings_kind_check
  check(kind in ('conflict','outsideAvailability','fieldDeleted','sizeRemoved'));
alter table team_events drop column practice_preview_id, drop column season_id, drop column field_id;
drop table practice_previews;
`
}
