import type { Migration } from '../runner'

export const migration135LeagueDrafts: Migration = {
  name: '135leagueDrafts',
  up: `
create table league_drafts (
  id text primary key,
  league_id text not null references leagues(id),
  season_id text not null references seasons(id),
  name text not null check (length(trim(name)) > 0),
  state text not null default 'setup' check (state in ('setup','live','paused','finished','published')),
  version integer not null default 0,
  mappings jsonb not null default '[]' check (jsonb_typeof(mappings) = 'array'),
  created_at timestamptz not null default now()
);
create table league_pool_identities (
  user_id text primary key references users(id),
  league_id text not null references leagues(id)
);
insert into league_pool_identities(user_id,league_id)
select distinct r.value->>'userId', a.league_id from sync_idempotency i
join league_assessments a on i.path = '/leagues/'||a.league_id||'/assessments/'||a.id||'/enrollment/commit'
cross join lateral jsonb_array_elements(case when jsonb_typeof(i.body->'rows')='array' then i.body->'rows' else '[]'::jsonb end) r
join users u on u.id=r.value->>'userId'
where i.key like 'assessment-enrollment:%' and r.value->>'outcome'='created'
on conflict do nothing;
create table draft_confirmations (
  draft_id text not null references league_drafts(id) on delete cascade,
  mode text not null check(mode in ('publish','announce')),
  token text not null, version integer not null, primary key(draft_id,mode,token)
);
create index league_draft_list on league_drafts(league_id,created_at desc,id);
create table draft_teams (
  draft_id text not null references league_drafts(id) on delete cascade,
  team_id text not null references teams(id),
  position integer not null check(position >= 0),
  allow_proxy boolean not null default false,
  primary key(draft_id,team_id), unique(draft_id,position)
);
create index draft_team_access on draft_teams(team_id,draft_id);
create table draft_players (
  draft_id text not null references league_drafts(id) on delete cascade,
  user_id text not null references users(id),
  primary key(draft_id,user_id)
);
create table draft_player_sources (
  draft_id text not null, user_id text not null, assessment_id text not null references league_assessments(id),
  primary key(draft_id,user_id,assessment_id),
  foreign key(draft_id,user_id) references draft_players(draft_id,user_id) on delete cascade
);
create table draft_picks (
  draft_id text not null, id text not null, player_id text not null, team_id text not null,
  turn integer not null check(turn>0), actor_id text not null references users(id), proxy boolean not null,
  created_at timestamptz not null default now(), undone_by text references users(id), undone_at timestamptz,
  check ((undone_at is null) = (undone_by is null)),
  primary key(draft_id,id),
  foreign key(draft_id,player_id) references draft_players(draft_id,user_id),
  foreign key(draft_id,team_id) references draft_teams(draft_id,team_id)
);
create unique index draft_picked_player on draft_picks(draft_id,player_id) where undone_at is null;
create unique index draft_pick_turn on draft_picks(draft_id,turn) where undone_at is null;
create table draft_placements (
  draft_id text not null, pick_id text not null,
  outcome text not null check(outcome in ('existing','added','pending')),
  request_id text, primary key(draft_id,pick_id),
  foreign key(draft_id,pick_id) references draft_picks(draft_id,id)
);
create table draft_announcements (
  draft_id text not null, pick_id text not null, recipient_id text not null references users(id),
  sent_at timestamptz not null default now(), primary key(draft_id,pick_id,recipient_id),
  foreign key(draft_id,pick_id) references draft_placements(draft_id,pick_id)
);
`,
  down: `drop table league_pool_identities,draft_confirmations,draft_announcements,draft_placements,draft_picks,draft_player_sources,draft_players,draft_teams,league_drafts;`
}
