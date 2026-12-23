import {
  asArray,
  asObject,
  asOptional,
  asUnknown,
  type Cleaner
} from 'cleaners'

import { asLiteral } from '../asLiteral'
import { eventTypeName } from '../gumboEventTypes'
import { type CurrentPlay, type GumboPlay, isRealPlay } from '../gumboPlay'
import {
  cleanAction,
  HOME_RUN_KINDS,
  keepsAtBat,
  type Problem,
  type ScoringAction
} from './actions'
import { type Applied, applyAction } from './apply'
import {
  currentDocumentOf,
  documentOf,
  FINAL_INDEX,
  finalDocumentOf,
  PlayFolder,
  type PlayStamp
} from './document'
import { extraInningRunnerOf, halfUnbegun } from './gameLength'
import type { GameRulesForGame } from './gameRules'
import { upgradeRecord } from './legacyRecord'
import {
  freshGame,
  ordinal,
  refOf,
  resetCount,
  startAppearance,
  updateDefense
} from './lineup'
import type { HomeRunKind } from './park'
import { choiceOpen } from './rules'
import {
  asGamePlay,
  asGameSetup,
  copyGame,
  copyGameState,
  type GamePlay,
  type GameSetup,
  type GameState,
  type GameTeam,
  setupOf,
  type Side
} from './state'
import { ownTeams, recordBySide, type SideTeams } from './teamRecord'

/**
 * A play as TeamStation stores it: a Gumbo document naming every player by
 * the server's user id, never by a session id, with TeamStation's own record
 * beside it — the setup as it stood before the play and the actions that made
 * it — so the game can be rebuilt exactly as it was scored.
 */

export interface TeamStationRecord {
  version: 2
  /** Read from a version 5 envelope, retained across team and player remapping. */
  liveScoring?: true
  /** The rosters and lineups as they stood before this play's first action. */
  setupBefore: GameSetup
  /** The actions of this play, in order, lineup changes included. */
  actions: ScoringAction[]
  /**
   * When each action was taken, on the server's clock, as ISO times: one per
   * action, in the same order. A play scored before actions carried times, or
   * with an action that has none, has only the play's own times.
   */
  actionTimes?: string[]
  /** Historical times when a radar correction changes an action's clock. */
  playbackTimes?: string[]
  /** What the scoring screen recorded that Gumbo has no place for. */
  detail?: unknown
}

const asRecord: Cleaner<TeamStationRecord> = asObject({
  version: asLiteral(2),
  liveScoring: asOptional(asLiteral(true)),
  setupBefore: asGameSetup,
  actions: asArray(asUnknown),
  actionTimes: asUnknown,
  playbackTimes: asUnknown,
  detail: asUnknown
}) as Cleaner<TeamStationRecord>

/**
 * Each stored record, as `recordOf` read it, by the teams it was read with.
 * A save reads the game's lineups, which reads every record and then
 * replays them, reading each again; cleaning a record's setup was half of
 * what that cost.
 */
const readRecords = new WeakMap<object, Map<string, TeamStationRecord | null>>()

/**
 * The record on a stored play, with its lineups by side under the game's
 * teams, or null for a play TeamStation did not score. A record from version
 * 3 names teams, so it reads by `teams`; an older one names sides already.
 */
export function recordOf(
  play: unknown,
  teams: SideTeams
): TeamStationRecord | null {
  if (play == null || typeof play !== 'object') return null
  const raw = (play as { teamStation?: unknown }).teamStation
  if (raw == null) return null
  if (typeof raw !== 'object') return cleanRecord(raw, teams)
  const key = `${teams.away.id}\u0000${teams.home.id}`
  let read = readRecords.get(raw)
  if (read == null) {
    read = new Map()
    readRecords.set(raw, read)
  }
  if (!read.has(key)) read.set(key, cleanRecord(raw, teams))
  return read.get(key) ?? null
}

/**
 * What a stored record holds that names no side: its actions, with every
 * lineup change's sides, setup and confirmed or unseen sides left out, and
 * their times. For whether a play has a record, what kinds of action it
 * holds, and when each was taken, without the game's teams.
 */
