import { sql } from 'kysely'

import { asPostEventsBody, type GumboPlay } from '../../../common/gumboPlay'
import { makeId } from '../../../common/ids'
import type { Role } from '../../../common/roles'
import type { StoredGame } from '../../../common/scoring/session'
import { withoutNames } from '../../../common/scoring/storedNames'
import { MAIN_FIELD } from '../../../common/venues'
import {
  asImported,
  asImportedWithPitches,
  finalGame,
  inProgressGame,
  scored
} from '../../../test/replayGameFixture'
import { postGamePlays } from '../../events/postPlays'
import { drain } from '../../statsBuilder/builder'
import {
  createAccount,
  type FixtureAccount,
  type FixtureManifest,
  type Person,
  type WorldContext
} from './accounts'
import {
  createReplaySides,
  postScoredGame,
  type ReplaySides
} from './replaySides'

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS
const FIELD_SIZE = '46/60'

/** Each account and the roles it holds on the home team. */
const PEOPLE: Record<string, { person: Person; roles: Role[] }> = {
  scorer: {
    person: { first: 'Walker', last: 'Buehler' },
    roles: ['scorekeeper']
  },
  all: {
    person: { first: 'Kiké', last: 'Hernández' },
    roles: ['coach', 'scorekeeper', 'songkeeper', 'videographer']
  },
  admin: { person: { first: 'Babe', last: 'Ruth' }, roles: [] },
  coach: { person: { first: 'Dave', last: 'Roberts' }, roles: ['coach'] },
  member: { person: { first: 'Clayton', last: 'Kershaw' }, roles: [] }
}

/** `scoreOnlyFinal`: the home side won 9 to 4 and batted in the 6th. */
export const SCORE_ONLY = {
  away: [1, 0, 2, 0, 0, 1],
  home: [3, 0, 0, 4, 1, 1]
}
/** `totalsOnlyFinal`: a score and nothing else. */
export const TOTALS_ONLY = { away: 2, home: 6 }

/**
 * Finished games of every kind a reopen meets, between the replay fixture's
 * two teams in one division, with one that is under way and one not yet played:
 *
 * - `recordedFinal`, scored in TeamStation days ago;
 * - `scoreOnlyFinal`, no plays, a line score through the bottom of the 6th;
 *   the last game to start, within the hour;
 * - `totalsOnlyFinal`, two totals and the lineups saved before it;
 * - `importedFinal`, an outside scorer's plays with their pitches, one of
 *   whose batters has no id, so none was given a TeamStation record;
 * - `convertedFinal`, the same at-bats with every batter named and no
 *   pitches, so each has a record and End Game is in the last one's; started
 *   within the hour;
 * - `unpitchedFinal`, ended in TeamStation before its first pitch; started
 *   within the hour, so its end time is ahead.
 *
 * `scorer` keeps the home team's score, `coach` coaches it, `all` holds every
 * role there but administrator, `member` holds none, and `admin` administers
 * the division and both teams. `rival` is a team outside the division that none
 * of them runs. The organization cutover is made, as the game settings need.
 */
export async function runReopenGames(
  context: WorldContext
): Promise<FixtureManifest> {
  const world = 'reopen-games'
  const { db, nonce } = context
  const now = Date.now()
  const day = (offset: number): string =>
    new Date(now + offset * DAY_MS).toISOString().slice(0, 10)
  await sql`
    INSERT INTO system_settings (key, value)
    VALUES ('creation.hierarchyReady', 'true')
    ON CONFLICT (key) DO UPDATE SET value = 'true'`.execute(db)
  const sides = await createReplaySides(db, {
    league: `Reopen League ${nonce}`,
    division: {
      name: `Reopen Division ${nonce}`,
      year: Number(day(0).slice(0, 4)),
      startsOn: day(-60),
      endsOn: day(60)
    }
  })
  const rival = makeId('team')
  await db
    .insertInto('teams')
    .values({ id: rival, name: `Copper Foxes ${nonce}` })
    .execute()
  const accounts = await createPeople(context, world, sides)
  const { venue, venueName, field } = await createVenue(context)

  const game = async (
    startsIn: number,
    values: { status?: 'final'; away?: number; home?: number } = {}
  ): Promise<string> => {
    const id = makeId('game')
    const start = now + startsIn
    await db
      .insertInto('games')
      .values({
        id,
        home_team_id: sides.home,
        away_team_id: sides.away,
        division_id: sides.division,
        start_at: new Date(start),
        end_at: new Date(start + 2 * HOUR_MS),
        timezone: 'UTC',
        venue: venueName,
        field_id: field,
        field_size: FIELD_SIZE,
        status: values.status ?? 'scheduled',
        home_score: values.home ?? null,
        away_score: values.away ?? null
      })
      .execute()
    return id
  }

  const recordedFinal = await game(-5 * DAY_MS)
  const final = await finalGame(sides.setup)
  await postScoredGame(db, sides, recordedFinal, final)

  const scoreOnlyFinal = await game(-20 * MINUTE_MS, {
    status: 'final',
    away: total(SCORE_ONLY.away),
    home: total(SCORE_ONLY.home)
  })
  await db
    .updateTable('games')
    .set({ linescore: JSON.stringify(scoreOnlyLine()) })
    .where('id', '=', scoreOnlyFinal)
    .execute()

  const totalsOnlyFinal = await game(-4 * DAY_MS)
  await postScoredGame(db, sides, totalsOnlyFinal, await lineupsOnly(sides))
  await db
    .updateTable('games')
    .set({
      status: 'final',
      away_score: TOTALS_ONLY.away,
      home_score: TOTALS_ONLY.home,
      linescore: null
    })
    .where('id', '=', totalsOnlyFinal)
    .execute()

  const theirs = sides.ours(final.plays)
  const importedFinal = await game(-3 * DAY_MS)
  await postImport(
    context,
    importedFinal,
    theirs
      .map(play => withoutNames(asImportedWithPitches(play)))
      .map(unnamedBatter)
  )
  const convertedFinal = await game(-40 * MINUTE_MS)
  await postImport(
    context,
    convertedFinal,
    theirs.map(play => withoutNames(asImported(play)))
  )

  const unpitchedFinal = await game(-50 * MINUTE_MS)
  await postScoredGame(
    db,
    sides,
    unpitchedFinal,
    await scored([{ type: 'gameFlow', kind: 'endGame' }], sides.setup)
  )
  const inProgress = await game(-2 * DAY_MS)
  await postScoredGame(db, sides, inProgress, await inProgressGame(sides.setup))
  const scheduledGame = await game(3 * DAY_MS)
  await drain(db, () => new Date())
  return {
    world,
    nonce,
    accounts,
    ids: {
      league: sides.league,
      division: sides.division,
      homeTeam: sides.home,
      awayTeam: sides.away,
      rival,
      venue,
      field,
      recordedFinal,
      scoreOnlyFinal,
      totalsOnlyFinal,
      importedFinal,
      convertedFinal,
      unpitchedFinal,
      inProgressGame: inProgress,
      scheduledGame
    }
  }
}

