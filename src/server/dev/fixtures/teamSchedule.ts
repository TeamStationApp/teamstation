import { makeId } from '../../../common/ids'
import {
  type FixtureDivision,
  TEAM_ID,
  TEAM_NAME,
  teamScheduleGames
} from '../../../test/teamScheduleFixture'
import { ensureGumboId, insertUser } from '../../users/insertUser'
import {
  createAccount,
  type FixtureManifest,
  type Person,
  type WorldContext
} from './accounts'

/** Invented people with MLB players' names, as `AGENTS.md` asks of test data. */
const PEOPLE = {
  member: { first: 'Clayton', last: 'Kershaw' },
  coach: { first: 'Dave', last: 'Roberts' }
}

/**
 * The team's players, the first of them the one whose page the player
 * scenarios open, as the team-schedule fixture's roster has them.
 */
const PLAYERS: Array<Person & { jersey: string; positions: string[] }> = [
  { first: 'Mookie', last: 'Betts', jersey: '50', positions: ['RF'] },
  { first: 'Freddie', last: 'Freeman', jersey: '5', positions: ['1B'] },
  { first: 'Shohei', last: 'Ohtani', jersey: '17', positions: ['P', 'DH'] },
  { first: 'Aaron', last: 'Judge', jersey: '99', positions: ['CF'] },
  { first: 'Juan', last: 'Soto', jersey: '22', positions: ['LF'] },
  { first: 'Bobby', last: 'Witt', jersey: '7', positions: ['SS'] },
  { first: 'Jose', last: 'Ramirez', jersey: '11', positions: ['3B'] },
  { first: 'Corbin', last: 'Carroll', jersey: '7', positions: ['SS'] },
  { first: 'Gunnar', last: 'Henderson', jersey: '2', positions: ['SS'] },
  { first: 'Kyle', last: 'Tucker', jersey: '12', positions: ['RF'] },
  { first: 'Adley', last: 'Rutschman', jersey: '35', positions: ['C'] },
  { first: 'Tarik', last: 'Skubal', jersey: '27', positions: ['P'] },
  { first: 'Zack', last: 'Wheeler', jersey: '45', positions: ['P'] },
  { first: 'Logan', last: 'Webb', jersey: '22', positions: ['P'] }
]
/** Coaches beside the account that signs in as one. */
const COACHES: Person[] = [
  { first: 'Rob', last: 'Thomson' },
  { first: 'Brian', last: 'Snitker' }
]
/** Members of the team with no role who do not play. */
const SPECTATORS: Person[] = [
  { first: 'Alex', last: 'Bregman' },
  { first: 'Ichiro', last: 'Suzuki' },
  { first: 'Cal', last: 'Ripken' }
]

/** The four teams, one per division state, by the fixture's division names. */
const STATES: Array<{ key: FixtureDivision; division: string }> = [
  { key: 'normal', division: 'Spring' },
  { key: 'live', division: 'Summer' },
  { key: 'over', division: 'Fall' },
  { key: 'empty', division: 'Winter' }
]

/** How many highlights the player has, enough to run Videos past a screen. */
export const PLAYER_HIGHLIGHTS = 16
const HIGHLIGHT_WORDS = [
  ['single', 'Single'],
  ['double', 'Double'],
  ['triple', 'Triple'],
  ['home_run', 'Home run']
] as const

const DAY_MS = 86_400_000

function dayOf(at: number): string {
  return new Date(at).toISOString().slice(0, 10)
}

/**
 * The team screen's pinned pills and schedule
 * (`people/team-screen/pinned-head`, `pinned-head-device`).
 *
 * - Four teams named as the team-schedule fixture's team (`Mudcats`), each
 *   alone in a division of its own: `normal` (eight games behind the seed
 *   time, six ahead, a week apart), `live` (the same, the last of the eight
 *   being scored now), `over` (the fourteen games, all behind) and `empty`
 *   (no games). The opponents are the fixture's, one team each, in every
 *   division with games. The games are `teamScheduleGames`'s, at the seed time.
 * - On `normal`: three coaches, fourteen players and three members who do
 *   not play. The first player (`player`) bats and throws right, has a
 *   batting line in each of the team's finals and sixteen highlights, in the
 *   finals that have a program video. He is also on `over`, where he pitched
 *   each game: a division filter to `Spring` leaves his page without pitching.
 * - `member` is a member of all four teams, with no role.
 * - `coach` administers and coaches `normal`, so its gear and a player's
 *   Walk-up are theirs.
 *
 * Team and opponent names are the fixture's, so the screens read as its rows
 * do (`vs Falcons`); the league's name ends in the nonce, and every id is new.
 */
