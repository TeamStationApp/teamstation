import type { Kysely } from 'kysely'

import { asGameProposal } from '../../../common/gameApprovals'
import { RECORDING_UPLOAD } from '../../../common/notifications'
import { atomic } from '../../db/atomic'
import type { Database } from '../../db/database'
import { addManagement } from '../../groups/participation'
import { proposeGame } from '../../schedule/gameApprovals'
import { createTeam } from '../../teams/createTeam'
import { ensureGumboId, insertUser } from '../../users/insertUser'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type WorldContext
} from './accounts'

/** Rows of each kind, for scenarios that count them. */
export const LONG_LISTS_SHAPE = {
  highlights: 300,
  /** Past what a request scans, so pages across them come back short. */
  uncoveredPlays: 1200,
  pendingNotices: 30,
  sentNotices: 25,
  historyNotices: 25,
  reminders: 2
}

const DAY = 24 * 60 * 60 * 1000
const VIDEO_SECONDS = 7200
const HIGHLIGHT_VIDEO_SECONDS = 14400
const INSERT_BATCH = 200
/** The Hawks' games: every other day, 400 days back and 150 ahead. */
const HAWKS_GAMES = 276

/** Invented people, with MLB players' names. */
const PEOPLE = {
  person: { first: 'Babe', last: 'Ruth' },
  opponent: { first: 'Lou', last: 'Gehrig' },
  umpire: { first: 'Mike', last: 'Trout' },
  viewer: { first: 'Cal', last: 'Ripken' }
}
/** The roster the plays name, in the batting order of the 300. */
const ROSTER = [
  { first: 'Mookie', last: 'Betts' },
  { first: 'Freddie', last: 'Freeman' },
  { first: 'Jose', last: 'Altuve' },
  { first: 'Juan', last: 'Soto' },
  { first: 'Corey', last: 'Seager' },
  { first: 'Bryce', last: 'Harper' }
]

interface SeededGame {
  id: string
  at: Date
  /** Its start has passed. */
  played: boolean
  video: boolean
  index: number
}

/** The id of the Hawks' game at `index` in the seed, under `nonce`. */
export function longListsGameId(nonce: string, index: number): string {
  return `gam_long_${nonce}_${String(index).padStart(3, '0')}`
}

async function insertAll<T>(
  rows: T[],
  insert: (batch: T[]) => Promise<unknown>
): Promise<void> {
  for (let start = 0; start < rows.length; start += INSERT_BATCH)
    await insert(rows.slice(start, start + INSERT_BATCH))
}

/** An administrator of a league or division, as creating one makes its creator. */
async function makeAdmin(
  db: Kysely<Database>,
  userId: string,
  kind: 'league' | 'division',
  id: string
): Promise<void> {
  await db
    .insertInto('scope_roles')
    .values({
      id: `scr_long_${id}`,
      user_id: userId as never,
      scope_type: kind,
      scope_id: id,
      role: 'admin',
      granted_by: userId as never
    })
    .execute()
}

/**
 * The long lists world: everything the paging and virtual list scenarios on a
 * phone scroll through (`app-shell/lists/long-lists-*`), the legacy long
 * lists seed as a world. The signed-in `person` (Babe Ruth) runs
 * Demo Hawks and Demo League A.
 *
 * - Demo Hawks play every other day for 18 months around the seed time, so
 *   the next game sits in the middle of the list, with a practice a week.
 * - One start is shared by eight games and a practice.
 * - 30 game invitations wait on the person, sent by the `opponent`'s Demo
 *   Eagles, and 25 the person sent wait on the Eagles: pending rows in the
 *   schedule, and the Pending and Sent notices. 25 more notices are History,
 *   and two upload reminders come first in Pending.
 * - Mookie Betts has plays in games with video, a run of games without,
 *   longer than a request scans, and hidden plays among them, so a page of
 *   his highlights can come up short, or empty, with more to read.
 * - One game has 300 highlights.
 * - Demo League A manages umpires: a Field 2 optional in the regular division
 *   and required in the playoffs division, two kinds of note, and assignments of the
 *   `umpire`. The person may sign up through a child who plays for the Hawks.
 * - The `viewer` is a member of Demo Playoffs who manages nothing, so the
 *   division reads to them as it does to anyone it doesn't answer to.
 *
 * Dates count from the seed's day at 18:00 UTC, so a world seeded on another
 * day has the same rows in the same order. Every id is under the nonce, and
 * the league's name carries it; the teams and divisions keep the names the
 * scenarios read, which only this world's person sees.
 */
