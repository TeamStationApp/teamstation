import { asPostEventsBody } from '../../../common/gumboPlay'
import { makeId } from '../../../common/ids'
import type { StoredGame } from '../../../common/scoring/session'
import { withoutNames } from '../../../common/scoring/storedNames'
import { emptyStatExtras, type StatExtras } from '../../../common/statExtras'
import type { UserId } from '../../../common/userId'
import {
  AWAY_PLAYERS,
  HOME_PLAYERS,
  type Player,
  REPLAY_TEAMS,
  replaySetup,
  scored
} from '../../../test/replayGameFixture'
import { postGamePlays } from '../../events/postPlays'
import { drain } from '../../statsBuilder/builder'
import { ensureGumboId, insertUser } from '../../users/insertUser'
import { nineInningActions } from '../statsTablesSeed'
import {
  createAccount,
  type FixtureManifest,
  type Person,
  type WorldContext
} from './accounts'
import { runReplayGames } from './replayGames'
import { seedScoringPosition } from './scoringPosition'

/**
 * The stats tables' world: `replay-games`' two teams, division and games,
 * seeded under this world's nonce, with what `statsTablesSeed.ts` adds to the
 * replay seed, under ids of its own:
 *
 * - Mookie Betts, of the Valley Pines, also has stored lines for two teams
 *   both called Hawks (one in Spring 2026, one in Fall 2025) and for the
 *   Ravens (Fall 2025), two of the Spring games sharing a start, and a Summer
 *   2024 game with a stored row and no line, so that division is offered in
 *   his filter and answers with nothing.
 * - A game nine innings long between the replay's two teams, scored play by
 *   play (`nineInningActions`) and still in progress, for a line score wider
 *   than a phone and a replay that opens at its end.
 * - `reader`, a site administrator who reads every name in full and coaches
 *   the Valley Pines, so the Coach Game box score of the replay's finished
 *   game opens.
 *
 * And the expanded statistics' team: the Guardians, whose Spring 2026 game
 * against the Royals has both sides' lines with their first plate
 * appearances, so each box score orders its batters by them, not by plate
 * appearances; a hitter who never pitched, a starter with a full pitching
 * line, and a reliever who faced two batters and got nobody out (`0.0`); and
 * a 2025 division in which the hitter has a stored row and no line, so 2025 is
 * offered in his filter and answers with nothing. `viewer` is a plain member
 * of the Guardians, who reads names short (`Steven K`).
 *
 * And the scoring-position tables' game, the Comets' against the Otters
 * (`seedScoringPosition`), with a player who bats and pitches.
 */

/** One of Mookie's stored games: who it was for, against whom, and his line. */
interface Line {
  key: string
  division: 'spring' | 'fall' | 'summer'
  team: 'hawksSpring' | 'hawksFall' | 'ravens'
  opponent: 'owls' | 'ravens' | 'hawksFall'
  home: boolean
  start: string
  batting?: { pa: number; ab: number; h: number; bb: number; rbi: number }
  /** Outs recorded, and earned runs. */
  pitching?: { outs: number; er: number }
}

/** `statsTablesSeed.ts`'s lines for him, which it does not export. */
const LINES: Line[] = [
  {
    key: 'spring1',
    division: 'spring',
    team: 'hawksSpring',
    opponent: 'owls',
    home: true,
    start: '2026-05-16T18:00:00Z',
    batting: { pa: 4, ab: 3, h: 2, bb: 1, rbi: 1 },
    pitching: { outs: 6, er: 1 }
  },
  {
    key: 'spring2',
    division: 'spring',
    team: 'hawksSpring',
    opponent: 'owls',
    home: false,
    start: '2026-05-23T18:00:00Z',
    batting: { pa: 3, ab: 3, h: 1, bb: 0, rbi: 0 }
  },
  {
    key: 'spring3',
    division: 'spring',
    team: 'hawksSpring',
    opponent: 'ravens',
    home: true,
    start: '2026-05-23T18:00:00Z',
    batting: { pa: 4, ab: 4, h: 0, bb: 0, rbi: 0 },
    pitching: { outs: 4, er: 0 }
  },
  {
    key: 'fall1',
    division: 'fall',
    team: 'hawksFall',
    opponent: 'owls',
    home: true,
    start: '2025-10-04T18:00:00Z',
    batting: { pa: 4, ab: 4, h: 3, bb: 0, rbi: 2 },
    pitching: { outs: 5, er: 2 }
  },
  {
    key: 'fall2',
    division: 'fall',
    team: 'ravens',
    opponent: 'owls',
    home: false,
    start: '2025-10-11T18:00:00Z',
    batting: { pa: 5, ab: 4, h: 1, bb: 1, rbi: 1 }
  },
  {
    key: 'fall3',
    division: 'fall',
    team: 'ravens',
    opponent: 'hawksFall',
    home: true,
    start: '2025-10-18T18:00:00Z',
    batting: { pa: 3, ab: 2, h: 1, bb: 1, rbi: 0 },
    pitching: { outs: 3, er: 0 }
  },
  {
    // Rostered, in the book, and never batted or pitched.
    key: 'summer1',
    division: 'summer',
    team: 'ravens',
    opponent: 'owls',
    home: true,
    start: '2024-07-10T18:00:00Z'
  }
]

