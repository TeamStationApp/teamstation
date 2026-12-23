import type { PlanColumnCell } from '../../common/gamePlan'
import type { Problem, ScoringAction } from '../../common/scoring/actions'
import type { StagedRunner } from '../../common/scoring/rosterCommands'
import type { HomeRunKind, Override } from '../../common/scoring/rules'
import type {
  BatSide,
  FielderRef,
  GamePlayer,
  GameSide,
  GameState,
  GameTeam,
  Side as GameSideName
} from '../../common/scoring/state'
import type { GroundPoint } from '../field/fieldModel'
import type { DoublePlayKind } from './doublePlay'
import type { MoreAction, MoreInput } from './moreActions'
import type { RunnerChain } from './runnerChain'
import type { ContactKind, Outcome } from './scoringContract'
import type { PresentationSequence } from './scoringPresentation'

export {
  ALL_POSITIONS,
  isPosition,
  POSITIONS,
  positionsFor
} from '../../common/scoring/state'
export type {
  BatSide,
  FielderRef,
  Movement,
  Position,
  Side
} from '../../common/scoring/state'

/**
 * The game the screen shows is the scoring library's: it changes only by the
 * library applying an action, never by anything the screen draws or times.
 */
export type ScoringSessionState = GameState
export type ScoringPlayer = GamePlayer
export type ScoringTeam = GameTeam
export type ScoringSide = GameSide
export interface OverrideDraft extends Override {
  /** Staged bench player replacing the selected batter on Apply. */
  pinchHitter?: number
}

export type ScoringPhase =
  | 'ready'
  | 'errorCredit'
  | 'awaitingBatter'
  | 'locateFielder'
  | 'locateLanding'
  | 'trajectory'
  | 'runnerMovement'
  | 'homeDecision'
  | 'resolveBatter'
  | 'fieldersChoice'
  | 'chooseThrower'
  | 'chooseDefender'
  | 'runnerDecision'
  | 'runnerReason'
  | 'runnerError'
  | 'runnerErrorReuse'
  | 'runnerPitch'
  | 'runnerPitchType'
  | 'correctionWindow'
  /** The runners a drag pushed each answer Safe, Out or Back. */
  | 'chainDecision'
  /**
   * A Caught out with several runners on: the scorer drags the defender who
   * tagged a base to it, and the runner there is doubled off.
   */
  | 'tagBase'
/**
 * The ball in play as the screen draws it: the outcome the scorer chose, where
 * the ball went, who fielded it and holds it now, and where the batter-runner
 * stands. Who went where, and what is still to be decided, is the game's.
 */
export interface PendingPlay {
  fieldersChoice?: {
    route: Array<{ id: FielderRef; point: GroundPoint }>
    runners: Array<{
      playerId: number
      from: number
      to: number
      decision?: 'safe' | 'out'
      putout?: number
    }>
    calls: number[]
    choosingPutout?: number
  }
  contactKind?: ContactKind
  homeRunKind?: HomeRunKind
  /** Where the batting team has a home-run limit: the scorer said which kind. */
  homeRunKindConfirmed?: true
  /** A home run over the fence past the limit: the scorer confirmed the out. */
  overLimitConfirmed?: true
  landingHeight?: number
  /**
   * Where a ball off the wall comes to after meeting the fence in the air,
   * for the fielder to play.
   */
  carom?: GroundPoint
  ballHolder?: FielderRef
  ballLocation?: GroundPoint
  batterPoint?: GroundPoint
  outcome:
    | Outcome
    | 'Walk'
    | 'Strikeout'
    | 'Balk'
    | 'Illegal Pitch'
    | 'Batter Out — Other'
    | 'Dropped Third Strike'
    | 'Manual placement'
  /** Who fielded it: a player, or a stand-in at an empty position. */
  fielder?: FielderRef
  /**
   * The Double Play this ball in play was started from, in Swing or Bunt;
   * `throws` the relay has drawn so far, and `chained` once its relay is
   * over and the runners it left were asked; `doubled` once a Caught out
   * has begun putting out the runner who did not tag.
   */
  doublePlay?: {
    kind: DoublePlayKind
    throws?: number
    chained?: boolean
    doubled?: boolean
  }
  location?: GroundPoint
  angle?: number
  trajectoryAccepted: boolean
}
export interface MotionCommand {
  /**
   * `answer` is a runner called Out or sent Back by his answer, or coming
   * back when an Undo takes that or a double play back. The answer is already
   * stored, so the screen asks its next question while he moves.
   */
  purpose?: 'approachFirst' | 'answer'
  /**
   * A runner waiting for a later beat of a dictated sentence: drawn at his
   * first point, not moved, until his beat starts and replaces this.
   */
  held?: boolean
  /**
   * A runner the game has no place for any more (an override took him off),
   * on his way to the dugout: no step waits for him.
   */
  leaving?: boolean
  id: string
  generation: number
  playerId: number
  waypoints: GroundPoint[]
  complete: boolean
}
export interface RunnerAction {
  defensiveRoute?: Array<{ id: FielderRef; point: GroundPoint }>
  purpose?:
    | 'batterRetirement'
    | 'errorAttribution'
    | 'droppedThirdStrike'
    | 'fieldersChoice'
  runnerPoint?: GroundPoint
  playerId: number
  from: number
  to: number
  origin: 'current' | 'between'
  returnPhase: ScoringPhase
  decision?: 'safe' | 'out'
  reason?: string
  error?: FielderRef
  errorEvent?: number
  thrower?: FielderRef
  throwerPoint?: GroundPoint
  defender?: FielderRef
  defenderPoint?: GroundPoint
  /** The throw under way retires him on arrival: an Out at First. */
  throwOut?: boolean
}
/** How long the scorekeeper has to move another runner before the play closes. */
export const CORRECTION_WINDOW_MS = 5000
export interface CorrectionWindow {
  remainingMs: number
  revision: number
}
export interface HomeRunCelebration {
  id: string
  generation: number
  kind: HomeRunKind
}
export interface ScoringSnapshot {
  /**
   * A replay watching the game rather than a scorer scoring it: nothing is
   * prompted and nothing is applied but the stored actions it is given.
   */
  watching?: boolean
  celebration?: HomeRunCelebration | null
  presentationEnabled?: boolean
  presentation?: PresentationSequence | null

