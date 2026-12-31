import type { RosterEntry } from '../../common/api'
import { emptySpotIsOut, fieldersOf } from '../../common/gameRules/play'
import type { GameRules } from '../../common/gameRules/types'
import { shortName } from '../../common/names'
import { gamePlayerNames } from '../../common/replay/replayNames'
import { type GameRulesForGame, rulesOf } from '../../common/scoring/gameRules'
import { withAllowedSpots } from '../../common/scoring/lineup'
import type { StagedRunner } from '../../common/scoring/rosterCommands'
import { awaitingResult, battingLineupKey } from '../../common/scoring/rules'
import { samePlayAction } from '../../common/scoring/session'
import {
  type DefaultLineups,
  withVisibleDefaults
} from '../../common/scoring/startingSetup'
import {
  copyState,
  defensesWithin,
  deferredFor,
  isPosition,
  SELF_PITCH_ID,
  type Side
} from '../../common/scoring/state'
import { createPlayers, type FieldPlayer } from '../field/fieldModel'
import { lstrings, sprintf } from '../locales/strings'
import { sameValue } from './rosterDirty'
import { battingSide, fieldingSide } from './scoringSelectors'
import {
  ALL_POSITIONS,
  type FielderRef,
  type Position,
  positionsFor,
  type ScoringPlayer,
  type ScoringSessionState,
  type ScoringState
} from './scoringTypes'

/**
 * Every position of the game nobody is playing: each is drawn as a plate to
 * fill.
 */
export function emptyPositions(session: ScoringSessionState): Position[] {
  const defense = session.liveData.boxscore.teams[fieldingSide(session)].defense
  return positionsFor(rulesOf(session).rules).filter(
    position => defense[position] == null
  )
}
/**
 * The positions scoring waits for: only the pitcher. Any other position
 * nobody is playing is played by a nameless stand-in when a ball goes there.
 */
export function missingDefense(session: ScoringSessionState): Position[] {
  return emptyPositions(session).includes('P') ? ['P'] : []
}
/**
 * The fielder a drawn player is to the game: his player id, or, for an
 * empty position's plate (`empty-SS`), that position's stand-in.
 */
export function fielderRefOf(player: {
  id: string
  playerId?: number
  standIn?: string
}): FielderRef | undefined {
  if (player.playerId != null) return player.playerId
  const position = player.standIn ?? /^empty-(.+)$/.exec(player.id)?.[1]
  return isPosition(position) ? position : undefined
}
export function setupEditable(state: ScoringState): boolean {
  return (
    !state.session.final &&
    ['ready', 'awaitingBatter'].includes(state.phase) &&
    state.pendingPlay == null &&
    state.session.pending == null &&
    !awaitingResult(state.session) &&
    state.runnerAction == null &&
    state.runnerDraft == null &&
    state.moreDraft == null &&
    state.presentation == null &&
    state.activeGesture !== true &&
    !state.motions.some(motion => !motion.complete)
  )
}
/**
 * The screen's game with each default he can read standing in for a side
 * that is still an unseen roster order, before the first pitch.
 */
export function withVisibleLineups(
  state: ScoringState,
  defaults: DefaultLineups
): ScoringState {
  const session = withVisibleDefaults(state.session, state.log, defaults)
  return session === state.session ? state : { ...state, session }
}

const SIDES: readonly Side[] = ['away', 'home']

/** Whether a side has nobody in its batting order and nobody in the field. */
function emptyLineup(session: ScoringSessionState, side: Side): boolean {
  const { battingOrder, defense } = session.liveData.boxscore.teams[side]
  return (
    battingOrder.length === 0 &&
    ALL_POSITIONS.every(position => defense[position] == null)
  )
}

type Team = ScoringSessionState['liveData']['boxscore']['teams'][Side]

/**
 * The sides a roster edit changed: `draft` against `opened`, the game it was
 * opened over. A side is changed when its players, batting order or defense
 * differ, or a detail of one of its players (a name, a jersey) does. Its
 * place in the order is not a change: pitches move that.
 */
