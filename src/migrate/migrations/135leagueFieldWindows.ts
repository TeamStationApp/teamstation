import type { Migration } from '../runner'

export const migration135LeagueFieldWindows: Migration = {
  name: '135leagueFieldWindows',
  up: `
create table league_field_windows (
  league_id text not null references leagues(id) on delete cascade,
  field_id text not null references venue_fields(id) on delete cascade,
  windows jsonb,
  blackouts date[] not null default '{}',
  timed_blackouts jsonb not null default '[]',
  updated_at timestamptz not null default now(),
  primary key (league_id, field_id)
);
create index league_field_windows_field on league_field_windows (field_id);
`,
  down: 'drop table league_field_windows;'
}