export interface RecordActions {
  version: number
  actions: ScoringAction[]
  actionTimes?: string[]
  playbackTimes?: string[]
  detail?: unknown
}

/** Each stored record's side-free view, read once. */
const readActions = new WeakMap<object, RecordActions | null>()

/** The record's side-free view (`RecordActions`), or null without one. */
export function storedRecordOf(play: unknown): RecordActions | null {
  if (play == null || typeof play !== 'object') return null
  const raw = (play as { teamStation?: unknown }).teamStation
  if (raw == null || typeof raw !== 'object') return null
  if (!readActions.has(raw)) readActions.set(raw, actionsOf(play, raw))
  return readActions.get(raw) ?? null
}

function actionsOf(play: object, raw: object): RecordActions | null {
  const version = (raw as { version?: unknown }).version
  // Which team a version 3 record reads as home does not matter here: every
  // side it would name is left out.
  const record = recordOf(play, ownTeams(raw))
  if (record == null) return null
  const { setupBefore, version: _version, ...rest } = record
  return {
    ...rest,
    version: typeof version === 'number' ? version : 2,
    actions: record.actions.map(action => {
      if (action.type !== 'lineup') return action
      const { side, setup, confirmed, unseen, ...kept } = action
      return kept
    })
  }
}

function cleanRecord(raw: unknown, teams: SideTeams): TeamStationRecord | null {
  try {
    const { actionTimes, playbackTimes, ...record } = asRecord(
      upgradeRecord(recordBySide(raw, teams))
    )
    const actions: ScoringAction[] = []
    for (const action of record.actions) {
      const cleaned = cleanAction(action)
      if ('problem' in cleaned) return null
      actions.push(cleaned.action)
    }
    // Times that do not line up with the actions name no action's moment, so
    // they are dropped and the play is read as one scored before them.
    const timed =
      Array.isArray(actionTimes) &&
      actionTimes.length === actions.length &&
      actionTimes.every(time => typeof time === 'string')
    const historical =
      Array.isArray(playbackTimes) &&
      playbackTimes.length === actions.length &&
      playbackTimes.every(
        time => typeof time === 'string' && Number.isFinite(Date.parse(time))
      )
    return {
      ...record,
      actions,
      ...(timed ? { actionTimes } : {}),
      ...(historical ? { playbackTimes } : {})
    }
  } catch {
    return null
  }
}

export type { PlayStamp }

/** A completed play, ready to store. */
export function foldPlay(
  state: GameState,
  play: GamePlay,
  stamp: PlayStamp
): GumboPlay {
  return documentOf(state, play, stamp)
}

/** The at-bat in progress, or the place of one whose batter is on base. */
export function foldCurrentPlay(
  state: GameState,
  play: GamePlay | null,
  stamp: PlayStamp
): CurrentPlay {
  return currentDocumentOf(state, play, stamp)
}

/**
 * Folds several plays of one game, taken in the game's order, in one pass
 * over it: `play` for each completed play, then `current` for the at-bat in
 * progress.
 */
export function playFolder(state: GameState): PlayFolder {
  return new PlayFolder(state)
}

/** The last play of a game, at index 9999: its final score. */
export { FINAL_INDEX }
export function foldFinal(state: GameState, stamp: PlayStamp): GumboPlay {
  return finalDocumentOf(state, stamp)
}

const isAutomaticOut = (play: GamePlay): boolean =>
  play.result.eventType === 'ts_automatic_out'

/** One play's share of the log: the setup it started from and its actions. */
export interface Segment {
  liveScoring?: true
  setupBefore: GameSetup
  actions: ScoringAction[]
  startTime?: string | null
}

/** A completed play with its share of the log. */
export interface SegmentedPlay {
  play: GamePlay
  segment: Segment
}

/**
 * `completed` once an action has landed: with the plays it finished, or
 * without the automatic outs End Game took back, whose actions go to the
 * ending.
 */