export function changedSides(
  opened: ScoringSessionState,
  draft: ScoringSessionState
): Side[] {
  return SIDES.filter(side => {
    const was = opened.liveData.boxscore.teams[side]
    const is = draft.liveData.boxscore.teams[side]
    return (
      !sameValue(was.players, is.players) ||
      !sameLineup(was, is) ||
      is.players.some(
        id =>
          !sameValue(opened.gameData.players[id], draft.gameData.players[id])
      )
    )
  })
}

/**
 * The same batting order and fielders. A position nobody plays is the same
 * named or not, as one filled and emptied again by hand is then named.
 */
function sameLineup(a: Team, b: Team): boolean {
  return (
    sameValue(a.battingOrder, b.battingOrder) &&
    ALL_POSITIONS.every(
      position =>
        (a.defense[position] ?? null) === (b.defense[position] ?? null)
    )
  )
}

/**
 * The sides an open roster edit holds: those it changed, and the side at bat
 * when a pinch runner or a next batter is staged for it. Any other side
 * follows the game.
 */
export function heldSides(
  opened: ScoringSessionState,
  draft: ScoringSessionState,
  runners: readonly StagedRunner[] = [],
  nextBatter?: number
): Side[] {
  const changed = changedSides(opened, draft)
  const staged = runners.length > 0 || nextBatter != null
  const atBat = battingSide(opened)
  return SIDES.filter(
    side => changed.includes(side) || (staged && side === atBat)
  )
}

/**
 * The pinch runners a team has had who keep the batting order as it is, each
 * by who he is and whom he runs for. The two name the base as well: the man
 * he runs for stood on one.
 */
function courtesyRunners(session: ScoringSessionState, side: Side): string[] {
  const { allPlays, currentPlay } = session.liveData.plays
  return [...allPlays, ...(currentPlay == null ? [] : [currentPlay])]
    .filter(play => (play.about.halfInning === 'top') === (side === 'away'))
    .flatMap(play =>
      play.playEvents
        .filter(event => event.details.code === 'ts_courtesy_runner')
        .map(event => `${event.player.id}>${event.replacedPlayer?.id ?? ''}`)
    )
    .sort()
}

/**
 * Whether somebody else has changed a side since `base`, the game a roster
 * edit was opened over: `base` against the game as read `now`. The two reads
 * can word one player differently, so people are told apart by id alone, and
 * a name never counts. Nor does a player only added to the side: a save that
 * leaves him out loses nothing, as every read lists him again
 * (`reconcileRoster`). Pitches and plays change no side.
 */
export function sideChangedSince(
  base: ScoringSessionState,
  now: ScoringSessionState,
  side: Side
): boolean {
  const was = base.liveData.boxscore.teams[side]
  const is = now.liveData.boxscore.teams[side]
  if (!sameLineup(was, is)) return true
  for (const id of was.players) {
    if (!is.players.includes(id)) return true
    const before = base.gameData.players[id]
    const after = now.gameData.players[id]
    // A roster player's details are his team's roster's, not the game's.
    if (
      before?.local &&
      after?.local &&
      (before.jersey !== after.jersey ||
        before.bats !== after.bats ||
        before.throws !== after.throws ||
        !sameValue([...before.positions].sort(), [...after.positions].sort()))
    )
      return true
  }
  if (!sameValue(courtesyRunners(base, side), courtesyRunners(now, side)))
    return true
  if (
    base.awaitingBatter?.teamId === base.gameData.teams[side].id &&
    now.awaitingBatter == null
  )
    return true
  const held = deferredFor(base, side)
  const holds = deferredFor(now, side)
  return (
    held.length !== holds.length ||
    held.some((action, at) => !samePlayAction(action, holds[at]))
  )
}

type Players = ScoringSessionState['gameData']['players']

