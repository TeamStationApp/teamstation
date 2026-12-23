import { columnPlan, inningDefense } from '../../common/gamePlan'
import {
  namesFieldersById,
  type Problem,
  type ScoringAction
} from '../../common/scoring/actions'
import { runAheadReached } from '../../common/scoring/gameLength'
import { rulesOf } from '../../common/scoring/gameRules'
import { pitchThrown } from '../../common/scoring/lineup'
import { confirmedSides } from '../../common/scoring/lineupHistory'
import type { StagedRunner } from '../../common/scoring/rosterCommands'
import {
  awaitingResult,
  completesHitOffer,
  currentSetupError,
  overrideOf,
  tiebreakerSetupError,
  undoesHitOffer
} from '../../common/scoring/rules'
import {
  applyAction,
  atBatUnderWay,
  upcoming,
  withAutomaticOutsTaken
} from '../../common/scoring/session'
import { copyGame, type GameState, setupOf } from '../../common/scoring/state'
import { BASES } from '../field/fieldModel'
import { lstrings } from '../locales/strings'
import {
  acceptTrajectory,
  chooseOutcome,
  confirmHomeRunKind,
  confirmOverLimit,
  homeRunQuestion,
  placeFielder,
  placeLanding
} from './battedBall'
import {
  answerOf,
  completeSentence,
  leadRunnersFirst,
  sentenceDefaults,
  sentenceQuestion,
  settleBetween,
  stealsByBase
} from './dictatedCompletion'
import { advanceReel, beginReel, ReelBuilder } from './dictatedReel'
import { continueDoublePlay, startDoublePlay, tagBase } from './doublePlay'
import { moreEligibility, moreReducer } from './moreActions'
import { overrideActions } from './overrideModel'
import {
  chainAhead,
  chainAllowed,
  chainBackError,
  chainOutError,
  chainRunner
} from './runnerChain'
import {
  accepted,
  act,
  completeDefense,
  destination,
  forceOutInRelay,
  Refused,
  restoreChoice,
  runnerReducer,
  settleRunners,
  throwOutAtFirst
} from './scoringFlow'
import {
  answersDone,
  approachFirst,
  chainPlace,
  enqueue,
  keepAnswers,
  resumeAnswers,
  returnPlayers
} from './scoringMotion'
import { outBatterPoint, pitchPresentation } from './scoringPresentation'
import {
  battingSide,
  bottomActionsAllowed,
  canSwitchBatter,
  fielderName,
  movingOn
} from './scoringSelectors'
import {
  CORRECTION_WINDOW_MS,
  type GameCheckpoint,
  type HistoryEntry,
  type MotionCommand,
  type OverrideDraft,
  type ScoringDraft,
  type ScoringEvent,
  type ScoringScreenState,
  type ScoringSessionState,
  type ScoringSnapshot,
  type ScoringState
} from './scoringTypes'

/**
 * The scoring screen's reducer. It turns what the scorer does — a tap, a drag,
 * a menu choice — into actions the scoring library applies, and keeps the
 * screen's own state: the step the scorer is on, what is being drawn, and the
 * history Undo walks back through.
 *
 * Undo keeps no copy of the game per step. Each step records the log's length
 * and the screen, and the game is kept once per plate appearance, as it
 * opened (`checkpoints`); the first, every tenth and the newest two hold a
 * copy of the game. An Undo copies the newest of those at or before the
 * step, applies the log from there to the step with the library's
 * `applyAction`, in the order the screen applied it, truncates the log, and
 * restores the screen. So the history grows with the log, not with the game
 * times the number of taps.
 */

export { accepted, copyGame }

export function copyState<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export function initialScoringState(
  session: ScoringSessionState,
  presentationEnabled = false,
  options: { watching?: boolean; following?: boolean } = {}
): ScoringState {
  const owned = copyGame(session)
  const state: ScoringState = {
    ...(options.watching === true ? { watching: true } : {}),
    session: owned,
    presentationEnabled,
    presentation: null,
    motions: [],
    runnerAction: null,
    correctionWindow: null,
    phase: owned.awaitingBatter == null ? 'ready' : 'awaitingBatter',
    pendingPlay: null,
    log: [],
    generation: 0,
    past: [],
    checkpoints: []
  }
  // A game picked up in the middle of a play resumes at that play's step.
  if (owned.pending != null) {
    const hit = owned.liveData.plays.currentPlay?.hitData
    state.pendingPlay = {
      outcome: owned.pending.outcome,
      ...(options.following === true
        ? {
            fielder: owned.pending.fielder ?? hit?.fielder?.id,
            location: hit?.coordinates,
            angle: hit?.launchAngle,
            contactKind: owned.pending.contactKind,
            homeRunKind: owned.pending.homeRunKind
          }
        : {}),
      trajectoryAccepted: true
    }
    restoreChoice(state)
    state.phase = 'runnerMovement'
    settleRunners(state, { advanceAutomatically: options.following !== true })
    // A decided play picked up here waits for the scorer: no countdown
    // closes it, and so nothing is saved until they finish it or pitch.
    state.correctionWindow = null
  }
  return state
}
/**
 * The screen picking up a game whose log so far is `log`. A play the screen
 * would close by itself — an award, say — closes as it opens, and that close
 * joins the log, so the log always makes the game the screen shows.
 */
export function resumedScoringState(
  session: ScoringSessionState,
  log: ScoringState['log'],
  presentationEnabled = false,
  options: { following?: boolean } = {}
): ScoringState {
  const state = initialScoringState(session, presentationEnabled, options)
  return { ...state, log: [...log, ...state.log] }
}

/**
 * Whether the screen, picking the game up here, would act on it by itself:
 * the game is a step no Undo can come to rest on.
 */
export function actsOnOpening(session: ScoringSessionState): boolean {
  return initialScoringState(session).log.length > 0
}

export function snapshotOf(state: ScoringState): ScoringSnapshot {
  // The log is shared: nothing changes an action once it is logged, and a
  // step that logs one makes a new log (`act`).
  const {
    past: _past,
    checkpoints: _checkpoints,
    session,
    log,
    inningStart,
    ...rest
  } = state
  return {
    ...copyState(rest),
    log,
    session: copyGame(session),
    ...(inningStart == null ? {} : { inningStart })
  }
}

/** Runs the same lineup confirmation and readiness checks as committing the draft. */
export function overrideProblem(
  state: ScoringState,
  draft: OverrideDraft
): string | undefined {
  if (
    state.moreDraft != null ||
    (state.phase !== 'ready' && state.phase !== 'awaitingBatter')
  )
    return 'Finish the current play before applying an override.'
  const next = snapshotOf(state)
  try {
    return overrideActions(next.session, draft, (_state, action) =>
      act(next, action)
    ).error
  } catch (error) {
    if (error instanceof Refused) return error.message
    throw error
  }
}