const DIVISIONS = {
  spring: ['Spring 2026', 2026, '2026-03-01', '2026-06-30'],
  fall: ['Fall 2025', 2025, '2025-09-01', '2025-11-30'],
  summer: ['Summer 2024', 2024, '2024-06-01', '2024-08-31']
} as const

const TEAMS = {
  hawksSpring: ['Hawks', 'spring'],
  hawksFall: ['Hawks', 'fall'],
  ravens: ['Ravens', 'fall'],
  owls: ['Owls', 'fall']
} as const

const PEOPLE = {
  reader: { first: 'Dave', last: 'Roberts' },
  viewer: { first: 'Terry', last: 'Francona' }
}

/** The expanded statistics' players, each with their line in the game. */
interface ExpandedPlayer extends Person {
  key: string
  side: 'home' | 'away'
  /** The game's at-bat index of their first plate appearance. */
  firstPa?: number
  batting?: { pa: number; ab: number; h: number; hr?: number; bb: number }
  pitching?: { outs: number; bf: number; h: number; bb: number; er: number }
}

/**
 * Each side's second batter comes to the plate more often than its first,
 * so an order by plate appearances would lead with him: the box score leads
 * with whoever batted first.
 */
const EXPANDED: ExpandedPlayer[] = [
  {
    key: 'awayLead',
    side: 'away',
    first: 'Bobby',
    last: 'Witt',
    firstPa: 0,
    batting: { pa: 4, ab: 4, h: 2, bb: 0 }
  },
  {
    key: 'hitter',
    side: 'home',
    first: 'Steven',
    last: 'Kwan',
    firstPa: 1,
    batting: { pa: 4, ab: 3, h: 2, bb: 1 }
  },
  {
    key: 'awayPower',
    side: 'away',
    first: 'Salvador',
    last: 'Perez',
    firstPa: 2,
    batting: { pa: 5, ab: 4, h: 1, hr: 1, bb: 1 }
  },
  {
    key: 'homePower',
    side: 'home',
    first: 'Jose',
    last: 'Ramirez',
    firstPa: 3,
    batting: { pa: 5, ab: 5, h: 2, hr: 1, bb: 0 }
  },
  {
    key: 'pitcher',
    side: 'home',
    first: 'Tarik',
    last: 'Skubal',
    pitching: { outs: 18, bf: 24, h: 5, bb: 1, er: 2 }
  },
  {
    key: 'reliever',
    side: 'home',
    first: 'Casey',
    last: 'Mize',
    pitching: { outs: 0, bf: 2, h: 1, bb: 1, er: 1 }
  },
  {
    key: 'awayPitcher',
    side: 'away',
    first: 'Cole',
    last: 'Ragans',
    pitching: { outs: 24, bf: 31, h: 4, bb: 1, er: 3 }
  }
]