export async function runTeamSchedule(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const world = 'team-schedule'
  const member = await createAccount(context, world, 'member', PEOPLE.member)
  const coach = await createAccount(context, world, 'coach', PEOPLE.coach)
  const now = Date.now()
  const ids: Record<string, string> = { league: makeId('league') }
  await db
    .insertInto('leagues')
    .values({ id: ids.league, name: `Mudcats League ${nonce}` })
    .execute()

  // The opponents, one team each, by the name the fixture's rows give them.
  const opponents = new Map<string, string>()
  for (const game of teamScheduleGames(now))
    for (const name of [game.homeTeamName, game.awayTeamName])
      if (name !== TEAM_NAME && !opponents.has(name))
        opponents.set(name, makeId('team'))
  await db
    .insertInto('teams')
    .values(
      [...opponents].map(([name, id]) => ({
        id,
        name,
        league_id: ids.league,
        kind: 'full' as const,
        created_from: 'manual'
      }))
    )
    .execute()

  const games = new Map<FixtureDivision, Array<{ id: string; index: number }>>()
  for (const { key, division } of STATES) {
    const teamId = makeId('team')
    const divisionId = makeId('division')
    ids[`${key}Team`] = teamId
    ids[`${key}Division`] = divisionId
    const schedule = teamScheduleGames(now, key)
    const times = schedule.map(game => Date.parse(game.startAt))
    const first = Math.min(now - 30 * DAY_MS, ...times)
    const last = Math.max(now + 90 * DAY_MS, ...times)
    await db
      .insertInto('teams')
      .values({
        id: teamId,
        name: TEAM_NAME,
        league_id: ids.league,
        kind: 'full',
        created_from: 'manual'
      })
      .execute()
    await db
      .insertInto('divisions')
      .values({
        id: divisionId,
        league_id: ids.league,
        name: division,
        timezone: 'UTC',
        year: new Date(first).getUTCFullYear(),
        starts_on: dayOf(first - DAY_MS),
        ends_on: dayOf(last + DAY_MS)
      })
      .execute()
    await db
      .insertInto('division_teams')
      .values([
        { division_id: divisionId, team_id: teamId },
        ...(schedule.length === 0 ? [] : [...opponents.values()]).map(id => ({
          division_id: divisionId,
          team_id: id
        }))
      ])
      .execute()
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: member.userId,
        team_id: teamId,
        role: 'member',
        is_player: false
      })
      .execute()
    const teamOf = (fixtureId: string, name: string): string =>
      fixtureId === TEAM_ID ? teamId : opponents.get(name)!
    const rows = schedule.map((game, index) => ({
      id: makeId('game'),
      index,
      home_team_id: teamOf(game.homeTeamId, game.homeTeamName),
      away_team_id: teamOf(game.awayTeamId, game.awayTeamName),
      division_id: divisionId,
      start_at: new Date(game.startAt),
      venue: game.venue,
      timezone: 'UTC',
      status: game.status as 'scheduled' | 'inProgress' | 'final',
      home_score: game.homeScore,
      away_score: game.awayScore
    }))
    if (rows.length > 0)
      await db
        .insertInto('games')
        .values(rows.map(({ index, ...row }) => row))
        .execute()
    games.set(
      key,
      rows.map(({ id, index }) => ({ id, index }))
    )
  }
  const normal = ids.normalTeam
  const normalGames = teamScheduleGames(now, 'normal')
  const normalRows = games.get('normal')!
  // The game the schedule opens on, and the game being scored now.
  ids.nextGame =
    normalRows[normalGames.findIndex(game => game.status === 'scheduled')].id
  const liveIndex = teamScheduleGames(now, 'live').findIndex(
    game => game.status === 'inProgress'
  )
  ids.liveGame = games.get('live')![liveIndex].id

  // A pitch thrown in the live game: it has begun, so it is live.
  const liveStart = now - 60 * 60 * 1000
  await db
    .insertInto('events')
    .values({
      id: makeId('event'),
      gameId: ids.liveGame,
      startTime: new Date(liveStart + 60_000),
      battingTeamId: null,
      gumbo: JSON.stringify({
        about: { atBatIndex: 0, inning: 1, halfInning: 'top' },
        result: { eventType: 'single', awayScore: 0, homeScore: 0 },
        playEvents: [{ index: 0, isPitch: true }]
      })
    })
    .execute()

  // The coach: administers and coaches the team, and keeps its songs.
  await db
    .insertInto('memberships')
    .values({
      id: makeId('membership'),
      user_id: coach.userId,
      team_id: normal,
      role: 'member',
      is_player: false
    })
    .execute()
  for (const role of ['admin', 'coach'] as const)
    await db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: coach.userId,
        scope_type: 'team',
        scope_id: normal,
        role,
        granted_by: null,
        granted_at: new Date(now)
      })
      .execute()

  // The rest of the roster: coaches, players and members who do not play.
  const person = async (who: Person): Promise<string> =>
    await insertUser(db, {
      display_name: `${who.first} ${who.last}`,
      first_name: who.first,
      last_name: who.last,
      login_enabled: false,
      bats: 'right',
      throws: 'right'
    })
  for (const who of COACHES) {
    const userId = await person(who)
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: userId,
        team_id: normal,
        role: 'member',
        is_player: false
      })
      .execute()
    await db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userId,
        scope_type: 'team',
        scope_id: normal,
        role: 'coach',
        granted_by: null,
        granted_at: new Date(now)
      })
      .execute()
  }
  for (const who of SPECTATORS)
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: await person(who),
        team_id: normal,
        role: 'member',
        is_player: false
      })
      .execute()
  const gumbo = new Map<number, number>()
  for (const [index, who] of PLAYERS.entries()) {
    const userId = await person(who)
    if (index === 0) ids.player = userId
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: userId,
        team_id: normal,
        role: 'member',
        is_player: true,
        jersey: who.jersey,
        positions: who.positions
      })
      .execute()
    gumbo.set(index, await ensureGumboId(db, userId))
  }
  // The player is on the finished division's team too, where he pitched.
  await db
    .insertInto('memberships')
    .values({
      id: makeId('membership'),
      user_id: ids.player,
      team_id: ids.overTeam,
      role: 'member',
      is_player: true,
      jersey: PLAYERS[0].jersey,
      positions: ['P']
    })
    .execute()

  // A batting line for every player in each of the team's finals.
  const finals = normalRows.filter(
    ({ index }) => normalGames[index].status === 'final'
  )
  await db
    .insertInto('game_player_stats')
    .values(
      finals.flatMap(({ id }, game) =>
        PLAYERS.map((_, index) => {
          const h = (index + game) % 3
          return {
            id: makeId('gamePlayerStats'),
            game_id: id,
            gumbo_id: gumbo.get(index)!,
            team_id: normal,
            pa: 4,
            ab: 3,
            h,
            singles: h,
            bb: 1,
            k: (index + game) % 2,
            r: h > 1 ? 1 : 0,
            rbi: h,
            computed_at: new Date(now)
          }
        })
      )
    )
    .execute()
  // The player's pitching, all of it for the finished division's team.
  const overGames = games.get('over')!
  await db
    .insertInto('game_player_stats')
    .values(
      overGames.map(({ id }, game) => ({
        id: makeId('gamePlayerStats'),
        game_id: id,
        gumbo_id: gumbo.get(0)!,
        team_id: ids.overTeam,
        pitch_bf: 12,
        pitch_outs: 9,
        pitch_h: 2 + (game % 2),
        pitch_bb: 1,
        pitch_k: 4,
        pitch_r: 1,
        pitch_er: 1,
        computed_at: new Date(now)
      }))
    )
    .execute()

  // A program video on the finals the fixture gives one, and the player's
  // highlights spread among them.
  const filmed = finals.filter(({ index }) => normalGames[index].videoCount > 0)
  await db
    .insertInto('videos')
    .values(
      filmed.map(({ id, index }) => ({
        id: makeId('video'),
        game_id: id,
        kind: 'program' as const,
        storage: 'spaces' as const,
        status: 'ready' as const,
        title: 'Game video',
        start_at: new Date(normalGames[index].startAt),
        duration_sec: normalGames[index].durationSec
      }))
    )
    .execute()
  await db
    .insertInto('events')
    .values(
      Array.from({ length: PLAYER_HIGHLIGHTS }, (_, play) => {
        const { id, index } = filmed[play % filmed.length]
        const atBat = Math.floor(play / filmed.length)
        const at = new Date(
          Date.parse(normalGames[index].startAt) + (atBat + 1) * 300_000
        ).toISOString()
        const [eventType, head] = HIGHLIGHT_WORDS[play % HIGHLIGHT_WORDS.length]
        const home = normalGames[index].homeTeamId === TEAM_ID
        return {
          id: makeId('event'),
          gameId: id,
          startTime: at,
          battingTeamId: normal,
          gumbo: JSON.stringify({
            about: {
              atBatIndex: atBat,
              inning: atBat + 1,
              halfInning: home ? 'bottom' : 'top',
              isScoringPlay: false,
              startTime: at
            },
            result: { eventType, awayScore: 0, homeScore: 0 },
            credits: [
              {
                eventType,
                head,
                teamId: normal,
                creditUserId: gumbo.get(0)!,
                credit: {
                  name: `${PLAYERS[0].first} ${PLAYERS[0].last[0]}`,
                  role: 'batter',
                  position: null
                }
              }
            ]
          })
        }
      })
    )
    .execute()

  return {
    world,
    nonce,
    accounts: { member, coach },
    ids
  }
}
