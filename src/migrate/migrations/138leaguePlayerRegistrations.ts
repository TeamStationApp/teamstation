import type { Migration } from '../runner'

export const migration138LeaguePlayerRegistrations: Migration = {
  name: '138leaguePlayerRegistrations',
  up: `create table league_player_registrations (
    league_id text not null references leagues(id) on delete cascade,
    user_id text not null references users(id) on delete cascade,
    birth_date date check (birth_date between date '0001-01-01' and date '9999-12-31'),
    version integer not null default 1 check (version > 0),
    primary key (league_id, user_id)
  );
  create index league_player_registrations_person on league_player_registrations(user_id)`,
  down: 'drop table league_player_registrations'
}
