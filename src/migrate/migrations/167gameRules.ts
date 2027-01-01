import type { Migration } from '../runner'

/**
 * Game Rules, stored sparsely: a league, a division and a team each keep
 * what they set in `game_rules` (null for nothing set).
 *
 * A game locks the rules it is played under when it first stores anything
 * scored: `locked_rules` is the `GameRulesForGame` it folds with from then
 * on, `locked_at` when, and the snapshot columns name each side's division
 * at that moment. The snapshot ids are history, not references, so they
 * carry no foreign key. `home_run_rule` is the answer given at game start
 * where the league asks whose home run limit applies.
 *
 * Columns only, so the locks on these tables are gone at once: the next
 * migration locks the games already scored.
 */
export const migration167GameRules: Migration = {
  name: '167gameRules',
  up: `
alter table leagues add column game_rules jsonb;
alter table divisions add column game_rules jsonb;
alter table teams add column game_rules jsonb;
alter table games
  add column locked_rules jsonb,
  add column locked_at timestamptz,
  add column home_division_id text,
  add column away_division_id text,
  add column home_run_rule text;
`,
  down: `
alter table games
  drop column if exists home_run_rule,
  drop column if exists away_division_id,
  drop column if exists home_division_id,
  drop column if exists locked_at,
  drop column if exists locked_rules;
alter table teams drop column if exists game_rules;
alter table divisions drop column if exists game_rules;
alter table leagues drop column if exists game_rules;
`
}