const total = (runs: number[]): number =>
  runs.reduce((sum, run) => sum + run, 0)

async function createPeople(
  context: WorldContext,
  world: string,
  sides: ReplaySides
): Promise<Record<string, FixtureAccount>> {
  const { db } = context
  const accounts: Record<string, FixtureAccount> = {}
  const give = async (
    userId: string,
    scope: { type: 'division' | 'team'; id: string },
    role: Role
  ): Promise<void> => {
    await db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userId,
        scope_type: scope.type,
        scope_id: scope.id,
        role
      })
      .execute()
  }
  for (const [name, { person, roles }] of Object.entries(PEOPLE)) {
    const account = await createAccount(context, world, name, person)
    accounts[name] = account
    await db
      .insertInto('memberships')
      .values({
        id: makeId('membership'),
        user_id: account.userId,
        team_id: sides.home,
        role: 'member'
      })
      .execute()
    for (const role of roles)
      await give(account.userId, { type: 'team', id: sides.home }, role)
  }
  const admin = accounts.admin.userId
  await give(admin, { type: 'division', id: sides.division }, 'admin')
  await give(admin, { type: 'team', id: sides.home }, 'admin')
  await give(admin, { type: 'team', id: sides.away }, 'admin')
  return accounts
}

async function createVenue(
  context: WorldContext
): Promise<{ venue: string; venueName: string; field: string }> {
  const { db, nonce } = context
  const venue = makeId('venue')
  const venueName = `Amber Gardens ${nonce}`
  const field = makeId('venueField')
  await db
    .insertInto('venues')
    .values({
      id: venue,
      google_place_id: `fixture:reopen-games:${nonce}`,
      name: venueName,
      address: '100 Example Avenue, San Diego, CA',
      latitude: 32.72,
      longitude: -117.16,
      timezone: 'America/Los_Angeles'
    })
    .execute()
  await db
    .insertInto('venue_fields')
    .values({
      id: field,
      venue_id: venue,
      name: MAIN_FIELD,
      sizes: [FIELD_SIZE]
    })
    .execute()
  return { venue, venueName, field }
}

/** An outside scorer's finished game. */
async function postImport(
  context: WorldContext,
  gameId: string,
  plays: GumboPlay[]
): Promise<void> {
  await postGamePlays(
    context.db,
    gameId,
    asPostEventsBody({ plays, source: { system: 'outsideScorer' } })
  )
}

/** The second at-bat as a scorer with no id for its batter sends it. */
function unnamedBatter(play: GumboPlay, index: number): GumboPlay {
  if (index !== 1) return play
  const id = play.matchup?.batter?.id
  const nobody = { fullName: 'Extra batter' }
  return {
    ...play,
    matchup: { ...play.matchup, batter: nobody },
    runners: play.runners?.map(runner =>
      runner.details?.runner?.id === id
        ? { ...runner, details: { ...runner.details, runner: nobody } }
        : runner
    )
  }
}

/** Lineups saved ahead of a game: the visitors change pitcher before it. */
async function lineupsOnly(sides: ReplaySides): Promise<StoredGame> {
  const { players, defense } = sides.setup.sides.away
  return await scored(
    [
      {
        type: 'lineup',
        kind: 'substitute',
        side: 'away',
        player: players[players.length - 1],
        replaces: defense.P!,
        position: 'P'
      }
    ],
    sides.setup
  )
}

function scoreOnlyLine(): Record<string, unknown> {
  const side = (
    runs: number[],
    totals: Record<string, number>
  ): Record<string, unknown> => ({
    runs,
    r: total(runs),
    ...totals
  })
  return {
    away: side(SCORE_ONLY.away, { h: 7, e: 2, bb: 3, k: 8, hr: 1, hbp: 0 }),
    home: side(SCORE_ONLY.home, { h: 11, e: 1, bb: 5, k: 4, hr: 2, hbp: 1 }),
    innings: SCORE_ONLY.away.map((runs, index) => ({
      num: index + 1,
      away: { runs, hits: null, errors: null, leftOnBase: null },
      home: {
        runs: SCORE_ONLY.home[index],
        hits: null,
        errors: null,
        leftOnBase: null
      }
    })),
    teams: {
      away: {
        runs: total(SCORE_ONLY.away),
        hits: 7,
        errors: 2,
        leftOnBase: null
      },
      home: {
        runs: total(SCORE_ONLY.home),
        hits: 11,
        errors: 1,
        leftOnBase: null
      }
    }
  }
}
