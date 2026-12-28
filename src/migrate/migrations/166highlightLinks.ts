import type { Migration } from '../runner'

/**
 * Links that play one highlight for whoever has them, until they expire.
 *
 * The play is kept by its index in the game: a game whose plays are replaced
 * gives them new ids and keeps their order, as titles, hiding and time nudges
 * rely on. A link goes with its game or its video, found by index either way.
 */
export const migration166HighlightLinks: Migration = {
  name: '166highlightLinks',
  up: `
create table highlight_links (
  key text primary key,
  game_id text not null references games(id) on delete cascade,
  video_id text not null references videos(id) on delete cascade,
  at_bat_index integer not null,
  created_by text references users(id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index highlight_links_game on highlight_links (game_id);
create index highlight_links_video on highlight_links (video_id);
`,
  down: `
drop table highlight_links;
`
}