/** A copy of the screen without the game, its history or the inning entered. */
export function screenOf(state: ScoringState): ScoringScreenState {
  const {
    past: _past,
    checkpoints: _checkpoints,
    session: _session,
    log: _log,
    inningStart: _inningStart,
    ...screen
  } = state
  return copyState(screen)
}

/** `state`'s inning last entered, for a state rebuilt without it. */
function inningStartOf(state: ScoringState): Pick<ScoringState, 'inningStart'> {
  return state.inningStart == null ? {} : { inningStart: state.inningStart }
}

/**
 * `next` with a new `inningStart` when `event` left the game in another
 * inning than `before` was, on this screen: an inning's end, whether the
 * scorer's tap or the play closing after it ends it, an Undo or a saved
 * Undo back across one, or the Override editor. Not a replay, not on a
 * watching screen, and never once the game is over. A column applied
 * (`PLAN_INNING`) never moves the inning, and another device's game, read
 * in (`RESET`), is that device's to ask for.
 */
function enteredInning(
  before: ScoringState,
  event: ScoringEvent | SavedUndone,
  next: ScoringState
): ScoringState {
  if (next === before) return next
  if (
    event.type === 'REPLAYED' ||
    event.type === 'PLAN_INNING' ||
    event.type === 'RESET'
  )
    return next
  if (next.watching === true || next.session.final) return next
  const inning = next.session.liveData.linescore.currentInning
  if (inning === before.session.liveData.linescore.currentInning) return next
  return {
    ...next,
    inningStart: { inning, id: (before.inningStart?.id ?? 0) + 1 }
  }
}

/**
 * Whether a downloaded column must wait for the screen to come to rest: a
 * play or a More draft under way, a dictated sentence still playing or
 * asking, or a celebration showing. The scoring screen holds it until then.
 */
export function planInningWaits(state: ScoringState): boolean {
  return (
    state.moreDraft != null ||
    (state.phase !== 'ready' && state.phase !== 'awaitingBatter') ||
    state.dictationQuestion != null ||
    state.reel != null ||
    (state.queuedDictation?.length ?? 0) > 0 ||
    state.celebration != null
  )
}

/**
 * Puts one side into the defence its downloaded column gives for the inning
 * in play, as a roster save that keeps each side's batting slot, the
 * scorer's own Undo step. Nothing changes when the game has left that inning
 * or is over, the screen is watching or not at rest (`planInningWaits`), the
 * column is empty, leaves nobody pitching or is already the defence
 * (`inningDefense` answers null), or the game refuses it.
 */
function planInning(
  state: ScoringState,
  event: Extract<ScoringEvent, { type: 'PLAN_INNING' }>
): ScoringState {
  const { session } = state
  if (
    state.watching === true ||
    session.final ||
    session.liveData.linescore.currentInning !== event.inning ||
    planInningWaits(state)
  )
    return state
  const { rules } = rulesOf(session)
  const defense = inningDefense(
    columnPlan(event.column, rules),
    1,
    session.liveData.boxscore.teams[event.side],
    session.gameData.players,
    rules
  )
  // The game takes a roster with nobody pitching, to be finished before the
  // next pitch; a column that leaves the mound empty is not applied.
  if (defense?.P == null) return state
  return accepted(state, 'Inning plan', next => {
    const setup = setupOf(next.session)
    setup.sides[event.side].defense = defense
    act(next, { type: 'lineup', kind: 'roster', setup, keepSlot: true })
    next.generation++
  })
}

/**
 * The roster save the screen logs: the setup, then each pinch runner, as one
 * Undo step. A side still in the roster order a save left, because that save
 * could not see the team, is not confirmed, so the first pitch does not take
 * that order as the team's default. Every other side is confirmed. After the
 * first pitch the save keeps each side's batting slot (`keepSlot`).
 */
function applyRosterSave(
  next: ScoringSnapshot,
  draft: ScoringSessionState,
  nextBatter: number | undefined,
  runners: readonly StagedRunner[] | undefined
): void {
  const setup = setupOf(draft)
  const confirmed = confirmedSides(next.log, setup)
  act(next, {
    type: 'lineup',
    kind: 'roster',
    setup,
    ...(confirmed.length === 0 ? {} : { confirmed }),
    ...(pitchThrown(next.session) ? { keepSlot: true } : {}),
    ...(nextBatter == null ? {} : { nextBatter })
  })
  // One Undo step: a refused runner takes back the setup too.
  for (const runner of runners ?? [])
    act(next, {
      type: 'lineup',
      kind: 'runner',
      side: battingSide(next.session),
      base: runner.base,
      player: runner.player
    })
}

/**
 * Why this roster save would not land, before the screen logs it. Undefined
 * when the reducer would keep the save, or would leave the screen as it is.
 */
export function rosterRefusal(
  state: ScoringState,
  draft: ScoringSessionState,
  nextBatter?: number,
  runners?: readonly StagedRunner[]
): string | undefined {
  if (
    state.moreDraft != null ||
    (state.phase !== 'ready' && state.phase !== 'awaitingBatter')
  )
    return undefined
  try {
    applyRosterSave(snapshotOf(state), draft, nextBatter, runners)
  } catch (error) {
    if (error instanceof Refused) return error.problems[0]?.message
    throw error
  }
  return undefined
}

/** The plate appearance a game is on: the plays it has finished. */
function appearanceOf(session: ScoringSessionState): number {
  return session.liveData.plays.allPlays.length
}

/** How many plate appearances apart the kept copies of the game are. */
export const CHECKPOINT_SPACING = 10

/**
 * Whether the checkpoint at `index` of `count` keeps its copy of the game:
 * the first, every tenth, and the newest two. Any other is rebuilt from the
 * nearest earlier copy, so an Undo replays at most about ten appearances.
 */
export function keepsGame(index: number, count: number): boolean {
  return index % CHECKPOINT_SPACING === 0 || index >= count - 2
}

/**
 * The checkpoints once `state` is recorded as the start of a step or a
 * draft: a new one when this is a plate appearance the newest does not
 * cover. Only those `keepsGame` names keep a copy of the game.
 */
export function checkpointsFor(state: ScoringState): GameCheckpoint[] {
  const newest = state.checkpoints.at(-1)
  const appearance = appearanceOf(state.session)
  if (newest?.appearance === appearance) return state.checkpoints
  const checkpoints = [
    ...state.checkpoints,
    {
      logLength: state.log.length,
      appearance,
      session: copyGame(state.session)
    }
  ]
  const retired = checkpoints.length - 3
  if (retired > 0 && !keepsGame(retired, checkpoints.length))
    checkpoints[retired] = { ...checkpoints[retired], session: null }
  return checkpoints
}

/** The history once `state` is recorded as the start of a step. */
export function withStep(
  state: ScoringState,
  label: string
): Pick<ScoringState, 'past' | 'checkpoints'> {
  return {
    past: [
      ...state.past,
      { label, logLength: state.log.length, screen: screenOf(state) }
    ],
    checkpoints: checkpointsFor(state)
  }
}