export function segmentsAfter(
  completed: readonly SegmentedPlay[],
  before: GameState,
  action: ScoringAction,
  applied: Applied,
  current: Segment
): {
  finished: SegmentedPlay[]
  completed: readonly SegmentedPlay[]
  current: Segment
} {
  const split = segmentAfter(before, action, applied, current)
  const takenBack =
    before.liveData.plays.allPlays.length -
    applied.state.liveData.plays.allPlays.length
  if (takenBack <= 0)
    return {
      ...split,
      completed:
        split.finished.length === 0
          ? completed
          : [...completed, ...split.finished]
    }
  const dropped = completed.slice(-takenBack)
  return {
    finished: [],
    completed: completed.slice(0, -takenBack),
    current: {
      ...split.current,
      setupBefore: dropped[0].segment.setupBefore,
      actions: [
        ...dropped.flatMap(each => each.segment.actions),
        ...split.current.actions
      ]
    }
  }
}

/**
 * Splits the log into plays as an action lands. An action belongs to the play
 * it was taken in, and a play ends with the action that completed it — except
 * when the action first closed a play that was already decided, as the next
 * pitch does: then it is the first action of the next play.
 */
export function segmentAfter(
  before: GameState,
  action: ScoringAction,
  applied: Applied,
  current: Segment
): { finished: SegmentedPlay[]; current: Segment } {
  const completed = applied.state.liveData.plays.allPlays.slice(
    before.liveData.plays.allPlays.length
  )
  const feature = applied.liveScoring ? { liveScoring: true as const } : {}
  if (completed.length === 0)
    return {
      finished: [],
      current: { ...current, ...feature, actions: [...current.actions, action] }
    }
  // The final marker owns End Game. The preceding row owns the actions
  // that made its play, including any pitches that only Undo will restore.
  // A play End Game files after the first, which no path makes today, is
  // stamped as the general case below stamps one.
  if (action.type === 'gameFlow' && action.kind === 'endGame')
    return {
      finished: completed.map((play, index) => ({
        play,
        segment:
          index === 0
            ? current
            : { setupBefore: setupOf(applied.state), actions: [] }
      })),
      current: {
        setupBefore: setupOf(applied.state),
        actions: [action],
        ...feature
      }
    }
  const finished: Array<{ play: GamePlay; segment: Segment }> = []
  let segment = current
  let rest = completed
  // Ending the half completes the at-bat it was taken in. A later pitch that
  // closes a play already decided belongs to the next at-bat instead.
  const endsTheAtBat = keepsAtBat(action)
  // Automatic outs are filed between the plays they fall between. None of
  // them owns an action another play was made by.
  const first = endsTheAtBat ? undefined : applied.filedFirst
  if (first != null) {
    completed.slice(0, first.plays).forEach((play, index) => {
      finished.push({
        play,
        segment:
          index === 0 ? segment : { setupBefore: first.setup, actions: [] }
      })
    })
    segment = { setupBefore: first.setup, actions: [action], ...feature }
    rest = completed.slice(first.plays)
  } else if (action.type === 'lineup' && isAutomaticOut(completed[0]))
    segment = { ...segment, ...feature, actions: [...segment.actions, action] }
  else if (applied.transitions[0]?.type === 'playClosed' && !endsTheAtBat) {
    finished.push({ play: completed[0], segment })
    const closed = applyAction(
      copyGame(before),
      { type: 'gameFlow', kind: 'closePlay' },
      { inPlace: true }
    )
    segment = { setupBefore: setupOf(closed.state), actions: [action] }
    rest = completed.slice(1)
    if (action.type === 'gameFlow' && action.kind === 'closePlay') {
      for (const play of rest)
        finished.push({
          play,
          segment: { setupBefore: segment.setupBefore, actions: [] }
        })
      rest = []
    }
  } else
    segment = { ...segment, ...feature, actions: [...segment.actions, action] }
  for (const play of rest) {
    finished.push({ play, segment })
    segment = { setupBefore: setupOf(applied.state), actions: [] }
  }
  return { finished, current: segment }
}