export async function runStatsTables(
  context: WorldContext
): Promise<FixtureManifest> {
  const world = 'stats-tables'
  const { db, nonce } = context
  const replay = await runReplayGames(context)
  const { homeTeam, awayTeam, division, finalGame } = replay.ids

  // The replay's players, by the ids `replay-games` gave them.
  const userOf = async (
    teamId: string,
    player: Player
  ): Promise<{ id: UserId; jersey: string | null }> =>
    await db
      .selectFrom('memberships')
      .innerJoin('users', 'users.id', 'memberships.user_id')
      .select(['users.id as id', 'memberships.jersey as jersey'])
      .where('memberships.team_id', '=', teamId)
      .where('users.first_name', '=', player.first)
      .where('users.last_name', '=', player.last)
      .executeTakeFirstOrThrow()
  const gumboIds = new Map<Player, number>()
  const jerseys = new Map<Player, string | null>()
  let playerId: UserId | undefined
  for (const [teamId, players] of [
    [awayTeam, AWAY_PLAYERS],
    [homeTeam, HOME_PLAYERS]
  ] as const)
    for (const player of players) {
      const row = await userOf(teamId, player)
      gumboIds.set(player, await ensureGumboId(db, row.id))
      jerseys.set(player, row.jersey)
      if (player.last === 'Betts') playerId = row.id
    }
  if (playerId == null) throw new Error('replay-games has no Mookie Betts')
  const bettsGumbo = await ensureGumboId(db, playerId)

  // The nine-inning game, scored, and its lines worked out by the builder.
  const nineInnings = makeId('game')
  await db
    .insertInto('games')
    .values({
      id: nineInnings,
      home_team_id: homeTeam,
      away_team_id: awayTeam,
      division_id: division,
      start_at: new Date(),
      venue: 'Replay Field',
      status: 'scheduled'
    })
    .execute()
  const setup = replaySetup(player => gumboIds.get(player)!)
  for (const [player, jersey] of jerseys)
    if (jersey != null) setup.players[gumboIds.get(player)!].jersey = jersey
  const nine: StoredGame = JSON.parse(
    JSON.stringify(await scored(nineInningActions(), setup))
      .replaceAll(REPLAY_TEAMS.away.id, awayTeam)
      .replaceAll(REPLAY_TEAMS.home.id, homeTeam)
  ) as StoredGame
  await postGamePlays(
    db,
    nineInnings,
    asPostEventsBody({
      plays: nine.plays.map(play => withoutNames(play)),
      currentPlay:
        nine.currentPlay == null
          ? nine.currentPlay
          : withoutNames(nine.currentPlay),
      mode: 'live',
      source: { system: 'teamstation' }
    }),
    undefined,
    undefined,
    { answer: 'all' }
  )
  await drain(db, () => new Date())

  // Mookie's other divisions and teams, and their games, written straight in
  // as the builder writes them.
  const divisionIds: Record<string, string> = {}
  for (const [key, [name, year, starts, ends]] of Object.entries(DIVISIONS)) {
    const id = makeId('division')
    divisionIds[key] = id
    await db
      .insertInto('divisions')
      .values({ id, name, year, starts_on: starts, ends_on: ends })
      .execute()
  }
  const teamIds: Record<string, string> = {}
  for (const [key, [name, divisionKey]] of Object.entries(TEAMS)) {
    const id = makeId('team')
    teamIds[key] = id
    await db.insertInto('teams').values({ id, name }).execute()
    await db
      .insertInto('division_teams')
      .values({ division_id: divisionIds[divisionKey], team_id: id })
      .execute()
  }
  const lineGames: Record<string, string> = {}
  for (const line of LINES) {
    const id = makeId('game')
    lineGames[line.key] = id
    const team = teamIds[line.team]
    const opponent = teamIds[line.opponent]
    await db
      .insertInto('games')
      .values({
        id,
        home_team_id: line.home ? team : opponent,
        away_team_id: line.home ? opponent : team,
        division_id: divisionIds[line.division],
        start_at: new Date(line.start),
        status: 'final'
      })
      .execute()
    await db
      .insertInto('game_player_stats')
      .values({
        id: makeId('gamePlayerStats'),
        game_id: id,
        gumbo_id: bettsGumbo,
        team_id: team,
        pa: line.batting?.pa ?? 0,
        ab: line.batting?.ab ?? 0,
        h: line.batting?.h ?? 0,
        singles: line.batting?.h ?? 0,
        bb: line.batting?.bb ?? 0,
        rbi: line.batting?.rbi ?? 0,
        pitch_outs: line.pitching?.outs ?? 0,
        pitch_bf: line.pitching == null ? 0 : line.pitching.outs + 2,
        pitch_h: line.pitching == null ? 0 : 1,
        pitch_er: line.pitching?.er ?? 0
      })
      .execute()
  }

  // The reader: an administrator who coaches the Valley Pines.
  const reader = await createAccount(context, world, 'reader', PEOPLE.reader, {
    isAdmin: true
  })
  await db
    .insertInto('scope_roles')
    .values({
      id: makeId('scopeRole'),
      user_id: reader.userId,
      scope_type: 'team',
      scope_id: homeTeam,
      role: 'coach'
    })
    .execute()

  const expanded = await seedExpanded(context, world, nonce)
  const scoringPosition = await seedScoringPosition(context)
  return {
    world,
    nonce,
    accounts: { ...replay.accounts, reader, viewer: expanded.viewer },
    ids: {
      ...replay.ids,
      playerId,
      boxScoreGame: finalGame,
      coachTeam: homeTeam,
      nineInnings,
      springDivision: divisionIds.spring,
      fallDivision: divisionIds.fall,
      summerDivision: divisionIds.summer,
      hawksSpring: teamIds.hawksSpring,
      hawksFall: teamIds.hawksFall,
      ravens: teamIds.ravens,
      owls: teamIds.owls,
      ...Object.fromEntries(
        Object.entries(lineGames).map(([key, id]) => [`${key}Game`, id])
      ),
      ...expanded.ids,
      ...scoringPosition
    }
  }
}