/** Where a draft begins: here, recorded so cancelling can come back. */
export function draftAt(
  state: ScoringState,
  screen: ScoringScreenState = screenOf(state)
): ScoringDraft {
  return {
    historyLength: state.past.length,
    logLength: state.log.length,
    screen
  }
}

/**
 * Applies `log` from `start` up to `end` to `session`, in place: the caller
 * owns `session`, and nothing else holds it.
 */
function replay(
  session: ScoringSessionState,
  log: ScoringState['log'],
  start: number,
  end: number
): ScoringSessionState {
  for (let index = start; index < end; index++) {
    const applied = applyAction(session, log[index], {
      inPlace: true,
      replay: true
    })
    if (applied.problems.length > 0)
      throw new Error(
        `The log does not replay at ${index}: ${applied.problems[0].message}`
      )
    session = applied.state
  }
  return session
}

/**
 * The game when the log was `logLength` long: the newest checkpoint at or
 * before it that holds a game, with the log applied from there, copied. A
 * checkpoint passed on the way that `keepsGame` names gets its copy of the
 * game back, so the newest and the one before it always hold one.
 */
function gameAt(
  state: Pick<ScoringState, 'log' | 'checkpoints'>,
  logLength: number
): { session: ScoringSessionState; checkpoints: GameCheckpoint[] } {
  const checkpoints = state.checkpoints.filter(
    checkpoint => checkpoint.logLength <= logLength
  )
  let from = checkpoints.length - 1
  // The one before the newest is rebuilt too, if it has lost its game.
  if (from > 0 && checkpoints[from - 1].session == null) from--
  while (from > 0 && checkpoints[from].session == null) from--
  const first = checkpoints[from]?.session
  if (first == null) throw new Error(`No checkpoint at log length ${logLength}`)
  // A checkpoint's game is never changed: the replay works on a copy of it,
  // taken only once there is something to apply.
  let session = first
  let owned = false
  let applied = checkpoints[from].logLength
  const replayTo = (end: number): void => {
    if (end === applied) return
    if (!owned) session = copyGame(session)
    owned = true
    session = replay(session, state.log, applied, end)
    applied = end
  }
  for (let index = from + 1; index < checkpoints.length; index++) {
    const held = checkpoints[index].session
    if (held != null) {
      session = held
      owned = false
      applied = checkpoints[index].logLength
      continue
    }
    replayTo(checkpoints[index].logLength)
    if (keepsGame(index, checkpoints.length))
      checkpoints[index] = {
        ...checkpoints[index],
        session: copyGame(session)
      }
  }
  replayTo(logLength)
  // A copy, as the screen's own game always is (no undefined fields).
  return { session: copyGame(session), checkpoints }
}

/**
 * The state as it was when the log was `where.logLength` long and the screen
 * was `where.screen`, with the history as far back as `historyLength`.
 */
function restoreTo(
  state: ScoringState,
  where: Pick<HistoryEntry, 'logLength' | 'screen'>,
  historyLength: number
): ScoringState {
  const { session, checkpoints } = gameAt(state, where.logLength)
  return {
    ...copyState(where.screen),
    ...inningStartOf(state),
    session,
    log: state.log.slice(0, where.logLength),
    past: state.past.slice(0, historyLength),
    checkpoints
  }
}

/** Closes the decided play: the game moves on to the next batter. */
/**
 * The game when the log was `logLength` long: rebuilt from the checkpoints,
 * or, before the first of them — a game picked up with its log already
 * played — from `opening`, the game before the whole log.
 */
export function sessionAt(
  state: Pick<ScoringState, 'log' | 'checkpoints'>,
  logLength: number,
  opening: () => ScoringSessionState
): ScoringSessionState {
  if (state.checkpoints.some(checkpoint => checkpoint.logLength <= logLength))
    return gameAt(state, logLength).session
  return replay(copyGame(opening()), state.log, 0, logLength)
}

