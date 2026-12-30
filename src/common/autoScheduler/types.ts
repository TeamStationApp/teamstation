import type { ScheduleSettings } from '../divisionScheduling'
import type { Availability } from '../fieldAvailability'
import type { FieldSize } from '../venues'

/**
 * The Auto-Scheduler engine's input and output. The engine is pure and
 * deterministic for a given input: the server loads the input
 * (`src/server/autoScheduler/snapshot.ts`), runs `buildOptions`, and stores
 * what it returns. Instants are epoch milliseconds inside the engine and
 * ISO strings in its output, which is stored as JSON.
 */

/**
 * A division's settings as the engine reads them: every game it schedules is
 * a regular one, so the stored exhibition count is not sent. Its `fieldRanks`
 * has a number for every run field the division can use, in tenths.
 */
export type EngineSettings = Omit<ScheduleSettings, 'exhibitionGames'>

/**
 * A division of the run, with the teams it schedules. A division is only dates:
 * its days, blackouts and game windows are read in the zone of the field a
 * game is placed on.
 */
export interface EngineDivision {
  id: string
  name: string
  /** Its league, an index into the run's `leagues`; the first when left out. */
  league?: number
  settings: EngineSettings
  /**
   * Every active team of the division, flagged as an exhibition team or not:
   * each plays `regularGames`.
   */
  participants: string[]
}

/**
 * Divisions, of one league or several, whose teams also play each other. A
 * division is in one group at most.
 */
export interface EngineGroup {
  id: string
  /** What its unmet lines call it; its divisions' names when left out. */
  name?: string
  divisionIds: string[]
  /**
   * The crossovers each team of a division plays, by the division's id, out
   * of its `regularGames`: each on the home team's division's fields, at its
   * league's field times. A division at 0 plays none.
   */
  interleagueGames: Record<string, number>
}

/** A chosen field, with its effective availability. */
export interface EngineField {
  id: string
  name: string
  venueName: string
  /**
   * True while the field is its venue's only live field and still named
   * Main field, so the venue's name alone names it.
   */
  byVenue: boolean
  sizes: FieldSize[]
  /** The driving league's times; the only ones of a one-league run. */
  availability: Availability
  /**
   * Each run league's times, by its index in `leagues`: null (or left out)
   * for a league that does not use the field. Absent in a one-league run.
   */
  availabilityByLeague?: Array<Availability | null>
  /** Time a field needs between games of different sizes. */
  switchMinutes: number
}

/**
 * Something already holding a field or teams for a while that the run does
 * not count: another league's game on a chosen field, or a team's game in
 * another division. It only blocks time.
 */
export interface EngineBooking {
  /** Restrict this participant hold to games on fields in this time zone. */
  fieldTimezone?: string
  /** False when a team is unavailable but its coach is free. */
  holdsManager?: boolean
  /** Published or proposed interval retained only for the manager while another move is pending. */
  managerOnly?: boolean
  /**
   * The run may place a game over this booking's field hold, where no free
   * time is left for it. Its teams and head coaches stay held. Left out, the
   * field hold is as hard as a game of the run.
   */
  soft?: boolean
  /**
   * The league the booking belongs to, when it belongs to one: the server's
   * own record of whose time it is, never sent to a device.
   */
  leagueId?: string | null
  key: string
  /** The field it holds, if it is on a chosen field. */
  fieldId: string | null
  size: FieldSize | null
  /** The run's teams it holds. */
  teamIds: string[]
  start: number
  end: number
}

/**
 * A game of a run's division that stays where it is and counts toward its
 * teams' totals: a played game, one kept by Work around, one a team outside
 * the league consented to, one added by hand, or a scheduler proposal still
 * waiting for consent. It also holds its field and teams. An exhibition game
 * holds them the same way and counts toward no total. A game between two
 * divisions of the run that are in no group together is given once for each.
 */
export interface FixedGame {
  key: string
  divisionId: string
  homeTeamId: string
  awayTeamId: string
  exhibition: boolean
  fieldId: string | null
  size: FieldSize | null
  start: number
  end: number
}

