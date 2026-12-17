import type { Migration } from '../runner'

export const migration137PracticeSettings: Migration = {
  name: '137practiceSettings',
  up: `
create table season_practice_settings (
  season_id text primary key references seasons(id) on delete cascade,
  field_ids text[] not null default '{}',
  practice_minutes integer not null default 90 check (practice_minutes between 30 and 240 and practice_minutes % 30 = 0),
  same_slot boolean not null default true,
  share_teams smallint not null default 0 check (share_teams between 0 and 4),
  blocks jsonb not null default '[]',
  blackouts date[] not null default '{}',
  timed_blackouts jsonb not null default '[]',
  updated_at timestamptz not null default now()
);
`,
  down: 'drop table season_practice_settings;'
}