export function closePlay(state: ScoringState): ScoringState {
  if (state.phase !== 'correctionWindow') return state
  const next = {
    ...snapshotOf(state),
    past: state.past,
    checkpoints: state.checkpoints
  }
  try {
    act(next, { type: 'gameFlow', kind: 'closePlay' })
  } catch (error) {
    if (error instanceof Refused) return state
    throw error
  }
  next.motions = next.motions.filter(
    motion => motion.purpose === 'answer' && !motion.complete
  )
  next.runnerAction = null
  next.correctionWindow = null
  next.pendingPlay = null
  next.phase = next.session.awaitingBatter == null ? 'ready' : 'awaitingBatter'
  next.celebration = null
  keepAnswers(state, next)
  return next
}
function cancelRunnerDraft(state: ScoringState): ScoringState {
  const draft = state.runnerDraft ?? state.moreDraft
  if (draft == null) return state
  const restored: ScoringState = {
    ...restoreTo(state, draft, draft.historyLength),
    celebration: null,
    generation: state.generation + 1
  }
  resumeAnswers(state, restored)
  delete restored.fieldersReturn
  for (const motion of restored.motions) motion.generation = restored.generation
  if (restored.correctionWindow != null) restored.correctionWindow.revision++
  return restored
}
function runnerTransition(
  state: ScoringState,
  event: ScoringEvent
): ScoringState | undefined {
  const result = runnerReducer(state, event)
  if (result == null || result === state) return result
  if (event.type === 'RUNNER_PROPOSE')
    return {
      ...result,
      runnerDraft:
        state.runnerDraft ??
        (state.moreDraft != null
          ? {
              historyLength: state.moreDraft.historyLength,
              logLength: state.moreDraft.logLength,
              screen: state.moreDraft.screen
            }
          : draftAt(state, { ...screenOf(state), activeGesture: false })),
      checkpoints: checkpointsFor(state)
    }
  const draft = state.runnerDraft
  if (draft == null) return result
  if (event.type === 'DEFENDER' && result.phase === 'chooseDefender')
    return result
  if (
    [
      'runnerDecision',
      'runnerReason',
      'runnerError',
      'runnerErrorReuse',
      'runnerPitch',
      'runnerPitchType',
      'chooseThrower',
      'chooseDefender'
    ].includes(result.phase)
  )
    return {
      ...result,
      runnerDraft: draft,
      session: state.session,
      log: state.log,
      past: state.past,
      checkpoints: state.checkpoints,
      correctionWindow: state.correctionWindow
    }
  const label =
    state.runnerAction?.reason ?? result.past.at(-1)?.label ?? 'Runner movement'
  delete result.runnerDraft
  delete result.moreDraft
  result.past = [
    ...state.past.slice(0, draft.historyLength),
    { label, logLength: draft.logLength, screen: copyState(draft.screen) }
  ]
  if (result.correctionWindow != null)
    result.correctionWindow = {
      remainingMs: CORRECTION_WINDOW_MS,
      revision: result.correctionWindow.revision + 1
    }
  return result
}
export function scoringReducer(
  state: ScoringState,
  event: ScoringEvent
): ScoringState {
  return enteredInning(state, event, drainDictation(reduce(state, event)))
}
function drainDictation(next: ScoringState): ScoringState {
  // A sentence that came back while the last one was shown applies once the
  // screen is at rest again.
  while (
    next.queuedDictation != null &&
    next.queuedDictation.length > 0 &&
    next.reel == null &&
    atRest(next)
  ) {
    const [first, ...rest] = next.queuedDictation
    const waiting: ScoringState = { ...next }
    if (rest.length > 0) waiting.queuedDictation = rest
    else delete waiting.queuedDictation
    next = dictated(waiting, first)
  }
  return next
}
function reduce(state: ScoringState, event: ScoringEvent): ScoringState {
  if (event.type === 'PRESENTATION')
    return state.presentationEnabled === event.enabled
      ? state
      : { ...state, presentationEnabled: event.enabled }
  if (event.type === 'PLAN_INNING') return planInning(state, event)
  if (event.type === 'RESET') {
    const resumed = resumedScoringState(
      event.session,
      event.log,
      state.presentationEnabled,
      { following: event.following }
    )
    return {
      ...resumed,
      ...inningStartOf(state),
      generation: state.generation + 1,
      ...(event.readOnly === true ? { readOnly: true } : {}),
      ...(event.keepHistory === true
        ? {
            past: state.past,
            // With nothing logged, the game starts as this reset gives it,
            // not as it stood before a lineup was filled: an Undo to the
            // start comes back here.
            checkpoints:
              resumed.log.length === 0
                ? checkpointsFor(resumed)
                : state.checkpoints,
            ...(state.dictation == null ? {} : { dictation: state.dictation }),
            ...(state.celebration == null
              ? {}
              : { celebration: state.celebration })
          }
        : {})
    }
  }
  if (event.type === 'END_GAME')
    return accepted(state, 'End game', next => {
      act(next, { type: 'gameFlow', kind: 'endGame' })
      next.phase = 'ready'
      next.pendingPlay = null
      next.presentation = null
      next.motions = []
      next.runnerAction = null
      next.correctionWindow = null
      next.activeGesture = false
      next.generation++
      delete next.runnerDraft
      delete next.runnerChain
      delete next.moreDraft
      delete next.reel
      delete next.queuedDictation
      delete next.dictationQuestion
    })
  if (event.type === 'RUN_AHEAD_PLAY_ON')
    return runAheadReached(state.session) == null
      ? state
      : accepted(state, 'Play On', next => {
          act(next, { type: 'gameFlow', kind: 'dismissRunAhead' })
        })
  if (event.type === 'CELEBRATION_DONE')
    return state.celebration?.id === event.id &&
      state.celebration.generation === event.generation
      ? { ...state, celebration: null }
      : state
  if (event.type === 'PRESENTATION_CONTACT') {
    const sequence = state.presentation
    if (
      sequence?.kind !== 'hit' ||
      sequence.stage !== 'swing' ||
      sequence.id !== event.id ||
      sequence.generation !== event.generation
    )
      return state
    return { ...state, presentation: { ...sequence, stage: 'flight' } }
  }
  if (event.type === 'PRESENTATION_DONE') {
    const sequence = state.presentation
    if (
      sequence?.id !== event.id ||
      sequence.generation !== event.generation ||
      sequence.stage !== event.stage
    )
      return state
    const next = {
      ...snapshotOf(state),
      past: state.past,
      checkpoints: state.checkpoints,
      presentation: null
    }
    // A dictated picture shows what the sentence already recorded.
    if (sequence.dictated === true) {
      // The fielders its first picture started back go on by themselves.
      delete next.fieldersReturn
      advanceReel(next)
      settleRunners(next)
      return next
    }
    if (sequence.kind === 'throw') {
      completeDefense(next, sequence)
      if (sequence.stage === 'tag' && next.runnerDraft != null) {
        const draft = next.runnerDraft
        next.past = [
          ...next.past.slice(0, draft.historyLength),
          {
            label: `Out by ${fielderName(next.session, sequence.receiver)}`,
            logLength: draft.logLength,
            screen: copyState(draft.screen)
          }
        ]
        delete next.runnerDraft
        delete next.moreDraft
      }
    }
    if (sequence.kind === 'hit' && sequence.out) {
      const point = outBatterPoint(sequence)
      if (next.pendingPlay != null) next.pendingPlay.batterPoint = point
      const motion = next.motions.find(
        m => m.playerId === sequence.batter && !m.complete
      )
      if (motion != null) motion.waypoints[0] = point
      if (
        next.runnerAction?.purpose === 'batterRetirement' &&
        next.phase === 'chooseDefender'
      )
        approachFirst(
          next,
          sequence.batter,
          point,
          outBatterPoint(sequence, Infinity)
        )
    }
    settleRunners(next)
    throwOutAtFirst(next)
    continueDoublePlay(next)
    return next
  }
  // Above the presentation guard, so a sentence spoken mid-animation is told
  // why rather than swallowed.
  if (event.type === 'DICTATED') return dictated(state, event)
  if (event.type === 'REPLAYED') return replayed(state, event.actions)
  if (event.type === 'DICTATION_ANSWER') {
    const question = state.dictationQuestion
    const actions = question == null ? undefined : answerOf(question, event)
    if (question == null || actions == null) return state
    return dictated(state, {
      transcript: question.transcript,
      actions,
      acceptedLineup:
        event.acceptedLineup === undefined
          ? question.acceptedLineup
          : event.acceptedLineup,
      answered: true,
      ...(question.note == null ? {} : { note: question.note })
    })
  }
  if (event.type === 'DICTATION_DISMISS') {
    if (state.dictationQuestion == null) return state
    const { dictationQuestion: _dropped, ...rest } = state
    return rest
  }
  if (event.type === 'MOTION_DONE') {
    const command = state.motions.find(
      motion => motion.id === event.id && motion.generation === event.generation
    )
    if (command?.purpose === 'answer') return answerMoved(state, command)
    // The play took this runner's motion before he had finished it, and its
    // picture waits for him: he is there now, and is drawn at his place in it.
    if (
      command == null &&
      event.generation === state.generation &&
      (state.presentation?.kind === 'pitch' ||
        (state.presentation?.kind === 'hit' &&
          state.presentation.stage === 'swing'))
    )
      return { ...state, presentation: { ...state.presentation } }
  }
  if (
    state.presentation != null &&
    !['UNDO', 'GESTURE', 'RUNNER_CANCEL', 'CANCEL_RUNNER'].includes(
      event.type
    ) &&
    !(
      event.type === 'MOTION_DONE' &&
      state.presentation.kind === 'hit' &&
      state.presentation.stage === 'flight'
    )
  )
    return state
  if (
    ['MORE', 'PITCH', 'OUTCOME', 'DOUBLE_PLAY'].includes(event.type) &&
    !bottomActionsAllowed(state)
  )
    return state
  if (event.type === 'MORE') return moreReducer(state, event)
  if (event.type === 'DOUBLE_PLAY')
    return startDoublePlay(state, event.kind, event.contactKind)
  if (event.type === 'GESTURE')
    return state.activeGesture === event.active
      ? state
      : { ...state, activeGesture: event.active }
  if (
    event.type === 'RUNNER_CANCEL' ||
    event.type === 'CANCEL_RUNNER' ||
    (event.type === 'UNDO' &&
      (state.runnerDraft != null || state.moreDraft != null) &&
      !(
        state.phase === 'chooseDefender' &&
        (state.runnerAction?.defensiveRoute?.length ?? 0) > 0 &&
        state.past.length > (state.runnerDraft?.historyLength ?? 0)
      ))
  )
    return cancelRunnerDraft(state)
  if (
    event.type === 'RUNNER_DECIDE' &&
    event.decision === 'safe' &&
    state.runnerAction?.origin === 'current' &&
    state.runnerAction.from === state.runnerAction.to &&
    state.runnerAction.returnPhase !== 'resolveBatter'
  )
    return cancelRunnerDraft(state)
  if (event.type === 'UNDO') {
    const last = state.past.at(-1)
    if (last == null || state.readOnly === true) return state
    const next: ScoringState = {
      ...restoreTo(state, last, state.past.length - 1),
      generation: state.generation + 1
    }
    if (state.session.final) {
      if (next.presentation != null)
        next.presentation.generation = next.generation
      if (next.celebration != null)
        next.celebration.generation = next.generation
      for (const beat of next.reel ?? []) {
        if (beat.presentation != null)
          beat.presentation.generation = next.generation
        for (const motion of beat.motions) motion.generation = next.generation
      }
      next.activeGesture = false
    } else {
      next.presentation = null
      next.celebration = null
      delete next.dictation
      delete next.reel
      delete next.queuedDictation
      delete next.dictationQuestion
      returnPlayers(state, next)
    }
    for (const motion of next.motions) motion.generation = next.generation
    if (next.correctionWindow != null)
      next.correctionWindow = {
        remainingMs: CORRECTION_WINDOW_MS,
        revision: next.correctionWindow.revision + 1
      }
    return next
  }
  if (event.type === 'TIMER_TICK') {
    const timer = state.correctionWindow
    if (
      state.activeGesture === true ||
      state.phase !== 'correctionWindow' ||
      timer == null ||
      event.generation !== state.generation ||
      event.revision !== timer.revision ||
      !Number.isFinite(event.elapsedMs) ||
      event.elapsedMs <= 0
    )
      return state
    const next = {
      ...state,
      correctionWindow: {
        ...timer,
        remainingMs: Math.max(0, timer.remainingMs - event.elapsedMs)
      }
    }
    return next.correctionWindow.remainingMs === 0 ? closePlay(next) : next
  }
  if (event.type === 'RUNNER_DROP') {
    if (event.generation !== state.generation) return state
    if (
      state.phase === 'chooseDefender' &&
      state.runnerAction?.purpose === 'batterRetirement'
    )
      return forceOutInRelay(
        state,
        event.id,
        event.to,
        event.decision,
        event.generation
      )
    const offense = state.session.liveData.linescore.offense
    const from =
      [offense.first?.id, offense.second?.id, offense.third?.id].indexOf(
        event.id
      ) + 1
    // A drag toward a base another runner holds pushes him, and the runners
    // ahead of him, on toward the next base.
    const pushed =
      event.to === from + 1 && chainAllowed(state)
        ? chainAhead(state.session, from)
        : []
    // Unforced hit-offer undo / safe re-take: commit in one step, no Safe/Out.
    // Out on a re-take falls through so the Safe/Out strip can put him out.
    // settleRunners so homeDecision waits out the return / re-advance motion.
    if (
      pushed.length === 0 &&
      ((event.to === from - 1 &&
        undoesHitOffer(state.session, event.id, from, event.to)) ||
        (event.to === from + 1 &&
          event.decision === 'safe' &&
          completesHitOffer(state.session, event.id, from, event.to)))
    ) {
      const back = event.to === from - 1
      return accepted(
        state,
        `${back ? 'Back' : 'Advance'} ${state.session.gameData.players[event.id].fullName}`,
        next => {
          act(next, {
            type: 'runnerMovement',
            runner: event.id,
            to: destination(event.to)
          })
          next.phase = 'runnerMovement'
          settleRunners(next)
        }
      )
    }
    if (event.to !== from && event.to !== from + 1) return state
    let proposed = scoringReducer(state, {
      type: 'RUNNER_PROPOSE',
      id: event.id,
      to: event.to
    })
    if (proposed === state) return state
    // Opened after the draft, so cancelling the drag leaves no chain behind.
    if (pushed.length > 0)
      proposed = {
        ...proposed,
        runnerChain: {
          origin: proposed.runnerAction!.origin,
          dragged: { playerId: event.id, from, to: event.to },
          pushed
        }
      }
    let decided = scoringReducer(proposed, {
      type: 'RUNNER_DECIDE',
      decision: event.decision
    })
    if (decided.phase === 'runnerReason' && decided.moreDraft != null)
      decided = scoringReducer(decided, {
        type: 'RUNNER_REASON',
        reason: decided.moreDraft.action
      })
    return decided.phase === 'runnerDecision'
      ? cancelRunnerDraft(decided)
      : decided
  }
  if (event.type === 'CHAIN_DECIDE') return chainDecide(state, event)
  if (event.type === 'TAG_BASE')
    return tagBase(state, event.id, event.point, event.generation)
  const runnerResult = runnerTransition(state, event)
  if (runnerResult != null) return runnerResult
  if (event.type === 'OUTCOME')
    return chooseOutcome(state, event.outcome, event.contactKind)
  if (event.type === 'HOME_RUN_KIND')
    return confirmHomeRunKind(state, event.kind, event.generation)
  if (event.type === 'HOME_RUN_OVER_LIMIT')
    return confirmOverLimit(state, event.generation)
  if (event.type === 'HOME_RUN_CANCEL') {
    // Back to the screen as it was before Home Run was chosen: the In Play
    // menu, with nothing of the home run in the log.
    const before = state.past.findLastIndex(
      entry => entry.screen.phase === 'ready'
    )
    if (
      homeRunQuestion(state) == null ||
      event.generation !== state.generation ||
      before < 0
    )
      return state
    return {
      ...restoreTo(state, state.past[before], before),
      generation: state.generation + 1
    }
  }
  if (event.type === 'LANDING')
    return placeLanding(
      state,
      event.point,
      event.generation,
      event.landingHeight
    )
  if (event.type === 'FIELDER')
    return placeFielder(
      state,
      event.id,
      event.point,
      event.generation,
      event.landingHeight
    )
  if (event.type === 'TRAJECTORY')
    return acceptTrajectory(
      state,
      event.angle,
      event.generation,
      event.dragged === true
    )
  if (event.type === 'TIEBREAKER_OUTS') {
    if (
      moreEligibility(state, 'Place a Runner (Tiebreaker)') != null ||
      tiebreakerSetupError(state.session) != null ||
      !Number.isInteger(event.outs) ||
      event.outs < 0 ||
      event.outs > 2 ||
      state.session.liveData.linescore.outs === event.outs
    )
      return state
    return accepted(state, 'Set Outs', next => {
      const draft = overrideOf(next.session)
      const team =
        next.session.liveData.boxscore.teams[battingSide(next.session)]
      act(next, {
        type: 'gameFlow',
        kind: 'override',
        ...draft,
        outs: event.outs,
        // A repeated identity needs its occurrence; ordinary tiebreakers
        // keep the legacy action shape and do not enter correction setup.
        ...(team.battingOrder[team.battingIndex] === draft.batter &&
        team.battingOrder.indexOf(draft.batter) !== team.battingIndex
          ? { batterIndex: team.battingIndex }
          : {}),
        batter: draft.batter ?? undefined,
        pitcher: draft.pitcher ?? undefined
      })
      next.generation++
    })
  }
  if (event.type === 'ROSTER' || event.type === 'OVERRIDE') {
    if (
      state.moreDraft != null ||
      (state.phase !== 'ready' && state.phase !== 'awaitingBatter')
    )
      return state
    return accepted(
      state,
      event.type === 'ROSTER' ? 'Set team roster' : 'Override game state',
      next => {
        if (event.type === 'ROSTER')
          applyRosterSave(next, event.draft, event.nextBatter, event.runners)
        else {
          const prepared = overrideActions(
            next.session,
            event.draft,
            (_state, action) => act(next, action)
          )
          if (prepared.error != null)
            throw new Refused([{ code: 'illegal', message: prepared.error }])
        }
        next.phase =
          next.session.awaitingBatter == null ? 'ready' : 'awaitingBatter'
        next.generation++
      }
    )
  }
  if (event.type === 'CLOSE_PLAY') {
    if (
      state.activeGesture === true ||
      (event.generation != null && event.generation !== state.generation) ||
      (event.revision != null &&
        event.revision !== state.correctionWindow?.revision) ||
      (event.sequence != null &&
        event.sequence !== state.session.meta.sequence) ||
      state.runnerAction != null ||
      state.session.homeQueue.length > 0 ||
      movingOn(state)
    )
      return state
    return closePlay(state)
  }
  if (event.type === 'END_HALF')
    return state.phase !== 'ready' || state.moreDraft != null
      ? state
      : accepted(state, 'End half inning', next => {
          act(next, { type: 'gameFlow', kind: 'endHalf', keepAtBat: true })
          next.motions = []
          next.pendingPlay = null
          next.generation++
          next.phase =
            next.session.awaitingBatter == null ? 'ready' : 'awaitingBatter'
        })
  if (state.phase !== 'ready') return state
  if (event.type === 'SWITCH_SIDE') {
    if (
      !canSwitchBatter(state.session) ||
      state.session.liveData.plays.currentPlay?.matchup.batSide.code ===
        event.side
    )
      return state
    return accepted(
      state,
      `Batter ${event.side === 'L' ? 'left' : 'right'} handed`,
      next => {
        act(next, { type: 'lineup', kind: 'batterSide', batSide: event.side })
      }
    )
  }
  if (event.type !== 'PITCH' || state.moreDraft != null) return state
  const labels = {
    ball: 'Ball',
    called: 'Called Strike',
    swing: 'Swing and Miss',
    foul: 'Foul Ball'
  }
  return accepted(state, labels[event.kind], next => {
    if (state.presentationEnabled === true)
      next.presentation = pitchPresentation(
        { ...state, session: withAutomaticOutsTaken(state.session) },
        event.kind
      )
    act(next, {
      type: 'pitch',
      call: ({ ball: 'B', called: 'C', swing: 'S', foul: 'F' } as const)[
        event.kind
      ]
    })
    settleRunners(next)
  })
}

