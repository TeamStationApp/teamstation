import type { Migration } from '../runner'

/**
 * Each finished game's written recap, one row a game, and the work still to
 * do on it: a `pending` row is due at `available_at`, and a worker writing
 * one holds its `lease_id`. `context_version` and `names_scope` say what the
 * document was written from besides the plays, so a read can tell whether a
 * name, a team or the venue has changed since. `failure` says whose fault a
 * failure was: the game's own, or something outside that a later try may
 * find well again.
 */
export const migration143GameRecaps: Migration = {
  name: '143gameRecaps',
  up: `
create table game_recaps (
  game_id text primary key references games(id) on delete cascade,
  request_id text not null,
  plays_digest text not null,
  context_version text,
  names_scope jsonb,
  status text not null check (status in ('pending', 'ready', 'failed')),
  attempts integer not null default 0 check (attempts between 0 and 3),
  available_at timestamptz not null default now(),
  lease_id text,
  document jsonb,
  failure text check (failure in ('game', 'outside')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((status = 'ready') = (document is not null)),
  check ((status = 'failed') = (failure is not null)),
  check (status <> 'ready' or (context_version is not null and names_scope is not null))
);
create index game_recaps_pending on game_recaps (available_at) where status = 'pending';
`,
  down: `
drop table game_recaps;
`
}
