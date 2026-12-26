import type {
  PitchAction,
  RunnerMovementAction
} from '../../common/scoring/actions'
import {
  previousRunnerError,
  runnerDecisionError as gameRunnerError
} from '../../common/scoring/rules'
import { act } from './scoringFlow'
import { chainPlace } from './scoringMotion'
import { baseIds } from './scoringSelectors'
import type {
  MotionCommand,
  ScoringPhase,
  ScoringSessionState,
  ScoringSnapshot,
  ScoringState
} from './scoringTypes'

/**
 * Runners who move together: a runner dragged one base toward a base another
 * runner holds pushes him on toward the next, and so on down the chain of
 * occupied bases. Each pushed runner then answers Safe, Out or Back, and the
 * whole chain is applied to the game at once, lead runner first, when the last
 * of them has answered.
 */
export interface ChainRunner {
  playerId: number
  /** 1..3 (or the base a ground advance left). */
  from: number
  /** from + 1; 4 is home. */
  to: number
  decision?: 'safe' | 'out' | 'back'
  /** Order in which the scorekeeper chose the movements. */
  answerOrder?: number
  /** The movement this answer comes to, applied when its destination is clear. */
  action?: RunnerMovementAction
  /** The runner who first identified this error, in answer order. */
  errorGroup?: number
}
export interface RunnerChain {
  /** The phase the drag began in, even if a later pitch awarded a walk. */
  origin?: 'current' | 'between'
  /** The runner whose drag pushed the others; absent for a ground double play. */
  dragged?: ChainRunner
  /** Lead runner last: the order the chain was pushed in. */
  pushed: ChainRunner[]
  /** Event count when this chain first reserved a between-pitches advance. */
  reservationStart?: number
  /** Most recently answered error since the last pitch. */
  lastErrorRunner?: number
}

/** The steps a drag may open a chain from: between pitches, or a decided play. */
const CHAIN_PHASES: readonly ScoringPhase[] = ['ready', 'correctionWindow']

/** Whether a forward drag in this state pushes the runners in the way. */
export function chainAllowed(
  state: Pick<ScoringSnapshot, 'phase' | 'runnerChain' | 'runnerDraft'>
): boolean {
  return (
    CHAIN_PHASES.includes(state.phase) &&
    state.runnerChain == null &&
    state.runnerDraft == null
  )
}

/**
 * The runners a one-base drag from `from` pushes: each runner on the
 * consecutive occupied bases from `from + 1` upward, nearest first.
 */
export function chainAhead(
  session: ScoringSessionState,
  from: number
): ChainRunner[] {
  const bases = baseIds(session)
  const pushed: ChainRunner[] = []
  if (from < 1) return pushed
  for (let base = from + 1; base <= 3; base++) {
    const id = bases[base - 1]
    if (id == null) break
    pushed.push({ playerId: id, from: base, to: base + 1 })
  }
  return pushed
}

/** Every runner of the chain, the dragged runner first and the lead last. */
export function chainRunners(chain: RunnerChain): ChainRunner[] {
  return [...(chain.dragged == null ? [] : [chain.dragged]), ...chain.pushed]
}

/** The game as the runners of `cleared` would leave it: off their bases. */
function withoutRunners(
  session: ScoringSessionState,
  cleared: readonly number[]
): ScoringSessionState {
  const offense = session.liveData.linescore.offense
  const keep = <T extends { id: number } | null>(ref: T): T | null =>
    ref != null && cleared.includes(ref.id) ? null : ref
  return {
    ...session,
    liveData: {
      ...session.liveData,
      linescore: {
        ...session.liveData.linescore,
        offense: {
          ...offense,
          first: keep(offense.first),
          second: keep(offense.second),
          third: keep(offense.third)
        }
      }
    }
  }
}

/**
 * Why `playerId` may not be safe at `to`, answered as if every runner the
 * chain pushes had moved on. With a chain open, the runners in it who have
 * not gone Back are off their bases; for a drag that would open one, the
 * runners it pushes are. Anything else is the library's own answer.
 */
export function chainDropError(
  state: Pick<
    ScoringSnapshot,
    'phase' | 'runnerChain' | 'runnerDraft' | 'session' | 'pendingPlay'
  >,
  playerId: number,
  to: number
): string | undefined {
  const session = state.session
  const from = baseIds(session).indexOf(playerId) + 1
  const move = { playerId, from, to }
  const chain = state.runnerChain
  if (chain != null) {
    const runners = chainRunners(chain)
    if (!runners.some(runner => runner.playerId === playerId))
      return gameRunnerError(session, move)
    const cleared = runners
      .filter(
        runner => runner.playerId !== playerId && runner.decision !== 'back'
      )
      .map(runner => runner.playerId)
    return gameRunnerError(withoutRunners(session, cleared), move)
  }
  const pushed =
    chainAllowed(state) && from > 0 && to === from + 1
      ? chainAhead(session, from)
      : []
  return gameRunnerError(
    withoutRunners(
      session,
      pushed.map(runner => runner.playerId)
    ),
    move
  )
}

