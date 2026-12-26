import type { Migration } from '../runner'

/**
 * What a league's next schedule takes in beside its own season: the leagues
 * added to it with their seasons, its division groups and its run-wide
 * switches. A league that never saved one has `{}`. A preview keeps the
 * leagues it was built for beside its snapshot, null for its own league
 * alone, as every preview from before is. `down` takes both away.
 */
export const migration162CrossSchedule: Migration = {
  name: '162crossSchedule',
  up: `
alter table league_schedule_setups
  add column cross_schedule jsonb not null default '{}';
alter table schedule_previews
  add column run_league_ids text[];
`,
  down: `
alter table schedule_previews drop column run_league_ids;
alter table league_schedule_setups drop column cross_schedule;
`
}
