import type { PostedEdits } from '../api'
import { HttpError, isUpdateRequired } from '../errors'
import {
  eventSignature,
  historyTargets,
  type TagDocument,
  TagIdentityRegistry,
  type TagMetadata,
  tagMetadata,
  type TagTarget,
  tagTargets
} from '../eventTags'
import type { CurrentPlay, GumboPlay } from '../gumboPlay'
import { actionFingerprint, actionKey } from './actionChain'
import type { Problem, RunnerMovementAction, ScoringAction } from './actions'
import { keyOf, matchTimes, REPLACED_KEEPS_TIME_MS } from './actionTimes'
import { type Applied, applyAction, withAutomaticOutsTaken } from './apply'
import {
  alignAuthors,
  type RemovalRecord,
  type ScoringAuthorship
} from './authorship'
import { fenceOf, foldInputsOf, type PlayFolder } from './document'
import { wonByLastPlay } from './gameLength'
import { type GameRulesForGame, rulesOf } from './gameRules'
import {
  FINAL_INDEX,
  foldFinal,
  playFolder,
  replayPlays,
  type Segment,
  type SegmentedPlay,
  segmentsAfter
} from './gumbo'
import { begun, freshGame } from './lineup'
import { reconcileShownLineup, undoLength } from './lineupHistory'
import {
  latestLineupChanges,
  lineupSides,
  olderThan,
  stampTime
} from './lineupTimes'
import type { SwapEffect } from './playsLost'
import { type RosterChange, setupWithWaiting } from './rosterAvailability'
import { awaitingResult, baseIds, closesFirst, nextDecision } from './rules'
import {
  authoredScoringMutation,
  MAX_SCORING_TIME,
  sameScoringMutation,
  type ScoringMutation
} from './scoringMutation'
import {
  copyGame,
  copyGameState,
  copyState,
  type GamePlay,
  type GameSetup,
  type GameState,
  type GameTeam,
  setupOf,
  type Side
} from './state'
import { actionWithoutNames, namesIn, withoutNames } from './storedNames'

/** The identities and positions to which an authored play gives credit. */
function attributionOf(play: GamePlay): string {
  return JSON.stringify({
    batter: play.matchup.batter.id,
    pitcher: play.matchup.pitcher.id,
    batSide: play.matchup.batSide.code,
    events: play.playEvents
      .filter(event => event.isSubstitution !== true)
      .map(event => ({
        code: event.details.code,
        player: event.player.id,
        pitcher: event.pitcher?.id,
        catcher: event.catcher?.id
      })),
    runners: play.runners.map(runner => ({
      player: runner.details.runner.id,
      pitcher: runner.details.responsiblePitcher?.id,
      movement: runner.movement,
      credits: runner.credits.map(credit => ({
        player: credit.player?.id,
        position: credit.position,
        credit: credit.credit
      }))
    })),
    fielder: play.hitData?.fielder?.id,
    position: play.hitData?.position,
    route: play.source.teamstation.fieldingRoute?.map(hop => ({
      player: hop.player?.id,
      position: hop.position
    }))
  })
}

/**
 * A game being scored, and kept on the server as it is scored.
 *
 * The session holds the log of actions and the game they make. `apply` is
 * synchronous and optimistic: it returns the new game at once and schedules a
 * save. A save posts only what changed since the last one the server
 * acknowledged — in practice the current play and the play that just ended —
 * and a save asked for while one is in flight becomes one follow-up post.
 * Offline, the changes wait and the session tries again; refused, it stops,
 * says why, and goes back to the game the server holds.
 */

/**
 * The step a session takes for each action. A screen that keeps its own
 * history applies actions with it to its own copy of the game, and then
 * brings its session into line with `sync`.
 */
export { type Applied, applyAction }
export { atBatUnderWay, endGameFiling, withAutomaticOutsTaken } from './apply'
export { withNewcomer } from './lineup'

// Prior-play corrections use the same session boundary as other scoring edits.
export {
  type PriorRunner,
  priorRunners,
  returnPriorRunner
} from './priorRunner'

/**
 * The game as the next action will find it. A decided play stays open for
 * correction until the next pitch or play is reported, which closes it, so
 * what comes next is about the next at-bat: its batter, its count, its
 * runners. An empty spot due up is out by then, unless the last play won the
 * game: that game stands as it was won until the scorer plays on. `closed`
 * describes the play that closed.
 */
export function upcoming(session: GameState): {
  state: GameState
  closed?: string
} {
  if (nextDecision(session) !== 'close') return { state: withSpotsOut(session) }
  const applied = applyAction(session, { type: 'gameFlow', kind: 'closePlay' })
  if (applied.problems.length > 0) return { state: session }
  const play = session.liveData.plays.currentPlay
  return {
    state: withSpotsOut(applied.state),
    closed: play == null ? 'the last play' : play.result.description
  }
}

const withSpotsOut = (state: GameState): GameState =>
  wonByLastPlay(state) ? state : withAutomaticOutsTaken(state)

export interface StoredGame {
  /** Who authored each stored action, and who removed which (`authorship`). */
  scoringAuthorship?: ScoringAuthorship
  scoringMutation?: ScoringMutation
  superseded?: boolean
  plays: GumboPlay[]
  currentPlay: CurrentPlay | null
  /**
   * What a model calls each player, for a reader who may dictate about them.
   * The session holds it beside its setups, in `meta`, never in one: a setup
   * is compared and saved, and this is neither.
   */
  modelNames?: Record<string, string>
  /**
   * The teams whose players' first and last names this read carries, as
   * `GET /games/:gameId/events` answers it. Absent or empty: named as the
   * public reads the game, as the game socket's `playEdits` are.
   */
  halves?: string[]
  /**
   * Gumbo id → full name, for each of the game's players this reader reads
   * in full though its plays name them as the public reads them, as
   * `GET /games/:gameId/events` answers it. Absent for none, and when spoken.
   */
  readerNames?: Record<string, string>
  /**
   * The digest the server keeps of the game's lineups, as it read them or as
   * this save left them: what the next save names as its `lineupsBase`.
   * Absent from a store that keeps none.
   */
  lineupsDigest?: string
  /** A digest of the stored plays and the at-bat in progress, as read or left. */
  playsDigest?: string
  /**
   * The digest of the book `GET /games/:gameId/events` named the plays from,
   * which a `playEdits` change must name to apply to them. Absent from a
   * store that keeps none, and from a save's answer.
   */
  namesDigest?: string
  /** On a save's answer, the same digest of the game as the save found it. */
  priorPlaysDigest?: string
  /**
   * The game's play generation, one more after each reset: a save naming
   * another is refused. Absent from a store that keeps none.
   */
  generation?: number
  /**
   * What swapping home and away would do to the game, as the server decides
   * it (`swapEffect`). Absent from a store that cannot tell.
   */
  swap?: SwapEffect
  /**
   * The context to replay with when the game's teams are no longer the ones
   * the session was opened with, as after a swap of home and away; absent
   * while they are, and from every store that cannot tell.
   */
  context?: SessionContext
}
export interface SaveChange {
  /** Device-only replay baseline for a queued lineup edit; never sent. */
  deviceLineupRecovery?: LineupRecovery
  scoringMutation?: ScoringMutation
  /** Completed editable ancestry to restore if a competing branch replaced it. */
  scoringHistory?: GumboPlay[]
  /** The scoring version this delta builds on; null before any scoring. */
  scoringBase?: ScoringMutation | null
  /**
   * The plays that changed. A session saves them in their stored form
   * (`withoutNames`): nobody's name travels with a play, and the server
   * names it from the players' accounts when it is read.
   */
  plays: GumboPlay[]
  remove: number[]
  /** The at-bat in progress when it changed, in its stored form too. */
  currentPlay?: CurrentPlay | null
  /**
   * The session's name for each gumbo id the change's plays name
   * (`namesIn` of the named documents): kept on the device beside the
   * change, so a copy written on the phone reads named before the server
   * has answered (`appliedEvents`, `memoryStore`). Never sent.
   */
  names?: Record<string, string>
  /**
   * The fence, in feet, the plays were sized by: the game's
   * `gameData.venue.fieldInfo.center`, or the default for a game saved
   * without one. The game's first plays fix it there.
   */
  fenceDistanceFt?: number
  /**
   * The rules the plays were folded with: the game's, as the session opened
   * it. A store whose game locked other rules that fold otherwise refuses the
   * change (409, `details.reason` `rulesChanged`).
   */
  rules?: GameRulesForGame
  /**
   * The lineups digest the change was built on. A store whose lineups have
   * moved on since refuses the change as stale (409, `details.stale`).
   */
  lineupsBase?: string
  /**
   * The play generation the session opened the game on: a store whose game
   * was reset since refuses the change (409, `details.generation`).
   */
  generation?: number
  /**
   * The session's whole log as the change leaves it, and when each action
   * was taken: kept on the device beside a queued change, so a newer build
   * can play it again on its own engine where this build's plays would not
   * read right to it (`rebuildGameEvents`). Never sent.
   */
  log?: SessionLog
}

/** A session's actions, and the time each was taken where it is known. */
export interface SessionLog {
  actions: ScoringAction[]
  times: Array<string | null>
}
/**
 * Where a session reads and writes its game. It does no I/O of its own. A
 * save answers the digests and the generation it left the game with
 * (`PostedEdits`), or the whole game, which holds them: the session reads
 * only those, each when present.
 */
export interface EventStore {
  load: (gameId: string) => Promise<StoredGame>
  save: (
    gameId: string,
    change: SaveChange,
    handoff?: SaveHandoff
  ) => Promise<PostedEdits | StoredGame>
  /**
   * What the game starts from under `rules`, read from nothing, for rules a
   * session takes at once (`takeRules`); later reads are held to them too.
   * Without it, the session's own context under those rules.
   */
  contextUnder?: (rules: GameRulesForGame) => SessionContext
}
/**
 * How a store that keeps a save on the device says so before the server
 * answers it (a phone's queue): `taken` once the save is held there, in its
 * place, ahead of every write made after it, whatever the server answers.
 * The save still answers the server's answer when it comes. Once `release`
 * settles, the session would rather not wait for that answer: the store
 * answers from the device, as when no answer comes in time. A store that
 * keeps nothing ignores both.
 */
export interface SaveHandoff {
  taken: () => void
  release: Promise<void>
}
export interface SessionContext {
  gamePk: string
  teams: Record<Side, GameTeam>
  /** The lineups to start from when nothing has been scored yet. */
  setup: GameSetup
  /**
   * Feet from home plate to the fence, which sizes where the scorer puts the
   * ball. `DEFAULT_FENCE_DISTANCE_FT` when not given.
   */
  fenceDistanceFt?: number
  /** The rules the game is played under. */
  rules: GameRulesForGame
}
/**
 * What a scorer reads when another scorer's play was accepted first and a
 * steal, or another move of a runner between pitches, could not follow it.
 */
export const STEAL_NOT_RECORDED =
  'The play moved on, so the steal was not recorded.'
export const MOVE_NOT_RECORDED =
  "The play moved on, so the runner's move was not recorded."

