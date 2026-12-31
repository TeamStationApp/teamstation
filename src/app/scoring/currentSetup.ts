import type { RosterEntry } from '../../common/api'
import { emptySpotIsOut, fieldersOf } from '../../common/gameRules/play'
import type { GameRules } from '../../common/gameRules/types'
import { shortName } from '../../common/names'
import { gamePlayerNames } from '../../common/replay/replayNames'
import { rulesOf } from '../../common/scoring/gameRules'
import { awaitingResult, battingLineupKey } from '../../common/scoring/rules'
import {
  type DefaultLineups,
  withVisibleDefaults
} from '../../common/scoring/startingSetup'
import {
  copyState,
  isPosition,
  SELF_PITCH_ID,
  type Side
} from '../../common/scoring/state'
import { createPlayers, type FieldPlayer } from '../field/fieldModel'
import { lstrings, sprintf } from '../locales/strings'
import { sameValue } from './rosterDirty'
import { fieldingSide } from './scoringSelectors'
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
    const teamId = now.gameData.teams[side].id
    const team = copyState(now.liveData.boxscore.teams[side])
    const his = edited ? draft.liveData.boxscore.teams[side].players : []
    team.players = [...new Set([...team.players, ...his])]
    // Everyone of this team as the game names him, on its roster or not.
    const players = Object.fromEntries(
      [
        ...Object.values(next.gameData.players).filter(
          player => player.teamId !== teamId || his.includes(player.id)
        ),
        ...Object.values(now.gameData.players).filter(
          player => player.teamId === teamId && !his.includes(player.id)
        )
      ].map(player => [player.id, player])
    )
    if (
      sameValue(team, draft.liveData.boxscore.teams[side]) &&
      sameValue(players, next.gameData.players)
    )
      continue
    if (next === draft) next = copyState(draft)
    next.liveData.boxscore.teams[side] = team
    next.gameData.players = copyState(players)
    next.meta.tagOrder = [
      ...new Set([...next.meta.tagOrder, ...now.meta.tagOrder])
    ].filter(id => players[id] != null)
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
