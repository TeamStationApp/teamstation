import type {
  BuildEvent,
  BuildLimit,
  PracticeLimit
} from '../../common/schedulePreviews'
import type { EngineLimit } from '../../common/scheduler/wire'

/**
 * The lines the schedule build modal shows, from a build's events, as a
 * terminal shows them: each step's line appears as it starts, its time
 * counting up while it runs, and becomes its finished line, with how long it
 * took, where it is; a practice build's names the week it has come to, in
 * place; the solver's better schedules, each time limit and the admin's answer
 * to it add lines of their own above the running step's, so that the moving
 * clock is always the last line. The build's clock stops while it waits at a
 * time limit.
 */

/**
 * The full log's heading, for tests and timing logs reading it: the modal
 * writes it, and the e2e rigs, which can't load React Native, find the log
 * by it, so both take it from here.
 */
export const FULL_LOG = 'Build log'

/**
 * Between the full log's lines on a phone, where they are a test id: a line
 * separator, which no driver's XML turns into a space as it can a newline.
 */
export const FULL_LOG_BREAK = '\u2028'

/** The log's line for going on past a time limit. */
export const CONTINUING = 'Continuing to process…'

/** The log's line for using the best schedule found at a time limit. */
export const FINISHING = 'Finishing with this schedule…'

/** The log's line for the same choice before there is a schedule. */
export const USING_FIRST = 'Using the first schedule found'

/** What a line says, and when, from the build's start. */
export interface LoggedLine {
  atMs: number
  text: string
}

/** One line of the box. */
export interface LogLine extends LoggedLine {
  /**
   * Its own through every change of its words and its place: how many lines
   * there were when it was added.
   */
  id: number
  /**
   * A step still running: which (`targets`, `cause S5`). Its time is the
   * build's clock, ticking, until the step ends and the line is replaced.
   */
  step?: string
  /**
   * A step's line stopped before its end was heard, by the next step's start
   * or the build's end: which step, so that a late end still finishes it in
   * place.
   */
  stopped?: string
  /**
   * When a step started, on the build's clock, while its line is in its
   * running wording: running, or stopped by the next step's start. The
   * build's end turns such a line into its stopped wording, with how long it
   * ran.
   */
  fromMs?: number
  /**
   * The answer to a time limit that came between two steps: it shows the
   * build's clock, ticking, until the next step starts.
   */
  between?: boolean
}

type PhaseName = Extract<BuildEvent, { kind: 'phase' }>['phase']

/** What a step says while it runs. */
const RUNNING: Record<PhaseName, string> = {
  preparing: 'Preparing…',
  context: 'Reading fields and dates…',
  model: 'Building the model…',
  targets: 'Finding a schedule…',
  placement: 'Placing games…',
  bookedOver: 'Booking over other leagues’ time…',
  fieldPriority: 'Applying field priorities…',
  practices: 'Placing practices…',
  cause: 'Explaining the shortfall…',
  polish: 'Polishing options…',
  options: 'Choosing options…',
  upload: 'Saving…'
}

const PHASES: Record<PhaseName, string> = {
  preparing: 'Prepared',
  context: 'Fields and dates read',
  model: 'Model',
  targets: 'Games per team settled',
  placement: 'Games placed',
  bookedOver: 'Booked over other leagues’ time',
  fieldPriority: 'Field priorities applied',
  practices: 'Practices placed',
  cause: 'Shortfall explained',
  polish: 'Options polished',
  options: 'Options chosen',
  upload: 'Saved'
}

/** What a pass that ended before its solve did says instead. */
const UNFINISHED: Record<'bookedOver' | 'fieldPriority', string> = {
  bookedOver: 'Booking over other leagues’ time not finished',
  fieldPriority: 'Field priorities not finished'
}

const count = (n: number): string => n.toLocaleString('en-US')

