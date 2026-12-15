import type { Migration } from '../runner'

/**
 * An assessment is in setup, open or closed. A completed one still took
 * corrections, which is what open allows, so it becomes open.
 */
export const migration140LeagueAssessmentStates: Migration = {
  name: '140leagueAssessmentStates',
  up: `update league_assessments set state = 'open' where state = 'completed';
alter table league_assessments drop constraint league_assessments_state_check;
alter table league_assessments add constraint league_assessments_state_check
  check (state in ('setup','open','closed'))`,
  down: `alter table league_assessments drop constraint league_assessments_state_check;
alter table league_assessments add constraint league_assessments_state_check
  check (state in ('setup','open','completed','closed'))`
}
