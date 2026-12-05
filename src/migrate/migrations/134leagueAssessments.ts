import type { Migration } from '../runner'

export const migration134LeagueAssessments: Migration = {
  name: '134leagueAssessments',
  up: `
create table league_assessments (
  id text primary key,
  league_id text not null references leagues(id),
  name text not null check (length(trim(name)) > 0),
  state text not null default 'setup' check (state in ('setup','open','completed','closed')),
  rubric jsonb not null default '[]' check (jsonb_typeof(rubric) = 'array'),
  version integer not null default 0,
  first_entry_at timestamptz,
  created_at timestamptz not null default now(),
  closed_at timestamptz,
  closed_by text references users(id),
  check ((state = 'closed') = (closed_at is not null)),
  check ((state = 'closed') = (closed_by is not null))
);
create index league_assessments_list on league_assessments (league_id, created_at desc, id);
create table assessment_players (
  assessment_id text not null references league_assessments(id) on delete cascade,
  user_id text not null references users(id),
  number integer check (number >= 0),
  primary key (assessment_id, user_id),
  unique (assessment_id, number) deferrable initially immediate
);
create table assessment_assessors (
  assessment_id text not null references league_assessments(id) on delete cascade,
  user_id text not null references users(id),
  last_player_id text references users(id),
  last_rating_id text,
  started boolean not null default false,
  primary key (assessment_id, user_id)
);
create index assessment_assessors_account on assessment_assessors(user_id, assessment_id);
create table assessment_entries (
  assessment_id text not null,
  player_id text not null,
  assessor_id text not null,
  rating_id text not null,
  reading double precision,
  note text,
  version integer not null,
  primary key (assessment_id, player_id, assessor_id, rating_id),
  foreign key (assessment_id, player_id) references assessment_players(assessment_id, user_id),
  foreign key (assessment_id, assessor_id) references assessment_assessors(assessment_id, user_id),
  check (reading is null or note is null)
);
create table assessment_inclusions (
  assessment_id text not null,
  player_id text not null,
  assessor_id text not null,
  included boolean not null,
  version integer not null,
  primary key (assessment_id, player_id, assessor_id),
  foreign key (assessment_id, player_id) references assessment_players(assessment_id, user_id),
  foreign key (assessment_id, assessor_id) references assessment_assessors(assessment_id, user_id)
);
`,
  down: `
drop table assessment_inclusions, assessment_entries, assessment_assessors, assessment_players, league_assessments;
`
}
