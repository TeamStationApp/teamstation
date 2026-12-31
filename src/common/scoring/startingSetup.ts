import type { GameDetail, RosterEntry } from '../api'
import { emptySpotIsOut } from '../gameRules/play'
import type { GameRules } from '../gameRules/types'
import type { Unrostered } from '../unroster'
import { asGumboId } from '../userId'
import type { ScoringAction } from './actions'
import { BASEBALL_GAME_RULES, rulesOf } from './gameRules'
import { begun, newSetup, type RosterPlayer } from './lineup'
import {
  type Lineup,
  lineupOf,
  type LineupPerson,
  rosterOrderOf,
  sameArrangement,
  unseenLineup
} from './lineupHistory'
import { onBothSides, reconcileRoster } from './rosterAvailability'
import {
  copyState,
  EMPTY_SPOT,
  type GameSetup,
  type GameState,
  type GameTeam,
  isEmptySpot,
  lineupsOf,
  type Position,
  positionsFor,
  setupOf,
  type Side
} from './state'

/** What of a game names its two teams. */
export type GameTeams = Pick<
  GameDetail,
  | 'awayTeamId'
  | 'awayTeamName'
  | 'awayLogoUrl'
  | 'homeTeamId'
  | 'homeTeamName'
  | 'homeLogoUrl'
>

export function teamsOf(game: GameTeams): Record<Side, GameTeam> {
  return {
    away: {
      id: game.awayTeamId,
      name: game.awayTeamName,
      logoUrl: game.awayLogoUrl
    },
    home: {
      id: game.homeTeamId,
      name: game.homeTeamName,
      logoUrl: game.homeLogoUrl
    }
  }
}

function rosterOf(rows: RosterEntry[]): RosterPlayer[] {
  return rows
    .filter(row => row.isPlayer)
    .map(row => ({
      gumboId: asGumboId(row.gumboId),
      shortName: row.shortName,
      ...(row.nameFormat == null ? {} : { nameFormat: row.nameFormat }),
      ...(row.compactName == null ? {} : { compactName: row.compactName }),
      ...(row.compactFormat == null
        ? {}
        : { compactFormat: row.compactFormat }),
      jersey: row.jersey,
      bats: row.bats,
      throws: row.throws,
      positions: [...row.positions]
    }))
}

/** Each team's default lineup, where it has one. */
export type DefaultLineups = Partial<Record<Side, Lineup | null>>

/**
 * The lineups a game starts from: everyone on each roster who plays, topped
 * up to nine, batting in roster order and fielding the positions they list.
 * A side whose team has a default lineup starts from that instead (see
 * `arrangeFromDefault`).
 */
export function startingSetup(
  game: GameTeams & {
    unrostered?: Unrostered
    guestPlayers?: Record<Side, RosterEntry[]>
  },
  away: RosterEntry[],
  home: RosterEntry[],
  defaults: DefaultLineups = {},
  fillRoster = true,
  rules: GameRules = BASEBALL_GAME_RULES.rules
): GameSetup {
  const guests = game.guestPlayers ?? { away: [], home: [] }
  const unrostered = game.unrostered ?? { away: [], home: [] }
  const contested = onBothSides({ away, home }, guests, unrostered)
  const playing = (rows: RosterEntry[], side: Side): RosterEntry[] =>
    rows.filter(row => {
      if (!row.isPlayer) return true
      const id = asGumboId(row.gumboId)
      return !unrostered[side].includes(id) && !contested.has(id)
    })
  const setup = newSetup(
    teamsOf(game),
    {
      away: rosterOf(playing(away, 'away')),
      home: rosterOf(playing(home, 'home'))
    },
    fillRoster,
    rules
  )
  const reconciled = reconcileRoster(
    setup,
    teamsOf(game),
    { away, home },
    guests,
    unrostered
  )
  for (const side of ['away', 'home'] as const) {
    const lineup = defaults[side]
    if (lineup != null)
      arrangeFromDefault(reconciled, teamsOf(game), side, lineup, rules)
  }
  return reconciled
}

/**
 * Arranges one side of `setup` as its team's default lineup. Each person
 * with a user id is today's roster player of that id, and anybody no longer
 * on the roster is dropped; a placeholder is made again, with his name and
 * jersey. Roster players the default leaves out stay on the bench, out of
 * the order and the field. Incomplete defaults stay incomplete for setup.
 */