/**
 * One side as the game has it `now`, and everybody in the game with that team
 * as the game names it. `kept` stay on the side, as `session` has them.
 */
function sideIn(
  session: ScoringSessionState,
  now: ScoringSessionState,
  side: Side,
  kept: readonly number[] = []
): { team: Team; players: Players } {
  const teamId = now.gameData.teams[side].id
  const held = now.liveData.boxscore.teams[side]
  const team = {
    ...held,
    players: [...new Set([...held.players, ...kept])]
  }
  // Everyone of this team as the game names him, on its roster or not.
  const players = Object.fromEntries(
    [
      ...Object.values(session.gameData.players).filter(
        player => player.teamId !== teamId || kept.includes(player.id)
      ),
      ...Object.values(now.gameData.players).filter(
        player => player.teamId === teamId && !kept.includes(player.id)
      )
    ].map(player => [player.id, player])
  )
  return { team, players }
}

/**
 * `session` with one side whole as the game has it `now`: its players, order
 * and defense, everybody of that team as the game names him, and any
 * `tagOrder` id it lacks. `kept` stay on the side, as `session` has them.
 * The plays, which no roster edit changes, are shared and not copied: late in
 * a game they are nearly the whole of it.
 */
function takingSide(
  session: ScoringSessionState,
  now: ScoringSessionState,
  side: Side,
  kept: readonly number[] = []
): ScoringSessionState {
  const { team, players } = sideIn(session, now, side, kept)
  const { boxscore } = session.liveData
  return {
    ...session,
    gameData: { ...session.gameData, players: copyState(players) },
    liveData: {
      ...session.liveData,
      boxscore: {
        ...boxscore,
        teams: { ...boxscore.teams, [side]: copyState(team) }
      }
    },
    meta: {
      ...session.meta,
      tagOrder: [
        ...new Set([...session.meta.tagOrder, ...now.meta.tagOrder])
      ].filter(id => players[id] != null)
    }
  }
}

/** `takingSide`, or `session` itself when that changes nothing. */
function withSideFrom(
  session: ScoringSessionState,
  now: ScoringSessionState,
  side: Side,
  kept: readonly number[] = []
): ScoringSessionState {
  const { team, players } = sideIn(session, now, side, kept)
  return sameValue(team, session.liveData.boxscore.teams[side]) &&
    sameValue(players, session.gameData.players)
    ? session
    : takingSide(session, now, side, kept)
}

/**
 * `session` under rules the game has been given since, each side without what
 * they no longer allow, as a game read under them has it: an empty spot, a
 * team pitching to itself, a tenth fielder. A side nobody changed would read
 * as changed elsewhere, and an edit would keep what a save is refused for.
 */
function underRules(
  session: ScoringSessionState,
  rules: GameRulesForGame
): ScoringSessionState {
  const { boxscore } = session.liveData
  const { teams } = boxscore
  const sides = defensesWithin(
    withAllowedSpots(teams, rules),
    positionsFor(rules.rules)
  )
  return {
    ...session,
    gameData: { ...session.gameData, rules },
    liveData: {
      ...session.liveData,
      boxscore: {
        ...boxscore,
        teams: {
          away: { ...teams.away, ...sides.away },
          home: { ...teams.home, ...sides.home }
        }
      }
    }
  }
}

/**
 * An open roster edit's draft and the game it is compared with, each with
 * every side but the `held` ones as the game has it `now`. None when both
 * have them already. The pitches a team has thrown are not its lineup, and a
 * save takes the game's own count, so a pitch gives nothing to follow. Both
 * take a side or neither does: taken by one alone, its count would read as an
 * edit. Rules changed elsewhere come with them (`underRules`), whoever holds a
 * side: they are the game's, and no edit changes them.
 */
