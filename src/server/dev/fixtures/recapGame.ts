import { makeId } from '../../../common/ids'
import type { StoredGame } from '../../../common/scoring/session'
import {
  AWAY_PLAYERS,
  HOME_PLAYERS,
  MemoryStore,
  type Player,
  replayActions
} from '../../../test/replayGameFixture'
import { drain } from '../../statsBuilder/builder'
import {
  createAccount,
  type FixtureManifest,
  type WorldContext
} from './accounts'
import {
  addPlayer,
  gameSetup,
  post,
  restamped,
  scored,
  type Teams
} from './playsGame'

const PEOPLE = {
  member: { first: 'Alder', last: 'Quill' },
  scorer: { first: 'Rowan', last: 'Tally' },
  outsider: { first: 'Sorrel', last: 'Wynd' }
}

/** The stand-in recordings' length: the test pattern's (`e2e/README.md`). */
const FILM_SEC = 5630.3
/** The cameras start this long after the first pitch: earlier plays are on none. */
const FILM_AFTER_MS = 10 * 60_000
const DAY_MS = 24 * 60 * 60_000

/**
 * The game played out from `start`: its actions a step apart, and each play
 * lasting from its first to its last, which is when it is on video.
 */
export function timed(game: StoredGame, start: Date): StoredGame {
  const { plays, ...rest } = restamped(game, start)
  return {
    ...rest,
    plays: plays.map(play => {
      const times = (play as { teamStation?: { actionTimes?: string[] } })
        .teamStation?.actionTimes
      if (times == null || times.length === 0) return play
      const [startTime] = times
      const endTime = times[times.length - 1]
      return { ...play, about: { ...play.about, startTime, endTime } }
    })
  }
}

/**
 * What the Recap section's scenarios read: a league, a division and two
 * invented teams whose games are the replay fixture's, and three accounts —
 * `member` on the home team, `scorer` keeping its score, and `outsider`, on
 * neither team.
 *
 * - `final`: the whole game, its recap asked for, filmed by two cameras
 *   (`firstCamera`, `secondCamera`) from ten minutes in (`filmStart`), so its
 *   first plays are on no video.
 * - `live`: the same game one pitch from its last out, with a video marked
 *   live (`liveVideo`).
 * - `filming`: the whole game, its recap asked for, whose only video
 *   (`filmingVideo`) is still marked live.
 * - `scoreOnly`: final, holding the "Game over" row and nothing else.
 * - `older`: the whole game, played three weeks ago, with no recap yet.
 *
 * Each video's row says where its media would be: a scenario that plays one
 * copies the test pattern there (`test-pattern` with its `videoId`, as a
 * `single-file`), and one marked live then plays once it is `ready`.
 */