  moreDraft?: ScoringDraft & { action: MoreAction }

  activeGesture?: boolean
  runnerDraft?: ScoringDraft
  /** Runners a drag moved together, each still to answer or applied at once. */
  runnerChain?: RunnerChain

  motions: MotionCommand[]
  /**
   * The fielders a double play moved run to their places in this state from
   * where they are drawn: it has just closed, or an Undo reopened it or took
   * its relay back. The next accepted step drops it.
   */
  fieldersReturn?: boolean
  runnerAction: RunnerAction | null
  correctionWindow: CorrectionWindow | null
  session: ScoringSessionState
  phase: ScoringPhase
  pendingPlay: PendingPlay | null
  /** Every action applied to the game, in order: what the session saves. */
  log: ScoringAction[]
  generation: number
  /** The server refused this game's changes: nothing more is scored. */
  readOnly?: boolean
  /**
   * The last utterance dictated, and why it was refused when it was. Cleared
   * at each utterance and by Undo, so it never describes an older sentence.
   */
  dictation?: {
    transcript: string
    problem?: Problem
    /** What the sentence left out, told the scorer beside it. */
    note?: string
  }
  /**
   * The beats of a dictated sentence still to play, first first. Present from
   * the moment the sentence is accepted until its last picture and motion end.
   */
  reel?: Beat[]
  /** Sentences that came back while a reel played, applied when it ends. */
  queuedDictation?: Array<{
    transcript: string
    actions: ScoringAction[]
    acceptedLineup?: string | null
    note?: string
  }>
  /**
   * What a dictated sentence left open that only the scorer can answer. The
   * sentence is not applied until it is answered.
   */
  dictationQuestion?: DictationQuestion
  /**
   * The inning the game last entered on this screen, and a count that only
   * goes up: each time an event scored here leaves the game in another
   * inning (an inning's end, an Undo back across one, the Override editor),
   * the screen downloads that inning's plan column (`usePlanInnings`). It is
   * not the screen's to restore: an Undo or a reset keeps it, so the count
   * never repeats.
   */
  inningStart?: InningStart
}
/** One inning entered on this screen, numbered by `id`. */
export interface InningStart {
  inning: number
  id: number
}
/**
 * A question the screen asks about a dictated sentence: one answer among
 * `options`, or any of the `pick` choices, each carrying the whole sentence
 * it comes to.
 */