/** What a queued save is rebuilt from when another device's write beat it. */
export interface LineupRecovery {
  /**
   * What the save holds that a rebuild may put back: a lineup change (when
   * absent), a move between pitches or the close before one, or both. Only a
   * lineup change keeps the save from going with those queued around it.
   */
  holds?: 'lineup' | 'movement' | 'both'
  /** Original rejected scoring identity, retained through lineup-only retries. */
  rejectedScoring?: ScoringMutation
  /** The scoring identities a save whose moves were put back lost under. */
  lostAs?: ScoringMutation[]
  baseline: StoredGame
  context: SessionContext
  /** Bounds repeated conflicts without changing an ambiguously sent request. */
  attempts?: number
}
export interface SessionOptions {
  /**
   * Live availability is staged on read and written with the next scoring
   * change. `passedOver` is what the rosters the last Undo passed over had
   * changed, for a side whose own roster could not be read.
   */
  reconcileSetup?: (
    setup: GameSetup,
    game: GameState,
    passedOver?: RosterChange
  ) => GameSetup
  /** Live scorekeeping requires current setup; record replay remains compatible. */
  requireCurrentSetup?: boolean
  now?: () => Date
  setTimer?: (run: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
}

const FIRST_RETRY_MS = 1000
const LAST_RETRY_MS = 30000
/**
 * How many times one save reads the game again over lineups that moved, and
 * how many times its steals go back on another scorer's play.
 */
const STALE_REBASES = 3

/** How many of its own digests a session remembers, for late echoes. */
const HELD_DIGESTS = 20

/** `list` with `digest` last, keeping the newest few. */
function held(list: readonly string[], digest: string): string[] {
  return [...list.filter(each => each !== digest), digest].slice(-HELD_DIGESTS)
}

/** A save refused because the lineups it was built on have moved on. */
/**
 * The players another device's lineup changes brought onto each side: added
 * by `addPlayer`, or on a roster of theirs that `known` (the game as this
 * device last read it) did not have on that side.
 */
function playersAddedBy(
  theirs: readonly ScoringAction[],
  known: GameState
): Record<Side, Set<number>> {
  const added: Record<Side, Set<number>> = { away: new Set(), home: new Set() }
  for (const action of theirs) {
    if (action.type !== 'lineup') continue
    if (
      action.kind === 'addPlayer' &&
      action.side != null &&
      action.player != null
    )
      added[action.side].add(action.player)
    else if (action.kind === 'roster' && action.setup != null)
      for (const side of ['away', 'home'] as const)
        for (const id of action.setup.sides[side].players)
          if (!known.liveData.boxscore.teams[side].players.includes(id))
            added[side].add(id)
  }
  return added
}

/**
 * A side of a roster saved over the game as it is now, `setup` holding that
 * copy: a player another device brought onto the side since this one read
 * the game (`added`), whom the saved roster never knew, stays on it, on the
 * bench. The roster takes off only players it knew; one made since is not
 * its to take off.
 */
function keepPlayersAddedSince(
  setup: GameSetup,
  now: GameState,
  saved: GameSetup,
  side: Side,
  added: Record<Side, Set<number>>
): void {
  for (const id of now.liveData.boxscore.teams[side].players) {
    if (
      !added[side].has(id) ||
      saved.players[id] != null ||
      setup.sides[side].players.includes(id)
    )
      continue
    setup.sides[side].players.push(id)
    if (!setup.tagOrder.includes(id)) setup.tagOrder.push(id)
  }
}

function stale(error: unknown): boolean {
  return (
    error instanceof HttpError &&
    error.code === 'conflict' &&
    (error.details as { stale?: unknown } | undefined)?.stale === true
  )
}

/** The generation a stale refusal names, when it names one. */
function refusedGeneration(error: unknown): number | undefined {
  if (!stale(error)) return undefined
  const generation = ((error as HttpError).details as { generation?: unknown })
    .generation
  return typeof generation === 'number' ? generation : undefined
}

/**
 * Where the log stood just after an action that finished a play: enough to
 * pick the game up there again without applying everything before it.
 */
interface Mark {
  logLength: number
  game: GameState
  completed: readonly SegmentedPlay[]
  segment: Segment
}

/**
 * Whether two actions say the same, whatever order their keys are in: the
 * one written-out form `keyOf` gives, and keeps, for each action.
 */
export function sameAction(a: ScoringAction, b: ScoringAction): boolean {
  return a === b || keyOf(a) === keyOf(b)
}

/**
 * Whether two actions hold the same play, however a read names its players:
 * the same action (`sameAction`), or the same once both leave out the names a
 * read writes back from each player's account (`actionWithoutNames`). A read
 * naming the players otherwise is not another scorer's play.
 */
export function samePlayAction(a: ScoringAction, b: ScoringAction): boolean {
  return (
    sameAction(a, b) ||
    keyOf(actionWithoutNames(a)) === keyOf(actionWithoutNames(b))
  )
}

/**
 * Whether an action is a scorer's play. A lineup change is not, since a
 * device adds some of its own when it opens a game; nor is a play's close,
 * which one device logs when its window runs out and another leaves to the
 * next pitch.
 */
function isPlay(action: ScoringAction): boolean {
  return action.type !== 'lineup' && !isClose(action)
}

function isClose(action: ScoringAction): boolean {
  return action.type === 'gameFlow' && action.kind === 'closePlay'
}

/**
 * How far `log` holds the plays of `begun`: its length just after the last
 * play they share, how many they share, and whether it holds every one.
 */
function playsShared(
  begun: readonly ScoringAction[],
  log: readonly ScoringAction[]
): { length: number; held: number; all: boolean } {
  const plays = begun.filter(isPlay)
  let length = 0
  let held = 0
  for (const [index, action] of log.entries()) {
    if (held === plays.length) break
    if (!isPlay(action)) continue
    if (!samePlayAction(plays[held], action)) break
    held++
    length = index + 1
  }
  return { length, held, all: held === plays.length }
}

/** A play is entered and not yet closed: its result, or its close, is still to come. */
function playPending(state: GameState): boolean {
  return state.pending != null || awaitingResult(state)
}

/** A runner's move made between pitches, on the game `state`. */
function isMove(
  action: ScoringAction,
  state: GameState
): action is RunnerMovementAction {
  return action.type === 'runnerMovement' && !playPending(state)
}

function isSteal(action: RunnerMovementAction): boolean {
  return (
    action.reason === 'Steal' && action.out !== true && action.error == null
  )
}

function halfOf(state: GameState): string {
  const { currentInning, isTopInning } = state.liveData.linescore
  return `${currentInning}:${String(isTopInning)}`
}

/** A log, and when each of its actions was taken. */
interface TimedLog {
  log: readonly ScoringAction[]
  times: ReadonlyArray<string | undefined>
}

/**
 * The runners' moves a stored game's log holds, each written out with when it
 * was taken: read off the stored plays, since opening a game replays it.
 */
function storedMoves(game: StoredGame): string[] {
  return storedActions(game).flatMap(({ action, time }) =>
    action.type === 'runnerMovement' ? [JSON.stringify([action, time])] : []
  )
}

/** Every action a stored game holds, in order, and when each was taken. */
function storedActions(
  game: StoredGame
): Array<Pick<TimedAction, 'action' | 'time'>> {
  const reopened = game.currentPlay?.about.atBatIndex
  return [
    ...game.plays.filter(play => play.about.atBatIndex !== reopened),
    game.currentPlay
  ].flatMap(play => {
    const { actions = [], actionTimes = [] } = ((
      play as { teamStation?: unknown } | null
    )?.teamStation ?? {}) as Partial<
      Record<'actions' | 'actionTimes', unknown[]>
    >
    return actions.map((action, index) => ({
      action: action as ScoringAction,
      time: actionTimes[index] as string | undefined
    }))
  })
}

/** An action, and when it was taken and played. */
interface TimedAction {
  action: ScoringAction
  time: string | undefined
  playback: string | undefined
}

/** A steal not yet saved, with the base (0 for first) and half it was made from. */
interface Steal extends TimedAction {
  action: RunnerMovementAction
  from: number
  half: string
}

/** What becomes of the moves between pitches in a save that lost. */
interface MovesAnswer {
  /** The steals to put back, each on the one before. */
  steals?: Steal[]
  /** What to tell the scorer. */
  message?: string
  /** Only the winner's game can say; `message` stands if it cannot be read. */
  asksWinner?: true
}

/**
 * Whether `steals`, made on the log `begun`, still fit the game another
 * scorer's play won: `record` when each runner stayed on the base they left,
 * in the same half inning, through every play in between; `already` when the
 * winner recorded the same steals in that same turn on base; `moved` for
 * anything else. A double steal has one answer.
 */
function stealsAfter(
  begun: readonly ScoringAction[],
  winner: {
    log: readonly ScoringAction[]
    /** The game after the log's first `length` actions, the caller's to change. */
    gameAt: (length: number) => GameState
  },
  steals: readonly Steal[],
  requireCurrentSetup: boolean
): 'record' | 'already' | 'moved' {
  const shared = playsShared(begun, winner.log)
  if (!shared.all) return 'moved'
  const runners = new Map<
    number,
    { base: number; half: string; left: Steal[]; stayed: boolean }
  >()
  for (const steal of steals) {
    const runner = runners.get(steal.action.runner)
    if (runner != null) runner.left.push(steal)
    else
      runners.set(steal.action.runner, {
        base: steal.from,
        half: steal.half,
        left: [steal],
        stayed: true
      })
  }
  let game = winner.gameAt(shared.length)
  const look = (): void => {
    const bases = baseIds(game)
    const half = halfOf(game)
    for (const [id, runner] of runners)
      if (
        runner.left.length > 0 &&
        (runner.half !== half || bases[runner.base] !== id)
      )
        runner.stayed = false
  }
  let taken = 0
  const added = winner.log.slice(shared.length)
  if (added.length === 0) look()
  for (const action of added) {
    const runner =
      isMove(action, game) && isSteal(action)
        ? runners.get(action.runner)
        : undefined
    const same =
      runner?.stayed === true &&
      runner.left[0]?.action.to === (action as RunnerMovementAction).to
    const applied = applyAction(game, action, { inPlace: true, replay: true })
    if (applied.problems.length > 0) return 'moved'
    game = applied.state
    if (runner != null && same) {
      runner.left.shift()
      runner.base = baseIds(game).indexOf(
        (action as RunnerMovementAction).runner
      )
      taken++
    }
    look()
  }
  if ([...runners.values()].some(runner => !runner.stayed)) return 'moved'
  if (taken === steals.length) return 'already'
  if (taken > 0 || playPending(game)) return 'moved'
  for (const { action } of steals) {
    const applied = applyAction(game, action, {
      inPlace: true,
      requireCurrentSetup
    })
    if (applied.problems.length > 0) return 'moved'
    game = applied.state
  }
  return 'record'
}

/** The appearance at which an action was authored, before any rebase. */
function actionAtBats(
  base: GameState,
  log: readonly ScoringAction[]
): Array<{ atBat: number; touched: number[] }> {
  let state = copyGame(base)
  return log.map(action => {
    const index =
      state.liveData.plays.currentPlay?.about.atBatIndex ??
      state.liveData.plays.allPlays.length
    const closes = closesFirst(action) && nextDecision(state) === 'close'
    const applied = applyAction(state, action, { inPlace: true, replay: true })
    state = applied.state
    // A pitch can close a decided play and score the next appearance in one
    // action. Keep the closing credit as well as the newly authored credit.
    const atBat =
      closes && applied.problems.length === 0
        ? (state.liveData.plays.currentPlay?.about.atBatIndex ?? index)
        : index
    return { atBat, touched: atBat === index ? [index] : [index, atBat] }
  })
}

/** A lineup change of a game's log, and when it was made. */
interface LineupChange {
  action: ScoringAction
  time: string | undefined
}

/** A timestamped roster edit after rebase merged unrelated coach sides. */
function sameRebasedRoster(
  original: ScoringAction,
  candidate: ScoringAction,
  originalSides: readonly Side[],
  winningSides: readonly Side[]
): boolean {
  if (
    original.type !== 'lineup' ||
    original.kind !== 'roster' ||
    original.setup == null ||
    candidate.type !== 'lineup' ||
    candidate.kind !== 'roster' ||
    candidate.setup == null ||
    winningSides.length === 0 ||
    winningSides.some(side => !originalSides.includes(side))
  )
    return false
  const reference = candidate.setup
  const project = (edit: typeof candidate): ScoringAction => ({
    ...edit,
    setup: {
      ...reference,
      sides: {
        ...reference.sides,
        ...Object.fromEntries(
          winningSides.map(side => [side, edit.setup!.sides[side]])
        )
      },
      players: Object.fromEntries(
        winningSides.flatMap(side =>
          edit.setup!.sides[side].players.map(id => {
            const {
              fullName: _full,
              firstName: _first,
              lastName: _last,
              ...player
            } = edit.setup!.players[id]
            return [id, { ...player, fullName: '' }]
          })
        )
      )
    },
    confirmed: edit.confirmed?.filter(side => winningSides.includes(side)),
    unseen: edit.unseen?.filter(side => winningSides.includes(side))
  })
  return sameAction(project(original), project(candidate))
}

/**
 * The actions the last cut took off the log (an Undo, or a sync cutting back),
 * with their times, which the actions applied after it are matched against.
 */
interface Displaced {
  /** The length the cut left the log at, where the actions applied since begin. */
  at: number
  /** Each displaced action written out, as `sync` compares them. */
  keys: string[]
  times: Array<string | undefined>
  playbackTimes: Array<string | undefined>
  /** When each displaced action was cut off. */
  cutAt: string[]
  /** How many of the first displaced actions this cut took off. */
  cut: number
  /** When each action applied since the cut was applied. */
  stamped: string[]
  /** How many of the first actions applied since came in the sync that cut. */
  replayed: number
  /** How many of the displaced actions the last match used or passed. */
  consumed: number
}

/**
 * A folded play as the server stores it (`withoutNames`), worked out once
 * per play and kept with its text: what changed is decided by the text, so
 * a play whose only change is a player's name is never written again, and a
 * save sends the stored form it was decided on (`storedChange`).
 */
const writtenPlays = new WeakMap<
  GumboPlay,
  { stored: GumboPlay; text: string }
>()
function storedPlay(play: GumboPlay): { stored: GumboPlay; text: string } {
  let form = writtenPlays.get(play)
  if (form == null) {
    const stored = withoutNames(play)
    form = { stored, text: JSON.stringify(stored) }
    writtenPlays.set(play, form)
  }
  return form
}
function written(play: GumboPlay): string {
  return storedPlay(play).text
}

/** The at-bat in progress as the server stores it, written out. */
function writtenCurrent(current: CurrentPlay | null | undefined): string {
  return JSON.stringify(current == null ? current : withoutNames(current))
}

/**
 * A change as a store is sent it: its plays and at-bat in their stored form,
 * and beside them the names those documents carried.
 */
export function storedChange(change: SaveChange): SaveChange {
  const names: Record<string, string> = { ...change.names }
  for (const play of [
    ...change.plays,
    ...(change.scoringHistory ?? []),
    change.currentPlay
  ])
    if (play != null)
      for (const [id, name] of namesIn(play))
        if (!(String(id) in names)) names[String(id)] = name
  return {
    ...change,
    plays: change.plays.map(play => storedPlay(play).stored),
    ...(change.scoringHistory == null
      ? {}
      : {
          scoringHistory: change.scoringHistory.map(
            play => storedPlay(play).stored
          )
        }),
    ...(change.currentPlay === undefined
      ? {}
      : {
          currentPlay:
            change.currentPlay == null ? null : withoutNames(change.currentPlay)
        }),
    names
  }
}

/**
 * The history the server last confirmed, as this session read it: the
 * actions on `opening` that make `state`, who authored each, and the
 * removals it records. Never this session's unsaved actions.
 */
export interface AcceptedPicture {
  opening: GameState
  actions: readonly ScoringAction[]
  authors: ReadonlyArray<string | null>
  state: GameState
  removals: readonly RemovalRecord[]
  names: Readonly<Record<string, string>>
}

/** Whether two pictures hold the same actions, authors and removals. */
function sameAccepted(
  a: AcceptedPicture | undefined,
  b: AcceptedPicture | undefined
): boolean {
  if (a == null || b == null) return a === b
  if (
    a.actions.length !== b.actions.length ||
    a.removals.length !== b.removals.length ||
    a.removals.some((removal, i) => removal.id !== b.removals[i].id) ||
    JSON.stringify(a.names) !== JSON.stringify(b.names)
  )
    return false
  return a.actions.every(
    (action, i) =>
      actionKey(action, a.authors[i]) === actionKey(b.actions[i], b.authors[i])
  )
}

/** `next`, keeping `previous`'s object for each unchanged action. */
function reusedActions(
  previous: AcceptedPicture | undefined,
  next: AcceptedPicture | undefined
): AcceptedPicture | undefined {
  if (previous == null || next == null) return next
  const actions = next.actions.map((action, i) => {
    const before = previous.actions[i]
    return before != null &&
      actionFingerprint(before) === actionFingerprint(action)
      ? before
      : action
  })
  return { ...next, actions }
}

export class ScoringSession {
  /** Server-accepted descriptions, never synthesized by optimistic writes. */
  private acceptedPicture: AcceptedPicture | undefined
  private mutationPending = false
  private knownMutation: ScoringMutation | undefined
  private authoredMutation: ScoringMutation | undefined
  /** Sent identities whose acknowledgments may have been lost. */
  private unconfirmedScoring: ScoringMutation[] = []
  /** Exact bytes for an ambiguous save; annotations must not change a retry. */
  private attemptedSave?: {
    mutation: ScoringMutation | undefined
    change: SaveChange
    request: SaveChange
    covering: ScoringAction[]
    times: Array<string | undefined>
    playbackTimes: Array<string | undefined>
    tags: Map<string, string | null>
    sends: number
    unknownFailures: number
  }

  private lastAuthoredAt = -1
  /** Saves the server acknowledged, so a read can tell one overtook it. */
  private acknowledgedSaves = 0
  /** Rules taken at once (`takeRules`): a read begun before one is out of date. */
  private rulesTaken = 0

  /** The scoring identity restored with this session's cached picture. */
  get observedScoringMutation(): ScoringMutation | undefined {
    return this.knownMutation == null ? undefined : { ...this.knownMutation }
  }

  /** Capture the calibrated time of input before rendering or animation runs. */
  captureScoringAction(at = this.now().getTime()): ScoringMutation {
    // Calibration may move wall time backwards. Keep local action identities
    // increasing; the server resolves conflicts against the observed base.
    this.lastAuthoredAt = Math.min(
      MAX_SCORING_TIME,
      Math.max(
        at,
        this.lastAuthoredAt + 1,
        (this.knownMutation?.at ?? -1) + 1,
        (this.authoredMutation?.at ?? -1) + 1
      )
    )
    return authoredScoringMutation(this.lastAuthoredAt)
  }

  private authorMutation(automatic = false, at?: number): void {
    const original = this.authoredMutation ?? this.knownMutation
    this.mutationPending = !automatic || original != null
    if (automatic && original != null)
      this.authoredMutation = {
        ...original,
        revision: original.revision + 1
      }
    else if (!automatic) this.authoredMutation = this.captureScoringAction(at)
  }

  private log: ScoringAction[] = []
  /**
   * When each action of `log` was taken, on the session's clock, in the same
   * order: undefined for one read back from a play scored before actions
   * carried times. Each play's own times are kept apart, in `times`.
   */
  private actionTimes: Array<string | undefined> = []
  private playbackTimes: Array<string | undefined> = []
  /** What the last cut displaced, while the actions after it are matched. */
  private displaced: Displaced | null = null
  /** Set while `sync` applies a run of actions, which it matches once. */
  private holding = false
  private tagIdentities = new TagIdentityRegistry()
  private tagSnapshot = 0
  private readonly importedDocuments = new Map<number, GumboPlay>()
  /** The log as far as the server has acknowledged it. */
  private savedLog: ScoringAction[] = []
  private savedTimes: Array<string | undefined> = []
  private savedPlaybackTimes: Array<string | undefined> = []
  private game: GameState
  private completed: readonly SegmentedPlay[] = []
  private segment: Segment
  /**
   * One per play the log finishes, in order. An Undo or a sync rebuilds the
   * game from the newest one the shorter log still reaches, rather than from
   * the start: from there it applied every action of the game again, about
   * 0.8 s on a phone 70 plate appearances in.
   */
  private marks: Mark[] = []
  /** Counts every change to what `picture` folds, so it folds only once per change. */
  private revision = 0

  private folded: {
    revision: number
    picture: { plays: Map<number, GumboPlay>; current: CurrentPlay | null }
  } | null = null

  /**
   * The completed plays folded so far, and a folder carried past them, so
   * the next fold folds only the plays completed since (`fold`).
   */
  private foldedPlays: {
    inputs: string
    count: number
    last: SegmentedPlay | undefined
    plays: Map<number, GumboPlay>
    folder: PlayFolder
    eventIndexes: Map<number, Map<number, number>>
    /** How many actions of the log those plays hold. */
    covered: number
  } | null = null