export function followedSides(
  draft: ScoringSessionState,
  base: ScoringSessionState,
  now: ScoringSessionState,
  held: readonly Side[]
): { draft: ScoringSessionState; base: ScoringSessionState } | undefined {
  const lacks = (session: ScoringSessionState, side: Side): boolean => {
    const { team, players } = sideIn(session, now, side)
    const has = session.liveData.boxscore.teams[side]
    return (
      !sameValue({ ...team, pitchCounts: has.pitchCounts }, has) ||
      !sameValue(players, session.gameData.players)
    )
  }
  const sides = SIDES.filter(
    side => !held.includes(side) && (lacks(draft, side) || lacks(base, side))
  )
  const rules = rulesOf(now)
  const sameRules = [draft, base].every(session =>
    sameValue(rulesOf(session), rules)
  )
  if (sides.length === 0 && sameRules) return undefined
  const followed = (session: ScoringSessionState): ScoringSessionState =>
    sides.reduce(
      (next, side) => takingSide(next, now, side),
      sameRules ? session : underRules(session, rules)
    )
  return { draft: followed(draft), base: followed(base) }
}

/**
 * `draft`, a roster edit opened over `opened`, with each side it left alone
 * as the game has it `now`, so that saving a change to one team puts back
 * nothing another device has since saved for the other. A side that was
 * empty when opened, its roster having come late, and is still empty in the
 * draft takes the lineup it has been given since; players the scorer added
 * to it stay on its roster. Any other side he changed is his. Answers
 * `draft` itself when that changes nothing.
 */
export function withUnchangedSidesFrom(
  draft: ScoringSessionState,
  opened: ScoringSessionState,
  now: ScoringSessionState
): ScoringSessionState {
  const changed = changedSides(opened, draft)
  let next = draft
  for (const side of SIDES) {
    const edited = changed.includes(side)
    if (
      edited &&
      !(
        emptyLineup(opened, side) &&
        emptyLineup(draft, side) &&
        !emptyLineup(now, side)
      )
    )
      continue
    next = withSideFrom(
      next,
      now,
      side,
      edited ? draft.liveData.boxscore.teams[side].players : []
    )
  }
  return next
}

export function battingWarningKey(session: ScoringSessionState): string {
  return battingLineupKey(session)
}
/**
 * How short the lineup is of a full one, and what its rules make of each
 * player missing.
 */
export function lineupCountMessage(count: number, rules: GameRules): string {
  const words = [
    'zero',
    'one',
    'two',
    'three',
    'four',
    'five',
    'six',
    'seven',
    'eight',
    'nine'
  ]
  if (count === 0) return 'No players in lineup'
  const only = `Only ${words[count] ?? String(count)} ${count === 1 ? 'player' : 'players'}`
  const missing = fieldersOf(rules) - count
  if (!emptySpotIsOut(rules) || missing < 1) return `${only} in lineup`
  return missing === 1
    ? sprintf(lstrings.scoring_lineup_short_one, only)
    : sprintf(lstrings.scoring_lineup_short, only, missing)
}
export function defensiveRosterName(player: ScoringPlayer): string {
  // Nonlocal labels come from the roster, which already wrote them.
  // Name parts may remain for editing; never use them to shorten that label.
  const name = player.local
    ? shortName({
        id: player.id,
        firstName: player.firstName,
        lastName: player.lastName,
        displayName: player.fullName
      })
    : player.fullName.trim()
  return name === '' ? '?' : name
}

/**
 * First name and last initial for everyone drawn from a game. A stored label
 * may already be that short name, or the whole name; each name is written in
 * its format alone, the same way a roster does, so two players whose names
 * shorten the same read the same. A player named in full only for this
 * reader is drawn by the public label he keeps beside it (`compactName`),
 * unchanged: these are the labels the field draws.
 */