/**
 * A runner has finished an answer's or an Undo's motion. The step the scorer
 * is on goes on as it is, unless the screen was waiting for him alone.
 */
function answerMoved(
  state: ScoringState,
  command: MotionCommand
): ScoringState {
  if (command.complete || command.generation !== state.generation) return state
  // Nothing but his motion has changed: the game keeps its identity, and what
  // is worked out from it stands.
  const arrived: ScoringState = {
    ...state,
    motions: state.motions.map(motion =>
      motion === command ? { ...motion, complete: true } : motion
    )
  }
  if (
    state.phase !== 'runnerMovement' ||
    state.runnerDraft != null ||
    state.presentation != null
  )
    return arrived
  const next = {
    ...snapshotOf(arrived),
    past: state.past,
    checkpoints: state.checkpoints
  }
  settleRunners(next)
  return next
}

/**
 * A runner the chain pushed answers. Back is one step; Safe and Out are the
 * hand drag's own steps for that runner, in a runner draft that Cancel
 * leaves for the pop-ups again, and one step once finished.
 */
function chainDecide(
  state: ScoringState,
  event: Extract<ScoringEvent, { type: 'CHAIN_DECIDE' }>
): ScoringState {
  const runner = state.runnerChain?.pushed.find(
    item => item.playerId === event.id
  )
  if (
    state.phase !== 'chainDecision' ||
    state.readOnly === true ||
    event.generation !== state.generation ||
    runner == null ||
    runner.decision != null
  )
    return state
  const name = state.session.gameData.players[event.id].fullName
  // A ground double play already stood its runners on the next base.
  const advanced = state.runnerChain!.dragged == null
  if (event.decision === 'back')
    return chainBackError(state, event.id) != null
      ? state
      : accepted(state, `Back ${name}`, next => {
          const chained = chainRunner(next, event.id)!
          chained.decision = 'back'
          if (advanced)
            chained.action =
              runner.to === 4
                ? {
                    type: 'runnerMovement',
                    runner: event.id,
                    to: '3B',
                    reason: 'Back'
                  }
                : {
                    type: 'runnerMovement',
                    runner: event.id,
                    to: destination(runner.from)
                  }
          enqueue(
            next,
            event.id,
            [chainPlace(runner.to), { ...BASES[runner.from] }],
            'answer'
          )
          next.phase = 'runnerMovement'
          settleRunners(next)
        })
  if (event.decision === 'out' && chainOutError(state, event.id) != null)
    return state
  // Safe keeps that advance: the runner headed home scores.
  if (event.decision === 'safe' && advanced)
    return accepted(state, `Safe ${name}`, next => {
      const chained = chainRunner(next, event.id)!
      chained.decision = 'safe'
      if (runner.to === 4)
        chained.action = {
          type: 'runnerMovement',
          runner: event.id,
          to: 'home'
        }
      next.phase = 'runnerMovement'
      settleRunners(next)
    })
  const proposed: ScoringState = {
    ...state,
    phase: 'runnerDecision',
    runnerAction: {
      playerId: event.id,
      from: runner.from,
      to: runner.to,
      origin:
        state.runnerChain!.origin ??
        (state.session.pending == null ? 'between' : 'current'),
      returnPhase: 'chainDecision'
    },
    runnerDraft: draftAt(state),
    checkpoints: checkpointsFor(state)
  }
  const decided = scoringReducer(proposed, {
    type: 'RUNNER_DECIDE',
    decision: event.decision
  })
  return decided === proposed ? state : decided
}