export interface Replayed {
  state: GameState
  /** The game before any logged action: fresh, or after the derived plays. */
  base: GameState
  /**
   * Each logged play's actions, in order: completed plays, then the current
   * one, with the time each was taken where its record holds one.
   */
  segments: Array<{
    atBatIndex: number
    actions: ScoringAction[]
    actionTimes: Array<string | undefined>
    playbackTimes?: string[]
  }>
  /** Plays rebuilt from their documents, which cannot be undone into. */
  derived: number
  /** An action that no longer applies, and everything after it, is dropped. */
  problems: Problem[]
}

/** Preserve the old placement rule when a saved call is replayed or edited. */
export function actionForReplay(
  record: TeamStationRecord,
  state: GameState,
  stored: ScoringAction
): ScoringAction {
  return record.liveScoring !== true &&
    stored.type === 'runnerMovement' &&
    stored.out !== true &&
    state.pending?.outcome === 'Dropped Third Strike' &&
    choiceOpen(state)
    ? { ...stored, legacyDroppedThirdStrike: true }
    : stored
}

/**
 * Rebuilds a game from what the server stored. Plays before the first one
 * TeamStation scored are read from their documents. At that play the lineup,
 * the defence and the order come from its `setupBefore`, read once; from
 * there every play's actions are applied in order, the current play's last.
 * A completed play at the current play's index was reopened by an undo, so
 * only the current play's actions count for it.
 *
 * `onAction`, when given, sees the game after each action it applies, with
 * the play's index and the action's time where its record holds one: the
 * board timeline reads the board after every action from it.
 */
export function replayPlays(
  stored: { plays: GumboPlay[]; currentPlay: CurrentPlay | null },
  context: {
    gamePk: string
    teams: Record<Side, GameTeam>
    setup: GameSetup
    fenceDistanceFt?: number
    rules: GameRulesForGame
  },
  onAction?: (
    state: GameState,
    atBatIndex: number,
    actionTime: string | undefined,
    action: ScoringAction,
    before: GameState
  ) => void,
  beforeAction?: (state: GameState, action: ScoringAction) => void
): Replayed {
  const reopened = stored.currentPlay?.about.atBatIndex
  const plays = [...stored.plays]
    .filter(play => play.about.atBatIndex !== reopened)
    .sort((a, b) => a.about.atBatIndex - b.about.atBatIndex)
  const records = plays.map(play => recordOf(play, context.teams))
  const firstLogged = records.findIndex(record => record != null)
  const currentRecord = recordOf(stored.currentPlay, context.teams)
  const prefix = firstLogged < 0 ? plays : plays.slice(0, firstLogged)
  const setup =
    (firstLogged < 0 ? null : records[firstLogged]?.setupBefore) ??
    currentRecord?.setupBefore ??
    context.setup
  let state = freshGame(
    context.gamePk,
    context.teams,
    setup,
    context.fenceDistanceFt,
    context.rules
  )
  if (prefix.length > 0) state = fromDocuments(state, prefix)
  const base = state
  const segments: Replayed['segments'] = []
  const problems: Problem[] = []
  const logged: Array<{ atBatIndex: number; record: TeamStationRecord }> = []
  if (firstLogged >= 0)
    plays.slice(firstLogged).forEach((play, i) => {
      const record = records[firstLogged + i]
      if (record != null)
        logged.push({ atBatIndex: play.about.atBatIndex, record })
    })
  if (stored.currentPlay != null && currentRecord != null)
    logged.push({
      atBatIndex: stored.currentPlay.about.atBatIndex,
      record: currentRecord
    })
  for (const { atBatIndex, record } of logged) {
    const kept: ScoringAction[] = []
    const times: Array<string | undefined> = []
    for (const [i, stored] of record.actions.entries()) {
      if (problems.length > 0) break
      const action = actionForReplay(record, state, stored)
      beforeAction?.(state, action)
      // `copyGame` shares the finished plays an earlier copy made, where
      // `applyAction`'s own copy copies every one of them again: at 85 plate
      // appearances that made a replay 330 ms, and every save replays the
      // game to keep its lineups. A refused action leaves `state` whole.
      const before = state
      const applied = applyAction(copyGame(state), action, {
        inPlace: true,
        replay: true
      })
      if (applied.problems.length > 0) {
        problems.push(...applied.problems)
        break
      }
      state = applied.state
      kept.push(action)
      times.push(record.actionTimes?.[i])
      onAction?.(state, atBatIndex, record.actionTimes?.[i], action, before)
    }
    segments.push({
      atBatIndex,
      actions: kept,
      actionTimes: times,
      ...(record.playbackTimes == null
        ? {}
        : { playbackTimes: record.playbackTimes.slice(0, kept.length) })
    })
  }
  return { state, base, segments, derived: prefix.length, problems }
}