function arrangeFromDefault(
  setup: GameSetup,
  teams: Record<Side, GameTeam>,
  side: Side,
  lineup: Lineup,
  rules: GameRules
): void {
  const team = setup.sides[side]
  const available = new Set(team.players)
  const idOf = (person: LineupPerson | null): number | null =>
    person?.gumboId != null && available.has(person.gumboId)
      ? person.gumboId
      : null
  const order: number[] = []
  for (const person of lineup.batters) {
    if (person.empty === true) {
      if (emptySpotIsOut(rules)) order.push(EMPTY_SPOT)
      continue
    }
    const id = idOf(person)
    if (id != null && !order.includes(id)) order.push(id)
  }
  const positions = positionsFor(rules)
  const defense = Object.fromEntries(
    positions.map(position => [position, null])
  ) as Partial<Record<Position, number | null>>
  const fielding = new Set<number>()
  for (const position of positions) {
    const id = idOf(lineup.defense[position] ?? null)
    if (id != null && !fielding.has(id)) {
      defense[position] = id
      fielding.add(id)
    }
  }
  team.battingOrder = order.every(isEmptySpot) ? [] : order
  team.battingIndex = 0
  team.defense = defense
}

/** `state` with `side` arranged as `lineup`, leaving the other side as it is. */
export function withSideLineup(
  state: GameState,
  side: Side,
  lineup: Lineup
): GameState {
  const next = copyState(state)
  const setup = setupOf(next)
  arrangeFromDefault(
    setup,
    next.gameData.teams,
    side,
    lineup,
    rulesOf(next).rules
  )
  next.gameData.players = setup.players
  next.liveData.boxscore.teams = setup.sides
  next.meta.tagOrder = setup.tagOrder
  return next
}

/**
 * The game a reader who can see `side` is shown. A side still held as the
 * roster order a save left, because that save could not see the team, is
 * shown from `lineup` (the default he may read) instead. Once the stored
 * arrangement is no longer that order, the stored lineup is the one he sees.
 * Nothing here is written: opening does not put the default into the game.
 */
export function shownWithDefault(
  state: GameState,
  actions: readonly ScoringAction[],
  side: Side,
  lineup: Lineup | null
): GameState {
  if (lineup == null) return state
  const placeholder = unseenLineup(actions, side)
  if (placeholder == null) return state
  const current = lineupOf(lineupsOf(state), side, state.gameData.players)
  if (!sameArrangement(current, placeholder)) return state
  return withSideLineup(state, side, lineup)
}

/**
 * Whether `side` is still the roster order a save left because it could not
 * see the team, and `lineup`, the default shown in its place, differs from
 * it. The game does not hold that lineup until the reader saves it.
 */
export function defaultPending(
  state: GameState,
  actions: readonly ScoringAction[],
  side: Side,
  lineup: Lineup | null
): boolean {
  const shown = shownWithDefault(state, actions, side, lineup)
  const arranged = (game: GameState): Lineup =>
    lineupOf(lineupsOf(game), side, game.gameData.players)
  return shown !== state && !sameArrangement(arranged(shown), arranged(state))
}

/** The lineup `side` has in `game`, as it stands. */
export function lineupIn(game: GameState, side: Side): Lineup {
  return lineupOf(lineupsOf(game), side, game.gameData.players)
}

/**
 * The lineups a side of `game`, which nobody has saved yet, is left in by a
 * first save that does not change it: the one it opened with, or the roster
 * order, which a save leaves on a team whose default lineup its saver may not
 * read. Not the roster order once the server says a save `arranged` the side:
 * that saver was shown another one.
 */
export function unsavedLineups(
  game: GameState,
  side: Side,
  arranged = false
): Lineup[] {
  const { teams, players } = game.gameData
  const sides = game.liveData.boxscore.teams
  const opened = lineupIn(game, side)
  return arranged
    ? [opened]
    : [opened, rosterOrderOf(teams, { players, sides }, side, rulesOf(game))]
}

/**
 * The game a scorer who can read these defaults is shown, before the first
 * pitch. A side still held as the roster order a save left, because that
 * save could not see the team, is shown from the default he may read.
 * Once the game has begun, the stored lineup is the one he sees. Nothing
 * here is written.
 */
export function withVisibleDefaults(
  state: GameState,
  actions: readonly ScoringAction[],
  defaults: DefaultLineups
): GameState {
  if (begun(state)) return state
  let next = state
  for (const side of ['away', 'home'] as const)
    next = shownWithDefault(next, actions, side, defaults[side] ?? null)
  return next
}

// Public read projection shared by roster editors and the scoring source.
export {
  appearedIn,
  reconcileRoster,
  type ScoringRosterEntry
} from './rosterAvailability'