/**
 * The scoring screen's state around `scoringReducer`. An Undo tap that
 * reaches back past what was scored on this screen, into play saved before
 * it opened, is taken back through the saved game rather than the reducer.
 * Such taps wait here in order, and the screen takes each back one at a time
 * from the game as the taps before it left it (`SAVED_UNDONE`). So a tap
 * that comes before the screen has drawn the last one still takes exactly one
 * step, even where the history runs out.
 */
export interface ScoringScreenModel {
  scoring: ScoringState
  /** Successful overrides only: a refused attempt must leave its sheet open. */
  appliedOverrides?: number
  /** Settled attempts release the editor lock even when the draft was refused. */
  attemptedOverrides?: number
  /** Undo taps waiting to take back play saved before the screen opened. */
  savedUndos: number
  /** How many such taps have been taken back so far. */
  savedUndone: number
}

/** One tap into the saved game taken back: the game it left, if it could. */
export interface SavedUndone {
  type: 'SAVED_UNDONE'
  undone?: {
    session: ScoringSessionState
    log: ScoringState['log']
    following?: boolean
  }
}

export function scoringScreenModel(scoring: ScoringState): ScoringScreenModel {
  return { scoring, savedUndos: 0, savedUndone: 0 }
}

export function scoringScreenReducer(
  model: ScoringScreenModel,
  event: ScoringEvent | SavedUndone
): ScoringScreenModel {
  const { scoring } = model
  if (event.type === 'SAVED_UNDONE')
    return {
      scoring:
        event.undone == null
          ? scoring
          : enteredInning(
              scoring,
              event,
              scoringReducer(scoring, { type: 'RESET', ...event.undone })
            ),
      savedUndos: Math.max(0, model.savedUndos - 1),
      savedUndone: model.savedUndone + 1
    }
  if (
    event.type === 'UNDO' &&
    scoring.runnerDraft == null &&
    scoring.moreDraft == null &&
    scoring.past.length === 0 &&
    scoring.log.length > 0 &&
    scoring.readOnly !== true
  )
    return { ...model, savedUndos: model.savedUndos + 1 }
  const reduced = reduce(scoring, event)
  const next = enteredInning(scoring, event, drainDictation(reduced))
  return next === scoring && event.type !== 'OVERRIDE'
    ? model
    : {
        ...model,
        scoring: next,
        ...(event.type === 'OVERRIDE'
          ? {
              attemptedOverrides: (model.attemptedOverrides ?? 0) + 1,
              appliedOverrides:
                (model.appliedOverrides ?? 0) + (reduced !== scoring ? 1 : 0)
            }
          : {})
      }
}