/**
 * Why the pushed runner `playerId` may not go back to the base he left. The
 * runner behind him is the runner of this play headed to that base: with
 * nobody headed there he may go back at once; otherwise only once that
 * runner is out, so no two runners share a base.
 */
export function chainBackError(
  state: Pick<ScoringSnapshot, 'runnerChain'>,
  playerId: number
): string | undefined {
  const chain = state.runnerChain
  const runner = chain?.pushed.find(item => item.playerId === playerId)
  if (chain == null || runner == null) return 'Runner unavailable'
  const behind = chainRunners(chain).find(
    item => item !== runner && item.to === runner.from
  )
  if (behind == null || behind.decision === 'out') return undefined
  return 'He can go back only once the runner behind him is out.'
}

/**
 * Why the chain runner `playerId` may not be called out yet. A ground double
 * play's runner headed home is decided first, as the game decides a lead
 * runner headed home before any other runner of the play.
 */
export function chainOutError(
  state: Pick<ScoringSnapshot, 'runnerChain'>,
  playerId: number
): string | undefined {
  const chain = state.runnerChain
  if (chain == null || chain.dragged != null) return undefined
  const runner = chain.pushed.find(item => item.playerId === playerId)
  const home = chain.pushed.find(item => item.to === 4)
  if (runner == null || home == null || runner === home) return undefined
  return home.decision == null
    ? 'Decide the runner headed home first'
    : undefined
}

/** The chain's runner `playerId`, when a chain is open and he is in it. */
export function chainRunner(
  state: Pick<ScoringSnapshot, 'runnerChain'>,
  playerId: number
): ChainRunner | undefined {
  const chain = state.runnerChain
  if (chain == null) return undefined
  return chainRunners(chain).find(runner => runner.playerId === playerId)
}

/**
 * Stores the movement a chain runner's answer comes to, instead of applying
 * it: the chain applies them all at once. False when the runner the screen
 * is deciding is not in an open chain, and the caller acts it as usual.
 */
export function deferToChain(
  state: ScoringSnapshot,
  decision: 'safe' | 'out',
  action: RunnerMovementAction
): boolean {
  const playerId = state.runnerAction?.playerId
  const runner = playerId == null ? undefined : chainRunner(state, playerId)
  if (runner == null) return false
  if (
    (action.reason === 'Wild Pitch' || action.reason === 'Passed Ball') &&
    state.session.recentPitch != null
  )
    action.pitchReference = { ...state.session.recentPitch }
  if (action.error != null) {
    runner.errorGroup ??= runner.playerId
    state.runnerChain!.lastErrorRunner = runner.playerId
  }
  runner.answerOrder = chainRunners(state.runnerChain!).filter(
    item => item.decision != null
  ).length
  runner.decision = decision
  runner.action = action
  return true
}

/** Reserve the answered events that cannot move their runners until a base is free. */
export function chainAdvancesBeforePitch(
  state: ScoringState
): PitchAction['beforeAdvances'] {
  const chain = state.runnerChain
  const play = state.session.liveData.plays.currentPlay
  if (chain == null || play == null) return
  const reserved = play.source.teamstation.chainErrors
  const groups = new Map<
    number,
    NonNullable<PitchAction['beforeAdvances']>[number]
  >()
  const runners = chainRunners(chain).sort(
    (a, b) => (a.answerOrder ?? 0) - (b.answerOrder ?? 0)
  )
  for (const runner of runners) {
    const { action, errorGroup } = runner
    if (action == null || action.out === true) continue
    const reason = action.reason
    if (
      reason !== 'Fielding Error' &&
      reason !== 'Throwing Error' &&
      reason !== 'Steal' &&
      reason !== 'Defensive Indifference' &&
      reason !== 'Other'
    )
      continue
    if (
      reserved?.some(
        group =>
          chain.reservationStart != null &&
          group.chainStart === chain.reservationStart &&
          group.runners.includes(runner.playerId)
      ) === true
    )
      continue
    chain.reservationStart ??= play.playEvents.length
    const key = errorGroup ?? runner.playerId
    const group = groups.get(key)
    if (group == null)
      groups.set(key, {
        chainStart: chain.reservationStart,
        reason,
        error: action.error,
        event: action.errorEvent,
        runners: [runner.playerId]
      })
    else group.runners.push(runner.playerId)
  }
  return groups.size === 0 ? undefined : [...groups.values()]
}

/** Runners who already picked the preceding batter's pitch before this next pitch. */
export function retainPitchFor(state: ScoringState): number[] | undefined {
  const ref = state.session.recentPitch
  if (
    state.runnerChain == null ||
    ref == null ||
    ref.atBatIndex ===
      state.session.liveData.plays.currentPlay?.about.atBatIndex
  )
    return
  const runners = chainRunners(state.runnerChain).filter(
    ({ action }) =>
      action?.pitchReference?.atBatIndex === ref.atBatIndex &&
      action.pitchReference.index === ref.index
  )
  return runners.length === 0
    ? undefined
    : runners.map(runner => runner.playerId)
}

