import type { Migration } from '../runner'

/**
 * The people added straight to a season (`szn_`), so somebody can be in a
 * season without being on a team. Whoever plays on a team of the season's
 * divisions is in it already and has no row here: rosters are read from their
 * memberships, never copied (`seasonPeople`). A row may name an account that
 * has since been merged into another; readers follow it.
 *
 * The second index finds the seasons one person was added to.
 */
export const migration158SeasonPlayers: Migration = {
  name: '158seasonPlayers',
  up: `
create table season_players (
  season_id text not null references seasons(id) on delete cascade,
  user_id text not null references users(id) on delete cascade,
  added_at timestamptz not null default now(),
  primary key (season_id, user_id)
);
create index season_players_person on season_players(user_id);
`,
  down: `
drop table season_players;
`
}
