import {
  asGameDetail,
  type GameDetail,
  type RosterEntry
} from '../../common/api'
import { copyState } from '../../common/scoring/state'

/** The one practice game's id. No server game has it: theirs are UUIDs. */
export const PRACTICE_GAME_ID = 'practice'

/**
 * The first number of the block that people who exist only in practice take
 * their ids from: the placeholder players, the free agents, and everybody
 * created during a game. It is the last million safe integers, which no
 * account's number comes near.
 */
export const PRACTICE_ID_BASE = Number.MAX_SAFE_INTEGER - 999_999

/** The first of that block's numbers given out during a game. */
export const PRACTICE_CREATED_ID_BASE = PRACTICE_ID_BASE + 1_000

/** A team as practice holds it: a copy, which the game may change freely. */
export interface PracticeTeam {
  id: string
  name: string
  logoUrl: string | null
  /** The line under its name: a real team's division and league. */
  affiliations: string
  /** One of the two teams built into the app. */
  placeholder: boolean
  roster: RosterEntry[]
}

/**
 * A team for a practice game to play with. Its roster is copied through and
 * through, so nothing the game does to a player reaches the team it came from.
 */
export function practiceTeam(team: PracticeTeam): PracticeTeam {
  return { ...team, roster: team.roster.map(entry => copyState(entry)) }
}

/** The game the scoring screen reads, between two practice teams. */
export function practiceGameDetail(
  away: PracticeTeam,
  home: PracticeTeam
): GameDetail {
  return asGameDetail({
    id: PRACTICE_GAME_ID,
    awayTeamId: away.id,
    homeTeamId: home.id,
    awayTeamName: away.name,
    homeTeamName: home.name,
    awayLogoUrl: away.logoUrl,
    homeLogoUrl: home.logoUrl,
    nonMemberView: false,
    videos: [],
    divisionId: null,
    startAt: null,
    venue: null,
    status: 'scheduled',
    homeScore: null,
    awayScore: null,
    ingestStatus: 'none',
    ingestMessage: null
  })
}