/**
 * Applies a sentence's actions and draws them as one reel of beats: a pitch,
 * a hit, a throw, with the runners that go with each. Dictation and a
 * replay's stored steps both play through it, so both look as the taps would.
 */
function playSentence(
  edit: ScoringState,
  sentence: readonly ScoringAction[],
  presentationEnabled: boolean,
  options: { requireCurrentSetup?: boolean; replay?: boolean } = {}
): void {
  // A dictated picture waits for nobody. A correction of the game draws none:
  // whoever an answer or an Undo still moves runs on, as through a tapped one.
  const running = new Set(
    sentence.every(
      action => action.type === 'gameFlow' && action.kind === 'override'
    )
      ? edit.motions
          .filter(motion => motion.purpose === 'answer' && !motion.complete)
          .map(motion => motion.id)
      : []
  )
  edit.motions = answersDone(edit).motions
  const reel = new ReelBuilder(presentationEnabled)
  sentence.forEach((action, index) => {
    reel.before(edit, action, sentence.slice(index + 1))
    const known = new Set(edit.motions.map(motion => motion.id))
    act(edit, action, options)
    reel.after(edit.motions.filter(motion => !known.has(motion.id)))
    edit.motions = edit.motions.filter(motion => known.has(motion.id))
  })
  if (reel.homeRunKind != null)
    edit.celebration = {
      id: `${edit.generation}:${edit.session.meta.sequence}:home-run`,
      generation: edit.generation,
      kind: reel.homeRunKind
    }
  beginReel(edit, reel.finish(edit))
  settleRunners(edit)
  if (running.size === 0) return
  // The step went on as if they were there. The new generation has `accepted`
  // send each to the place the game now has for him.
  edit.motions = edit.motions.map(motion =>
    running.has(motion.id) ? { ...motion, complete: false } : motion
  )
  edit.generation++
}

/**
 * A replay's step: the actions as the scorer saved them, in order, with no
 * rewriting, no question and no setup check, as `replayPlays` applies them.
 * A step the game will not take leaves it as it was.
 */
function replayed(
  state: ScoringState,
  actions: readonly ScoringAction[]
): ScoringState {
  if (actions.length === 0) return state
  return accepted(state, '', edit => {
    playSentence(edit, actions, state.presentationEnabled === true, {
      requireCurrentSetup: false,
      replay: true
    })
  })
}

/** The steps a dictated sentence may land on: nothing drawn, nothing moving. */
const AT_REST: ReadonlyArray<ScoringState['phase']> = [
  'ready',
  'awaitingBatter',
  'correctionWindow'
]

/**
 * Whether the screen is at rest: on a step where a dictated sentence may land,
 * with nothing being drafted and nothing animating.
 */
export function atRest(state: ScoringState): boolean {
  return (
    AT_REST.includes(state.phase) &&
    state.runnerDraft == null &&
    state.moreDraft == null &&
    state.presentation == null &&
    state.reel == null
  )
}

/**
 * Why a dictated action is refused when it corrects the outs of a half that is
 * over: the last thing scored is a play that made the third out, which ends
 * its half by itself, or the end of the half, by button or by voice. The outs
 * would be set in the new half. Once that has been played, corrected or given
 * its extra-innings runner, it is the half meant; a lineup change between the
 * halves is none of these. Nor is a half that this sentence ended (`earlier`)
 * the one it corrects. Zero outs is what the new half has, so it changes
 * nothing there, and an override that names its inning or half says which it
 * means.
 */
