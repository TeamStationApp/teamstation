import type { Migration } from '../runner'

/**
 * What a league's next schedule takes in beside its own season: the leagues
 * added to it with their seasons, its division groups and its run-wide
 * switches. A league that never saved one has `{}`. `down` takes it away.
 */
export const migration147CrossSchedule: Migration = {
  name: '147crossSchedule',
  up: `
alter table league_schedule_setups
  add column cross_schedule jsonb not null default '{}';
`,
  down: `
alter table league_schedule_setups drop column cross_schedule;
`
}