/** A player named on a stored play, by his user id, as this game knows him. */
function sessionId(state: GameState, raw: unknown): number | null {
  if (raw == null || typeof raw !== 'object') return null
  const id = (raw as { id?: unknown }).id
  if (typeof id !== 'number') return null
  return state.gameData.players[id] == null ? null : id
}

/** A base as a document names it: a number, or `'1B'` to `'3B'`. */
function baseNumber(raw: unknown): number {
  if (typeof raw === 'number') return raw
  return raw === '1B' ? 1 : raw === '2B' ? 2 : raw === '3B' ? 3 : 0
}

/**
 * Who a play scored elsewhere names, for nothing that counts a line: this play
 * is not ours. Somebody the setup no longer holds appeared all the same.
 */
function appearedInDocument(
  state: GameState,
  doc: GumboPlay,
  half: 'top' | 'bottom'
): { batting: number[]; fielding: number[] } {
  if (!isRealPlay(doc)) return { batting: [], fielding: [] }
  const ids = (raws: unknown[]): number[] =>
    raws.flatMap(raw => {
      const id = (raw as { id?: unknown } | null | undefined)?.id
      return typeof id === 'number' ? id : []
    })
  const top = half === 'top'
  // A credit names a side only by a team the game still has.
  const credited = (side: Side): unknown[] =>
    (doc.credits ?? [])
      .filter(credit => credit.teamId === state.gameData.teams[side].id)
      .map(credit => ({ id: credit.creditUserId }))
  const runners = doc.runners ?? []
  const fielded = runners.flatMap(runner => {
    const credits: unknown = runner.credits
    return Array.isArray(credits)
      ? credits.map(credit => (credit as { player?: unknown } | null)?.player)
      : []
  })
  return {
    batting: ids([
      doc.matchup?.batter,
      ...runners.map(runner => runner.details?.runner),
      ...credited(top ? 'away' : 'home')
    ]),
    fielding: ids([
      doc.matchup?.pitcher,
      ...fielded,
      ...credited(top ? 'home' : 'away')
    ])
  }
}

/**
 * The kind of home run a stored play's TeamStation detail says it was, when
 * it says one: a play scored here, or read again from such a play's
 * document, counts toward a home-run limit by it.
 */
export function documentHomeRunKind(play: unknown): HomeRunKind | undefined {
  if (play == null || typeof play !== 'object') return undefined
  const raw = (play as { teamStation?: unknown }).teamStation
  const detail =
    raw != null && typeof raw === 'object'
      ? (raw as { detail?: unknown }).detail
      : undefined
  const kind =
    detail != null && typeof detail === 'object'
      ? (detail as { homeRunKind?: unknown }).homeRunKind
      : undefined
  return HOME_RUN_KINDS.find(known => known === kind)
}

/**
 * The state a run of plays TeamStation did not score leaves behind: the half,
 * the outs, the score, who is on base and who bats next. Each play stands in
 * the game's list so the next play takes the next index.
 */
