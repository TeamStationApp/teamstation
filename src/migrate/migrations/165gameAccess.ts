import type { Migration } from '../runner'

/**
 * Who sees one game as a member does without being one, for good: the person
 * a shared highlight's link or a single-game invite let in. A row opens that
 * game and nothing else of its teams. Read by person on every request that
 * asks what somebody may see, and by game when many people are asked about
 * the one game.
 */
export const migration165GameAccess: Migration = {
  name: '165gameAccess',
  up: `
create table game_access (
  id text primary key,
  game_id text not null references games(id) on delete cascade,
  user_id text not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (game_id, user_id)
);
create index game_access_user on game_access (user_id);
`,
  down: `
drop table game_access;
`
}