/** The outs once the chain's answered Outs are counted. */
function chainOuts(state: ScoringSnapshot, chain: RunnerChain): number {
  return (
    state.session.liveData.linescore.outs +
    chainRunners(chain).filter(runner => runner.action?.out === true).length
  )
}

/**
 * Whether the chain is answered: every runner has answered, or the Outs
 * answered so far make the third out, which ends it with the rest unasked.
 */
export function chainAnswered(
  state: ScoringSnapshot,
  chain: RunnerChain
): boolean {
  return (
    (chain.dragged == null || chain.dragged.decision != null) &&
    (chain.pushed.every(runner => runner.decision != null) ||
      chainOuts(state, chain) >= 3)
  )
}

/**
 * Applies every stored movement of the chain, lead runner first, so each
 * Safe lands on a base already left, and stops at the third out as the
 * library stops a relay. Runners who did not answer stay on their bases.
 */
export function commitChain(state: ScoringState): void {
  const chain = state.runnerChain
  if (chain == null) return
  delete state.runnerChain
  applyChainMoves(state, chain)
}

/** Score answered outs before every pitch. Before an award or a third strike,
 * also settle advances whose destinations are already clear. */
export function applyBeforeChainPitch(
  state: ScoringState,
  terminal: boolean
): void {
  const chain = state.runnerChain
  if (chain == null) return
  applyChainMoves(state, chain, terminal ? 'available' : 'outs')
}

function applyChainMoves(
  state: ScoringState,
  chain: RunnerChain,
  beforePitch?: 'available' | 'outs'
): void {
  const appliedMoves: ChainRunner[] = []
  const answered = state.motions.filter(motion => motion.purpose === 'answer')
  for (const runner of chainRunners(chain).reverse()) {
    if (state.session.liveData.linescore.outs >= 3) break
    const movement = runner.action
    if (movement == null) continue
    if (
      beforePitch != null &&
      movement.out !== true &&
      (beforePitch === 'outs' ||
        (runner.to < 4 && baseIds(state.session)[runner.to - 1] != null))
    )
      continue
    const group = runner.errorGroup
    const reserved =
      state.session.liveData.plays.currentPlay?.source.teamstation.chainErrors?.find(
        event =>
          chain.reservationStart != null &&
          event.chainStart === chain.reservationStart &&
          event.runners.includes(runner.playerId) &&
          event.reason === movement.reason &&
          event.error === movement.error
      )
    const joined = reserved?.event ?? movement.errorEvent
    let action = movement
    if (joined != null) {
      if (movement.error == null) action = { ...movement, advanceEvent: joined }
      else {
        const latest = previousRunnerError(
          state.session,
          movement.reason,
          movement.error
        )
        action = {
          ...movement,
          errorEvent: joined,
          ...(reserved == null && latest !== joined
            ? { earlierError: true }
            : {})
        }
      }
    }
    if (chain.origin === 'between' && state.session.pending != null)
      action = { ...action, betweenPitches: true }
    const applied = act(state, action)
    appliedMoves.push(runner)
    delete runner.action
    if (applied.transitions.some(transition => transition.type === 'halfEnded'))
      break
    if (group != null) {
      const event =
        state.session.liveData.plays.currentPlay?.runners.at(-1)?.details
          .playIndex
      for (const other of chainRunners(chain))
        if (other.errorGroup === group && other.action != null)
          other.action.errorEvent = event
    }
  }
  alignChainMotions(state, appliedMoves, answered)
}

/**
 * The field already showed each answered runner at the destination or off the
 * field, or his own answer's motion is taking him there: he keeps that one,
 * running or finished, so nobody walks or runs twice. A runner safe at home
 * goes on from the plate.
 */
function alignChainMotions(
  state: ScoringState,
  moves: ChainRunner[],
  answered: MotionCommand[]
): void {
  const own = answered.filter(motion =>
    moves.some(
      runner =>
        runner.playerId === motion.playerId &&
        (runner.decision !== 'safe' || runner.to < 4)
    )
  )
  const kept = moves.filter(
    runner =>
      runner.decision === 'out' ||
      own.some(motion => motion.playerId === runner.playerId)
  )
  state.motions = [
    ...state.motions.filter(
      motion => !kept.some(runner => runner.playerId === motion.playerId)
    ),
    ...own
  ]
  for (const motion of state.motions) {
    if (motion.complete) continue
    const runner = moves.find(
      item => item.playerId === motion.playerId && item.decision === 'safe'
    )
    if (runner != null) motion.waypoints[0] = chainPlace(runner.to)
  }
}