export function shortPlayerNames(
  players: Iterable<
    Pick<
      ScoringPlayer,
      | 'id'
      | 'fullName'
      | 'firstName'
      | 'lastName'
      | 'nameFormat'
      | 'compactName'
      | 'compactFormat'
    >
  >
): Map<number, string> {
  const list = [...players]
  // A compact label stands in as the public label it is.
  const names = gamePlayerNames(
    list.map(player =>
      player.compactName == null
        ? player
        : {
            id: player.id,
            fullName: player.compactName,
            firstName: '',
            lastName: '',
            ...(player.compactFormat == null
              ? {}
              : { nameFormat: player.compactFormat })
          }
    )
  )
  const out = new Map<number, string>()
  for (const player of list) {
    // The public label, written by the server in its format alone.
    if (player.compactName != null) {
      out.set(player.id, player.compactName.trim())
      continue
    }
    const stored = player.fullName.trim()
    const shown = names.get(player.id) ?? stored
    // A label that is already an initial keeps its period: `Jordan K.`.
    out.set(
      player.id,
      stored === shown || stored === `${shown}.` ? stored : shown
    )
  }
  return out
}
export function defensiveRosterLabel(player: ScoringPlayer): string {
  const name = defensiveRosterName(player)
  const jersey = player.jersey.trim()
  return `${jersey === '' ? '' : `#${jersey} `}${name}`
}
/** Current roster details for display, without changing saved plays or lineups. */
export function withRosterDetails(
  session: ScoringSessionState,
  rosters: Readonly<Record<string, readonly RosterEntry[]>>
): ScoringSessionState {
  const players = { ...session.gameData.players }
  let changed = false
  for (const player of Object.values(players)) {
    if (player.local) continue
    const entry = rosters[player.teamId]?.find(
      row => row.isPlayer && row.gumboId === player.id
    )
    if (entry == null) continue
    const currentName = entry.shortName.trim()
    const fullName = currentName === '' ? player.fullName : currentName
    const jersey = entry.jersey?.trim() ?? ''
    // A label full only for this reader keeps the public one beside it.
    const compactName =
      currentName === '' ? player.compactName : entry.compactName
    const compactFormat =
      currentName === '' ? player.compactFormat : entry.compactFormat
    if (
      fullName === player.fullName &&
      jersey === player.jersey &&
      entry.nameFormat === player.nameFormat &&
      compactName === player.compactName &&
      compactFormat === player.compactFormat
    )
      continue
    // The format travels with the label: one without the other misreads it.
    const {
      nameFormat: _held,
      compactName: _compact,
      compactFormat: _compactFormat,
      ...rest
    } = player
    players[player.id] = {
      ...rest,
      fullName,
      jersey,
      ...(entry.nameFormat == null ? {} : { nameFormat: entry.nameFormat }),
      ...(compactName == null ? {} : { compactName }),
      ...(compactFormat == null ? {} : { compactFormat })
    }
    changed = true
  }
  return changed
    ? { ...session, gameData: { ...session.gameData, players } }
    : session
}
export function assignDefender(
  session: ScoringSessionState,
  position: Position,
  id: number
): ScoringSessionState {
  const next = copyState(session)
  const team = next.liveData.boxscore.teams[fieldingSide(next)]
  if (!team.players.includes(id)) return next
  for (const slot of ALL_POSITIONS)
    if (team.defense[slot] === id) team.defense[slot] = null
  team.defense[position] = id
  return next
}
/** The fielding team pitching to itself: the scoring stand-in at P. */
export function assignSelfPitch(
  session: ScoringSessionState
): ScoringSessionState {
  const next = copyState(session)
  next.liveData.boxscore.teams[fieldingSide(next)].defense.P = SELF_PITCH_ID
  return next
}
export function emptyDefensePlayers(
  session: ScoringSessionState
): FieldPlayer[] {
  const missing = emptyPositions(session)
  return createPlayers(fieldersOf(rulesOf(session).rules))
    .filter(player => missing.includes(player.id as Position))
    .map(player => ({
      ...player,
      id: `empty-${player.id}`,
      displayName: player.id,
      name: `Assign ${player.id}`,
      jersey: '',
      emptyPosition: true
    }))
}