  private readonly times = new Map<number, { start?: string; end?: string }>()
  /** What the server acknowledged, per index. */
  private readonly posted = new Map<number, string>()
  private postedCurrent: string | null = null
  /** Indexes of plays this session scored that the server holds. */
  private readonly stored = new Set<number>()
  /** Plays TeamStation did not score, which it never writes or removes. */
  private readonly derivedIndexes = new Set<number>()
  private readonly listeners = new Set<() => void>()
  private running: Promise<void> | null = null
  /**
   * The save the store is sending: what it covers, whether the store holds
   * it on the device yet (`SaveHandoff.taken`), and how to let it go.
   */
  private sending?: {
    covering: ScoringAction[]
    times: Array<string | undefined>
    taken: boolean
    release: () => void
  }

  /** Told whenever `sending` changes, for `handedOff`. */
  private handoffWaiters: Array<() => void> = []
  private timer: unknown = null
  private retryMs = FIRST_RETRY_MS
  private blocked = false
  /**
   * Refused as older than the server reads (`updateRequired`): nothing more
   * is sent from this build, and what is not saved stays on the log.
   */
  private isOutdated = false
  /** Closed for good: nothing more is saved from it. */
  private closed = false
  private swapLost = 0
  /** Closed with a rebase due, its unsaved changes counted in `swapLost`. */
  private lostOnClose = false
  private refusal: string | null = null
  private failure: string | null = null
  private isOffline = false
  private readonly now: () => Date
  private readActions = new WeakSet<ScoringAction>()
  /** Unchanged history carried through a correction and any save retry. */
  private readonly retainedHistory = new WeakSet<ScoringAction>()
  private readonly setTimer: (run: () => void, ms: number) => unknown
  private readonly clearTimer: (handle: unknown) => void

  /** What `open` read the game with, so `reload` can read it again. */
  private context: SessionContext | null = null
  /**
   * The lineups digest of the server's copy as this session last read or
   * saved it: the base each save names, so a save built on lineups somebody
   * else has saved over since is refused rather than written over them.
   */
  private lineupsBase: string | undefined
  /**
   * The digests of the server's plays, and of its lineups, that this session
   * has read or saved itself, newest last: a notice of one of them is its own
   * echo. A save that found the game as somebody else left it holds none of
   * the plays until the game is read again.
   */
  private heldPlays: string[] = []
  /** The plays digest of the last read or save answer that named one. */
  private lastPlays: string | undefined
  private heldLineups: string[] = []
  /** The play generation this session opened the game on, if it has one. */
  private openedGeneration: number | undefined
  /** What a swap does to the game, by the last read this session took up. */
  private readSwap: SwapEffect | undefined
  /** The game's plays were reset under this session: it saves nothing more. */
  private isReplaced = false
  /** Counts each time a save took the server's copy up under its own changes. */
  private rebaseCount = 0
  private rebasedPeer = false
  /** What a rebase could not keep of this session's own changes, and why. */
  private dropped: string | null = null
  /** A move between pitches a rebase could not put back, not yet told. */
  private moveNotice: string | undefined

  private constructor(
    private readonly store: EventStore,
    readonly gameId: string,
    private base: GameState,
    private readonly options: SessionOptions
  ) {
    this.game = base
    this.segment = { setupBefore: setupOf(base), actions: [] }
    this.now = options.now ?? (() => new Date())
    this.setTimer = options.setTimer ?? ((run, ms) => setTimeout(run, ms))
    this.clearTimer =
      options.clearTimer ??
      (handle => {
        clearTimeout(handle as ReturnType<typeof setTimeout>)
      })
  }

  /**
   * A session over a game that starts where `game` stands, with nothing
   * scored in it yet: a practice game, or a test.
   */
  static start(
    store: EventStore,
    gameId: string,
    game: GameState,
    options: SessionOptions = {}
  ): ScoringSession {
    const session = new ScoringSession(store, gameId, game, options)
    session.postedCurrent = writtenCurrent(session.picture().current)
    return session
  }

  /**
   * What becomes of the moves between pitches a queue holds once a save of
   * them has lost: `newest` is the game the queue leaves, `parent` the one
   * the first of its lost saves was built on, and `winner` the server's, when
   * it was read, under `winnerContext`: its rules may differ from the phone's.
   * `tellOnly` says none of them may go back: an earlier save of the queue
   * lost, so `parent` itself was never the server's, or scoring made without
   * them would lose to them. No game is opened when the queue added no
   * runner's move, as most do not.
   */
  static async queuedMoves(
    gameId: string,
    parent: StoredGame,
    newest: StoredGame,
    winner: StoredGame | undefined,
    context: SessionContext,
    tellOnly: boolean,
    winnerContext = context
  ): Promise<{ steals: TimedAction[]; message?: string; asksWinner?: true }> {
    const before = new Set(storedMoves(parent))
    if (storedMoves(newest).every(move => before.has(move)))
      return { steals: [] }
    const open = async (
      game: StoredGame,
      under = context
    ): Promise<ScoringSession> =>
      await ScoringSession.openQueued(gameId, game, under)
    const begun = await open(parent)
    const desired = await open(newest)
    const { steals = [], ...told } = desired.movesAfter(
      { log: begun.log, times: begun.actionTimes },
      winner == null ? undefined : await open(winner, winnerContext),
      tellOnly
    )
    return { steals, ...told }
  }

  /** Whether `newest`, the game a queue leaves, still holds `game`'s plays. */
  static holdsPlays(newest: StoredGame, game: StoredGame): boolean {
    const [after, held] = [newest, game].map(each =>
      storedActions(each).filter(({ action }) => isPlay(action))
    )
    return held.every(
      ({ action, time }, index) =>
        after[index] != null &&
        time === after[index].time &&
        samePlayAction(action, after[index].action)
    )
  }

  /**
   * Whether `newest`, the game a queue leaves, holds a lineup change that
   * `parent`, the one the first of its lost saves was built on, does not. One
   * the queue made and then took back is none, nor is an Undo of one it held,
   * nor one a game of `elsewhere`, the server's or that of a save which
   * answers for itself, holds as well. With `own`, the game of the first lost
   * save alone, only that save's changes are asked about.
   */
  static async queuedLineups(
    gameId: string,
    parent: StoredGame,
    newest: StoredGame,
    elsewhere: ReadonlyArray<{ game: StoredGame; context: SessionContext }>,
    context: SessionContext,
    own?: StoredGame
  ): Promise<boolean> {
    const open = async (
      game: StoredGame,
      under = context
    ): Promise<ScoringSession> =>
      await ScoringSession.openQueued(gameId, game, under)
    let { added } = (await open(parent)).lineupsApart(await open(newest))
    if (own != null && added.length > 0) {
      const first = await open(own)
      added = added.filter(change => first.holdsLineup(change))
    }
    for (const { game, context: under } of elsewhere) {
      if (added.length === 0) break
      const other = await open(game, under)
      added = added.filter(change => !other.holdsLineup(change))
    }
    return added.length > 0
  }

  /**
   * Whether this game holds `change`, or what a rebase made of it: a roster
   * is written anew over the other scorer's, and keeps the time it was made.
   */
  private holdsLineup({ action, time }: LineupChange): boolean {
    return this.log.some(
      (each, index) =>
        each.type === 'lineup' &&
        action.type === 'lineup' &&
        each.kind === action.kind &&
        this.actionTimes[index] === time &&
        (time != null || samePlayAction(each, action))
    )
  }

  /** A queued game, opened only to be read. */
  private static async openQueued(
    gameId: string,
    game: StoredGame,
    context: SessionContext
  ): Promise<ScoringSession> {
    return await ScoringSession.open(
      {
        load: async () => game,
        save: async () => {
          throw new Error('Queued reconciliation must not send')
        }
      },
      gameId,
      context,
      { setTimer: () => null, clearTimer: () => undefined }
    )
  }

  /**
   * How `desired`'s lineup changes differ from this session's: those it
   * added, and those it took back. A read names the players of its rosters,
   * and a queued save names none.
   */
  private lineupsApart(desired: ScoringSession): {
    added: LineupChange[]
    removed: Array<LineupChange & { sides: readonly Side[] }>
  } {
    const left = desired.log.flatMap((action, index): LineupChange[] =>
      action.type === 'lineup'
        ? [{ action, time: desired.actionTimes[index] }]
        : []
    )
    const sides = this.lineupSides
    const removed = this.log.flatMap((action, index) => {
      if (action.type !== 'lineup') return []
      const time = this.actionTimes[index]
      const match = left.findIndex(
        entry => entry.time === time && samePlayAction(entry.action, action)
      )
      if (match < 0) return [{ action, time, sides: sides[index] ?? [] }]
      left.splice(match, 1)
      return []
    })
    return { added: left, removed }
  }

  /**
   * Replay only a queued child's lineup edits after its scoring parent loses,
   * and `steals`, which still fit the winner's game (`queuedMoves`).
   */
  static async rebaseQueuedLineups(
    gameId: string,
    parent: StoredGame,
    child: StoredGame,
    winner: StoredGame,
    context: SessionContext,
    rejectedScoring?: ScoringMutation,
    steals: readonly TimedAction[] = []
  ): Promise<SaveChange | undefined> {
    const options = { setTimer: () => null, clearTimer: () => undefined }
    let held = parent
    const store: EventStore = {
      load: async () => held,
      save: async () => {
        throw new Error('Queued reconciliation must not send')
      }
    }
    const session = await ScoringSession.open(store, gameId, context, options)
    const desired = await ScoringSession.open(
      { ...store, load: async () => child },
      gameId,
      context,
      options
    )
    try {
      if (session.problem != null || desired.problem != null) return undefined
      const before = session.log.filter(isPlay)
      const after = desired.log.filter(isPlay)
      if (rejectedScoring != null) {
        if (
          winner.scoringMutation == null ||
          sameScoringMutation(rejectedScoring, winner.scoringMutation)
        )
          return undefined
      } else if (
        before.length !== after.length ||
        before.some((action, index) => !samePlayAction(action, after[index]))
      )
        return undefined
      const { added, removed: removedLineups } = session.lineupsApart(desired)
      if (
        rejectedScoring != null &&
        steals.length === 0 &&
        added.length === 0 &&
        removedLineups.length === 0
      )
        return undefined
      if (removedLineups.some(entry => entry.time == null)) return undefined
      if (session.sync(desired.log, [], true).length > 0) return undefined
      session.authoredMutation = rejectedScoring
      session.mutationPending = rejectedScoring != null
      // Replaying the queued lineup uses the time it was authored, so an
      // independently newer coach edit remains newer during normal rebase.
      session.actionTimes = [...desired.actionTimes]
      session.playbackTimes = [...desired.playbackTimes]
      session.revision++
      held = winner
      await session.rebase(
        steals,
        rejectedScoring == null ? 'lineups' : 'scoring'
      )
      if (session.refusal != null || session.failure != null) return undefined
      if (removedLineups.length > 0) {
        const winningSides = session.lineupSides
        const keptTimes: Array<string | undefined> = []
        const keptPlayback: Array<string | undefined> = []
        const target = session.log.filter((action, index) => {
          const removed = removedLineups.findIndex(
            entry =>
              entry.time === session.actionTimes[index] &&
              (samePlayAction(entry.action, action) ||
                sameRebasedRoster(
                  entry.action,
                  action,
                  entry.sides,
                  winningSides[index] ?? []
                ))
          )
          if (removed >= 0) {
            removedLineups.splice(removed, 1)
            return false
          }
          keptTimes.push(session.actionTimes[index])
          keptPlayback.push(session.playbackTimes[index])
          return true
        })
        if (session.sync(target, [], true).length > 0) return undefined
        session.actionTimes = keptTimes
        session.playbackTimes = keptPlayback
        session.revision++
      }
      const change = {
        ...session.change(),
        currentPlay: session.picture().current
      }
      return {
        ...storedChange(
          steals.length > 0 ? session.scoringMetadata(change) : change
        ),
        scoringBase: session.knownMutation ?? null,
        ...(session.lineupsBase === undefined
          ? {}
          : { lineupsBase: session.lineupsBase })
      }
    } finally {
      session.close()
      desired.close()
    }
  }

  /** Reads the game back from the store and picks it up where it was left. */
  static async open(
    store: EventStore,
    gameId: string,
    context: SessionContext,
    options: SessionOptions = {}
  ): Promise<ScoringSession> {
    const loaded = await store.load(gameId)
    const replayed = replayPlays(loaded, loaded.context ?? context)
    const session = new ScoringSession(
      store,
      gameId,
      loaded.modelNames == null
        ? replayed.base
        : {
            ...replayed.base,
            meta: { ...replayed.base.meta, modelNames: loaded.modelNames }
          },
      options
    )
    session.knownMutation = loaded.scoringMutation
    session.context = loaded.context ?? context
    session.lineupsBase = loaded.lineupsDigest
    session.openedGeneration = loaded.generation
    session.readSwap = loaded.swap
    session.heldPlays = loaded.playsDigest == null ? [] : [loaded.playsDigest]
    session.lastPlays = loaded.playsDigest
    session.heldLineups =
      loaded.lineupsDigest == null ? [] : [loaded.lineupsDigest]
    const reopened = loaded.currentPlay?.about.atBatIndex
    const plays = loaded.plays
      .filter(play => play.about.atBatIndex !== reopened)
      .sort((a, b) => a.about.atBatIndex - b.about.atBatIndex)
    plays
      .slice(0, replayed.derived)
      .forEach(play => session.derivedIndexes.add(play.about.atBatIndex))
    for (const play of [...loaded.plays, loaded.currentPlay]) {
      if (play == null) continue
      const about = play.about as { startTime?: unknown; endTime?: unknown }
      session.times.set(play.about.atBatIndex, {
        start:
          typeof about.startTime === 'string' ? about.startTime : undefined,
        end: typeof about.endTime === 'string' ? about.endTime : undefined
      })
    }
    for (const play of [...loaded.plays, loaded.currentPlay]) {
      if (play == null) continue
      session.tagIdentities.restore(play)
    }
    for (const play of loaded.plays) {
      if (session.derivedIndexes.has(play.about.atBatIndex))
        session.importedDocuments.set(
          play.about.atBatIndex,
          session.tagIdentities.decorate(play, true)
        )
    }
    session.log = replayed.segments.flatMap(segment => segment.actions)
    // Loaded actions keep the times they were taken at, so a reload or a
    // replay never stamps history again.
    session.actionTimes = replayed.segments.flatMap(
      segment => segment.actionTimes
    )
    session.playbackTimes = replayed.segments.flatMap(
      segment => segment.playbackTimes ?? segment.actionTimes
    )
    session.rebuild()
    if (replayed.problems.length === 0) session.reconcileCurrent()
    session.savedLog = [...session.log]
    session.acceptedPicture = {
      opening: session.base,
      actions: session.savedLog,
      authors: alignAuthors(
        replayed.segments.map(segment => ({
          atBatIndex: segment.atBatIndex,
          count: segment.actions.length
        })),
        loaded.scoringAuthorship?.plays,
        session.savedLog.length
      ),
      state: session.game,
      removals: loaded.scoringAuthorship?.removals ?? [],
      names: loaded.scoringAuthorship?.names ?? {}
    }
    session.savedTimes = [...session.actionTimes]
    session.savedPlaybackTimes = [...session.playbackTimes]
    for (const play of loaded.plays)
      if (!session.derivedIndexes.has(play.about.atBatIndex))
        session.stored.add(play.about.atBatIndex)
    const picture = session.picture()
    for (const [index, play] of picture.plays)
      if (session.stored.has(index)) session.posted.set(index, written(play))
    session.postedCurrent = writtenCurrent(picture.current)
    // A game read back only in part is shown and never written: saving it
    // would remove the plays that could not be read.
    if (replayed.problems.length > 0)
      session.refusal = `Some saved plays could not be read back: ${replayed.problems[0].message}`
    return session
  }

  get state(): GameState {
    return this.game
  }

  /** The last server-confirmed history (`AcceptedPicture`), once read. */
  get accepted(): AcceptedPicture | undefined {
    return this.acceptedPicture
  }

