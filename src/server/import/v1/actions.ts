import type { Kysely } from 'kysely'

import {
  cleanAction,
  mapPlayers,
  type Problem,
  type ScoringAction
} from '../../../common/scoring/actions'
import type { PlayerRefV1 } from '../../../common/scoring/importBody'
import {
  asGameSetup,
  type GamePlayer,
  type GameSetup,
  type GameSide,
  isPosition,
  POSITIONS
} from '../../../common/scoring/state'
import type { Database } from '../../db/database'
import { gameAvailability } from '../../games/rosterAvailability'
import { IMPORT_MAX } from './limits'

/**
 * Import API v1's actions, mapped to the engine of the day. Kept for as long
 * as v1 is offered: v1's actions are TeamStation's `ScoringAction` as it
 * stood at v1, with every player named by user id (`PlayerRefV1`), or, in a
 * fielder field, by the position of an empty position's stand-in. Each is
 * named back by the session id the game's people give that user: the
 * `gumboId` of his entry in the game's rosters and seated guests, the rows
 * `startingSetup` gives its players from (`gameAvailability`).
 */

/** A refused action: why, in the session's problem codes. */
export class ActionProblem extends Error {
  readonly code: Problem['code']

  constructor(code: Problem['code'], message: string) {
    super(message)
    this.name = 'ActionProblem'
    this.code = code
  }
}

/** The game's people, by user id, as the session names them, and back. */
export interface GamePeople {
  idOf: (userId: string) => number | undefined
  userIdOf: (id: number) => string | undefined
}

/**
 * The game's people: both teams' rosters and the guests seated on either
 * side, by user id.
 */
export async function gamePeople(
  db: Kysely<Database>,
  gameId: string
): Promise<GamePeople> {
  const game = await db
    .selectFrom('games')
    .select([
      'id',
      'home_team_id',
      'away_team_id',
      'guests',
      'unrostered',
      'currentPlay',
      'pregame'
    ])
    .where('id', '=', gameId)
    .executeTakeFirstOrThrow()
  const availability = await gameAvailability(db, game, { roster: true })
  return peopleOf([
    ...availability.roster.away,
    ...availability.roster.home,
    ...availability.guestPlayers.away,
    ...availability.guestPlayers.home
  ])
}

/** People from roster rows: each row's user and its session id. */
export function peopleOf(
  rows: ReadonlyArray<{ userId: string; gumboId?: number | null }>
): GamePeople {
  const ids = new Map<string, number>()
  const users = new Map<number, string>()
  for (const row of rows) {
    if (row.gumboId == null) continue
    if (!ids.has(row.userId)) ids.set(row.userId, row.gumboId)
    if (!users.has(row.gumboId)) users.set(row.gumboId, row.userId)
  }
  return {
    idOf: userId => ids.get(userId),
    userIdOf: id => users.get(id)
  }
}

/** The session id of the player `raw` names in `field`, or why not. */
function playerId(raw: unknown, field: string, people: GamePeople): number {
  const userId =
    raw != null && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as { userId?: unknown }).userId
      : undefined
  if (typeof userId !== 'string' || userId === '')
    throw new ActionProblem(
      'malformed',
      `${field} must name a player as { userId }`
    )
  const id = people.idOf(userId)
  if (id == null)
    throw new ActionProblem(
      'unknownPlayer',
      `${field}: ${userId} is not one of this game's people`
    )
  return id
}

const isRecord = (raw: unknown): raw is Record<string, unknown> =>
  raw != null && typeof raw === 'object' && !Array.isArray(raw)

