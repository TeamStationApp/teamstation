import type { Migration } from '../runner'

export const migration137LeagueAgeCutoff: Migration = {
  name: '137leagueAgeCutoff',
  up: `alter table leagues add column league_age_cutoff date
    check (league_age_cutoff between date '0001-01-01' and date '9999-12-31')`,
  down: 'alter table leagues drop column league_age_cutoff'
}