export interface DictationQuestion {
  transcript: string
  acceptedLineup?: string | null
  /** What the sentence left out after the third out, told once answered. */
  note?: string
  question: string
  options?: Array<{ label: string; actions: ScoringAction[] }>
  pick?: {
    choices: Array<{ label: string; actions: ScoringAction[] }>
    /** The sentence the picked choices join. */
    before: ScoringAction[]
    /** What picking nobody comes to, after `before`. */
    none: ScoringAction[]
    /** The rest of the sentence, after the picks. */
    after?: ScoringAction[]
  }
}
/**
 * One step of a dictated sentence's animation: at most one picture — a pitch,
 * a hit or a throw — the runner motions that run with it, and whether it may
 * start as soon as the picture before it ends or only once nothing moves.
 */
export interface Beat {
  presentation?: PresentationSequence
  motions: MotionCommand[]
  after: 'presentation' | 'motions'
  /**
   * A batter this beat's hit runs out toward first, and where it leaves him:
   * when the beat starts he is there, and his motions that would leave from
   * the plate leave from there. He waits there, `held`, only while a later
   * beat of the reel goes on with him.
   */
  runFrom?: { playerId: number; point: GroundPoint; held: boolean }
}
/**
 * The screen without the game: the step, what is drawn, the drafts. It is
 * what an Undo restores beside the game, which is rebuilt from the log. The
 * inning last entered is not the screen's, and stays as it is.
 */
export type ScoringScreenState = Omit<
  ScoringSnapshot,
  'session' | 'log' | 'inningStart'
>

/**
 * Where a runner or More draft began: the Undo history's length, the log's
 * length, and the screen. Cancelling it goes back there.
 */
export interface ScoringDraft {
  historyLength: number
  logLength: number
  screen: ScoringScreenState
}

/**
 * One step Undo can take back: its label, how long the log was before it,
 * and the screen as it was. The game itself is not kept per step.
 */
export interface HistoryEntry {
  label: string
  logLength: number
  screen: ScoringScreenState
}

/**
 * The game as a plate appearance opened, and the log's length then. Only the
 * first checkpoint, every tenth and the newest two hold a copy of the game
 * (`session`); the others are null, and are rebuilt from the nearest earlier
 * copy by replaying the log.
 */
export interface GameCheckpoint {
  logLength: number
  /** Which plate appearance: the number of plays the game had finished. */
  appearance: number
  session: ScoringSessionState | null
}