/** A v1 setup (`SetupV1`) as the engine's, every player by session id. */
export function setupFromV1(raw: unknown, people: GamePeople): GameSetup {
  if (!isRecord(raw) || !Array.isArray(raw.players) || !isRecord(raw.sides))
    throw new ActionProblem(
      'malformed',
      'setup needs players, tagOrder and sides'
    )
  if (raw.players.length > IMPORT_MAX.people)
    throw new ActionProblem(
      'malformed',
      `A lineup takes at most ${IMPORT_MAX.people} players`
    )
  const id = (value: unknown, field: string): number =>
    playerId(value, `setup.${field}`, people)
  const list = (value: unknown, field: string): number[] => {
    if (!Array.isArray(value))
      throw new ActionProblem('malformed', `setup.${field} must be a list`)
    return value.map(item => id(item, field))
  }
  const players: Record<number, GamePlayer> = {}
  for (const entry of raw.players as unknown[]) {
    if (!isRecord(entry))
      throw new ActionProblem('malformed', 'setup.players: not a player')
    const { player, ...rest } = entry
    const playerIdOf = id(player, 'players.player')
    players[playerIdOf] = {
      ...(rest as Omit<GamePlayer, 'id' | 'fullName'>),
      id: playerIdOf,
      fullName: ''
    }
  }
  const side = (value: unknown, name: string): GameSide => {
    if (!isRecord(value))
      throw new ActionProblem('malformed', `setup.sides.${name} is missing`)
    const defense: Record<string, number | null> = {}
    if (!isRecord(value.defense))
      throw new ActionProblem(
        'malformed',
        `setup.sides.${name}.defense must be an object`
      )
    for (const [position, held] of Object.entries(value.defense)) {
      if (!isPosition(position))
        throw new ActionProblem(
          'malformed',
          `setup.sides.${name}.defense: ${position} is no position`
        )
      defense[position] =
        held == null ? null : id(held, `sides.${name}.defense.${position}`)
    }
    for (const position of POSITIONS) defense[position] ??= null
    const counts: Record<number, number> = {}
    if (!Array.isArray(value.pitchCounts))
      throw new ActionProblem(
        'malformed',
        `setup.sides.${name}.pitchCounts must be a list`
      )
    for (const count of value.pitchCounts as unknown[]) {
      if (!isRecord(count))
        throw new ActionProblem(
          'malformed',
          `setup.sides.${name}.pitchCounts: not a count`
        )
      counts[id(count.player, `sides.${name}.pitchCounts.player`)] =
        count.pitches as number
    }
    return {
      players: list(value.players, `sides.${name}.players`),
      battingOrder: list(value.battingOrder, `sides.${name}.battingOrder`),
      battingIndex: value.battingIndex as number,
      defense,
      pitchCounts: counts
    }
  }
  try {
    return asGameSetup({
      players,
      tagOrder: list(raw.tagOrder, 'tagOrder'),
      sides: {
        away: side(raw.sides.away, 'away'),
        home: side(raw.sides.home, 'home')
      }
    })
  } catch (error) {
    if (error instanceof ActionProblem) throw error
    throw new ActionProblem(
      'malformed',
      `setup: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}

/**
 * A v1 action as the engine's: each player it names, in every field
 * `mapPlayers` walks and a `lineup` action's `setup`, by session id, and a
 * stand-in's position kept. Throws `ActionProblem` for an action that is not
 * one, or names somebody the game does not hold.
 */
export function actionFromV1(raw: unknown, people: GamePeople): ScoringAction {
  if (!isRecord(raw))
    throw new ActionProblem('malformed', 'An action must be an object')
  const mapped = mapPlayers(
    raw,
    (value, field) => playerId(value, field, people),
    { keepPositions: true }
  )
  if (raw.type === 'lineup' && raw.setup != null)
    mapped.setup = setupFromV1(raw.setup, people)
  const cleaned = cleanAction(mapped)
  if ('problem' in cleaned)
    throw new ActionProblem(cleaned.problem.code, cleaned.problem.message)
  return cleaned.action
}

/** Whether `raw` is the `roster` action a `PUT` opens with. */
export function isRosterAction(
  raw: unknown
): raw is { type: 'lineup'; kind: 'roster'; setup: unknown } {
  return (
    isRecord(raw) &&
    raw.type === 'lineup' &&
    raw.kind === 'roster' &&
    raw.setup != null
  )
}

/** A player as v1 names him, from the session's id. */
export function refOf(id: number, people: GamePeople): PlayerRefV1 | null {
  const userId = people.userIdOf(id)
  return userId == null ? null : { userId }
}
