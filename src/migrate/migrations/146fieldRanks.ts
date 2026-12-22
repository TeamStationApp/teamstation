import type { Migration } from '../runner'

/**
 * A division's priority on each field, by field id, one set for its games and
 * one for its practices. A field left out has 1. `down` takes both away.
 */
export const migration146FieldRanks: Migration = {
  name: '146fieldRanks',
  up: `
alter table division_schedule_settings
  add column field_ranks jsonb not null default '{}';
alter table division_practice_settings
  add column field_ranks jsonb not null default '{}';
`,
  down: `
alter table division_practice_settings drop column field_ranks;
alter table division_schedule_settings drop column field_ranks;
`
}