export async function runRecapGame(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const world = 'recap-game'
  const member = await createAccount(context, world, 'member', PEOPLE.member)
  const scorer = await createAccount(context, world, 'scorer', PEOPLE.scorer)
  const outsider = await createAccount(
    context,
    world,
    'outsider',
    PEOPLE.outsider
  )
  const now = new Date()
  // The latest noon (UTC) already past, so a final game's page reads one day
  // and hour whenever the world is made.
  const noon = new Date(now)
  noon.setUTCHours(12, 0, 0, 0)
  if (noon > now) noon.setUTCDate(noon.getUTCDate() - 1)
  const filmStart = new Date(noon.getTime() + FILM_AFTER_MS)

  const leagueId = makeId('league')
  const divisionId = makeId('division')
  const teams: Teams = {
    away: { id: makeId('team'), name: 'Cedar Creek Foxes' },
    home: { id: makeId('team'), name: 'Pine Hollow Herons' }
  }
  const starts = {
    final: noon,
    live: now,
    filming: noon,
    scoreOnly: noon,
    older: new Date(noon.getTime() - 21 * DAY_MS)
  }
  type GameName = keyof typeof starts
  const games: Record<GameName, string> = {
    final: makeId('game'),
    live: makeId('game'),
    filming: makeId('game'),
    scoreOnly: makeId('game'),
    older: makeId('game')
  }
  const setup = await db.transaction().execute(async trx => {
    await trx
      .insertInto('leagues')
      .values({ id: leagueId, name: `Recap League ${nonce}` })
      .execute()
    await trx
      .insertInto('divisions')
      .values({
        id: divisionId,
        league_id: leagueId,
        name: `Recap Division ${nonce}`,
        year: now.getUTCFullYear(),
        starts_on: `${now.getUTCFullYear()}-01-01`,
        ends_on: `${now.getUTCFullYear()}-12-31`
      })
      .execute()
    await trx.insertInto('teams').values([teams.away, teams.home]).execute()
    await trx
      .insertInto('division_teams')
      .values(
        [teams.away, teams.home].map(team => ({
          division_id: divisionId,
          team_id: team.id
        }))
      )
      .execute()
    const gumboIds = new Map<Player, number>()
    for (const [side, players] of [
      ['away', AWAY_PLAYERS],
      ['home', HOME_PLAYERS]
    ] as const)
      for (const [index, player] of players.entries())
        gumboIds.set(
          player,
          await addPlayer(trx, teams[side].id, player, index, side)
        )
    await trx
      .insertInto('memberships')
      .values(
        [member, scorer].map(account => ({
          id: makeId('membership'),
          user_id: account.userId as never,
          team_id: teams.home.id,
          role: 'member' as const
        }))
      )
      .execute()
    await trx
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: scorer.userId as never,
        scope_type: 'team',
        scope_id: teams.home.id,
        role: 'scorekeeper'
      })
      .execute()
    await trx
      .insertInto('games')
      .values(
        (Object.keys(games) as GameName[]).map(name => ({
          id: games[name],
          home_team_id: teams.home.id,
          away_team_id: teams.away.id,
          division_id: divisionId,
          start_at: starts[name],
          venue: 'Heron Field',
          status: 'scheduled' as const
        }))
      )
      .execute()
    return gameSetup(gumboIds, teams)
  })

  const actions = replayActions(setup)
  for (const [name, recap] of [
    ['final', 'queue'],
    ['filming', 'queue'],
    ['older', 'forget']
  ] as const) {
    const game = await scored(
      games[name],
      actions,
      setup,
      teams,
      new MemoryStore(),
      starts[name]
    )
    await post(
      db,
      games[name],
      timed(game, starts[name]),
      'teamstation',
      true,
      recap
    )
  }

  const lastPitch = actions.findLastIndex(action => action.type === 'pitch')
  await post(
    db,
    games.live,
    await scored(
      games.live,
      actions.slice(0, lastPitch),
      setup,
      teams,
      new MemoryStore(),
      now
    ),
    'teamstation'
  )

  const { plays } = await scored(
    games.scoreOnly,
    actions,
    setup,
    teams,
    new MemoryStore(),
    noon
  )
  const over = plays.find(play => play.result.eventType === 'final_score')!
  await post(
    db,
    games.scoreOnly,
    {
      plays: [{ ...over, about: { ...over.about, atBatIndex: 0 } }],
      currentPlay: null
    },
    'teamstation'
  )

  const videos = {
    firstCamera: makeId('video'),
    secondCamera: makeId('video'),
    liveVideo: makeId('video'),
    filmingVideo: makeId('video')
  }
  await db
    .insertInto('videos')
    .values(
      (
        [
          ['firstCamera', 'final', 'Home plate', 'ready', filmStart],
          ['secondCamera', 'final', 'First base', 'ready', filmStart],
          ['liveVideo', 'live', 'Home plate', 'live', now],
          ['filmingVideo', 'filming', 'Home plate', 'live', filmStart]
        ] as const
      ).map(([id, game, title, status, startAt]) => ({
        id: videos[id],
        game_id: games[game],
        title,
        kind: 'program' as const,
        status,
        storage: 'spaces' as const,
        start_at: startAt,
        start_at_source: 'manual' as const,
        duration_sec: FILM_SEC,
        width: 1920,
        height: 1080
      }))
    )
    .execute()

  await drain(db, () => new Date())
  return {
    world,
    nonce,
    accounts: { member, scorer, outsider },
    ids: {
      league: leagueId,
      division: divisionId,
      awayTeam: teams.away.id,
      homeTeam: teams.home.id,
      awayTeamName: teams.away.name,
      homeTeamName: teams.home.name,
      filmStart: filmStart.toISOString(),
      ...games,
      ...videos
    }
  }
}