  /** Every action this session has applied, in order. */
  get actions(): readonly ScoringAction[] {
    return this.log
  }

  /**
   * The log without the rosters a read added at its end (`reconcileSetup`),
   * which nobody scored: two reads of a game nobody else changed answer the
   * same, whatever the team rosters did in between.
   */
  get scoredActions(): readonly ScoringAction[] {
    return this.log.slice(0, this.scoredLength)
  }

  /** How long `scoredActions` is. */
  private get scoredLength(): number {
    let length = this.log.length
    while (length > 0 && this.readActions.has(this.log[length - 1])) length--
    return length
  }

  /** A play is entered and not yet closed (`playPending`). */
  get playUnderWay(): boolean {
    return playPending(this.game)
  }

  /**
   * The last read was held while a play was under way: it named the players
   * otherwise, and nothing more (`reload`); it is read again for the names
   * once the play is over. Rosters wait in `rostersHeld`.
   */
  get holdsRead(): boolean {
    return this.readHeld
  }

  private readHeld = false

  /**
   * Rosters waiting for the play under way to be over, which whatever ends
   * it (`apply`, `sync`, a rebase's replay) reconciles from the rosters the
   * device holds, offline too (`reconcileHeld`). Set wherever a reconcile
   * meets a play under way (`reconcileCurrent`: on opening, after an Undo or
   * a sync's cut) and taken from a read that held its own (`reload`,
   * `adopt`).
   */
  private rostersHeld = false

  /**
   * What the rosters an Undo last passed over had changed. The cut takes them
   * off with the action under them, and a side whose roster was never read
   * has nothing else that says who left or joined. Kept until the next read.
   */
  private passedOver: RosterChange | undefined

  /**
   * Whether `fresh`, a new read of this game, scored what this session did:
   * its log differs only in how it names the players (`actionWithoutNames`)
   * and in any roster a read added at its end. Its tags can differ too,
   * which wait for the play to be over with the rest.
   */
  private namesOrRostersOnly(fresh: ScoringSession): boolean {
    const ours = this.scoredActions
    const theirs = fresh.scoredActions
    return (
      fresh.refusal === this.refusal &&
      ours.length === theirs.length &&
      ours.every((action, index) => samePlayAction(action, theirs[index]))
    )
  }

  /** Specific Gumbo events available for annotation, in chronological order. */
  get eventTargets(): TagTarget[] {
    const picture = this.picture()
    const documents = [
      ...this.importedDocuments.values(),
      ...picture.plays.values(),
      ...(picture.current == null ? [] : [picture.current])
    ]
    return documents
      .sort((a, b) => a.about.atBatIndex - b.about.atBatIndex)
      .flatMap(tagTargets)
  }

  get historyTargets(): TagTarget[] {
    const picture = this.picture()
    return [
      ...this.importedDocuments.values(),
      ...picture.plays.values(),
      ...(picture.current == null ? [] : [picture.current])
    ]
      .sort((a, b) => a.about.atBatIndex - b.about.atBatIndex)
      .flatMap(historyTargets)
  }

  /** Annotate the state a screen resumed, without discarding stored actions. */
  historyTargetsFor(state: GameState): TagTarget[] {
    if (state === this.game) return this.historyTargets
    const picture = this.picture()
    const index = state.liveData.plays.allPlays.length
    const documents: TagDocument[] = [
      ...this.importedDocuments.values(),
      ...picture.plays.values()
    ].filter(play => state.final || play.about.atBatIndex < index)
    if (!state.final) {
      const source =
        picture.current?.about.atBatIndex === index
          ? picture.current
          : (picture.plays.get(index) ?? this.importedDocuments.get(index))
      const identities = new TagIdentityRegistry()
      if (source != null) identities.restore(source)
      const folder =
        this.foldedPlays?.folder.continuing(state) ?? playFolder(state)
      documents.push(
        identities.decorate(
          folder.current(state.liveData.plays.currentPlay, this.segment),
          false
        )
      )
    }
    return documents
      .sort((a, b) => a.about.atBatIndex - b.about.atBatIndex)
      .flatMap(historyTargets)
  }

  /** Changes when an accepted tag acknowledgment or reload replaces tag state. */
  get tagSnapshotVersion(): number {
    return this.tagSnapshot
  }

  /** Read one authoritative label without replacing scoring actions or Undo. */
  async readEventTag(targetId: string): Promise<string | null | undefined> {
    const stored = await this.store.load(this.gameId)
    return [
      ...stored.plays.filter(
        play => play.about.atBatIndex !== stored.currentPlay?.about.atBatIndex
      ),
      ...(stored.currentPlay == null ? [] : [stored.currentPlay])
    ]
      .flatMap(tagTargets)
      .find(target => target.id === targetId)?.tag
  }

  /** Acknowledged annotations change no scoring action or Undo step. */
  setEventTag(targetId: string, tag: string | null): boolean {
    const before = this.picture()
    const acknowledged = new Set(
      [...before.plays]
        .filter(([index, play]) => this.posted.get(index) === written(play))
        .map(([index]) => index)
    )
    const currentAcknowledged =
      this.postedCurrent === writtenCurrent(before.current)
    if (!this.tagIdentities.setTag(targetId, tag)) return false
    this.attemptedSave?.tags.set(targetId, tag)
    this.tagSnapshot++
    this.revision++
    const picture = this.picture()
    for (const [index, document] of this.importedDocuments)
      this.importedDocuments.set(
        index,
        this.tagIdentities.decorate(document, true)
      )
    // Scoring can continue after an editor is dismissed while its request is
    // in flight. A tag acknowledgment never acknowledges those newer actions.
    for (const [index, play] of picture.plays)
      if (acknowledged.has(index)) this.posted.set(index, written(play))
    if (currentAcknowledged)
      this.postedCurrent = writtenCurrent(picture.current)
    this.notify()
    return true
  }

  /** The game before any of its actions: `actions` played on it is `state`. */
  get opening(): GameState {
    return this.base
  }

  /**
   * Where a screen picks the game up: the game as it stands, or, when it was
   * left with a ball in play still waiting for its result, the game at the
   * pitch before it. The session itself does not change, so nothing is saved
   * until the scorer does something from there.
   */
  resumable(): { state: GameState; actions: ScoringAction[] } {
    let actions = [...this.log]
    let state = this.game
    while (actions.length > 0 && awaitingResult(state)) {
      actions = actions.slice(0, -1)
      state = this.base
      for (const action of actions)
        state = applyAction(state, action, { replay: true }).state
    }
    // An unfinished play cannot accept a roster action. Once the screen
    // rewinds it, present today's available players there too, without
    // changing the stored play until the scorer makes another change.
    if (state !== this.game) {
      const before = setupOf(state)
      const setup = this.options.reconcileSetup?.(before, state)
      if (setup != null && JSON.stringify(setup) !== JSON.stringify(before)) {
        const action: ScoringAction = { type: 'lineup', kind: 'roster', setup }
        const applied = applyAction(state, action)
        if (applied.problems.length === 0) {
          state = applied.state
          actions.push(action)
          this.readActions.add(action)
        }
      }
    }
    return { state, actions }
  }

  /** Changes made here that the server has not acknowledged. */
  get pending(): number {
    // Counted already, in `lostToSwap`: a closed session let them go.
    if (this.lostOnClose) return 0
    const change = this.change()
    // Returning to the acknowledged picture by Undo is still pending when
    // an earlier request may already have committed. Do not let a passive
    // reload discard that Undo before its ambiguous predecessor is resolved.
    return Math.max(
      this.attemptedSave == null ? 0 : 1,
      change.plays.length +
        change.remove.length +
        (change.currentPlay === undefined ? 0 : 1)
    )
  }

  /**
   * The stored plays this session does not produce, which its next save
   * removes: a play undone, or a row its log does not make at all.
   */
  get removals(): number[] {
    return this.change().remove
  }

  /**
   * The current play holds an action — a pitch, a runner, a lineup change —
   * since the last completed play. The close that
   * finished the last play is logged with this one but is not part of it.
   */
  get atBatOpen(): boolean {
    return (
      !this.game.final &&
      this.segment.actions.some(
        action => !(action.type === 'gameFlow' && action.kind === 'closePlay')
      )
    )
  }

  /**
   * A save is on its way to the server, so `reload()` would decline. The
   * session tells its listeners when it stops.
   */
  get saving(): boolean {
    return this.running != null
  }

  /** The last save never left the device; it will be tried again. */
  get offline(): boolean {
    return this.isOffline
  }

  /**
   * Why the last save failed while the device was online, until a save
   * succeeds; null when it did. A failure it retries (a server error, a
   * stale read) and one it waits on alike.
   */
  get saveFailure(): string | null {
    return this.failure
  }

  /** The server refused to be written to, and said why. */
  get readOnly(): boolean {
    return this.refusal != null
  }

  /**
   * The server read the last save and cannot store it: nothing more is sent
   * until the next change.
   */
  get stopped(): boolean {
    return this.blocked
  }

  get problem(): string | null {
    return (
      this.refusal ??
      this.failure ??
      this.dropped ??
      this.game.lineupWarning ??
      null
    )
  }

  /**
   * What to tell the scorer of a steal, or another move between pitches,
   * that another scorer's play left behind; given once. It is no `problem`:
   * nothing is unsaved, and the game shown is the server's.
   */
  takeMoveNotice(): string | undefined {
    const notice = this.moveNotice
    this.moveNotice = undefined
    return notice
  }

  /**
   * Whether a notice describes the latest plays this session read or saved.
   * An earlier owned digest can be a peer Undo, not just a delayed echo.
   */
  holdsPlays(digest: string): boolean {
    return this.heldPlays.at(-1) === digest
  }

  /** The digest of the lineups last read or saved here, if the server keeps one. */
  get lineupsDigest(): string | undefined {
    return this.heldLineups.at(-1)
  }

  /** Only the latest lineup digest is an echo; a peer can restore an older one. */
  holdsLineups(digest: string): boolean {
    return this.lineupsDigest === digest
  }

  /**
   * Counts the times a save found that somebody else had saved the lineups
   * since this session read them, and so read the server's copy again and
   * put this session's unsaved changes back on top of it. A screen that
   * keeps its own copy of the log starts again from `actions` when it moves.
   */
  get rebases(): number {
    return this.rebaseCount
  }

  /** The last rebase adopted another scorer instead of replaying our scoring. */
  get rebaseFollowsPeer(): boolean {
    return this.rebasedPeer
  }

  /** Changes of this session's a rebase dropped because home and away were swapped. */
  get lostToSwap(): number {
    return this.swapLost
  }

  /**
   * The plays digest of the server's last answer this session took up: what
   * a reset swap confirms the game's plays by.
   */
  get playsDigest(): string | undefined {
    return this.lastPlays
  }

  /** The play generation the session opened the game on, if it has one. */
  get generation(): number | undefined {
    return this.openedGeneration
  }

  /**
   * What swapping home and away does to the game, by the server's word
   * (`swapEffect`) on the last read this session took up: when it opened,
   * reloaded or rebased. Absent from a store that cannot tell.
   */
  get serverSwap(): SwapEffect | undefined {
    return this.readSwap
  }

  /**
   * Whether the game holds plays TeamStation did not score, which this
   * session never writes or removes, so a swap stays refused whatever it
   * scores on top of them.
   */
  get holdsImported(): boolean {
    return this.derivedIndexes.size > 0
  }

  /**
   * True once a save was refused because the game's plays were reset since
   * this session opened it: nothing more is saved, nor taken up under the
   * reset game, and the screen opens the game again.
   */
  get replaced(): boolean {
    return this.isReplaced
  }

  /** Closed for good (`close`): it saves nothing more. */
  get isClosed(): boolean {
    return this.closed
  }

