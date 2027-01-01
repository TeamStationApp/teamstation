import type { Migration } from '../runner'

/**
 * A team's own line in a game: `game_team_stats` holds what a game charges a
 * team rather than a player, the runs charged to the fielding team (no
 * pitcher's), and in `extra` the automatic outs its batting side took. The
 * stats builder writes it in the same build as `game_player_stats`, and like
 * that table it is derived.
 */
export const migration170GameTeamStats: Migration = {
  name: '170gameTeamStats',
  up: `
create table game_team_stats (
  game_id text not null references games(id) on delete cascade,
  team_id text not null references teams(id) on delete cascade,
  pitch_r integer not null default 0,
  pitch_er integer not null default 0,
  extra jsonb not null default '{}'::jsonb,
  computed_at timestamptz not null default now(),
  primary key (game_id, team_id)
);
`,
  down: `
drop table if exists game_team_stats;
`
}