/** The Guardians, the Royals, their game, and the hitter's empty 2025. */
async function seedExpanded(
  context: WorldContext,
  world: string,
  nonce: string
): Promise<{
  viewer: FixtureManifest['accounts'][string]
  ids: Record<string, string>
}> {
  const { db } = context
  const divisions = {
    expandedDivision: ['Summer 2026', 2026, '2026-04-01', '2026-08-31'],
    expandedPastDivision: ['Summer 2025', 2025, '2025-04-01', '2025-08-31']
  } as const
  const ids: Record<string, string> = {}
  for (const [key, [name, year, starts, ends]] of Object.entries(divisions)) {
    ids[key] = makeId('division')
    await db
      .insertInto('divisions')
      .values({ id: ids[key], name, year, starts_on: starts, ends_on: ends })
      .execute()
  }
  ids.expandedTeam = makeId('team')
  ids.expandedOpponent = makeId('team')
  for (const [id, name] of [
    [ids.expandedTeam, `Guardians ${nonce}`],
    [ids.expandedOpponent, `Royals ${nonce}`]
  ]) {
    await db.insertInto('teams').values({ id, name }).execute()
    for (const divisionId of [ids.expandedDivision, ids.expandedPastDivision])
      await db
        .insertInto('division_teams')
        .values({ division_id: divisionId, team_id: id })
        .execute()
  }
  const teamOf = (side: 'home' | 'away'): string =>
    side === 'home' ? ids.expandedTeam : ids.expandedOpponent

  for (const [key, start, divisionId] of [
    ['expandedGame', '2026-06-13T17:00:00Z', ids.expandedDivision],
    ['expandedPastGame', '2025-06-14T17:00:00Z', ids.expandedPastDivision]
  ] as const) {
    ids[key] = makeId('game')
    await db
      .insertInto('games')
      .values({
        id: ids[key],
        home_team_id: ids.expandedTeam,
        away_team_id: ids.expandedOpponent,
        division_id: divisionId,
        start_at: new Date(start),
        venue: 'Progressive Field',
        status: 'final',
        home_score: 5,
        away_score: 3
      })
      .execute()
  }

  const gumbo: Record<string, number> = {}
  for (const player of EXPANDED) {
    const userId = await insertUser(db, {
      display_name: `${player.first} ${player.last}`,
      first_name: player.first,
      last_name: player.last,
      bats: 'left',
      throws: 'left'
    })
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: userId,
        team_id: teamOf(player.side),
        role: 'member',
        is_player: true
      })
      .execute()
    ids[player.key] = userId
    gumbo[player.key] = await ensureGumboId(db, userId)
    const extra: StatExtras = {
      ...emptyStatExtras(),
      firstPa: player.firstPa ?? null,
      appeared: player.pitching != null
    }
    await db
      .insertInto('game_player_stats')
      .values({
        id: makeId('gamePlayerStats'),
        game_id: ids.expandedGame,
        gumbo_id: gumbo[player.key],
        team_id: teamOf(player.side),
        pa: player.batting?.pa ?? 0,
        ab: player.batting?.ab ?? 0,
        h: player.batting?.h ?? 0,
        singles: (player.batting?.h ?? 0) - (player.batting?.hr ?? 0),
        hr: player.batting?.hr ?? 0,
        bb: player.batting?.bb ?? 0,
        pitch_outs: player.pitching?.outs ?? 0,
        pitch_bf: player.pitching?.bf ?? 0,
        pitch_h: player.pitching?.h ?? 0,
        pitch_bb: player.pitching?.bb ?? 0,
        pitch_er: player.pitching?.er ?? 0,
        pitch_r: player.pitching?.er ?? 0,
        extra: JSON.stringify(extra)
      })
      .execute()
  }
  // Rostered in 2025, in the book, and never batted or pitched.
  await db
    .insertInto('game_player_stats')
    .values({
      id: makeId('gamePlayerStats'),
      game_id: ids.expandedPastGame,
      gumbo_id: gumbo.hitter,
      team_id: ids.expandedTeam
    })
    .execute()

  const viewer = await createAccount(context, world, 'viewer', PEOPLE.viewer)
  await db
    .insertInto('memberships')
    .values({
      id: makeId('membership'),
      user_id: viewer.userId,
      team_id: ids.expandedTeam,
      role: 'member'
    })
    .execute()
  return { viewer, ids }
}
