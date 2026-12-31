import type { Kysely } from 'kysely'

import { asPostEventsBody } from '../../../common/gumboPlay'
import { makeId } from '../../../common/ids'
import type { StoredGame } from '../../../common/scoring/session'
import type { GameSetup } from '../../../common/scoring/state'
import { withoutNames } from '../../../common/scoring/storedNames'
import {
  AWAY_PLAYERS,
  HOME_PLAYERS,
  type Player,
  REPLAY_TEAMS,
  replaySetup
} from '../../../test/replayGameFixture'
import type { Database } from '../../db/database'
import { postGamePlays } from '../../events/postPlays'
import { ensureGumboId, insertUser } from '../../users/insertUser'
import { seedJersey } from '../replaySeed'

/** The replay fixture's two sides, stored under ids of one world's own. */
export interface ReplaySides {
  league: string
  division: string
  /** The Harbor Hawks, who visit. */
  away: string
  /** The Valley Pines. */
  home: string
  /** Both lineups, with the seed's jerseys. */
  setup: GameSetup
  /** A document of the fixture's teams, naming these ones. */
  ours: <T>(value: T) => T
}

/** A league and a division both sides play in, each side's players rostered. */
export async function createReplaySides(
  db: Kysely<Database>,
  named: {
    league: string
    division: { name: string; year: number; startsOn: string; endsOn: string }
  }
): Promise<ReplaySides> {
  const league = makeId('league')
  const division = makeId('division')
  const away = makeId('team')
  const home = makeId('team')
  await db
    .insertInto('leagues')
    .values({ id: league, name: named.league })
    .execute()
  await db
    .insertInto('divisions')
    .values({
      id: division,
      league_id: league,
      name: named.division.name,
      year: named.division.year,
      starts_on: named.division.startsOn,
      ends_on: named.division.endsOn
    })
    .execute()
  for (const [id, name] of [
    [away, REPLAY_TEAMS.away.name],
    [home, REPLAY_TEAMS.home.name]
  ]) {
    await db.insertInto('teams').values({ id, name }).execute()
    await db
      .insertInto('division_teams')
      .values({ division_id: division, team_id: id })
      .execute()
  }
  const gumboIds = new Map<Player, number>()
  const jerseys = new Map<Player, string>()
  for (const [side, teamId, players] of [
    ['away', away, AWAY_PLAYERS],
    ['home', home, HOME_PLAYERS]
  ] as const)
    for (const [index, player] of players.entries()) {
      const jersey = seedJersey(side, index)
      const userId = await insertUser(db, {
        display_name: `${player.first} ${player.last}`,
        first_name: player.first,
        last_name: player.last,
        bats: 'right',
        throws: 'right'
      })
      await db
        .insertInto('memberships')
        .values({
          id: makeId('membership'),
          user_id: userId,
          team_id: teamId,
          role: 'member',
          is_player: true,
          jersey,
          positions: player.position == null ? [] : [player.position]
        })
        .execute()
      jerseys.set(player, jersey)
      gumboIds.set(player, await ensureGumboId(db, userId))
    }
  const setup = replaySetup(player => gumboIds.get(player)!)
  for (const [player, jersey] of jerseys)
    setup.players[gumboIds.get(player)!].jersey = jersey
  return {
    league,
    division,
    away,
    home,
    setup,
    ours: <T>(value: T): T =>
      JSON.parse(
        JSON.stringify(value)
          .replaceAll(REPLAY_TEAMS.away.id, away)
          .replaceAll(REPLAY_TEAMS.home.id, home)
      ) as T
  }
}

/** Posts a game scored on `sides.setup` as the scoring screen would. */
export async function postScoredGame(
  db: Kysely<Database>,
  sides: ReplaySides,
  gameId: string,
  stored: StoredGame
): Promise<void> {
  const plays = sides.ours(stored.plays)
  const currentPlay = sides.ours(stored.currentPlay)
  await postGamePlays(
    db,
    gameId,
    asPostEventsBody({
      plays: plays.map(play => withoutNames(play)),
      currentPlay:
        currentPlay == null ? currentPlay : withoutNames(currentPlay),
      mode: 'live',
      source: { system: 'teamstation' }
    }),
    undefined,
    undefined,
    { answer: 'all' }
  )
}