function fromDocuments(start: GameState, plays: GumboPlay[]): GameState {
  const state = copyGameState(start)
  const line = state.liveData.linescore
  let half: 'top' | 'bottom' = 'top'
  let inning = 1
  let outs = 0
  let bases: Array<number | null> = [null, null, null]
  const placeholder = (index: number, doc: GumboPlay | null): GamePlay => {
    // A home run counts toward the limit by the kind its document says.
    const homeRunKind =
      doc?.result.eventType === 'home_run'
        ? documentHomeRunKind(doc)
        : undefined
    return asGamePlay({
      about: {
        atBatIndex: index,
        inning: doc?.about.inning ?? inning,
        halfInning: doc?.about.halfInning ?? half,
        isComplete: true
      },
      result: {
        event: doc == null ? '' : eventTypeName(doc.result.eventType),
        eventType: doc?.result.eventType ?? '',
        description: '',
        awayScore: doc?.result.awayScore ?? line.teams.away.runs,
        homeScore: doc?.result.homeScore ?? line.teams.home.runs,
        rbi: doc?.result.rbi ?? 0
      },
      count: { balls: 0, strikes: 0, outs },
      matchup: {
        batter: { id: 0, fullName: '' },
        pitcher: { id: 0, fullName: '' },
        batSide: { code: 'R' }
      },
      runners: [],
      playEvents: [],
      appeared:
        doc == null
          ? undefined
          : appearedInDocument(state, doc, doc.about.halfInning ?? half),
      source: {
        system: 'teamstation',
        teamstation: {
          version: 'estimated-v1',
          outcome: '',
          ...(homeRunKind == null ? {} : { homeRunKind })
        }
      }
    })
  }
  for (const doc of plays) {
    while (state.liveData.plays.allPlays.length < doc.about.atBatIndex)
      state.liveData.plays.allPlays.push(
        placeholder(state.liveData.plays.allPlays.length, null)
      )
    const docHalf: 'top' | 'bottom' =
      doc.about.halfInning === 'bottom'
        ? 'bottom'
        : doc.about.halfInning === 'top'
          ? 'top'
          : half
    const docInning = doc.about.inning ?? inning
    if (docHalf !== half || docInning !== inning) {
      half = docHalf
      inning = docInning
      outs = 0
      bases = [null, null, null]
    }
    // Only TeamStation's documents list every runner; an imported play's
    // runners are left for the scorer to place by hand.
    const runners = 'teamStation' in doc ? (doc.runners ?? []) : []
    for (const runner of runners) {
      const id = sessionId(state, runner.details?.runner)
      if (id == null) continue
      bases = bases.map(base => (base === id ? null : base))
      const movement = (
        runner as { movement?: { isOut?: unknown; end?: unknown } }
      ).movement
      const end = baseNumber(movement?.end)
      if (movement?.isOut !== true && end >= 1 && end <= 3) bases[end - 1] = id
    }
    outs = doc.about.halfOuts ?? doc.count?.outs ?? outs
    if (doc.result.awayScore != null)
      line.teams.away.runs = doc.result.awayScore
    if (doc.result.homeScore != null)
      line.teams.home.runs = doc.result.homeScore
    const batter = sessionId(state, doc.matchup?.batter)
    const side: Side = half === 'top' ? 'away' : 'home'
    const order = state.liveData.boxscore.teams[side]
    // Nobody batted in an empty spot's automatic out: the spot was the one due.
    if (doc.result.eventType === 'ts_automatic_out')
      order.battingIndex =
        (order.battingIndex + 1) % Math.max(1, order.battingOrder.length)
    else if (batter != null && order.battingOrder.includes(batter))
      order.battingIndex =
        (order.battingOrder.indexOf(batter) + 1) % order.battingOrder.length
    state.liveData.plays.allPlays.push(placeholder(doc.about.atBatIndex, doc))
  }
  if (outs >= 3) {
    if (half === 'bottom') inning++
    half = half === 'top' ? 'bottom' : 'top'
    outs = 0
    bases = [null, null, null]
  }
  line.currentInning = inning
  line.currentInningOrdinal = ordinal(inning)
  line.isTopInning = half === 'top'
  line.inningState = half === 'top' ? 'Top' : 'Bottom'
  line.outs = outs
  resetCount(state)
  line.offense = {
    batter: null,
    first: refOf(state, bases[0]),
    second: refOf(state, bases[1]),
    third: refOf(state, bases[2])
  }
  updateDefense(state)
  state.meta.derived = true
  state.awaitingBatter = startAppearance(state)
  if (extraInningRunnerOf(state) != null && halfUnbegun(state))
    state.automaticRunner = { runner: null }
  return state
}