function correctsEndedHalf(
  session: GameState,
  action: ScoringAction,
  log: readonly ScoringAction[],
  earlier: readonly ScoringAction[]
): string | undefined {
  if (
    action.type !== 'gameFlow' ||
    action.kind !== 'override' ||
    action.outs == null ||
    action.outs === 0 ||
    action.inning != null ||
    action.top != null ||
    session.final
  )
    return undefined
  const scored = [...log, ...earlier].findLast(
    ({ type, ...rest }) =>
      type !== 'lineup' && !('kind' in rest && rest.kind === 'closePlay')
  )
  if (scored?.type === 'gameFlow')
    return scored.kind === 'endHalf' && !earlier.includes(scored)
      ? lstrings.dictation_half_ended
      : undefined
  const { plays } = upcoming(session).state.liveData
  return scored != null &&
    (plays.allPlays.at(-1)?.count.outs ?? 0) >= 3 &&
    (plays.currentPlay == null || !atBatUnderWay(plays.currentPlay))
    ? lstrings.dictation_half_over
    : undefined
}

/**
 * A dictated override with the batter's place in the order filled in, when
 * the batter up is in it twice and is not at his first place: an override
 * that names no batter keeps the one who is up, and the engine would take
 * him at the first. The Set Outs button names the place too.
 */
function atBattersPlace<A extends ScoringAction>(
  session: GameState,
  action: A
): A {
  if (
    action.type !== 'gameFlow' ||
    action.kind !== 'override' ||
    action.batter != null ||
    action.batterIndex != null
  )
    return action
  const { state } = upcoming(session)
  const { linescore, boxscore } = state.liveData
  if (
    (action.inning ?? linescore.currentInning) !== linescore.currentInning ||
    (action.top ?? linescore.isTopInning) !== linescore.isTopInning
  )
    return action
  const { battingOrder, battingIndex } = boxscore.teams[battingSide(state)]
  const batter = linescore.offense.batter?.id
  return batter == null ||
    battingOrder[battingIndex] !== batter ||
    battingOrder.indexOf(batter) === battingIndex
    ? action
    : { ...action, batterIndex: battingIndex }
}

/**
 * A dictated sentence. It is one edit: every action applies, as one entry in
 * Undo labelled with what was said, or none does and the reason is kept for
 * the screen. At a setup boundary the valid prior-half prefix finishes,
 * while rejected next-half actions are omitted from the saved log.
 */
function dictated(
  state: ScoringState,
  event: {
    transcript: string
    actions: readonly ScoringAction[]
    acceptedLineup?: string | null
    /** The whole sentence an answer came to: not asked about again. */
    answered?: boolean
    /** What the sentence left out after the third out, said before. */
    note?: string
  }
): ScoringState {
  const { transcript } = event
  if (event.actions.length === 0) return state
  // A sentence names fielders by player: a stand-in is only ever tapped.
  const said = event.actions.filter(namesFieldersById)
  if (said.length < event.actions.length)
    return {
      ...state,
      dictationQuestion: undefined,
      dictation: {
        transcript,
        problem: {
          code: 'malformed',
          message: 'A dictated play names its fielders by player'
        }
      }
    }
  if (
    state.readOnly !== true &&
    state.session.pending == null &&
    !awaitingResult(state.session) &&
    !['lineup', 'gameFlow'].includes(event.actions[0].type)
  ) {
    const problem = currentSetupError(state.session, event.acceptedLineup)
    if (problem != null)
      return {
        ...state,
        dictationQuestion: undefined,
        dictation: { transcript, problem: { code: 'notNow', message: problem } }
      }
  }
  // What was left to be assumed is filled in, a steal is the runner's on the
  // base before the one taken, and runners who move together go lead runner
  // first, however they were said.
  const defaults = sentenceDefaults(state.session, said, transcript)
  // What the third out left out is told the scorer with the sentence, once
  // it is played, however long it waits for a reel or an answer.
  const note =
    defaults.leftOut.length > 0
      ? `Left out after the third out: ${defaults.leftOut.join('; ')}`
      : event.note
  const between = settleBetween(
    state.session,
    leadRunnersFirst(
      state.session,
      stealsByBase(state.session, defaults.actions, transcript)
    ),
    transcript
  )
  const { actions } = between
  const { dictation: _last, dictationQuestion: _asked, ...current } = state
  const refused = (message: string): ScoringState => ({
    ...current,
    dictation: { transcript, problem: { code: 'notNow', message } }
  })
  // `act` throws before it reaches the rules engine here, so a dry run
  // cannot see it.
  if (state.readOnly === true) return refused('Scoring is read-only')
  // The last sentence is still being shown. The game already holds it, so
  // this one was spoken about the game as it is: it waits its turn.
  if (state.reel != null)
    return {
      ...state,
      queuedDictation: [
        ...(state.queuedDictation ?? []),
        {
          transcript,
          actions: [...actions],
          acceptedLineup: event.acceptedLineup,
          ...(note == null ? {} : { note })
        }
      ]
    }
  if (!atRest(state))
    return refused('Finish what is on screen, then say it again')
  // What the sentence leaves the screen unable to settle is asked first.
  const asked = sentenceQuestion(
    state.session,
    transcript,
    actions,
    event.answered === true
  )
  if (asked != null)
    return {
      ...current,
      dictationQuestion: {
        transcript,
        acceptedLineup: event.acceptedLineup,
        ...(note == null ? {} : { note }),
        ...asked
      }
    }
  // What a first play needs answered before the rest of the sentence.
  if (between.question != null)
    return {
      ...current,
      dictationQuestion: {
        transcript,
        acceptedLineup: event.acceptedLineup,
        ...(note == null ? {} : { note }),
        ...between.question
      }
    }
  let game = state.session
  const prefix: Array<(typeof actions)[number]> = []
  let setupProblem: Problem | undefined
  for (const [index, spoken] of actions.entries()) {
    const action = atBattersPlace(game, spoken)
    const over = correctsEndedHalf(game, action, state.log, prefix)
    if (over != null) return refused(over)
    const applied = applyAction(game, action, {
      requireCurrentSetup: true,
      acceptedLineup: event.acceptedLineup
    })
    if (applied.problems.length > 0) {
      const problem = applied.problems[0]
      if (
        index > 0 &&
        problem.code === 'notNow' &&
        /^(Missing pitcher|No players in lineup|Accept the current batting lineup|Answer the game's rule choices)/.test(
          problem.message
        )
      ) {
        setupProblem = problem
        break
      }
      return {
        ...current,
        dictation: { transcript, problem }
      }
    }
    game = applied.state
    prefix.push(action)
  }
  // Whatever the play is left waiting on is finished, or asked.
  const done = completeSentence(state.session, prefix, transcript)
  if ('question' in done)
    return {
      ...current,
      dictationQuestion: {
        transcript,
        acceptedLineup: event.acceptedLineup,
        ...(note == null ? {} : { note }),
        ...done.question
      }
    }
  const sentence = done.actions
  const next = accepted(current, transcript, edit => {
    playSentence(edit, sentence, state.presentationEnabled === true)
  })
  // The dry run and `act` consult the same rules, so this is only a guard.
  if (next === current) return refused('The game would not take that')
  return {
    ...next,
    dictation: {
      transcript,
      ...(setupProblem == null ? {} : { problem: setupProblem }),
      ...(note == null ? {} : { note })
    }
  }
}
