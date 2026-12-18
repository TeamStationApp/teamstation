import type { Migration } from '../runner'

/**
 * A league's pool identities are read by league (the association set the pool
 * lists and the socket search filter on), so they are indexed by it.
 */
export const migration150LeaguePoolIdentitiesLeague: Migration = {
  name: '150leaguePoolIdentitiesLeague',
  up: 'create index league_pool_identities_league on league_pool_identities(league_id, user_id)',
  down: 'drop index league_pool_identities_league'
}
