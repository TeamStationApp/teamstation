import type { Migration } from '../runner'

/**
 * A game the Auto-Scheduler places between two divisions is filed in its
 * home team's: `cross_division_id` is its away team's, and `counts_in_both`
 * whether its run counts such games in both. A game entered by hand sets
 * neither. 149 has the index they are looked up by.
 */
export const migration148CrossDivisionGames: Migration = {
  name: '148crossDivisionGames',
  up: `
alter table games
  add column cross_division_id text null
    references divisions(id) on delete set null,
  add column counts_in_both boolean not null default false;
`,
  down: `
alter table games
  drop column cross_division_id,
  drop column counts_in_both;
`
}