export async function runLongLists(
  context: WorldContext
): Promise<FixtureManifest> {
  const { db, nonce } = context
  const world = 'long-lists'
  const accounts: Record<string, FixtureAccount> = {}
  for (const [role, person] of Object.entries(PEOPLE))
    accounts[role] = await createAccount(context, world, role, person)
  const user = accounts.person.userId
  const opponentUser = accounts.opponent.userId
  const umpireUser = accounts.umpire.userId
  const ours = (kind: string): string => `${kind}_long_${nonce}`

  const now = Date.now()
  const anchor = Math.floor(now / DAY) * DAY + 18 * 60 * 60 * 1000
  const on = (offset: number, hour = 18): Date =>
    new Date(anchor + offset * DAY + (hour - 18) * 60 * 60 * 1000)
  const dayText = (offset: number): string =>
    on(offset).toISOString().slice(0, 10)

  // Two leagues, each its creator's, with divisions as long as the games.
  const leagueA = ours('lea_a')
  const leagueB = ours('lea_b')
  await db
    .insertInto('leagues')
    .values([
      { id: leagueA, name: `Demo League A ${nonce}` },
      { id: leagueB, name: `Demo League B ${nonce}` }
    ])
    .execute()
  const divisionA = ours('sea_regular')
  const playoffs = ours('sea_playoffs')
  const divisionB = ours('sea_tournament')
  const startsOn = dayText(-430)
  await db
    .insertInto('divisions')
    .values(
      (
        [
          [divisionA, 'Demo Regular', leagueA],
          [playoffs, 'Demo Playoffs', leagueA],
          [divisionB, 'Demo Tournament', leagueB]
        ] as const
      ).map(([id, name, league]) => ({
        id,
        name,
        league_id: league,
        year: Number(startsOn.slice(0, 4)),
        starts_on: startsOn,
        ends_on: dayText(170),
        timezone: 'UTC'
      }))
    )
    .execute()
  await makeAdmin(db, user, 'league', leagueA)
  await makeAdmin(db, user, 'division', divisionA)
  await makeAdmin(db, user, 'division', playoffs)
  await makeAdmin(db, opponentUser, 'league', leagueB)
  await makeAdmin(db, opponentUser, 'division', divisionB)
  await db
    .insertInto('division_members')
    .values({
      id: ours('smb_viewer'),
      division_id: playoffs,
      user_id: accounts.viewer.userId as never
    })
    .execute()

  // Teams made the way the app makes them, then put in their league's divisions.
  const team = async (
    name: string,
    owner: string,
    league: string,
    divisions: string[]
  ): Promise<string> => {
    const { id } = await createTeam(
      db,
      { name, externalIds: [] },
      { userId: owner, isAdmin: false }
    )
    await db
      .updateTable('teams')
      .set({ league_id: league })
      .where('id', '=', id)
      .execute()
    await db
      .insertInto('division_teams')
      .values(
        divisions.map(division => ({ division_id: division, team_id: id }))
      )
      .onConflict(oc => oc.doNothing())
      .execute()
    await atomic(db, async trx => {
      await addManagement(trx, [{ teamId: id, divisionId: divisions[0] }])
    })
    return id
  }
  const hawks = await team('Demo Hawks', user, leagueA, [divisionA, playoffs])
  const owls = await team('Demo Owls', user, leagueA, [divisionA, playoffs])
  const foxes = await team('Demo Foxes', user, leagueA, [divisionA, playoffs])
  const eagles = await team('Demo Eagles', opponentUser, leagueB, [divisionB])
  const owlsOrFoxes = (index: number): string => (index % 4 < 2 ? owls : foxes)

  // The Hawks' games, some cancelled or unscored, a third of the final ones
  // with video.
  const games: SeededGame[] = []
  const gameRows = []
  const videoRows = []
  for (let index = 0; index < HAWKS_GAMES; index++) {
    const offset = -400 + index * 2
    const at = on(offset)
    const played = at.getTime() < now
    const id = longListsGameId(nonce, index)
    const cancelled = played && index % 41 === 40
    const unscored = played && index % 37 === 36
    const final = played && !cancelled && !unscored
    const video = final && index % 3 === 0
    games.push({ id, at, played, video, index })
    gameRows.push({
      id,
      home_team_id: index % 2 === 0 ? hawks : owlsOrFoxes(index),
      away_team_id: index % 2 === 0 ? owlsOrFoxes(index) : hawks,
      division_id: offset > 110 ? playoffs : divisionA,
      start_at: at,
      venue: `Demo Field ${(index % 3) + 1}`,
      timezone: 'UTC',
      status: cancelled
        ? ('cancelled' as const)
        : final
          ? ('final' as const)
          : ('scheduled' as const),
      home_score: final ? (index * 7) % 11 : null,
      away_score: final ? (index * 5) % 9 : null,
      notes: index % 5 === 0 ? 'North diamond entry' : null
    })
    if (video)
      videoRows.push({
        id: `vid_long_${nonce}_${index}`,
        game_id: id,
        kind: 'program' as const,
        storage: 'spaces' as const,
        status: 'ready' as const,
        title: 'Demo game video',
        start_at: at,
        duration_sec: VIDEO_SECONDS
      })
  }

  // Eight games at one start, and a practice at the same moment below.
  const tiedAt = on(-121)
  const tiedGameIds = Array.from(
    { length: 8 },
    (_, index) => `gam_long_${nonce}_tied_${index}`
  )
  for (const [index, id] of tiedGameIds.entries())
    gameRows.push({
      id,
      home_team_id: hawks,
      away_team_id: index % 2 === 0 ? owls : foxes,
      division_id: divisionA,
      start_at: tiedAt,
      venue: 'Demo Field 4',
      timezone: 'UTC',
      status: 'final' as const,
      home_score: index + 1,
      away_score: index,
      notes: null
    })

  // The game with 300 highlights, in its own afternoon.
  const highlightsGameId = `gam_long_${nonce}_highlights`
  const highlightsVideoId = `vid_long_${nonce}_highlights`
  const highlightsAt = on(-7, 13)
  gameRows.push({
    id: highlightsGameId,
    home_team_id: hawks,
    away_team_id: owls,
    division_id: divisionA,
    start_at: highlightsAt,
    venue: 'Demo Field 1',
    timezone: 'UTC',
    status: 'final' as const,
    home_score: 12,
    away_score: 9,
    notes: null
  })
  videoRows.push({
    id: highlightsVideoId,
    game_id: highlightsGameId,
    kind: 'program' as const,
    storage: 'spaces' as const,
    status: 'ready' as const,
    title: 'Demo game video',
    start_at: highlightsAt,
    duration_sec: HIGHLIGHT_VIDEO_SECONDS
  })
  await insertAll(gameRows, async batch => {
    await db.insertInto('games').values(batch).execute()
  })
  await insertAll(videoRows, async batch => {
    await db.insertInto('videos').values(batch).execute()
  })

  // Team events: a practice a week, every eighth a meeting, one on the tie.
  const eventRows = Array.from({ length: 79 }, (_, index) => ({
    id: `tev_long_${nonce}_${index}`,
    team_id: hawks,
    title: index % 8 === 7 ? 'Team meeting' : 'Practice',
    event_type: index % 8 === 7 ? ('other' as const) : ('practice' as const),
    start_at: on(-399 + index * 7, 17),
    timezone: 'UTC',
    venue: 'Demo Practice Field'
  }))
  eventRows.push({
    id: `tev_long_${nonce}_tied`,
    team_id: hawks,
    title: 'Practice',
    event_type: 'practice' as const,
    start_at: tiedAt,
    timezone: 'UTC',
    venue: 'Demo Practice Field'
  })
  await db.insertInto('team_events').values(eventRows).execute()

  // The roster, each player with the gumbo id a play's credit names.
  const roster: Array<{ first: string; last: string; gumboId: number }> = []
  let playerId = ''
  for (const [index, person] of ROSTER.entries()) {
    const userId = await insertUser(db, {
      display_name: `${person.first} ${person.last}`,
      first_name: person.first,
      last_name: person.last
    })
    await db
      .insertInto('memberships')
      .values({
        id: `mem_long_${nonce}_${index}`,
        team_id: hawks,
        user_id: userId,
        role: 'member',
        is_player: true,
        jersey: String(index + 1)
      })
      .execute()
    roster.push({ ...person, gumboId: await ensureGumboId(db, userId) })
    if (index === 0) playerId = userId
  }

  interface Play {
    id: string
    game: string
    at: Date
    person: (typeof roster)[number]
    index: number
    hidden: boolean
  }
  const plays: Play[] = []
  // The 300: one every 40 seconds, inside the four hour video.
  for (let index = 0; index < LONG_LISTS_SHAPE.highlights; index++)
    plays.push({
      id: `evt_long_${nonce}_h_${index}`,
      game: highlightsGameId,
      at: new Date(highlightsAt.getTime() + (index + 1) * 40_000),
      person: roster[index % roster.length],
      index,
      hidden: false
    })
  // Mookie's plays, newest first: games with video, then a long run of games
  // without, then games with video again, a fifth of them hidden.
  const final = games.filter(game => game.played).reverse()
  const hisGames = [
    ...final.slice(0, 60).filter(game => game.video),
    ...final.slice(60, 100).filter(game => !game.video),
    ...final.slice(100, 130).filter(game => game.video)
  ]
  let played = 0
  for (const game of hisGames)
    for (let inning = 0; inning < 4; inning++) {
      plays.push({
        id: `evt_long_${nonce}_p_${game.index}_${inning}`,
        game: game.id,
        at: new Date(game.at.getTime() + (inning + 1) * 600_000),
        person: roster[0],
        index: inning,
        hidden: played % 5 === 4
      })
      played++
    }
  const uncovered = final.slice(60, 100).find(game => !game.video)!
  for (let index = 0; index < LONG_LISTS_SHAPE.uncoveredPlays; index++)
    plays.push({
      id: `evt_long_${nonce}_u_${index}`,
      game: uncovered.id,
      at: new Date(uncovered.at.getTime() + (index + 1) * 1000),
      person: roster[0],
      // After the four innings it already has.
      index: index + 4,
      hidden: false
    })
  const words = [
    ['single', 'Single'],
    ['double', 'Double'],
    ['triple', 'Triple'],
    ['home_run', 'Home run']
  ] as const
  await insertAll(plays, async batch => {
    await db
      .insertInto('events')
      .values(
        batch.map(play => {
          const [eventType, label] = words[play.index % words.length]
          const name = `${play.person.first} ${play.person.last[0]}`
          const at = play.at.toISOString()
          return {
            id: play.id,
            gameId: play.game,
            startTime: at,
            battingTeamId: hawks,
            hidden: play.hidden,
            gumbo: JSON.stringify({
              about: {
                atBatIndex: play.index,
                inning: (play.index % 9) + 1,
                halfInning: 'bottom',
                isScoringPlay: false,
                startTime: at
              },
              result: { eventType, awayScore: 0, homeScore: 0 },
              credits: [
                {
                  eventType,
                  head: label,
                  teamId: hawks,
                  creditUserId: play.person.gumboId,
                  credit: { name, role: 'batter', position: null }
                }
              ]
            })
          }
        })
      )
      .execute()
  })

  // Invitations from either side, a second apart so that their order is the
  // same in every world seeded and a page ends on the same rows: the
  // Eagles' wait on the person, and the person's on the Eagles.
  let sent = now - 10 * 60 * 1000
  const proposal = async (
    index: number,
    from: 'person' | 'opponent'
  ): Promise<void> => {
    const mine = from === 'person'
    const clock = { now: () => new Date(sent) }
    await proposeGame(
      db,
      {
        userId: mine ? user : opponentUser,
        isAdmin: false,
        scopes: []
      },
      asGameProposal({
        sender: { kind: 'team', id: mine ? hawks : eagles },
        game: {
          homeTeamId: mine ? hawks : eagles,
          awayTeamId: mine ? eagles : hawks,
          divisionId: null,
          startAt: on(5 + index * 2 + (mine ? 1 : 0), 15).toISOString(),
          venue: 'Demo Field 2',
          status: 'scheduled'
        },
        idempotencyKey: `long-lists-${nonce}-${from}-${index}`
      }),
      clock
    )
    sent += 1000
  }
  for (let index = 0; index < LONG_LISTS_SHAPE.pendingNotices; index++)
    await proposal(index, 'opponent')
  for (let index = 0; index < LONG_LISTS_SHAPE.sentNotices; index++)
    await proposal(index, 'person')
  await db
    .insertInto('notification_events')
    .values(
      Array.from({ length: LONG_LISTS_SHAPE.historyNotices }, (_, index) => ({
        id: `nev_long_${nonce}_${index}`,
        source_type: 'schedulePublished',
        source_id: `long-lists-${nonce}-${index}`,
        revision: 1,
        actor_id: null,
        metadata: JSON.stringify({
          title: `Schedule published, week ${index + 1}`,
          description: 'The league published its next games.'
        }),
        recorded_recipients: [user],
        created_at: on(-index - 1)
      }))
    )
    .execute()
  // What Pending can dismiss, which comes before everything else there.
  const reminderId = (index: number): string =>
    `nev_long_${nonce}_reminder_${index}`
  await db
    .insertInto('notification_events')
    .values(
      Array.from({ length: LONG_LISTS_SHAPE.reminders }, (_, index) => ({
        id: reminderId(index),
        source_type: RECORDING_UPLOAD,
        source_id: `long-lists-${nonce}-reminder-${index}`,
        revision: 1,
        actor_id: user,
        metadata: JSON.stringify({
          title: `Upload your recording, angle ${index + 1}`,
          description: 'Provide a higher-quality copy for future viewing.',
          gameId: highlightsGameId,
          liveStreamId: `lvs_long_${nonce}_${index}`
        }),
        recorded_recipients: [user],
        created_at: on(-index - 1)
      }))
    )
    .execute()

  // Umpires: the person can sign up, through a child who plays, as a parent
  // does. The types keep the `uty_` prefix the sign-up's label shows.
  const plateType = `uty_plate_${nonce}`
  const fieldType = `uty_field_${nonce}`
  const level = ours('ulv_majors')
  const uniform = ours('unt_uniform')
  const contact = ours('unt_contact')
  await db
    .insertInto('umpire_types')
    .values([
      { id: plateType, league_id: leagueA, name: 'Plate', position: 0 },
      { id: fieldType, league_id: leagueA, name: 'Field', position: 1 }
    ])
    .execute()
  await db
    .updateTable('leagues')
    .set({ umpire_management: true, umpire_credits: true })
    .where('id', '=', leagueA)
    .execute()
  await db
    .insertInto('league_members')
    .values({
      id: ours('lmb_umpire'),
      league_id: leagueA,
      user_id: user as never,
      role: 'member'
    })
    .execute()
  await db
    .insertInto('league_umpires')
    .values(
      [user, umpireUser].map(id => ({
        league_id: leagueA,
        user_id: id as never,
        granted_by: user as never
      }))
    )
    .execute()
  const child = await insertUser(db, {
    display_name: 'Ichiro Suzuki',
    first_name: 'Ichiro',
    last_name: 'Suzuki'
  })
  await db
    .insertInto('user_links')
    .values({
      id: ours('lnk_umpire'),
      user_id: user as never,
      related_user_id: child,
      kind: 'guardian'
    })
    .execute()
  await db
    .insertInto('memberships')
    .values({
      id: ours('mem_umpire'),
      team_id: hawks,
      user_id: child,
      is_player: true,
      role: 'member'
    })
    .execute()
  await db
    .insertInto('umpire_levels')
    .values({ id: level, league_id: leagueA, name: 'majors', position: 0 })
    .execute()
  await db
    .insertInto('division_umpire_requirements')
    .values(
      [divisionA, playoffs].map(division => ({
        division_id: division,
        level_id: level
      }))
    )
    .execute()
  // The regular division: a plate and a field umpire, and a second field
  // umpire optional; the playoffs: two field umpires, both required.
  await db
    .insertInto('division_umpire_type_requirements')
    .values([
      {
        division_id: divisionA,
        type_id: plateType,
        required_count: 1,
        optional_count: 0
      },
      {
        division_id: divisionA,
        type_id: fieldType,
        required_count: 1,
        optional_count: 1
      },
      {
        division_id: playoffs,
        type_id: plateType,
        required_count: 1,
        optional_count: 0
      },
      {
        division_id: playoffs,
        type_id: fieldType,
        required_count: 2,
        optional_count: 0
      }
    ])
    .execute()
  await db
    .insertInto('umpire_certifications')
    .values(
      [user, umpireUser].flatMap(id =>
        [plateType, fieldType].map(typeId => ({
          user_id: id as never,
          level_id: level,
          type_id: typeId,
          enabled: true
        }))
      )
    )
    .execute()
  await db
    .insertInto('umpire_note_types')
    .values([
      { id: uniform, league_id: leagueA, name: 'Uniform', position: 0 },
      { id: contact, league_id: leagueA, name: 'Field contact', position: 1 }
    ])
    .execute()
  const seventh = games.filter(game => game.index % 7 === 0)
  await db
    .insertInto('game_umpire_notes')
    .values(
      seventh.flatMap(game => [
        {
          game_id: game.id,
          note_type_id: uniform,
          value: game.index % 2 === 0 ? 'Navy' : 'Gold'
        },
        ...(game.index % 3 === 0
          ? [{ game_id: game.id, note_type_id: contact, value: 'Demo contact' }]
          : [])
      ])
    )
    .execute()
  await db
    .insertInto('umpire_assignments')
    .values(
      games
        .filter(game => game.index % 9 === 0 && game.played)
        .map(game => ({
          game_id: game.id,
          slot: `${plateType}:1`,
          user_id: umpireUser as never,
          assigned_by: user as never
        }))
    )
    .execute()

  const ahead = games.filter(game => !game.played)
  return {
    world,
    nonce,
    accounts,
    ids: {
      league: leagueA,
      division: divisionA,
      playoffs,
      team: hawks,
      opponentTeam: eagles,
      /** The Hawks' first game after the seed time, and its place. */
      nextGame: ahead[0].id,
      nextGamePlace: String(ahead[0].index),
      /** The prefix of every Hawks game's id, before its place. */
      gamePrefix: `gam_long_${nonce}_`,
      player: playerId,
      highlightsGame: highlightsGameId,
      highlightsVideo: highlightsVideoId,
      tiedGames: tiedGameIds.join(','),
      /** The place of the first Hawks game after the tied ones, which have none. */
      tiedPlace: String(
        games.find(game => game.at.getTime() > tiedAt.getTime())!.index
      ),
      /** A game in the umpire table past its first page, open to the person. */
      umpireSignupGame: ahead[60].id,
      uniformNoteType: uniform,
      /** The reminder Pending shows first. */
      firstReminder: reminderId(1),
      highlights: String(LONG_LISTS_SHAPE.highlights),
      pendingNotices: String(LONG_LISTS_SHAPE.pendingNotices),
      sentNotices: String(LONG_LISTS_SHAPE.sentNotices),
      historyNotices: String(LONG_LISTS_SHAPE.historyNotices),
      reminders: String(LONG_LISTS_SHAPE.reminders)
    }
  }
}
