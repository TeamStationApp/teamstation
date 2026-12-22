import type { Migration } from '../runner'

/**
 * The counts behind the advanced stats, what the stats builder counted each
 * game by, so it can find the ones to count again, and a division's hard-hit
 * speed, with the page it was last chosen on and which of that page's choices
 * it was: a page sends its last as it closes, perhaps past one before it.
 *
 * The counts have a column of their own, not a key in `extra`: they are four
 * fifths of the row, and every stat read but two leaves them where they are.
 * Leaving a key out of `extra` instead would read and rewrite the whole of it
 * for every row.
 *
 * `counting` is the version of the builder's counting a build used,
 * `counted_generation` the generation that build was of, and `hard_hit_mph`
 * the speed it counted a hard hit ball by, null when no ball in the game has
 * an exit velocity. An older builder still running during a deploy writes
 * `built_generation` alone, so its build leaves `counted_generation` behind
 * and the game reads as counted by nothing: the case expression below, which
 * the builder's own query repeats for the index to serve it.
 *
 * Every stored game starts at counting 0 and is not asked for here: the new
 * builder asks, a few at a time. A game with plays and no row (one built
 * before `037gameStatsState`) gets one that is not owed, both generations 0,
 * which an older builder never sees and the new one finds by its counting.
 *
 * The insert comes first: it reads every game, and each `alter table` holds
 * its table from every other writer until commit.
 */
const UP_152 = [
  `insert into game_stats_state
  (game_id, requested_generation, built_generation, status)
select games.id, 0, 0, 'pending' from games
where exists (select 1 from events where events."gameId" = games.id)
on conflict (game_id) do nothing`,
  `alter table game_stats_state
  add column counting integer not null default 0,
  add column counted_generation bigint not null default 0,
  add column hard_hit_mph integer`,
  `create index game_stats_state_counting on game_stats_state (
  (case when counted_generation = built_generation then counting else 0 end)
)`,
  `create index game_stats_state_hard_hit on game_stats_state (hard_hit_mph)
  where hard_hit_mph is not null`,
  'alter table game_player_stats add column advanced jsonb',
  `alter table divisions
  add column hard_hit_mph integer check (hard_hit_mph between 30 and 120),
  add column hard_hit_page text,
  add column hard_hit_choice integer`
]

export const migration152AdvancedStats: Migration = {
  name: '152advancedStats',
  up: UP_152.map(statement => `${statement};`).join('\n\n'),
  // A row the up added, never built, is one the older code never had.
  down: `
alter table divisions
  drop column hard_hit_choice,
  drop column hard_hit_page,
  drop column hard_hit_mph;
alter table game_player_stats drop column advanced;
drop index game_stats_state_hard_hit;
drop index game_stats_state_counting;
alter table game_stats_state
  drop column hard_hit_mph,
  drop column counted_generation,
  drop column counting;
delete from game_stats_state
where requested_generation = 0 and built_generation = 0;
`
}
