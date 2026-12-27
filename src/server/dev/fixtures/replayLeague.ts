import { asPostEventsBody, type GumboPlay } from '../../../common/gumboPlay'
import { makeId } from '../../../common/ids'
import { importBodyOf } from '../../../common/scoring/importBody'
import type { StoredGame } from '../../../common/scoring/session'
import { withoutNames } from '../../../common/scoring/storedNames'
import type { UserId } from '../../../common/userId'
import {
  AWAY_PLAYERS,
  finalGame,
  HOME_PLAYERS,
  importedThenScoredGame,
  inProgressGame,
  type Player,
  rallyGame,
  REPLAY_TEAMS,
  replaySetup
} from '../../../test/replayGameFixture'
import { postGamePlays } from '../../events/postPlays'
import { importPlays } from '../../import/v1/replay'
import { drain } from '../../statsBuilder/builder'
import { ensureGumboId, insertUser } from '../../users/insertUser'
import { firstTwoInningsBody, REPLAY_IMPORTER, seedJersey } from '../replaySeed'
import {
  createAccount,
  type FixtureManifest,
  type WorldContext
} from './accounts'

/**
 * The replay seed's league (`src/server/dev/replaySeed.ts`) under ids of
 * its own, so a world never meets another on a shared stack: one division,
 * the Harbor Hawks visiting the Valley Pines, the replay fixture's game
 * stored four ways (final, in progress, its first two innings imported and
 * the rest scored, and imported whole, each import through import API v1),
 * the short rally game whose grand slam scores three runners, a game that
 * has not started (scheduled for the next day, with no events), and the
 * seed's five people:
 *
 * - `team`, a member of the Pines; `scorer`, a member who keeps their score;
 * - `division`, a member of the division; `league`, a member of the league;
 * - `outsider`, who belongs to none of it.
 *
 * Each side's players are rostered with the seed's jerseys, the visitors
 * from 1 and the home side from 21.
 */
export async function runReplayLeague(
  context: WorldContext
): Promise<FixtureManifest> {
  const world = 'replay-league'
  const { db, nonce } = context
  const league = makeId('league')
  const division = makeId('division')
  const away = makeId('team')
  const home = makeId('team')
  await db
    .insertInto('leagues')
    .values({ id: league, name: `Replay League ${nonce}` })
    .execute()
  await db
    .insertInto('divisions')
    .values({
      id: division,
      league_id: league,
      name: 'Replay Division',
      year: 2026,
      starts_on: '2026-01-01',
      ends_on: '2026-12-31'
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
  const userIds = new Map<number, UserId>()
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
      const gumboId = await ensureGumboId(db, userId)
      gumboIds.set(player, gumboId)
      userIds.set(gumboId, userId)
    }

  const team = await createAccount(context, world, 'team', {
    first: 'Calder',
    last: 'Wrenfield'
  })
  const scorer = await createAccount(context, world, 'scorer', {
    first: 'Wynne',
    last: 'Halloway'
  })
  const divisionMember = await createAccount(context, world, 'division', {
    first: 'Mabry',
    last: 'Tolliver'
  })
  const leagueMember = await createAccount(context, world, 'league', {
    first: 'Wilder',
    last: 'Pennick'
  })
  const outsider = await createAccount(context, world, 'outsider', {
    first: 'Garrow',
    last: 'Linsey'
  })
  for (const account of [team, scorer])
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: account.userId,
        team_id: home,
        role: 'member'
      })
      .execute()
  await db
    .insertInto('scope_roles')
    .values({
      id: makeId('scopeRole'),
      user_id: scorer.userId,
      scope_type: 'team',
      scope_id: home,
      role: 'scorekeeper'
    })
    .execute()
  await db
    .insertInto('division_members')
    .values({
      id: makeId('divisionMember'),
      user_id: divisionMember.userId,
      division_id: division
    })
    .execute()
  await db
    .insertInto('league_members')
    .values({
      id: makeId('leagueMember'),
      user_id: leagueMember.userId,
      league_id: league
    })
    .execute()

  const games = {
    finalGame: makeId('game'),
    inProgressGame: makeId('game'),
    importedThenScoredGame: makeId('game'),
    importedGame: makeId('game'),
    rallyGame: makeId('game'),
    notStartedGame: makeId('game')
  }
  // The game being played starts last of the played games, so it is the
  // league's newest and the home screen's hero shows it live; the others
  // start a minute before it. The game that has not started starts a day
  // after it and is never given an event, so it has not started however
  // long after the seeding the world is used.
  const start = new Date()
  const startOf = (id: string): Date =>
    id === games.inProgressGame
      ? start
      : id === games.notStartedGame
        ? new Date(start.getTime() + 24 * 60 * 60_000)
        : new Date(start.getTime() - 60_000)
  for (const id of Object.values(games))
    await db
      .insertInto('games')
      .values({
        id,
        home_team_id: home,
        away_team_id: away,
        division_id: division,
        start_at: startOf(id),
        venue: 'Replay Field',
        status: 'scheduled'
      })
      .execute()

  const setup = replaySetup(player => gumboIds.get(player)!)
  for (const [player, jersey] of jerseys)
    setup.players[gumboIds.get(player)!].jersey = jersey
  // The fixture's documents name its own teams: these are this world's.
  const ours = <T>(value: T): T =>
    JSON.parse(
      JSON.stringify(value)
        .replaceAll(REPLAY_TEAMS.away.id, away)
        .replaceAll(REPLAY_TEAMS.home.id, home)
    ) as T
  const final = await finalGame(setup)
  // As the seed posts them: naming nobody, ids and structured credits only.
  const post = async (
    gameId: string,
    stored: { plays: GumboPlay[]; currentPlay: StoredGame['currentPlay'] }
  ): Promise<void> => {
    const plays = ours(stored.plays)
    const currentPlay = ours(stored.currentPlay)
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
  // As the seed imports them: plays TeamStation scored, sent through import
  // API v1 as their records' actions and times, each player named by his
  // account.
  const importScored = async (
    gameId: string,
    body: typeof firstTwoInningsBody
  ): Promise<void> => {
    await importPlays(
      db,
      gameId,
      body(
        ours(final.plays),
        id => {
          const userId = userIds.get(id)
          if (userId == null) throw new Error(`No seeded player ${id}`)
          return userId
        },
        { system: REPLAY_IMPORTER, eventId: gameId },
        { away: { id: away }, home: { id: home } }
      )
    )
  }
  await post(games.finalGame, final)
  await post(games.inProgressGame, await inProgressGame(setup))
  // The first two innings came through import v1, as the final game scored
  // them, and the scorer picked the game up from there.
  const mixed = await importedThenScoredGame(setup)
  await importScored(games.importedThenScoredGame, firstTwoInningsBody)
  await post(games.importedThenScoredGame, {
    plays: mixed.plays.filter(play => 'teamStation' in play),
    currentPlay: mixed.currentPlay
  })
  await post(games.rallyGame, await rallyGame(setup))
  await importScored(games.importedGame, importBodyOf)
  await drain(db, () => new Date())
  return {
    world,
    nonce,
    accounts: {
      team,
      scorer,
      division: divisionMember,
      league: leagueMember,
      outsider
    },
    ids: {
      league,
      division,
      awayTeam: away,
      homeTeam: home,
      ...games
    }
  }
}