export interface ScoringState extends ScoringSnapshot {
  past: HistoryEntry[]
  checkpoints: GameCheckpoint[]
}
export type ScoringEvent =
  | { type: 'CELEBRATION_DONE'; id: string; generation: number }
  | {
      type: 'LANDING'
      point: GroundPoint
      generation: number
      landingHeight?: number
    }
  /** The kind of a home run where the batting team has a limit. */
  | { type: 'HOME_RUN_KIND'; kind: HomeRunKind; generation: number }
  /** A home run over the fence past the limit, its out confirmed. */
  | { type: 'HOME_RUN_OVER_LIMIT'; generation: number }
  /** A home-run sheet's close: back to before Home Run was chosen. */
  | { type: 'HOME_RUN_CANCEL'; generation: number }
  | { type: 'ERROR_CREDIT'; id: FielderRef; generation: number }
  | { type: 'ERROR_CANCEL' }
  | { type: 'PRESENTATION_CONTACT'; id: string; generation: number }
  | {
      type: 'PRESENTATION_DONE'
      id: string
      generation: number
      stage: PresentationSequence['stage']
    }
  | { type: 'MORE'; input: MoreInput }
  | { type: 'GESTURE'; active: boolean }
  | { type: 'MOTION_DONE'; id: string; generation: number }
  | {
      type: 'TIMER_TICK'
      elapsedMs: number
      generation: number
      revision: number
    }
  | { type: 'HOME'; decision: 'safe' | 'out' | 'back' }
  | {
      type: 'RUNNER_DROP'
      id: number
      to: number
      decision: 'safe' | 'out'
      generation: number
    }
  | { type: 'CHOICE_CANCEL'; generation: number }
  /** A runner the chain pushed answers Safe, Out or Back. */
  | {
      type: 'CHAIN_DECIDE'
      id: number
      decision: 'safe' | 'out' | 'back'
      generation: number
    }
  /** In `tagBase`, the defender the scorer dragged onto the base he tagged. */
  | {
      type: 'TAG_BASE'
      id: FielderRef
      point: GroundPoint
      generation: number
    }
  | { type: 'RUNNER_PROPOSE'; id: number; to: number }
  | { type: 'RUNNER_DECIDE'; decision: 'safe' | 'out' }
  | {
      type: 'CHOICE_DECIDE'
      id: number
      decision: 'safe' | 'out'
      putout?: number
      generation: number
    }
  | { type: 'RUNNER_REASON'; reason: string }
  | { type: 'RUNNER_ERROR'; id: FielderRef; generation: number }
  | { type: 'RUNNER_ERROR_REUSE'; reuse: boolean }
  | { type: 'RUNNER_PITCH'; addBall: boolean }
  | { type: 'RUNNER_PITCH_NEW' }
  | { type: 'RUNNER_PITCH_KIND'; kind: 'ball' | 'called' | 'swing' }
  | { type: 'CANCEL_RUNNER' }
  | { type: 'RUNNER_CANCEL' }
  | {
      type: 'THROWER'
      id: FielderRef
      point: GroundPoint
      generation: number
    }
  | {
      type: 'DEFENDER'
      id?: FielderRef
      point?: GroundPoint
      runnerPoint?: GroundPoint
      generation: number
    }
  | { type: 'OUTCOME'; outcome: Outcome; contactKind?: ContactKind }
  /** A Double Play row of Swing in Play's or Bunt in Play's menu. */
  | { type: 'DOUBLE_PLAY'; kind: DoublePlayKind; contactKind: ContactKind }
  | {
      type: 'FIELDER'
      id: FielderRef
      point: GroundPoint
      landingHeight?: number
      generation: number
    }
  | {
      type: 'TRAJECTORY'
      angle: number
      generation: number
      /**
       * The scorer set this angle himself: a drag turned it, or he accepted
       * it off where the control started.
       */
      dragged?: boolean
    }
  | {
      type: 'ROSTER'
      draft: ScoringSessionState
      nextBatter?: number
      /** Pinch runners who keep the batting order, put on after the setup. */
      runners?: readonly StagedRunner[]
    }
  | { type: 'OVERRIDE'; draft: OverrideDraft }
  | { type: 'TIEBREAKER_OUTS'; outs: number }
  | { type: 'PITCH'; kind: 'ball' | 'called' | 'swing' | 'foul' }
  | { type: 'UNDO' }
  | {
      type: 'CLOSE_PLAY'
      /** Explicit Finish input, even when guarded by a generation. */
      authored?: boolean
      generation?: number
      revision?: number
      sequence?: number
    }
  | { type: 'END_HALF' }
  | { type: 'END_GAME' }
  /** Scoring goes on past the run-ahead rule. */
  | { type: 'RUN_AHEAD_PLAY_ON' }
  | { type: 'PRESENTATION'; enabled: boolean }
  | {
      type: 'RESET'
      /** Display a peer's progress without automatically closing their play. */
      following?: boolean
      session: ScoringSessionState
      log: ScoringAction[]
      readOnly?: boolean
      /**
       * The log is the screen's own with only a read's reconciled rosters
       * after it: what was scored here, and its Undo, stand. Its history's
       * games (`checkpoints`) were made from the screen's own log, so a step
       * Undo goes back to draws the players by the names the scorer wrote,
       * not the read's form of them, until a read is taken up again; the log
       * Undo leaves, which is what the session saves, holds the read's form.
       */
      keepHistory?: boolean
      /**
       * The read's game has other rules than the screen's. Undo starts
       * again here even when the history is kept: every game its steps
       * would restore holds the old rules.
       */
      rulesMoved?: boolean
    }
  | { type: 'SWITCH_SIDE'; side: BatSide }
  /**
   * One side's plan column for `inning`, as downloaded: applied as a roster
   * save only while the game is still in that inning.
   */
  | {
      type: 'PLAN_INNING'
      side: GameSideName
      inning: number
      column: readonly PlanColumnCell[]
    }
  /** The scorer's answer to `dictationQuestion`: an option, or the runners picked. */
  | {
      type: 'DICTATION_ANSWER'
      option?: number
      picks?: number[]
      acceptedLineup?: string | null
    }
  | { type: 'DICTATION_DISMISS' }
  /**
   * A replay's step: stored actions applied exactly as saved and drawn as a
   * dictated sentence is, with nothing rewritten, asked or refused for setup.
   */
  | { type: 'REPLAYED'; actions: readonly ScoringAction[] }
  /** One undo step: the sentence, or its valid prefix at a setup boundary. */
  | {
      type: 'DICTATED'
      transcript: string
      actions: readonly ScoringAction[]
      /** Exact accepted order; null enforces that no partial order was accepted. */
      acceptedLineup?: string | null
    }