/** `0:03`, `2:00`, `12:05`: minutes and seconds. */
export function clockText(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

const some = (n: number, one: string): string =>
  `${count(n)} ${one}${n === 1 ? '' : 's'}`

/** The first line of a build of several leagues: `3 leagues, 1 division group`. */
export function leaguesText(leagues: number, groups: number): string {
  return `${some(leagues, 'league')}, ${some(groups, 'division group')}`
}

/** What a game build had at its time limit, and what it was doing. */
export type GamesReached = Omit<EngineLimit, 'kind'>
/** What a practice build had at its time limit. */
export type PracticeReached = Omit<PracticeLimit, 'kind' | 'stage'>

/** `412 practices through week 5 of 12` */
const practicesText = ({
  placed,
  week,
  weeks
}: Pick<PracticeLimit, 'placed' | 'week' | 'weeks'>): string =>
  `${some(placed, 'practice')} through week ${week} of ${weeks}`

/** What a build had at its time limit, for the modal to ask about. */
export function reachedAt(limit: BuildLimit): GamesReached | PracticeReached {
  if (limit.stage === 'practices') {
    const { kind: _kind, stage: _stage, ...reached } = limit
    return reached
  }
  const { kind: _kind, ...reached } = limit
  return reached
}

/**
 * What the modal says at a time limit: a game build's timed by the solve so
 * far (not the time spent waiting for an answer), a practice build's by the
 * week it had come to. Once a game build's games are all placed, it says so,
 * and what using the schedule now leaves undone.
 */
export function limitText(limit: GamesReached | PracticeReached): string {
  if ('placed' in limit) return `Placed ${practicesText(limit)}.`
  const time = `After ${clockText(limit.solvedMs)}`
  if (limit.stage === 'bookedOver' || limit.stage === 'fieldPriority') {
    const n = limit.bestGames ?? 0
    const games =
      n === 1 ? 'the 1 possible game is' : `all ${count(n)} possible games are`
    const keeping = 'finished keeping them off other leagues’ time'
    const giving = 'giving fields to the divisions with the higher numbers'
    const undone =
      limit.stage === 'fieldPriority'
        ? `finished ${giving}`
        : limit.prioritiesWait === true
          ? `${keeping}, or started ${giving}`
          : keeping
    return `${time} ${games} placed, but the solver hasn’t ${undone}.`
  }
  const after = `${time} the solver`
  return limit.bestGames == null
    ? `${after} hasn’t found a schedule yet; at most ${some(limit.boundGames, 'game')} possible.`
    : `${after} hasn’t proven this is the best schedule. Best found: ${some(limit.bestGames, 'game')}; at most ${count(limit.boundGames)} possible.`
}

/** What an event says, without its time; a step's start, its running wording. */
export function eventText(event: BuildEvent): string {
  if (event.kind === 'phase-start') return runningText(event)
  if (event.kind === 'progress')
    return `Found a schedule with ${some(event.incumbentGames, 'game')} — at most ${count(event.boundGames)} possible (${(event.gap * 100).toFixed(1)}%)`
  if (event.kind === 'limit' && event.stage === 'practices')
    return `Time limit reached: placed ${practicesText(event)}`
  if (event.kind === 'limit' && event.stage === 'bookedOver')
    return `Time limit reached: ${some(event.bestGames ?? 0, 'game')} placed; still keeping them off other leagues’ time`
  if (event.kind === 'limit' && event.stage === 'fieldPriority')
    return `Time limit reached: ${some(event.bestGames ?? 0, 'game')} placed; still giving fields to the higher numbers`
  if (event.kind === 'limit')
    return event.bestGames == null
      ? `Time limit reached: no schedule yet; at most ${some(event.boundGames, 'game')} possible`
      : `Time limit reached: best ${some(event.bestGames, 'game')}; at most ${count(event.boundGames)} possible`
  if (event.phase === 'practices' && event.failed === true)
    return PRACTICES_FAILED
  const label =
    (event.phase === 'bookedOver' || event.phase === 'fieldPriority') &&
    event.detail?.unfinished === true
      ? UNFINISHED[event.phase]
      : PHASES[event.phase]
  const took = `${(event.ms / 1000).toFixed(1)} s`
  if (event.phase === 'model' && event.detail?.columns != null)
    return `${label}: ${some(event.detail.columns, 'possible game')}, ${some(event.detail.rows ?? 0, 'rule')} (${took})`
  if (event.phase === 'cause' && event.detail?.divisionName != null)
    return `${label}: ${event.detail.divisionName} (${took})`
  if (event.phase === 'practices' && event.option != null)
    return `${label} for Option ${event.option} (${took})`
  return `${label} (${took})`
}

/** What stands in for the practices' finished line when they broke. */
export const PRACTICES_FAILED =
  'The practices could not be built. The games are kept.'

/**
 * A step's line once the build ended before its end was heard:
 * `Finding a schedule — stopped (12.0 s)`, with how long it ran.
 */
export function stoppedText(running: string, ms: number): string {
  return `${running.replace(/…$/, '')} — stopped (${(Math.max(0, ms) / 1000).toFixed(1)} s)`
}

/** A log line: `0:03  Model: 23,776 possible games, 10,685 rules (1.2 s)`. */
export function lineText(line: LoggedLine): string {
  return `${clockText(line.atMs)}  ${line.text}`
}

type StepEvent = Extract<BuildEvent, { kind: 'phase' | 'phase-start' }>

/** The division a cause's event names. */
function divisionOf(event: StepEvent): string | undefined {
  return event.phase === 'cause' ? event.detail?.divisionName : undefined
}

/**
 * Which step an event is of: its phase, and a cause's division or the option
 * practices are placed for. An option's leagues are one step, whose line
 * names each as it comes to it.
 */
function stepOf(event: StepEvent): string {
  if (event.phase === 'practices' && event.option != null)
    return `practices ${event.option}`
  const division = divisionOf(event)
  return division == null ? event.phase : `${event.phase} ${division}`
}

/**
 * What a step says while it runs: `Explaining S5’s shortfall…`, `Placing
 * practices, week 2 of 9…`, `Placing practices for Option 2, Eastside, week 2
 * of 9…`.
 */
export function runningText(event: StepEvent): string {
  if (event.phase === 'practices' && event.kind === 'phase-start') {
    const { option, league, detail } = event
    const whose = [
      ...(option == null ? [] : [`Option ${option}`]),
      ...(league == null ? [] : [league])
    ].join(', ')
    return `Placing practices${whose === '' ? '' : ` for ${whose}`}${
      detail == null ? '' : `, week ${detail.week} of ${detail.weeks}`
    }…`
  }
  const division = divisionOf(event)
  return event.phase === 'cause' && division != null
    ? `Explaining ${division}’s shortfall…`
    : RUNNING[event.phase]
}

/** A build's log: the box's lines, every line as logged, and its clock. */
export interface BuildLog {
  /**
   * The box's lines, top to bottom, the one with the moving clock last; a
   * running step's is replaced when it ends. None is ever taken out.
   */
  lines: readonly LogLine[]
  /**
   * Every line as it was logged, in order: each step's start (its running
   * wording) and its end, each better schedule and each limit, for tests and
   * timing logs.
   */
  transcript: readonly LoggedLine[]
  /** When the build started, in `Date.now()` milliseconds. */
  startedAt: number
  /** The time spent waiting at earlier time limits. */
  pausedMs: number
  /** When the current wait at a time limit began; null while it runs. */
  pausedAt: number | null
}

/** What happens to a build's log, each at a `Date.now()` time. */
export type BuildLogAction =
  | { type: 'event'; event: BuildEvent; at: number }
  /** A line of the modal's own, such as how many leagues a run has. */
  | { type: 'note'; text: string; at: number }
  /** A second passes: each running step's line shows the clock. */
  | { type: 'tick'; at: number }
  /** The build waits at a time limit: the clock stops. */
  | { type: 'pause'; at: number }
  /**
   * The admin answered the limit, to go on or to use the schedule there is:
   * the log says so, and the clock goes on. With no schedule yet, `use` waits
   * for the `first`.
   */
  | { type: 'resume'; choice: 'continue' | 'use'; first?: boolean; at: number }
  /**
   * The build failed, or this device has no solver: no line runs on, and a
   * step whose end was never heard says it stopped, and after how long.
   */
  | { type: 'stop'; at: number }

/** A build's log as it opens, at `at`. */
export function startLog(at: number): BuildLog {
  return {
    lines: [],
    transcript: [],
    startedAt: at,
    pausedMs: 0,
    pausedAt: null
  }
}

/** The build's clock at `at`: from its start, less its waits at time limits. */
export function logClock(log: BuildLog, at: number): number {
  return Math.max(0, (log.pausedAt ?? at) - log.startedAt - log.pausedMs)
}

/** Whether a line shows the build's clock: a running step's, or an answer's. */
export const runs = (line: LogLine): boolean =>
  line.step != null || line.between === true

/** Whether a line shows the build's clock, and so should tick. */
export function ticking(log: BuildLog): boolean {
  return log.pausedAt == null && log.lines.some(runs)
}

/**
 * The running lines with their clock at `atMs` (a running line's clock only
 * goes forward, whatever time it is given); `stop` also stops them, a step's
 * keeping which step it was and when it started.
 */
function advanced(
  lines: readonly LogLine[],
  atMs: number,
  stop: boolean
): LogLine[] {
  return lines.map(line => {
    if (!runs(line)) return line
    const at = Math.max(line.atMs, atMs)
    if (!stop) return { ...line, atMs: at }
    const { id, text, step, fromMs } = line
    return step == null
      ? { id, atMs: at, text }
      : { id, atMs: at, text, stopped: step, fromMs }
  })
}

/** Whether a line is a step's, in its running wording, its end not heard. */
const unended = (line: LogLine): boolean =>
  line.step != null || (line.stopped != null && line.fromMs != null)

/** The log after `action`: a pure step, so the modal's log can be tested alone. */
export function logReducer(log: BuildLog, action: BuildLogAction): BuildLog {
  const atMs = logClock(log, action.at)
  // A new line goes above the running one, whose clock stays at the foot.
  const added = (
    line: Omit<LogLine, 'id'>,
    lines: readonly LogLine[] = log.lines
  ): BuildLog => ({
    ...log,
    lines: [
      ...lines.filter(shown => !runs(shown)),
      { ...line, id: lines.length },
      ...lines.filter(runs)
    ],
    transcript: [...log.transcript, { atMs: line.atMs, text: line.text }]
  })
  switch (action.type) {
    case 'tick':
      if (
        !ticking(log) ||
        !log.lines.some(line => runs(line) && line.atMs < atMs)
      )
        return log
      return { ...log, lines: advanced(log.lines, atMs, false) }
    case 'pause':
      if (log.pausedAt != null) return log
      return {
        ...log,
        pausedAt: action.at,
        lines: advanced(log.lines, atMs, false)
      }
    case 'resume': {
      if (log.pausedAt == null) return log
      const text =
        action.choice === 'continue'
          ? CONTINUING
          : action.first === true
            ? USING_FIRST
            : FINISHING
      // An earlier answer still waiting for a step gives its clock to this one.
      const lines = log.lines.map(line =>
        line.between === true ? { ...line, between: undefined } : line
      )
      const between = !lines.some(runs)
      return {
        ...added(between ? { atMs, text, between } : { atMs, text }, lines),
        pausedMs: log.pausedMs + Math.max(0, action.at - log.pausedAt),
        pausedAt: null
      }
    }
    case 'stop': {
      if (!log.lines.some(line => unended(line) || runs(line))) return log
      // Each line whose end was never heard says it stopped, in the box and
      // in the full log, keeping which step it was for a late end.
      const ended: LogLine[] = []
      const lines = advanced(log.lines, atMs, true).map((line, i) => {
        if (!unended(log.lines[i])) return line
        const stopped: LogLine = {
          id: line.id,
          atMs: line.atMs,
          text: stoppedText(line.text, line.atMs - (line.fromMs ?? line.atMs)),
          stopped: line.stopped
        }
        ended.push(stopped)
        return stopped
      })
      return {
        ...log,
        lines,
        transcript: [
          ...log.transcript,
          ...ended.map(line => ({ atMs: line.atMs, text: line.text }))
        ]
      }
    }
    case 'note':
      return added({ atMs, text: action.text })
    case 'event':
      break
  }
  const { event } = action
  if (event.kind === 'phase-start') {
    const step = stepOf(event)
    const text = runningText(event)
    // The practices' next week or league: the running line says it, where it
    // is.
    if (
      event.phase === 'practices' &&
      log.lines.some(shown => shown.step === step)
    )
      return {
        ...log,
        lines: advanced(log.lines, atMs, false).map(shown =>
          shown.step === step ? { ...shown, text } : shown
        ),
        transcript: [...log.transcript, { atMs, text }]
      }
    // Steps run one at a time: one that never said it ended stops here.
    return added(
      { atMs, text, step, fromMs: atMs },
      advanced(log.lines, atMs, true)
    )
  }
  const line = { atMs, text: eventText(event) }
  if (event.kind === 'limit') {
    const paused = logReducer(log, { type: 'pause', at: action.at })
    return { ...added(line, paused.lines), pausedAt: paused.pausedAt }
  }
  if (event.kind === 'phase') {
    const step = stepOf(event)
    // The step's latest line, running or stopped.
    const at = log.lines.findLastIndex(
      shown => shown.step === step || shown.stopped === step
    )
    if (at >= 0)
      return {
        ...log,
        lines: log.lines.map((shown, i) =>
          i === at ? { ...line, id: shown.id } : shown
        ),
        transcript: [...log.transcript, line]
      }
  }
  return added(line)
}