export interface EngineInput {
  /** Teams sharing a manager in this run, including their teams outside the league. */
  headCoaches?: Record<string, string>
  /** The run's league ids; a run without them is one league's. */
  leagues?: string[]
  /** The division groups whose teams play crossovers. */
  groups?: EngineGroup[]
  divisions: EngineDivision[]
  fields: EngineField[]
  bookings: EngineBooking[]
  fixed: FixedGame[]
  /** Live games/proposals for weekly caps, independently of matchup totals.
   * Pending changes replace their game's weekly holding. Older inputs use fixed.
   */
  weeklyGames?: Array<{
    divisionId: string
    fieldId: string | null
    teamIds: string[]
    start: number
  }>
  /**
   * Sets of dates, each on the calendar of the field a game is on, that a
   * required matchup names as days it can't be on.
   */
  closedDays?: string[][]
  /** Team names, for the reasons and unmet lines. */
  teamNames: Record<string, string>
  /**
   * A partial run: only these teams get new games. The others' needs are
   * zero. Left out, every team of the run gets its games.
   */
  teamIds?: string[]
  /** No game starts before this instant: the run never schedules the past. */
  notBefore: number
  /** The first of the seeds the search runs from. */
  seed: number
  /**
   * The matchups to place, and only these: a recalculation's rejected games,
   * or the games listed for rescheduling and the games a partial build
   * replaces. When set, the engine places exactly these matchups instead of
   * pairing teams by need; counts are whatever they come to.
   */
  required?: Array<{
    key: string
    divisionId: string
    homeTeamId: string
    awayTeamId: string
    exhibition: boolean
    /**
     * Its set of `closedDays`: the days this one game can't be on. Its teams'
     * other games may be.
     */
    closed?: number
  }>
}

/** A game an option places. */
export interface PlannedGame {
  /** Stable within the option, e.g. `sea_a:tem_x:tem_y:2`. */
  key: string
  /** Its division; a crossover's is its home team's. */
  divisionId: string
  /** The division group of a crossover; absent for a division's own game. */
  groupId?: string
  homeTeamId: string
  awayTeamId: string
  exhibition: boolean
  fieldId: string
  size: FieldSize
  /** ISO instants. */
  startAt: string
  endAt: string
}

/** One team's line in an option's fairness summary. */
export interface FairnessRow {
  teamId: string
  divisionId: string
  /** Its games in the option, crossovers and fixed ones included, exhibitions not. */
  regularGames: number
  /** Games starting before 12:00, from 12:00 to 17:00, and after. */
  mornings: number
  afternoons: number
  evenings: number
  /** Games per weekday, Sunday first, each in its field's zone. */
  weekdays: number[]
  /** The fewest and most days between two of its games; null with fewer than two. */
  shortestGapDays: number | null
  longestGapDays: number | null
  doubleheaders: number
  /** Its crossovers, at home and away; absent for a team in no group. */
  interleague?: number
  crossHome?: number
  crossAway?: number
}

/** A count the option couldn't give, and why. */
export interface UnmetConstraint {
  /** The division it shows under; a group's line has its team's own. */
  divisionId: string
  /** The division group of a line about a team's crossovers. */
  groupId?: string
  /** "every team gets 11 of the 12 requested regular-season games" */
  message: string
  /** "not enough 50/70 field time to give every team 12 games" */
  cause: string
}

export interface ScheduleOption {
  /** Only the new games; fixed games stay where they are. */
  games: PlannedGame[]
  fairness: FairnessRow[]
  /** Why this option trails Option 1; empty for Option 1. */
  reasons: string[]
  unmet: UnmetConstraint[]
  /** The lexicographic score (lower is better), for tests and ordering. */
  score: number[]
}

/** A group's crossovers in the best option, fixed ones included. */
export interface GroupResult {
  groupId: string
  /** The games its teams ask for together. */
  wanted: number
  placed: number
}

export interface EngineResult {
  /** Up to three options, the recommended one first. */
  options: ScheduleOption[]
  /**
   * Set when no new game can be placed while some participant still needs
   * games; there are then no options. "not enough 50/70 field time to give
   * every team 30 games"
   */
  blocking: string | null
  /**
   * False when the solver stopped at its time limit and the admin used the
   * best schedule found, so it is not proven the best; true or absent when
   * proven.
   */
  provenOptimal?: boolean
  /** Each division group's crossovers; absent for a run without groups. */
  groups?: GroupResult[]
}