  /**
   * Saves nothing more: the screen that held it moved on to another read of
   * the game, as after a swap of home and away, whose sides this session's
   * unsaved changes no longer name. A save already on its way finishes.
   */
  close(): void {
    this.closed = true
    if (this.timer != null) {
      this.clearTimer(this.timer)
      this.timer = null
    }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /**
   * Applies `action` and saves it. `time`, an ISO time, is when the change
   * was made, when not now: a lineup saved from another device's queue. It
   * is the action's time; the action plays at the time it is applied.
   */
  apply(action: ScoringAction, options: { time?: string } = {}): Applied {
    const applied = this.append(action, true, false, options.time)
    // Reconciled after the action its listeners were told of: they are told
    // again, and the answer is the game with the rosters in.
    if (applied.problems.length > 0 || !this.reconcileHeld()) return applied
    this.notify()
    return {
      ...applied,
      state: this.game,
      play: this.game.liveData.plays.currentPlay
    }
  }

  /**
   * Rosters held for a play (`rostersHeld`) come in once it is over, from
   * the rosters the device holds, offline too. A log replayed one action at
   * a time over a read that held them (a kept or held log put back) can put
   * them in after its close and before a roster of its own; the later one
   * stands. Says whether a roster was put.
   */
  private reconcileHeld(): boolean {
    if (!this.rostersHeld || this.playUnderWay) return false
    this.rostersHeld = false
    return this.reconcileCurrent()
  }

  /**
   * The sides each action of `actions` changes the lineup of, or null for
   * one that is no lineup change (`lineupSides`).
   */
  get lineupSides(): Array<readonly Side[] | null> {
    return lineupSides(this.base, this.log)
  }

  /**
   * A save was refused as older than the server reads (`updateRequired`):
   * nothing more is sent from this build, and what is not saved stays on
   * `actions` for a newer one.
   */
  get outdated(): boolean {
    return this.isOutdated
  }

  /** When each action of `actions` was taken, as an ISO time, where known. */
  get actionStamps(): ReadonlyArray<string | undefined> {
    return this.actionTimes
  }

  private append(
    action: ScoringAction,
    save: boolean,
    replay = false,
    time?: string
  ): Applied {
    if (this.refusal != null) {
      return {
        state: this.game,
        transitions: [],
        play: this.game.liveData.plays.currentPlay,
        problems: [{ code: 'notNow', message: this.refusal }]
      }
    }
    // The copy shares the finished plays (`copyGame`), and the action is
    // applied to it in place: `applyAction`'s own copy is of the whole game.
    const applied = applyAction(copyGame(this.game), action, {
      inPlace: true,
      replay,
      requireCurrentSetup: !replay && this.options.requireCurrentSetup === true
    })
    if (applied.problems.length > 0)
      return {
        ...applied,
        state: this.game,
        play: this.game.liveData.plays.currentPlay
      }
    // `time` is when the change was made, on another device and maybe long
    // before: retain its authorship time for lineup reconciliation. It plays, and
    // its event is recorded, now, as it enters the log after what was
    // logged meanwhile, so the log's play times run forward.
    const now = this.now().toISOString()
    this.log.push(action)
    this.actionTimes.push(time ?? now)
    this.playbackTimes.push(now)
    this.displaced?.stamped.push(now)
    this.record(action, applied, now)
    if (!this.holding) this.align()
    if (this.blocked && this.attemptedSave != null)
      this.attemptedSave.unknownFailures = 0
    this.blocked = false
    this.dropped = null
    if (save) {
      if (action.type !== 'lineup')
        this.authorMutation(
          action.type === 'gameFlow' && action.kind === 'closePlay',
          Date.parse(time ?? now)
        )
      this.changed()
    }
    return applied
  }

  /** Says whether a roster was put. */
  private reconcileCurrent(): boolean {
    // A roster put after a decided play closes it, and a play whose result
    // is still to come has no place for one: with a play under way the
    // rosters wait for it to be over, so only its scorer's close, or a read
    // of it, ends the play.
    const before = setupOf(this.game)
    const setup = this.options.reconcileSetup?.(
      before,
      this.game,
      this.passedOver
    )
    if (setup == null || JSON.stringify(setup) === JSON.stringify(before))
      return false
    if (this.playUnderWay) {
      this.rostersHeld = true
      return false
    }
    const action: ScoringAction = { type: 'lineup', kind: 'roster', setup }
    if (this.append(action, false).problems.length > 0) return false
    this.readActions.add(action)
    return true
  }

  undo(authorship?: ScoringMutation): Applied {
    const unchanged = (problem: Problem): Applied => ({
      state: this.game,
      transitions: [],
      play: this.game.liveData.plays.currentPlay,
      problems: [problem]
    })
    if (this.refusal != null)
      return unchanged({ code: 'notNow', message: this.refusal })
    // A roster nobody scored is no step, stored or only this read's: it goes
    // with the action under it, and what the rosters call for is put back.
    const length = undoLength(this.log)
    if (length === 0)
      return unchanged({ code: 'notNow', message: 'Nothing to undo' })
    // An Undo puts nothing back, so what it took off within the minute is let
    // go at once (`settle`).
    if (this.log.slice(length - 1).some(action => action.type !== 'lineup')) {
      if (
        authorship != null &&
        authorship.id !== (this.authoredMutation ?? this.knownMutation)?.id
      ) {
        this.authoredMutation = { ...authorship }
        this.mutationPending = true
      } else this.authorMutation(authorship != null)
    }
    const taken = this.log[length - 1]
    const passed = this.log.slice(length)
    const after = setupWithWaiting(this.game, passed)
    const cut = this.cut(length - 1)
    // Nothing entered later is matched against the rosters passed over.
    for (const list of [cut.keys, cut.times, cut.playbackTimes, cut.cutAt])
      list.splice(1, passed.length)
    this.settle(cut)
    this.rebuild()
    if (passed.length > 0)
      this.passedOver = {
        before: setupOf(
          applyAction(copyGame(this.game), taken, {
            inPlace: true,
            replay: true
          }).state
        ),
        after
      }
    // Held again if the Undo leaves a play open (`reconcileCurrent`).
    this.rostersHeld = false
    const left = this.displaced
    // The roster put back is no correction: what was taken off keeps its
    // time for the action that is.
    if (this.reconcileCurrent() && left != null)
      this.displaced = {
        ...left,
        at: this.log.length,
        stamped: [],
        consumed: 0
      }
    if (this.blocked && this.attemptedSave != null)
      this.attemptedSave.unknownFailures = 0
    this.blocked = false
    this.dropped = null
    this.changed()
    return {
      state: this.game,
      transitions: [],
      play: this.game.liveData.plays.currentPlay,
      problems: []
    }
  }

  /**
   * Makes this session's log the one given: undoes back to where the two
   * agree, then applies the rest. A screen that keeps its own history calls
   * this after every change to it.
   */
  sync(
    target: readonly ScoringAction[],
    retainedEvents: ReadonlyArray<{
      atBatIndex: number
      before: number
      after: number
    }> = [],
    preserveHistory = false,
    authorship?: ScoringMutation | null
  ): Problem[] {
    if (this.refusal != null) return [{ code: 'notNow', message: this.refusal }]
    // Corrections may retain actions from older scoring versions. Only exact
    // actions already in this session qualify; edited/new actions stay strict.
    const history = new Set(preserveHistory ? this.log : [])
    if (preserveHistory) {
      let trial = copyGameState(this.base)
      for (const action of target) {
        const applied = applyAction(trial, action, {
          inPlace: true,
          replay: history.has(action),
          requireCurrentSetup:
            !history.has(action) && this.options.requireCurrentSetup === true
        })
        if (applied.problems.length > 0) return applied.problems
        trial = applied.state
      }
    }
    const original =
      retainedEvents.length === 0
        ? null
        : { picture: this.picture(), indexes: this.foldedPlays?.eventIndexes }
    let same = 0
    while (
      same < this.log.length &&
      same < target.length &&
      // The screen hands back the very actions it applied here, so most
      // compare as the same object; writing each out again every sync cost
      // a phone about 25 ms a pitch by the 30th plate appearance.
      (this.log[same] === target[same] ||
        sameAction(this.log[same], target[same]))
    ) {
      // An action read back from the server can list its keys in another
      // order. Taken as the screen's own object, it compares at once next
      // time, and the plays it made are not built and posted again.
      this.log[same] = target[same]
      same++
    }
    const oldScoring = this.log
      .slice(same)
      .filter(action => action.type !== 'lineup')
    const newScoring = target
      .slice(same)
      .filter(action => action.type !== 'lineup')
    const authored =
      oldScoring.length !== newScoring.length ||
      oldScoring.some((action, index) => !sameAction(action, newScoring[index]))
    const automatic =
      same === this.log.length &&
      newScoring.every(
        action => action.type === 'gameFlow' && action.kind === 'closePlay'
      )
    // Resuming an automatic award may put its close in the display log.
    // Keep that normalization in the log so roster Undo sees the same history,
    // but a roster-only save does not author it as a new scoring decision.
    const rosterCompletion =
      automatic && target.slice(same).some(action => action.type === 'lineup')
    const appended = target.slice(same)
    // A screen that kept its history across a read hands back its own log
    // without the rosters the read added after it (`reconcileSetup`).
    const cutsRead = this.log
      .slice(same)
      .some(action => this.readActions.has(action))
    let cut: Displaced | null = null
    let changed = false
    // The run is matched against what the cut displaced once, at its end:
    // a correction far back re-applies hundreds of actions.
    this.holding = true
    try {
      if (same < this.log.length) {
        cut = this.cut(same)
        this.rebuild()
        changed = true
      }
      for (const action of appended) {
        const applied = this.append(action, false, history.has(action))
        if (applied.problems.length > 0) return applied.problems
        if (history.has(action)) this.retainedHistory.add(action)
        changed = true
      }
      // Those rosters stand whatever the screen took back, as after `undo`;
      // with a play taken back into open, they wait for it to be over, since
      // a roster put after a decided award closes it. The device holds the
      // rosters, so the sync that ends the play reconciles them, offline too.
      this.rostersHeld ||= cutsRead
      this.reconcileHeld()
      return []
    } finally {
      this.holding = false
      // What this call applied after cutting is the screen's own history
      // put back, which keeps its times however recent (`matchTimes`).
      if (cut != null) cut.replayed = cut.stamped.length
      this.align()
      // Then that history is settled, and what the cut took off within the
      // minute is let go.
      if (cut != null) this.settle(cut)
      // Publish the completed rewrite once. Intermediate pictures would prune
      // tag identities belonging to the unchanged at-bats being replayed.
      if (changed) {
        if (original != null) {
          const folded = this.fold()
          for (const atBatIndex of new Set(
            retainedEvents.map(event => event.atBatIndex)
          )) {
            const before = original.picture.plays.get(atBatIndex)
            const after = folded.plays.get(atBatIndex)
            const oldIndexes = original.indexes?.get(atBatIndex)
            const newIndexes = this.foldedPlays?.eventIndexes.get(atBatIndex)
            if (
              before == null ||
              after == null ||
              oldIndexes == null ||
              newIndexes == null
            )
              continue
            const metadata = tagMetadata(before)
            const events = retainedEvents
              .filter(event => event.atBatIndex === atBatIndex)
              .flatMap(event => {
                const oldIndex = oldIndexes.get(event.before)
                const index = newIndexes.get(event.after)
                const identity = metadata.events.find(
                  target => target.index === oldIndex
                )
                return identity == null ||
                  index == null ||
                  identity.signature !==
                    eventSignature((after.playEvents as unknown[])[index])
                  ? []
                  : [{ ...identity, index }]
              })
            const substitutions = tagMetadata(
              this.tagIdentities.decorate(after, true)
            ).events.filter(
              event =>
                (after.playEvents as Array<Record<string, unknown>>)[
                  event.index
                ].isSubstitution === true
            )
            this.tagIdentities.restore({
              ...after,
              tagTargets: { ...metadata, events: [...substitutions, ...events] }
            })
          }
        }
        this.picture()
        if (authored && !rosterCompletion) {
          if (
            authorship != null &&
            authorship.id !== (this.authoredMutation ?? this.knownMutation)?.id
          ) {
            this.authoredMutation = { ...authorship }
            this.mutationPending = true
          } else
            this.authorMutation(authorship === undefined ? automatic : true)
        }
        this.changed()
      }
    }
  }

  /**
   * Reads the game the server holds again and takes it up, so a change
   * somebody else saved arrives here. It does so only while nothing here is
   * waiting to be saved, so pending changes retain their observed base.
   * The optional guard also protects UI input not yet
   * represented by a pending save. Says whether the game changed.
   *
   * A read that only names the players otherwise is held while a play is
   * under way (`holdsRead`): taken up, it would start the scorer's play
   * again from the read. Read with a play under way, its rosters wait too,
   * as the read held them (`rostersHeld`), and come in from the device's
   * own once the play is over; the names wait for the next read.
   */
  async reload(canAdopt: () => boolean = () => true): Promise<boolean> {
    const idle = (): boolean =>
      this.context != null &&
      this.refusal == null &&
      this.running == null &&
      this.pending === 0 &&
      canAdopt()
    if (!idle()) return false
    let fresh: ScoringSession
    for (;;) {
      const snapshot = this.tagSnapshot
      const acknowledged = this.acknowledgedSaves
      const rulesTaken = this.rulesTaken
      fresh = await ScoringSession.open(
        this.store,
        this.gameId,
        this.context!,
        this.options
      )
      if (!idle()) return false
      // An acknowledgment or competing reload can land during the read. A
      // read served before a save it outlived would take that save back, and
      // a close authored on it again would reuse the saved identity. One begun
      // before the scorer's answer would ask the question again. Each
      // further read needs something new to land meanwhile, so this ends.
      if (
        snapshot === this.tagSnapshot &&
        acknowledged === this.acknowledgedSaves &&
        rulesTaken === this.rulesTaken
      )
        break
    }
    // Plays unchanged, but who is credited with them, or a removal, moved.
    const authorshipMoved = !sameAccepted(
      this.acceptedPicture,
      fresh.acceptedPicture
    )
    if (authorshipMoved)
      this.acceptedPicture = reusedActions(
        this.acceptedPicture,
        fresh.acceptedPicture
      )
    this.knownMutation = fresh.knownMutation
    this.lineupsBase = fresh.lineupsBase
    this.heldPlays = fresh.heldPlays
    this.lastPlays = fresh.lastPlays
    this.heldLineups = fresh.heldLineups
    // Taken up even when the plays are as they were: a withdrawal, or a game
    // marked under way elsewhere, changes only this.
    const swapMoved = fresh.readSwap !== this.readSwap
    this.readSwap = fresh.readSwap
    this.readHeld = false
    // Rosters the read holds for its play under way, as this device does.
    this.rostersHeld ||= fresh.rostersHeld
    if (
      fresh.refusal === this.refusal &&
      JSON.stringify(fresh.log) === JSON.stringify(this.log) &&
      JSON.stringify(fresh.game) === JSON.stringify(this.game) &&
      JSON.stringify(fresh.eventTargets) === JSON.stringify(this.eventTargets)
    ) {
      if (swapMoved || authorshipMoved) this.notify()
      return false
    }
    if (this.playUnderWay && this.namesOrRostersOnly(fresh)) {
      this.readHeld = true
      if (swapMoved || authorshipMoved) this.notify()
      return false
    }
    this.adopt(fresh)
    this.notify()
    return true
  }

  /**
   * Plays the game on under `rules` from now, reading nothing: the scorer's
   * own answer at game start, which the device holds whatever the network
   * does. Lineups set before it stay as they were set. False, and nothing
   * changed, once the game has begun, when it cannot be scored here, or when
   * those lineups cannot stand under the rules, which a read then settles.
   */
  takeRules(rules: GameRulesForGame): boolean {
    if (this.context == null || this.refusal != null || begun(this.game))
      return false
    const context = this.store.contextUnder?.(rules) ?? {
      ...this.context,
      rules
    }
    const opened = setupOf(this.base)
    const { modelNames } = this.base.meta
    const fresh = freshGame(
      context.gamePk,
      context.teams,
      // Still the lineups the game was opened with, or those a save moved on.
      JSON.stringify(opened) === JSON.stringify(this.context.setup)
        ? context.setup
        : opened,
      context.fenceDistanceFt,
      context.rules
    )
    const base =
      modelNames == null
        ? fresh
        : { ...fresh, meta: { ...fresh.meta, modelNames } }
    const played = (actions: readonly ScoringAction[]): GameState | null => {
      let game = base
      for (const action of actions) {
        const applied = applyAction(game, action, { replay: true })
        if (applied.problems.length > 0) return null
        game = applied.state
      }
      return game
    }
    const accepted = this.acceptedPicture
    const acceptedState = accepted == null ? null : played(accepted.actions)
    if (played(this.log) == null) return false
    if (accepted != null && acceptedState != null)
      this.acceptedPicture = {
        ...accepted,
        opening: base,
        state: acceptedState
      }
    const saved = this.pending === 0 && this.running == null
    this.rulesTaken++
    this.context = context
    this.base = base
    this.marks = []
    this.foldedPlays = null
    this.rebuild()
    // The lineups stored are written otherwise under other rules (the count a
    // batter starts with), which a read gives too: that is no change to save.
    if (saved) this.postedCurrent = writtenCurrent(this.picture().current)
    this.reconcileCurrent()
    this.notify()
    return true
  }

  /** Takes up everything `fresh`, a new read of the same game, holds. */
  private adopt(fresh: ScoringSession): void {
    // A read at rest reconciled the rosters as it opened; one with a play
    // under way holds them for it, as this session may already (`reload`,
    // `rebase`).
    this.rostersHeld =
      fresh.playUnderWay && (this.rostersHeld || fresh.rostersHeld)
    this.acceptedPicture = reusedActions(
      this.acceptedPicture,
      fresh.acceptedPicture
    )
    this.knownMutation = fresh.knownMutation
    this.authoredMutation = undefined
    this.unconfirmedScoring = []
    this.attemptedSave = undefined
    this.mutationPending = false
    this.context = fresh.context
    this.readSwap = fresh.readSwap
    // A roster a read brought in is stored under the pitch scored on top of
    // it, and reads back like a lineup somebody saved: it is still nobody's,
    // so no Undo comes to offer it.
    for (const [index, action] of fresh.log.entries()) {
      const held = this.log[index]
      if (held == null || !samePlayAction(held, action)) break
      if (this.readActions.has(held)) fresh.readActions.add(action)
    }
    this.readActions = fresh.readActions
    this.passedOver = undefined
    this.lineupsBase = fresh.lineupsBase
    this.heldPlays = fresh.heldPlays
    this.lastPlays = fresh.lastPlays
    this.heldLineups = fresh.heldLineups
    this.tagIdentities = fresh.tagIdentities
    this.tagSnapshot++
    this.importedDocuments.clear()
    for (const [index, play] of fresh.importedDocuments)
      this.importedDocuments.set(index, play)
    this.base = fresh.base
    this.log = fresh.log
    this.actionTimes = fresh.actionTimes
    this.playbackTimes = fresh.playbackTimes
    this.displaced = null
    this.savedLog = fresh.savedLog
    this.savedTimes = fresh.savedTimes
    this.savedPlaybackTimes = fresh.savedPlaybackTimes
    this.game = fresh.game
    this.completed = fresh.completed
    // Its plays carry the times the server holds.
    this.foldedPlays = null
    this.segment = fresh.segment
    this.marks = fresh.marks
    this.postedCurrent = fresh.postedCurrent
    this.failure = fresh.failure
    // A game somebody else left unreadable is shown, never written to.
    this.refusal = fresh.refusal
    for (const [target, source] of [
      [this.times, fresh.times],
      [this.posted, fresh.posted]
    ] as const) {
      target.clear()
      for (const [key, value] of source)
        (target as Map<number, unknown>).set(key, value)
    }
    for (const [target, source] of [
      [this.stored, fresh.stored],
      [this.derivedIndexes, fresh.derivedIndexes]
    ] as const) {
      target.clear()
      for (const value of source) target.add(value)
    }
    this.revision++
  }

  /**
   * After a save was refused as stale: reads the server's copy again and puts
   * this session's own unsaved changes back on top of it, each through the
   * engine. What the server holds of what this session saved stays as the
   * server holds it; somebody else's changes come next; then this session's
   * own, from where its log left what it saved. One the game no longer takes
   * is dropped, and `problem` says so.
   *
   * When somebody else's scoring stands, this session's own is dropped, but
   * for steals that still fit it: `moves` gives those a queue already
   * answered for (`queuedMoves`), or asks here (`movesAfter`), or, `spent`,
   * puts none back and tells the scorer. Says whether steals were put back.
   *
   * `queued` says this session stands for a queued save the server refused:
   * one of lineup changes alone (`lineups`), or one whose scoring lost. Its
   * own copy of the log may then name the players otherwise than the read it
   * was built on, and only the lineup changes that read did not hold are put
   * back: a play past the point where the two part is one the server answered
   * for already. Lineup changes alone go on the server's whole game.
   */
  private async rebase(
    moves: 'ask' | 'spent' | readonly TimedAction[],
    queued?: 'lineups' | 'scoring'
  ): Promise<boolean> {
    // No stored action reached the server after this read began.
    let readAt: number
    let fresh: ScoringSession
    let rulesTaken: number
    // Read again where the scorer's answer overtook it, as `reload` does.
    do {
      rulesTaken = this.rulesTaken
      readAt = this.now().getTime()
      fresh = await ScoringSession.open(
        this.store,
        this.gameId,
        this.context!,
        this.options
      )
    } while (rulesTaken !== this.rulesTaken)
    // A queued lineup change taken back and made again is another change.
    const equal = (
      a: ScoringAction,
      b: ScoringAction,
      aTime: string | undefined,
      bTime: string | undefined
    ): boolean =>
      queued == null
        ? sameAction(a, b)
        : samePlayAction(a, b) && (a.type !== 'lineup' || aTime === bTime)
    // Read after the server answers: a change applied meanwhile is in the log.
    const agree = (
      a: readonly ScoringAction[],
      b: readonly ScoringAction[],
      aTimes: ReadonlyArray<string | undefined>,
      bTimes: ReadonlyArray<string | undefined>
    ): number => {
      let count = 0
      while (
        count < a.length &&
        count < b.length &&
        equal(a[count], b[count], aTimes[count], bTimes[count])
      )
        count++
      return count
    }
    const ownMutation = this.mutationPending ? this.authoredMutation : undefined
    const ordered =
      ownMutation != null &&
      (this.knownMutation != null || fresh.knownMutation != null)
    // A queued save's steals go on the server's whole game, also where only
    // its lineups moved.
    const oursWins =
      ordered &&
      queued == null &&
      (sameScoringMutation(this.knownMutation, fresh.knownMutation) ||
        this.unconfirmedScoring.some(mutation =>
          sameScoringMutation(mutation, fresh.knownMutation)
        ))
    const fork = agree(this.log, fresh.log, this.actionTimes, fresh.actionTimes)
    const same = oursWins
      ? fork
      : agree(this.savedLog, this.log, this.savedTimes, this.actionTimes)
    const kept = oursWins
      ? fork
      : agree(this.savedLog, fresh.log, this.savedTimes, fresh.actionTimes)
    const ours = this.log.slice(same)
    const theirs = fresh.log.slice(kept)
    const addedByThem = playersAddedBy(theirs, this.game)
    // The latest creation time wins a lineup: each side's latest change of
    // theirs, against which each of our lineup changes is weighed.
    const ourSides = this.lineupSides.slice(same)
    const peerSides = fresh.lineupSides.slice(kept)
    // Only what other devices stored counts: the read's own actions (a roster
    // its open reconciled, stamped with the rebase's now) are no device's.
    // Each counts no later than this read, as the lineups route counts a
    // stored stamp no later than the game's last write: a device whose clock
    // runs ahead does not win every change after its own.
    const ourLatest = latestLineupChanges(
      this.lineupSides,
      this.actionTimes.map((time, index) =>
        this.readActions.has(this.log[index])
          ? undefined
          : stampTime(time) != null && stampTime(time)! > readAt
            ? new Date(readAt).toISOString()
            : time
      ),
      same
    )
    const theirLatest = latestLineupChanges(
      fresh.lineupSides,
      fresh.actionTimes.map((time, index) => {
        if (fresh.readActions.has(fresh.log[index])) return undefined
        const at = stampTime(time)
        return at == null || at <= readAt
          ? time
          : new Date(readAt).toISOString()
      }),
      kept
    )
    // Each action put back keeps the time it was taken, not the rebase's.
    const ourTimes = this.actionTimes.slice(same)
    const theirTimes = fresh.actionTimes.slice(kept)
    const ourPlaybackTimes = this.playbackTimes.slice(same)
    const theirPlaybackTimes = fresh.playbackTimes.slice(kept)
    const ourAtBats = actionAtBats(this.base, this.log).slice(same)
    const theirAtBats = actionAtBats(fresh.base, fresh.log).slice(kept)
    const protectAuthored = ordered || ownMutation == null
    const winnerActions = oursWins ? ours : fresh.log
    const winnerAtBats = oursWins
      ? ourAtBats
      : actionAtBats(fresh.base, fresh.log)
    const winnerGame = oursWins ? this.game : fresh.game
    const authoredIndexes = new Set(
      protectAuthored
        ? winnerActions.flatMap((action, index) =>
            action.type === 'lineup' ? [] : winnerAtBats[index].touched
          )
        : []
    )
    const creditsOf = (game: GameState): Map<number, string> =>
      new Map(
        [
          ...game.liveData.plays.allPlays,
          ...(game.liveData.plays.currentPlay == null
            ? []
            : [game.liveData.plays.currentPlay])
        ]
          .filter(play => authoredIndexes.has(play.about.atBatIndex))
          .map(play => [play.about.atBatIndex, attributionOf(play)])
      )
    let authoredCredits = creditsOf(winnerGame)
    const authoredBoundary = Math.max(-1, ...authoredIndexes) + 1
    const times = new Map(this.times)
    // Home and away were swapped meanwhile: this session's own actions name
    // the old sides, so only the server's are put back.
    const swapped =
      fresh.context?.teams.home.id !== this.context?.teams.home.id ||
      fresh.context?.teams.away.id !== this.context?.teams.away.id
    const answer: MovesAnswer =
      typeof moves === 'string' && ordered && !oursWins && !swapped
        ? this.movesAfter(
            { log: this.savedLog, times: this.savedTimes },
            fresh,
            false
          )
        : {}
    const spent = moves === 'spent' && answer.steals != null
    const steals: readonly TimedAction[] =
      typeof moves !== 'string' ? moves : spent ? [] : (answer.steals ?? [])
    const notice = spent ? STEAL_NOT_RECORDED : answer.message
    if (notice != null) this.moveNotice = notice
    const lost = swapped ? ours.length : 0
    this.swapLost += lost
    if (swapped) {
      ours.length = 0
      ourTimes.length = 0
      ourPlaybackTimes.length = 0
    }
    const savedLineups =
      queued == null
        ? []
        : this.savedLog
            .slice(same)
            .flatMap((action, index) =>
              action.type === 'lineup'
                ? [{ action, time: this.savedTimes[same + index] }]
                : []
            )
    /** Whether the read a queued save was built on held this lineup change. */
    const wasSaved = (action: ScoringAction, time?: string): boolean => {
      const at = savedLineups.findIndex(
        entry => entry.time === time && samePlayAction(entry.action, action)
      )
      if (at >= 0) savedLineups.splice(at, 1)
      return at >= 0
    }
    // Where the logs part before the server's newer changes, both follow.
    const parted = !ordered && queued == null && same < kept
    this.adopt(fresh)
    if (oursWins) {
      this.log = this.log.slice(0, fork)
      this.actionTimes = this.actionTimes.slice(0, fork)
      this.playbackTimes = this.playbackTimes.slice(0, fork)
      this.rebuild()
    }
    // An action of this session's undone before the server's came after it.
    const independent = oursWins
      ? theirs.flatMap((action, index) =>
          action.type === 'lineup' ? [index] : []
        )
      : []
    const own = ours
      .map((action, index) => ({
        action,
        time: ourTimes[index],
        playback: ourPlaybackTimes[index],
        sides: ourSides[index],
        historical: false,
        steal: false,
        affected: ourSides[index],
        atBat: ourAtBats[index].atBat
      }))
      .filter(
        ({ action, time }) =>
          queued == null ||
          (action.type === 'lineup' && !wasSaved(action, time))
      )
    const peer = (index: number): (typeof own)[number] => ({
      action: theirs[index],
      time: theirTimes[index],
      playback: theirPlaybackTimes[index],
      sides: null,
      historical: true,
      steal: false,
      affected: peerSides[index],
      atBat: theirAtBats[index].atBat
    })
    const replay: typeof own = []
    if (oursWins) {
      // A coach edit made after the competing at-bat must not change the
      // batter or pitcher credited to its replacement. Keep that boundary.
      let next = 0
      for (const entry of own) {
        while (
          next < independent.length &&
          theirAtBats[independent[next]].atBat < entry.atBat
        )
          replay.push(peer(independent[next++]))
        replay.push(entry)
      }
      for (; next < independent.length; next++)
        replay.push(peer(independent[next]))
    } else {
      if (parted) replay.push(...theirs.map((_action, index) => peer(index)))
      // Straight onto the game they were weighed against, ahead of this
      // session's lineup changes.
      for (const { action, time, playback } of steals)
        replay.push({
          action,
          time,
          playback,
          sides: null,
          historical: false,
          steal: true,
          affected: null,
          atBat: 0
        })
      replay.push(...own)
    }
    if (parted) {
      this.log = this.log.slice(0, same)
      this.rebuild()
    }
    // Plays this session started keep the times it started them.
    for (const [index, time] of times)
      if (!this.times.has(index)) this.times.set(index, time)
    const refused: string[] = []
    // Preview and committed replay must scope full rosters and reject stale
    // lineup sides identically, or the preview can hide an attribution change.
    const prepare = (
      entry: (typeof own)[number],
      state: GameState,
      diagnostics?: string[]
    ): ScoringAction | null => {
      let action = entry.action
      if (
        entry.historical &&
        action.type === 'lineup' &&
        action.kind === 'roster' &&
        action.setup != null &&
        entry.affected != null
      ) {
        const setup = setupOf(state)
        const keep = entry.affected.filter(
          side => !olderThan([side], entry.time, ourLatest)
        )
        if (entry.affected.length > 0 && keep.length === 0) return null
        for (const side of keep) {
          setup.sides[side] = copyState(action.setup.sides[side])
          for (const id of setup.sides[side].players) {
            if (action.setup.players[id] != null)
              setup.players[id] = copyState(action.setup.players[id])
            if (!setup.tagOrder.includes(id)) setup.tagOrder.push(id)
          }
          keepPlayersAddedSince(setup, state, action.setup, side, addedByThem)
        }
        action = {
          ...action,
          setup,
          ...(action.effectiveSides == null &&
          keep.length === entry.affected.length
            ? {}
            : { effectiveSides: keep }),
          ...(action.confirmed == null
            ? {}
            : {
                confirmed: action.confirmed.filter(side => keep.includes(side))
              })
        }
      } else if (
        entry.historical &&
        entry.affected != null &&
        olderThan(entry.affected, entry.time, ourLatest)
      )
        return null
      if (
        ownMutation == null &&
        !entry.historical &&
        action.type === 'gameFlow' &&
        action.kind === 'closePlay'
      )
        return null
      if (ordered && !oursWins && action.type !== 'lineup' && !entry.steal)
        return null
      // Our lineup change of a side another device changed later is
      // dropped: theirs stands.
      const sides = entry.sides
      if (
        sides != null &&
        action.type === 'lineup' &&
        action.kind === 'roster' &&
        action.setup != null &&
        action.shown !== true
      ) {
        const keep = sides.filter(
          side => !olderThan([side], entry.time, theirLatest)
        )
        if (keep.length < sides.length)
          diagnostics?.push('another device changed that lineup later')
        if (sides.length > 0 && keep.length === 0) return null
        // A roster editor submits both sides. Replay only the sides it
        // actually changed, leaving independent coach work in place.
        const setup = setupOf(state)
        for (const side of keep) {
          setup.sides[side] = copyState(action.setup.sides[side])
          for (const id of setup.sides[side].players) {
            if (action.setup.players[id] != null)
              setup.players[id] = copyState(action.setup.players[id])
            if (!setup.tagOrder.includes(id)) setup.tagOrder.push(id)
          }
          keepPlayersAddedSince(setup, state, action.setup, side, addedByThem)
        }
        action = {
          ...action,
          setup,
          ...(action.confirmed == null
            ? {}
            : {
                confirmed: action.confirmed.filter(
                  side => !olderThan([side], entry.time, theirLatest)
                )
              })
        }
      } else if (sides != null && olderThan(sides, entry.time, theirLatest)) {
        diagnostics?.push('another device changed that lineup later')
        return null
      }
      return action
    }
    let replayedOwnScoring = false
    for (const [replayIndex, entry] of replay.entries()) {
      const original = entry.action
      let action = prepare(entry, this.game, refused)
      if (action == null) continue
      const currentIndex =
        this.game.liveData.plays.currentPlay?.about.atBatIndex ??
        this.game.liveData.plays.allPlays.length
      let changesAttribution = false
      if (
        protectAuthored &&
        (entry.historical || !oursWins) &&
        action.type === 'lineup' &&
        this.game.pending == null &&
        currentIndex < authoredBoundary
      ) {
        let trial = applyAction(copyGame(this.game), action, {
          inPlace: true,
          replay: true
        })
        // A delayed batch may contain several already-authored appearances.
        // Test the remaining local suffix, not just the current matchup: a
        // future batter reorder can be safe now but change its next play.
        const trialLog = [...this.log, action]
        for (const remaining of replay.slice(replayIndex + 1)) {
          if (remaining.historical || trial.problems.length > 0) continue
          const prepared = prepare(remaining, trial.state)
          if (prepared == null) continue
          const roster = reconcileShownLineup(prepared, trialLog, trial.state)
          if (roster == null) continue
          const historical =
            roster === prepared && this.retainedHistory.has(remaining.action)
          trial = applyAction(trial.state, roster, {
            inPlace: true,
            replay: historical,
            requireCurrentSetup:
              !historical && this.options.requireCurrentSetup === true
          })
          trialLog.push(roster)
        }
        changesAttribution =
          trial.problems.length > 0 ||
          [
            ...trial.state.liveData.plays.allPlays,
            ...(trial.state.liveData.plays.currentPlay == null
              ? []
              : [trial.state.liveData.plays.currentPlay])
          ].some(play => {
            const before = authoredCredits.get(play.about.atBatIndex)
            return before != null && before !== attributionOf(play)
          })
      }
      if (
        protectAuthored &&
        (entry.historical || !oursWins) &&
        action.type === 'lineup' &&
        ((ordered && entry.atBat > currentIndex) ||
          this.game.pending != null ||
          changesAttribution)
      )
        action = {
          ...action,
          effectiveAtBat: Math.max(
            action.effectiveAtBat ?? 0,
            ordered ? entry.atBat : currentIndex,
            changesAttribution || this.game.pending != null
              ? authoredBoundary
              : 0,
            currentIndex +
              (this.game.pending == null && !changesAttribution ? 0 : 1)
          ),
          effectiveSides: [
            ...(action.effectiveSides ??
              (action.side == null
                ? (entry.affected ?? ['away', 'home'])
                : [action.side]))
          ]
        }
      // A roster the screen logged while showing a default in place of an
      // unseen order. It replaces only a side that is still that order.
      // Every other side stays as the server holds it, and the pitch that
      // follows is scored from that lineup.
      const roster = reconcileShownLineup(action, this.log, this.game)
      if (roster == null) continue
      const historical =
        entry.historical ||
        (roster === action && this.retainedHistory.has(original))
      const applied = applyAction(copyGame(this.game), roster, {
        inPlace: true,
        requireCurrentSetup:
          !historical && this.options.requireCurrentSetup === true,
        replay: historical
      })
      if (applied.problems.length > 0) {
        refused.push(applied.problems[0].message)
        continue
      }
      // An action that had no time, scored by an app before actions carried
      // them, stays without one; its play keeps only its own times.
      const time = entry.time
      if (!entry.historical && roster.type !== 'lineup')
        replayedOwnScoring = true
      // A change put back on the server's game keeps the time it was made, and
      // plays no earlier than what it now follows, as `append` has it.
      const last = this.playbackTimes.findLast(at => at != null)
      const late =
        !oursWins &&
        !entry.historical &&
        (stampTime(entry.playback) ?? Infinity) < (stampTime(last) ?? -Infinity)
      if (historical) this.retainedHistory.add(roster)
      this.log.push(roster)
      this.actionTimes.push(time)
      this.playbackTimes.push(late ? last : entry.playback)
      this.record(roster, applied, time ?? this.now().toISOString())
      // The steal is credited in the winner's play too, which a lineup change
      // put back after it leaves as it is.
      if (entry.steal) authoredCredits = creditsOf(this.game)
    }
    this.dropped =
      lost > 0
        ? `Home and away were swapped, so ${lost === 1 ? 'a change' : `${lost} changes`} not yet saved before the swap ${lost === 1 ? 'was' : 'were'} not kept.`
        : refused.length === 0
          ? null
          : `${refused.length === 1 ? 'A change' : `${refused.length} changes`} could not follow another device's lineup change: ${refused[0]}`
    this.authoredMutation =
      !swapped && ownMutation != null && (!ordered || oursWins)
        ? { ...ownMutation, revision: ownMutation.revision + 1 }
        : steals.length > 0
          ? this.captureScoringAction()
          : undefined
    this.mutationPending = this.authoredMutation != null
    this.rebasedPeer =
      swapped ||
      (ordered && !oursWins && steals.length === 0) ||
      (ownMutation == null && !replayedOwnScoring)
    // The replay may have ended a play the read held rosters for.
    this.reconcileHeld()
    this.rebaseCount++
    this.isOffline = false
    this.retryMs = FIRST_RETRY_MS
    this.notify()
    return steals.length > 0
  }

  /** The game after the log's first `length` actions, a copy of its own. */
  private gameAt(length: number): GameState {
    const mark = this.marks.findLast(each => each.logLength <= length)
    let game = copyGame(mark?.game ?? this.base)
    for (const action of this.log.slice(mark?.logLength ?? 0, length))
      game = applyAction(game, action, { inPlace: true, replay: true }).state
    return game
  }

  /**
   * The moves between pitches this log holds that `saved`, the log as the
   * server had it, does not, or undefined for none; and whether they are all
   * steals with no other scoring, an Undo of a saved play included. A saved
   * move that follows a play corrected since is still a saved one.
   */
  private movesSince(
    saved: TimedLog
  ): { message: string; steals: Steal[]; alone: boolean } | undefined {
    const shared = playsShared(saved.log, this.log)
    const unsaved = this.log.slice(shared.length)
    // Most saves are pitches: only a runner's move needs the game played.
    if (!unsaved.some(action => action.type === 'runnerMovement'))
      return undefined
    const left = saved.log
      .flatMap((action, index) =>
        isPlay(action) ? [{ action, time: saved.times[index] }] : []
      )
      .slice(shared.held)
    const wasSaved = (action: ScoringAction, time?: string): boolean => {
      const at = left.findIndex(
        entry => entry.time === time && samePlayAction(entry.action, action)
      )
      if (at >= 0) left.splice(at, 1)
      return at >= 0
    }
    const steals: Steal[] = []
    let moved = false
    let alone = shared.all
    let game = this.gameAt(shared.length)
    for (const [offset, action] of unsaved.entries()) {
      const move =
        isMove(action, game) &&
        !wasSaved(action, this.actionTimes[shared.length + offset])
      if (move) moved = true
      if (move && isSteal(action))
        steals.push({
          action,
          time: this.actionTimes[shared.length + offset],
          playback: this.playbackTimes[shared.length + offset],
          from: baseIds(game).indexOf(action.runner),
          half: halfOf(game)
        })
      else if (isPlay(action)) alone = false
      game = applyAction(game, action, { inPlace: true, replay: true }).state
    }
    if (!moved) return undefined
    return {
      message: steals.length > 0 ? STEAL_NOT_RECORDED : MOVE_NOT_RECORDED,
      steals,
      alone
    }
  }

  /**
   * What becomes of the moves between pitches made since `saved` now that
   * `winner`, a read of the server's game, stands. With no winner given, says
   * whether only one could tell. With `tellOnly`, none goes back.
   */
  private movesAfter(
    saved: TimedLog,
    winner: ScoringSession | undefined,
    tellOnly: boolean
  ): MovesAnswer {
    const moves = this.movesSince(saved)
    if (moves == null) return {}
    const { message, steals } = moves
    if (winner != null && winner.refusal == null) {
      // The server took the save and its answer was lost: its game holds the
      // moves, under another scorer's play.
      const { length } = playsShared(winner.log, this.log)
      const held = {
        log: this.log.slice(0, length),
        times: this.actionTimes.slice(0, length)
      }
      if (this.movesSince(held) == null) return {}
    }
    if (!moves.alone || tellOnly) return { message }
    if (winner == null) return { message, asksWinner: true }
    // A game read back only in part cannot be scored on.
    if (winner.refusal != null) return { message }
    const answer = stealsAfter(
      saved.log,
      { log: winner.log, gameAt: length => winner.gameAt(length) },
      steals,
      this.options.requireCurrentSetup === true
    )
    return answer === 'record'
      ? { steals }
      : answer === 'already'
        ? {}
        : { message }
  }

  /**
   * What a save made now keeps beside it on the device, to be rebuilt from if
   * it loses: the game as the server has it, and what it holds to put back.
   * Undefined when that is nothing.
   */
  private recovery(): LineupRecovery | undefined {
    if (this.context == null) return undefined
    const lineupKey = (log: readonly ScoringAction[]): string =>
      JSON.stringify(
        log
          .filter(
            action => action.type === 'lineup' && !this.readActions.has(action)
          )
          .map(keyOf)
      )
    const scores = this.mutationPending && this.authoredMutation != null
    const holds = this.recoverable(
      !scores || lineupKey(this.log) !== lineupKey(this.savedLog)
    )
    if (holds == null) return undefined
    return {
      ...(holds === 'lineup' ? {} : { holds }),
      baseline: {
        plays: [
          ...this.importedDocuments.values(),
          ...[...this.posted.values()].map(
            text => JSON.parse(text) as GumboPlay
          )
        ],
        currentPlay:
          this.postedCurrent == null
            ? null
            : (JSON.parse(this.postedCurrent) as CurrentPlay | null),
        scoringMutation: this.knownMutation,
        lineupsDigest: this.lineupsBase,
        generation: this.openedGeneration
      },
      context: { ...this.context, fenceDistanceFt: fenceOf(this.game) }
    }
  }

  /**
   * What a queued save holds that could go back on a game that beat it
   * (`LineupRecovery.holds`), or undefined for nothing.
   */
  private recoverable(lineup: boolean): LineupRecovery['holds'] {
    const plays = playsShared(this.savedLog, this.log)
    // A close alone counts: it can lose ahead of the steal queued behind it.
    const closed =
      plays.all &&
      !this.log.slice(plays.length).some(isPlay) &&
      this.log.filter(isClose).length > this.savedLog.filter(isClose).length
    const movement =
      closed ||
      this.movesSince({ log: this.savedLog, times: this.savedTimes }) != null
    return movement
      ? lineup
        ? 'both'
        : 'movement'
      : lineup
        ? 'lineup'
        : undefined
  }

  /**
   * Saves whatever the server has not acknowledged. Tests await it. Once the
   * save has stopped, listeners are told once more, so one waiting for the
   * session to be idle (to read the game again) hears that it is: the save's
   * own notices all come while it is still running.
   */
  async flush(): Promise<void> {
    await this.startSave()
  }

  /** Starts the save now, or answers the one running. */
  private async startSave(): Promise<void> {
    if (this.timer != null) {
      this.clearTimer(this.timer)
      this.timer = null
    }
    this.running ??= this.save().finally(() => {
      this.running = null
      this.notify()
    })
    await this.running
  }

  /**
   * Saves what the server has not acknowledged, as `flush` does, but waits
   * only until every change the session holds is in its store's hands: on a
   * phone, on its queue, in order, ahead of any write made after it. A save
   * the store holds is not waited on for the server's answer, which the
   * session still takes when it comes. Changes made while such a save is
   * out are not yet the store's: the save is let go (`SaveHandoff.release`),
   * the store answers it from the device, and the changes go behind it. A
   * store that keeps nothing holds nothing: this is `flush`.
   */
  async handedOff(): Promise<void> {
    const running = this.startSave()
    const save = { done: false }
    running
      .finally(() => {
        save.done = true
      })
      .catch(() => undefined)
    while (!save.done) {
      const sending = this.sending
      if (sending?.taken === true) {
        if (this.covers(sending)) return
        sending.release()
      }
      await Promise.race([
        running.catch(() => undefined),
        new Promise<void>(resolve => this.handoffWaiters.push(resolve))
      ])
    }
  }

  /**
   * How many changes are not yet in the store's hands: `pending`, less a
   * save the store holds that covers all the session has.
   */
  get unhanded(): number {
    const sending = this.sending
    if (sending?.taken === true && this.covers(sending)) return 0
    return this.pending
  }

  /** Whether `sending` covers every action the session holds, as taken. */
  private covers(sending: {
    covering: ScoringAction[]
    times: Array<string | undefined>
  }): boolean {
    return (
      sending.covering.length === this.log.length &&
      sending.covering.every(
        (action, i) =>
          action === this.log[i] && sending.times[i] === this.actionTimes[i]
      )
    )
  }

  private handoffChanged(): void {
    const waiters = this.handoffWaiters
    this.handoffWaiters = []
    for (const waiter of waiters) waiter()
  }

  // ---- The log, split into plays ----

  private record(action: ScoringAction, applied: Applied, now: string): void {
    const before = this.game
    const startIndex = before.liveData.plays.allPlays.length
    const split = segmentsAfter(
      this.completed,
      before,
      action,
      applied,
      this.segment
    )
    split.finished.forEach(({ play }) => {
      const times = this.times.get(play.about.atBatIndex) ?? {}
      times.start ??= now
      times.end ??= now
      this.times.set(play.about.atBatIndex, times)
    })
    const settled = split.completed !== this.completed
    this.completed = split.completed
    this.segment = split.current
    this.game = applied.state
    this.revision++
    if (settled)
      this.marks.push({
        logLength: this.log.length,
        game: this.game,
        completed: this.completed,
        segment: this.segment
      })
    if (this.segment.actions.length > 0) {
      const index =
        split.finished.length > 0
          ? this.game.liveData.plays.allPlays.length
          : startIndex
      const times = this.times.get(index) ?? {}
      times.start ??= now
      this.times.set(index, times)
    }
  }

  /**
   * Takes the log back to `length`. The actions taken off, with their times,
   * join what an earlier cut displaced and the actions applied since have not
   * used, so the actions applied next can find their times there (`align`).
   */
  private cut(length: number): Displaced {
    const held = this.displaced
    const rest = held?.consumed ?? 0
    const removed = this.log.slice(length)
    // How old an action was when it was cut says whether it was a mistake
    // taken back or a correction (`matchTimes`).
    const now = this.now().toISOString()
    this.displaced = {
      at: length,
      keys: [...removed.map(keyOf), ...(held?.keys.slice(rest) ?? [])],
      times: [
        ...this.actionTimes.slice(length),
        ...(held?.times.slice(rest) ?? [])
      ],
      playbackTimes: [
        ...this.playbackTimes.slice(length),
        ...(held?.playbackTimes.slice(rest) ?? [])
      ],
      cutAt: [...removed.map(() => now), ...(held?.cutAt.slice(rest) ?? [])],
      cut: removed.length,
      stamped: [],
      replayed: 0,
      consumed: 0
    }
    this.log = this.log.slice(0, length)
    this.actionTimes = this.actionTimes.slice(0, length)
    this.playbackTimes = this.playbackTimes.slice(0, length)
    return this.displaced
  }

  /**
   * Once the call that made a cut returns: the history it put back is
   * settled, with the times it was given, and what it took off a minute old
   * or younger is let go. Such a pitch was a mistake taken back on the spot,
   * so nothing entered later, however long after, is matched against it,
   * either as the pitch put back or as one an insertion went in ahead of.
   * Only a pitch cut over a minute after it was taken stays, for a later
   * correction to go back to.
   */
  private settle(cut: Displaced): void {
    if (this.displaced !== cut) return
    const left = cut.keys.flatMap((key, j) => {
      const time = cut.times[j]
      const ageTime = cut.playbackTimes[j] ?? time
      return j < cut.consumed ||
        (ageTime != null &&
          Date.parse(cut.cutAt[j]) - Date.parse(ageTime) <=
            REPLACED_KEEPS_TIME_MS)
        ? []
        : [
            {
              key,
              time,
              playbackTime: cut.playbackTimes[j],
              cutAt: cut.cutAt[j]
            }
          ]
    })
    this.displaced =
      left.length === 0
        ? null
        : {
            at: cut.at + cut.stamped.length,
            keys: left.map(each => each.key),
            times: left.map(each => each.time),
            playbackTimes: left.map(each => each.playbackTime),
            cutAt: left.map(each => each.cutAt),
            cut: 0,
            stamped: [],
            replayed: 0,
            consumed: 0
          }
  }

  /**
   * Gives the actions applied since the last cut the times of the actions it
   * displaced (`matchTimes`). A later action can change how earlier ones
   * match, so every action since the cut is matched again each time. Once
   * the newest lies beyond everything displaced, the displaced are let go.
   */
  private align(): void {
    const held = this.displaced
    if (held == null || this.log.length <= held.at) return
    const matched = matchTimes(
      this.log.slice(held.at).map(keyOf),
      held.stamped,
      { ...held, ageTimes: held.playbackTimes },
      this.actionTimes[held.at - 1],
      held.replayed
    )
    const playback = matchTimes(
      this.log.slice(held.at).map(keyOf),
      held.stamped,
      { ...held, times: held.playbackTimes },
      this.playbackTimes[held.at - 1],
      held.replayed,
      'playback'
    )
    let first = -1
    for (const [k, time] of matched.times.entries())
      if (this.actionTimes[held.at + k] !== time) {
        this.actionTimes[held.at + k] = time
        if (first < 0) first = held.at + k
      }
    for (const [k, time] of playback.times.entries())
      if (this.playbackTimes[held.at + k] !== time) {
        this.playbackTimes[held.at + k] = time
        if (first < 0 || held.at + k < first) first = held.at + k
      }
    held.consumed = matched.consumed
    if (matched.past) this.displaced = null
    if (first >= 0) {
      this.revision++
      // A play already folded holds the times it was folded with.
      if (first < (this.foldedPlays?.covered ?? 0)) this.foldedPlays = null
    }
  }

  private rebuild(): void {
    while ((this.marks.at(-1)?.logLength ?? 0) > this.log.length)
      this.marks.pop()
    const mark = this.marks.at(-1)
    let game = mark?.game ?? this.base
    let segment: Segment = mark?.segment ?? {
      setupBefore: setupOf(game),
      actions: []
    }
    let completed = mark?.completed ?? []
    const kept = this.log.slice(0, mark?.logLength ?? 0)
    for (const action of this.log.slice(kept.length)) {
      // Each step on a copy that shares the finished plays: a whole copy per
      // action made the replay grow with the game.
      const applied = applyAction(copyGame(game), action, {
        inPlace: true,
        replay: true
      })
      if (applied.problems.length > 0) break
      const split = segmentsAfter(completed, game, action, applied, segment)
      const settled = split.completed !== completed
      completed = split.completed
      segment = split.current
      game = applied.state
      kept.push(action)
      if (settled)
        this.marks.push({
          logLength: kept.length,
          game,
          completed,
          segment
        })
    }
    this.log = kept
    this.actionTimes.length = kept.length
    this.playbackTimes.length = kept.length
    this.game = game
    this.completed = completed
    this.segment = segment
    this.revision++
    // Reconcile now, before a redo can reuse the position of an undone pitch.
    if (!this.holding) this.picture()
  }

  // ---- What the server should hold, and what it does not yet ----

  /**
   * What the server should hold: each play this session scored, folded with
   * its times, and the at-bat in progress, or null once the game is over.
   */
  picture(): {
    plays: Map<number, GumboPlay>
    current: CurrentPlay | null
  } {
    // Folding every play takes a phone about 25 ms 70 plate appearances in,
    // and the save, its status and the pending count all ask after a change.
    if (this.folded?.revision !== this.revision) {
      const raw = this.fold()
      const plays = new Map(
        [...raw.plays].map(([index, play]) => [
          index,
          this.tagIdentities.decorate(play, true)
        ])
      )
      const current =
        raw.current == null
          ? null
          : this.tagIdentities.decorate(raw.current, false)
      this.tagIdentities.retain([
        ...this.importedDocuments.keys(),
        ...plays.keys(),
        ...(current == null ? [] : [current.about.atBatIndex])
      ])
      this.folded = { revision: this.revision, picture: { plays, current } }
    }
    return this.folded.picture
  }

  private fold(): {
    plays: Map<number, GumboPlay>
    current: CurrentPlay | null
  } {
    const plays = new Map<number, GumboPlay>()
    const time = (
      index: number
    ): { startTime?: string | null; endTime?: string | null } => {
      const times = this.times.get(index)
      return { startTime: times?.start ?? null, endTime: times?.end ?? null }
    }
    // One pass over the game folds every play: each is folded with who has
    // been announced as the plays before it left it.
    // A completed play folds the same until an undo or a reload takes it
    // back, or its players or teams change: folding every one of them again
    // on each change cost a phone about 10 ms, and writing each out again to
    // compare with what was posted 20 ms more, at 70 plate appearances, on
    // the frame a pitch starts. So only the plays completed since are folded.
    const inputs = foldInputsOf(this.game)
    let kept = this.foldedPlays
    if (
      kept?.inputs !== inputs ||
      kept.count > this.completed.length ||
      (kept.count > 0 && this.completed[kept.count - 1] !== kept.last)
    )
      kept = null
    const folder = (kept?.folder ?? playFolder(this.game)).continuing(this.game)
    for (const [index, play] of kept?.plays ?? []) plays.set(index, play)
    // The plays split the log in order, so each play's actions, and their
    // times, start where the play before it ended.
    const eventIndexes = new Map(kept?.eventIndexes)
    let offset = kept?.covered ?? 0
    for (const { play, segment } of this.completed.slice(kept?.count ?? 0)) {
      const end = offset + segment.actions.length
      const indexes = new Map<number, number>()
      plays.set(
        play.about.atBatIndex,
        folder.play(
          play,
          {
            ...segment,
            actionTimes: this.actionTimes.slice(offset, end),
            playbackTimes: this.playbackTimes.slice(offset, end),
            ...time(play.about.atBatIndex)
          },
          indexes
        )
      )
      eventIndexes.set(play.about.atBatIndex, indexes)
      offset = end
    }
    this.foldedPlays = {
      inputs,
      count: this.completed.length,
      last: this.completed.at(-1),
      plays: new Map(plays),
      eventIndexes,
      // The at-bat in progress is folded by this one below, which carries it
      // past that play too; the next fold carries on from before it.
      folder: folder.continuing(this.game),
      covered: offset
    }
    const stamp = {
      ...this.segment,
      actionTimes: this.actionTimes.slice(offset),
      playbackTimes: this.playbackTimes.slice(offset)
    }
    if (this.game.final) {
      plays.set(
        FINAL_INDEX,
        foldFinal(this.game, { ...stamp, ...time(FINAL_INDEX) })
      )
      return { plays, current: null }
    }
    const index = this.game.liveData.plays.allPlays.length
    return {
      plays,
      current: folder.current(this.game.liveData.plays.currentPlay, {
        ...stamp,
        ...time(index)
      })
    }
  }

  /**
   * The whole game as this engine folds it, in its stored form: every play,
   * the at-bat in progress, and every stored index the log no longer makes.
   * What a newer build sends in place of a save an older one queued, once it
   * has played that save's log again, with what to rebuild that from if it
   * loses: the game the log was played on.
   */
  wholeChange(): SaveChange {
    const picture = this.picture()
    const reopened = this.atBatOpen
      ? this.game.liveData.plays.allPlays.length
      : null
    const deviceLineupRecovery = this.recovery()
    return storedChange(
      this.scoringMetadata({
        ...(deviceLineupRecovery == null ? {} : { deviceLineupRecovery }),
        plays: [...picture.plays.values()],
        remove: [...this.stored]
          .filter(index => !picture.plays.has(index) && index !== reopened)
          .sort((a, b) => a - b),
        currentPlay: picture.current,
        fenceDistanceFt: fenceOf(this.game),
        rules: rulesOf(this.game)
      })
    )
  }

  private scoringMetadata(change: SaveChange): SaveChange {
    const mutation = this.mutationPending ? this.authoredMutation : undefined
    if (mutation != null) {
      const picture = this.picture()
      // Keep ancestry for durable lineup recovery. It never authorizes a
      // scoring write after another timeline has displaced its observed base.
      change.scoringHistory = [...picture.plays.values()]
      change.scoringBase = this.knownMutation ?? null
      // An accepted current-version Undo can rewind its tail. Always state its
      // current play explicitly; omission means unchanged for legacy writes.
      change.currentPlay = picture.current
      change.scoringMutation = {
        ...mutation,
        frontier:
          picture.current?.about.atBatIndex ??
          Math.max(
            -1,
            ...[
              ...this.importedDocuments.keys(),
              ...picture.plays.keys()
            ].filter(index => index !== FINAL_INDEX)
          ) + 1
      }
    }
    change.scoringBase = this.knownMutation ?? null
    return change
  }

  private change(): SaveChange {
    // A session refused, or read back only in part, writes nothing.
    if (this.refusal != null) return { plays: [], remove: [] }
    const picture = this.picture()
    const plays = [...picture.plays]
      .filter(([index, play]) => this.posted.get(index) !== written(play))
      .map(([, play]) => play)
    // A play reopened by an undo keeps its row while it has an action of its
    // own; the close of the play before it is not one.
    const reopened = this.atBatOpen
      ? this.game.liveData.plays.allPlays.length
      : null
    const remove = [...this.stored]
      .filter(index => !picture.plays.has(index) && index !== reopened)
      .sort((a, b) => a - b)
    const current = writtenCurrent(picture.current)
    return {
      plays,
      remove,
      ...(current === this.postedCurrent
        ? {}
        : { currentPlay: picture.current }),
      fenceDistanceFt: fenceOf(this.game),
      rules: rulesOf(this.game)
    }
  }

  private changed(): void {
    if (this.game.final && !this.times.has(FINAL_INDEX)) {
      const now = this.now().toISOString()
      this.times.set(FINAL_INDEX, { start: now, end: now })
      this.revision++
    }
    this.notify()
    this.schedule(0)
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener()
  }

  private schedule(ms: number): void {
    if (
      this.refusal != null ||
      this.blocked ||
      this.isOutdated ||
      this.closed ||
      this.isReplaced
    )
      return
    if (this.timer != null) this.clearTimer(this.timer)
    this.timer = this.setTimer(() => {
      this.timer = null
      this.flush().catch(() => undefined)
    }, ms)
  }

  /**
   * A closed session whose save needs a rebase reads nothing (#237): it
   * saves nothing more, so the rebase's reads would only be thrown away.
   * What the rebase would put back or drop, its unsaved changes and the
   * ones the refused save covered, is counted as lost to the swap instead.
   */
  private letGoClosed(): void {
    this.swapLost += this.pending
    this.lostOnClose = true
    this.attemptedSave = undefined
    this.notify()
  }

  private async save(): Promise<void> {
    let rebased = 0
    // How often this save's steals went back on a play that beat them.
    let putBack = 0
    const rebase = async (): Promise<void> => {
      if (await this.rebase(putBack < STALE_REBASES ? 'ask' : 'spent'))
        putBack++
    }
    for (;;) {
      if (
        this.refusal != null ||
        this.blocked ||
        this.isOutdated ||
        this.closed ||
        this.isReplaced
      )
        return
      const mutation = this.mutationPending ? this.authoredMutation : undefined
      if (this.attemptedSave == null) {
        const covering = [...this.log]
        const coveringTimes = [...this.actionTimes]
        const coveringPlaybackTimes = [...this.playbackTimes]
        const change = this.change()
        if (
          change.plays.length === 0 &&
          change.remove.length === 0 &&
          change.currentPlay === undefined
        )
          return
        this.scoringMetadata(change)
        const recovery = this.recovery()
        if (recovery != null) change.deviceLineupRecovery = recovery
        // A plain browser save can commit while its reply is lost. Retain the
        // attempted identity so a later read recognizes our accepted ancestor,
        // without granting ownership of a subsequent peer's scoring identity.
        if (
          change.scoringMutation != null &&
          !this.unconfirmedScoring.some(sent =>
            sameScoringMutation(sent, change.scoringMutation)
          )
        )
          this.unconfirmedScoring.push(change.scoringMutation)
        this.attemptedSave = {
          mutation,
          change,
          request: {
            ...storedChange(change),
            log: {
              actions: covering,
              times: coveringTimes.map(time => time ?? null)
            },
            ...(this.lineupsBase === undefined
              ? {}
              : { lineupsBase: this.lineupsBase }),
            ...(this.openedGeneration === undefined
              ? {}
              : { generation: this.openedGeneration })
          },
          covering,
          times: coveringTimes,
          playbackTimes: coveringPlaybackTimes,
          tags: new Map(),
          sends: 0,
          unknownFailures: 0
        }
      }
      const attempt = this.attemptedSave
      const {
        change,
        covering,
        times: coveringTimes,
        playbackTimes: coveringPlaybackTimes
      } = attempt
      let answer: PostedEdits | StoredGame | undefined
      let release!: () => void
      const released = new Promise<void>(resolve => {
        release = resolve
      })
      const sending = {
        covering,
        times: coveringTimes,
        taken: false,
        release
      }
      this.sending = sending
      try {
        attempt.sends++
        try {
          answer = await this.store.save(this.gameId, attempt.request, {
            taken: () => {
              if (this.sending !== sending) return
              sending.taken = true
              this.handoffChanged()
            },
            release: released
          })
        } finally {
          this.sending = undefined
          this.handoffChanged()
        }
      } catch (error) {
        const code = error instanceof HttpError ? error.code : null
        if (
          [
            'badRequest',
            'forbidden',
            'notFound',
            'conflict',
            'gone',
            'tooLarge',
            'unsupportedMedia',
            'membersOnly',
            'invalidLocation'
          ].includes(code ?? '')
        )
          this.attemptedSave = undefined
        // The plays this session holds were reset: its changes belong to
        // none of the game's, so they are neither rebased nor sent again.
        const generation = refusedGeneration(error)
        if (generation !== undefined && generation !== this.openedGeneration) {
          this.isReplaced = true
          this.notify()
          return
        }
        // Somebody else saved the lineups since this session read them: it
        // takes theirs up and saves its own changes on top, never over them.
        if (stale(error) && this.context != null && rebased < STALE_REBASES) {
          rebased++
          if (this.closed) {
            this.letGoClosed()
            return
          }
          try {
            await rebase()
          } catch (reading) {
            this.failed(reading)
            return
          }
          continue
        }
        this.failed(error, true)
        return
      }
      // An equal-identity retry may answer with a coach's newer lineup
      // digest. Read those documents before claiming to hold that version.
      const retryLineupsMoved =
        attempt.sends > 1 &&
        answer?.lineupsDigest !== undefined &&
        answer.lineupsDigest !== attempt.request.lineupsBase
      const scoringMoved =
        attempt.request.scoringMutation != null &&
        answer?.scoringMutation != null &&
        !sameScoringMutation(
          answer.scoringMutation,
          attempt.request.scoringMutation
        )
      if (
        (answer?.superseded === true || retryLineupsMoved || scoringMoved) &&
        this.context != null
      ) {
        if (this.closed) {
          this.letGoClosed()
          return
        }
        try {
          await rebase()
        } catch (reading) {
          this.failed(reading)
          return
        }
        continue
      }
      this.attemptedSave = undefined
      this.unconfirmedScoring = []
      this.acknowledgedSaves++
      putBack = 0
      if (this.authoredMutation === attempt.mutation)
        this.mutationPending = false
      if (answer?.scoringMutation != null)
        this.knownMutation = answer.scoringMutation
      if (answer?.lineupsDigest !== undefined) {
        this.lineupsBase = answer.lineupsDigest
        this.heldLineups = held(this.heldLineups, answer.lineupsDigest)
      }
      if (answer?.playsDigest !== undefined) this.lastPlays = answer.playsDigest
      // Found as this session last had it, the game holds only its own.
      if (answer?.playsDigest !== undefined)
        this.heldPlays =
          answer.priorPlaysDigest !== undefined &&
          answer.priorPlaysDigest === this.heldPlays.at(-1)
            ? held(this.heldPlays, answer.playsDigest)
            : []
      // Tags acknowledged while this request was in flight belong in its
      // baseline, without acknowledging any newer scoring actions.
      const annotated = <T extends TagDocument>(play: T): T => {
        if (attempt.tags.size === 0) return play
        // These documents were produced by our folder. Preserve their key
        // order too: the pending comparison uses their serialized form.
        const metadata = play.tagTargets as TagMetadata
        const label = <T extends { id: string; tag: string | null }>(
          target: T
        ): T =>
          attempt.tags.has(target.id)
            ? { ...target, tag: attempt.tags.get(target.id) ?? null }
            : target
        return {
          ...play,
          tagTargets: {
            ...metadata,
            play: metadata.play == null ? null : label(metadata.play),
            events: metadata.events.map(label)
          }
        }
      }
      for (const play of change.plays) {
        this.posted.set(play.about.atBatIndex, written(annotated(play)))
        this.stored.add(play.about.atBatIndex)
      }
      for (const index of change.remove) {
        this.posted.delete(index)
        this.stored.delete(index)
      }
      if (change.currentPlay !== undefined)
        this.postedCurrent = writtenCurrent(
          change.currentPlay == null ? null : annotated(change.currentPlay)
        )
      this.savedLog = covering
      this.savedTimes = coveringTimes
      this.savedPlaybackTimes = coveringPlaybackTimes
      this.isOffline = false
      this.failure = null
      this.retryMs = FIRST_RETRY_MS
      this.notify()
    }
  }

  private failed(error: unknown, retryUnknown = false): void {
    const code = error instanceof HttpError ? error.code : null
    if (this.attemptedSave != null) {
      if (code != null) this.attemptedSave.unknownFailures = 0
      else if (retryUnknown) this.attemptedSave.unknownFailures++
    }
    const message = error instanceof Error ? error.message : String(error)
    // This build is older than the server reads: what is not saved stays,
    // and nothing more is sent until the update the notice asks for.
    if (isUpdateRequired(error)) {
      this.failure = message
      this.isOffline = false
      this.isOutdated = true
      this.notify()
      return
    }
    // Signed out, the scorer signs in again and the waiting changes go then.
    // Lineups that keep changing under each read are tried again later.
    if (
      (code == null &&
        retryUnknown &&
        (this.attemptedSave?.unknownFailures ?? 0) < 3) ||
      code === 'offline' ||
      code === 'rateLimited' ||
      code === 'internal' ||
      code === 'unavailable' ||
      code === 'unauthorized' ||
      stale(error)
    ) {
      this.isOffline = code === 'offline'
      this.failure = code === 'offline' ? null : message
      const wait = this.retryMs
      this.retryMs = Math.min(LAST_RETRY_MS, this.retryMs * 2)
      this.notify()
      this.schedule(wait)
      return
    }
    if (code === 'conflict' || code === 'forbidden' || code === 'notFound') {
      // Nothing more will be saved, so the game goes back to what the server
      // holds rather than showing changes it turned away.
      this.refusal = message
      this.isOffline = false
      this.log = [...this.savedLog]
      this.actionTimes = [...this.savedTimes]
      this.playbackTimes = [...this.savedPlaybackTimes]
      this.displaced = null
      this.marks = []
      this.rebuild()
      this.notify()
      return
    }
    // The server read the post and cannot store it: sending it again will not
    // help, so it waits for the next change.
    this.failure = message
    this.blocked = true
    this.notify()
  }
}
