import { type DescribedCredit, describePlay } from '../../common/describePlay'
import { eventTypeName, normalizeEventType } from '../../common/gumboEventTypes'
import {
  type CurrentPlay,
  type GumboPlay,
  isCarriedScore,
  isRealPlay
} from '../../common/gumboPlay'
import { isTurnAtBat } from '../../common/scoring/importedRecord'
import {
  type InningSide,
  lineScoreOfPlays,
  ordinal
} from '../../common/scoring/linescore'
import { lstrings, plural, sprintf } from '../locales/strings'

/**
 * A game's plays as the Plays tab streams them: half-innings in play order,
 * one line per turn at bat, each with the pitches and other events of the
 * at-bat, and a summary at the end of each half that has ended. Worked out
 * from the stored plays and the at-bat in progress, as
 * `GET /games/:gameId/events` answers them, and nothing else.
 */

export interface PlaysStreamInput {
  plays: GumboPlay[]
  currentPlay: CurrentPlay | null
  away: { name: string }
  home: { name: string }
  /** The game is over, so its last half has ended too. */
  final: boolean
}

export interface PitchRow {
  kind: 'pitch'
  pitchNumber: number
  /** `Called Strike`, `In play, out(s)`. */
  call: string
  /** The count after the pitch; absent on the last pitch of a finished at-bat. */
  balls?: number
  strikes?: number
  /** Miles per hour, when the pitch was clocked. */
  speed?: number
  /** `Four-Seam Fastball`, when the pitch's type is known. */
  pitchType?: string
  /** On the in-play pitch, the ball's speed off the bat in mph. */
  exitVelocity?: number
}

/** Something that happened among the pitches: a steal, a mound visit. */
export interface EventRow {
  kind: 'event'
  description: string
}

export type PlayRow = PitchRow | EventRow

/** One side of a scoring play's score line. */
export interface ScoreSide {
  name: string
  runs: number
  /** The side that scored on the play, the side at bat. */
  scored: boolean
}

/** The icon a line that is no turn at bat shows in place of a face. */
export type ChangeIcon = 'swap_horiz' | 'mic' | 'sports_baseball'

export interface PlayLine {
  /**
   * `atBat` for a turn at bat; `change` for a play that is none, shown as a
   * line of its own: a lineup change, a scorekeeper note.
   */
  kind: 'atBat' | 'change'
  /** Unique in the stream: the at-bat's index, or for a change lifted out of an at-bat, `<index>.<n>`. */
  key: string
  atBatIndex: number
  batter: { gumboId: number | null; name: string }
  /** An empty spot's automatic out: nobody batted. */
  noBatter?: true
  /**
   * The at-bat's result as the blue pill names it: `Groundout`,
   * `Grounded Into DP`. Null for the at-bat in progress and for a change.
   */
  outcome: string | null
  /** A change's small grey label: `Pitching change`. */
  label?: string
  /** A change's icon. */
  icon?: ChangeIcon
  /**
   * What happened, from the side at bat: the batter's clause, then each
   * runner's: `Freddie Freeman grounds out. Mookie Betts scores.`
   */
  sentence: string
  /**
   * The sentence's first part, the main play, `Freddie Freeman grounds out.`, which
   * the line sets in bold; the runners' clauses after it are not. Absent
   * where the sentence has no such part.
   */
  lead?: string
  /**
   * Who fielded the out and whom they threw to, `Max Muncy (3B) to Freddie
   * Freeman (1B)`, or the pitcher on a strikeout, `Tyler Glasnow (P)`. Null when no
   * fielder or pitcher had a part in the play.
   */
  detail: string | null
  /** The outs after the play, or so far for the at-bat in progress. */
  outs: number | null
  /** Set only when the play made an out: the half's outs after it. */
  newOuts: number | null
  /** On a scoring play: `Harbor Hawks 2, Canyon Owls 1`. */
  score?: string
  /** The same score, side by side, the side that scored marked. */
  scoreSides?: [ScoreSide, ScoreSide]
  rows: PlayRow[]
  /** Whether it has pitches to open; an imported play may have none. */
  expandable: boolean
  inProgress: boolean
}

/** A finished half's figures; one the line score cannot say is absent. */
export interface HalfSummary {
  runs?: number
  hits?: number
  errors?: number
  leftOnBase?: number
}

export interface HalfInning {
  /** `top-1`, `bottom-3`. */
  key: string
  inning: number
  half: 'top' | 'bottom'
  /** `Top 1st`, `Bottom 3rd`. */
  label: string
  battingTeam: string
  lines: PlayLine[]
  /** Only for a half that has ended. */
  summary?: HalfSummary
}

/** A play or the at-bat in progress, read loosely: both keep extra keys. */
interface PlayDocument {
  about: {
    atBatIndex: number
    inning?: number | null
    halfInning?: 'top' | 'bottom' | null
    isScoringPlay?: boolean
    isComplete?: boolean
  }
  result?: {
    eventType?: string
    event?: string
    description?: string
    awayScore?: number | null
    homeScore?: number | null
  }
  count?: {
    outs?: number | null
    balls?: number | null
    strikes?: number | null
  }
  matchup?: {
    batter?: { id?: number | null; fullName?: string }
    pitcher?: { id?: number | null; fullName?: string }
  }
  credits?: unknown[]
  playEvents?: unknown[]
  runners?: unknown[]
}

/**
 * One runner's movement on a play, read loosely: only `details.runner` is
 * checked when a play is stored, so the rest may hold anything.
 */
interface RunnerMove {
  movement?: {
    start?: unknown
    end?: unknown
    outBase?: unknown
    isOut?: unknown
  }
  details?: {
    runner?: { id?: number | null; fullName?: string }
    movementReason?: unknown
    playIndex?: unknown
    /** `runner_placed` for the runner placed on base to start an extra half. */
    eventType?: unknown
  }
  credits?: unknown
}

/** A fielder's credit on a runner's movement, read loosely. */
interface RunnerCredit {
  credit?: unknown
  player?: { fullName?: unknown }
  position?: { abbreviation?: unknown }
}

/** A string field a play may hold anything in, or `''`. */
function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * A base field, `1B` or `score`, or null when it holds none. An out at the
 * plate is written `4B`, which is home, as `score` is.
 */
function baseOf(value: unknown): string | null {
  if (value === '4B') return 'score'
  return typeof value === 'string' && value !== '' ? value : null
}

function isObject(value: unknown): value is object {
  return value != null && typeof value === 'object'
}

interface PlayEvent {
  type?: string
  isPitch?: boolean
  pitchNumber?: number
  details?: {
    call?: { description?: string }
    description?: string
    event?: string
    eventType?: string
    isInPlay?: boolean
    type?: { description?: string }
  }
  count?: { balls?: number; strikes?: number }
  pitchData?: { startSpeed?: number }
  hitData?: { launchSpeed?: number; trajectory?: string }
}

/** How the ball left the bat, after the batter's clause. */
const TRAJECTORY_PHRASES: Record<string, string> = {
  line_drive: 'on a line drive',
  fly_ball: 'on a fly ball',
  ground_ball: 'on a ground ball',
  popup: 'on a pop up',
  bunt_grounder: 'on a bunt',
  bunt_popup: 'on a bunt',
  bunt_line_drive: 'on a bunt'
}

function eventsOf(play: PlayDocument): PlayEvent[] {
  return Array.isArray(play.playEvents)
    ? play.playEvents.filter((event): event is PlayEvent => isObject(event))
    : []
}

/** The play's result type, `''` when it has none. */
function eventTypeOf(play: PlayDocument): string {
  return text(play.result?.eventType)
}

/** The play's result type, or null when it has none. */
function nullableTypeOf(play: PlayDocument): string | null {
  const eventType = eventTypeOf(play)
  return eventType === '' ? null : eventType
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * A lineup change or a scorekeeper's note made during an at-bat: shown as a
 * line of its own before the at-bat, not among its pitches.
 */
function isLineupEvent(event: PlayEvent): boolean {
  if (event.isPitch === true) return false
  return isChangeType(event.details?.eventType)
}

/** The rows of one play's events, pitches numbered in order. */
function rowsOf(play: PlayDocument): PlayRow[] {
  const rows: PlayRow[] = []
  let pitches = 0
  for (const event of eventsOf(play)) {
    if (isLineupEvent(event)) continue
    if (event.isPitch === true) {
      pitches += 1
      const details = event.details ?? {}
      const row: PitchRow = {
        kind: 'pitch',
        pitchNumber: isNumber(event.pitchNumber) ? event.pitchNumber : pitches,
        call: details.call?.description ?? details.description ?? '',
        balls: event.count?.balls ?? 0,
        strikes: event.count?.strikes ?? 0
      }
      if (isNumber(event.pitchData?.startSpeed))
        row.speed = event.pitchData.startSpeed
      if (details.type?.description != null)
        row.pitchType = details.type.description
      if (details.isInPlay === true && isNumber(event.hitData?.launchSpeed))
        row.exitVelocity = event.hitData.launchSpeed
      rows.push(row)
      continue
    }
    // The marker that closes a half says nothing a reader needs.
    if (/inning[ _]ended/i.test(event.type ?? '')) continue
    const description = event.details?.description
    if (description != null && description !== '')
      rows.push({ kind: 'event', description })
  }
  return rows
}

/**
 * A finished at-bat's rows, the last pitch without its count: the at-bat is
 * over, and scorers often reset the count on that pitch. An at-bat stored
 * unfinished (a runner's out or steal between pitches, `ts_at_bat_ended`)
 * keeps its count: it still stood.
 */
function withoutFinalCount(play: PlayDocument, rows: PlayRow[]): PlayRow[] {
  if (play.about.isComplete === false || !isBatterResult(eventTypeOf(play)))
    return rows
  const last = rows.findLastIndex(row => row.kind === 'pitch')
  if (last < 0) return rows
  const { balls, strikes, ...pitch } = rows[last] as PitchRow
  return rows.map((row, index) => (index === last ? pitch : row))
}

function namedCredits(play: PlayDocument): DescribedCredit[] {
  return (play.credits ?? []).filter(
    (credit): credit is DescribedCredit =>
      credit != null &&
      typeof credit === 'object' &&
      typeof (credit as { label?: unknown }).label === 'string'
  )
}

/**
 * `describePlay` without its half-inning and score, with the trajectory of
 * the in-play pitch after the first clause:
 * `Dylan C singles on a line drive. Nasim N scores.`
 */
function sentenceOf(play: PlayDocument): string {
  const eventType = nullableTypeOf(play)
  const credits = namedCredits(play)
  const inPlay = eventsOf(play).findLast(
    event => event.details?.isInPlay === true
  )
  const phrase = TRAJECTORY_PHRASES[inPlay?.hitData?.trajectory ?? '']
  if (phrase == null) return describePlay({ eventType, credits })
  const [first, ...rest] = credits
  const head = describePlay({
    eventType,
    credits: first == null ? [] : [first]
  }).replace(/\.$/, '')
  return rest.length === 0
    ? `${head} ${phrase}.`
    : `${head} ${phrase}. ${describePlay({ eventType, credits: rest })}`
}

/**
 * The batter, named by the matchup or, for a team not on TeamStation whose
 * batters the matchup does not name, by the play's batter credit.
 */
function batterOf(play: PlayDocument): PlayLine['batter'] {
  const batter = play.matchup?.batter
  const named = batter?.fullName ?? ''
  const credited =
    named === ''
      ? (namedCredits(play).find(credit => credit.credit?.role === 'batter')
          ?.credit?.name ?? '')
      : named
  return { gumboId: batter?.id ?? null, name: credited }
}

/** The kind of out a credit's label names: `Fly out: Juan Soto (LF)` → `fly out`. */
function labelledOut(play: PlayDocument): string {
  const label = namedCredits(play).find(
    credit => credit.credit?.role !== 'batter'
  )?.label
  return (label ?? '').split(/[:,]/)[0].trim().toLowerCase()
}

/** How the batter made an out, by the play's own name for it. */
const OUT_BY_EVENT: Record<string, string> = {
  groundout: 'grounds out',
  'ground out': 'grounds out',
  flyout: 'flies out',
  'fly out': 'flies out',
  lineout: 'lines out',
  'line out': 'lines out',
  'pop out': 'pops out',
  popout: 'pops out',
  'bunt groundout': 'bunts out',
  'bunt pop out': 'pops out on a bunt',
  'bunt lineout': 'lines out on a bunt'
}

/** How the batter made an out, by the flight of the ball. */
const OUT_BY_TRAJECTORY: Record<string, string> = {
  ground_ball: 'grounds out',
  fly_ball: 'flies out',
  line_drive: 'lines out',
  popup: 'pops out',
  bunt_grounder: 'bunts out',
  bunt_popup: 'pops out on a bunt',
  bunt_line_drive: 'lines out on a bunt'
}

/**
 * What the batter did, after his name, for each result that is his. A
 * runner's result between pitches (`other_out`, `error`, `runner_placed`) is
 * no batter's: the runner it names is told instead.
 */
const BATTER_DID: Record<string, string> = {
  single: 'singles',
  double: 'doubles',
  triple: 'triples',
  home_run: 'homers',
  walk: 'walks',
  intent_walk: 'is walked intentionally',
  hit_by_pitch: 'is hit by a pitch',
  strikeout: 'strikes out',
  strike_out: 'strikes out',
  strikeout_double_play: 'strikes out',
  strikeout_triple_play: 'strikes out',
  force_out: 'grounds into a force out',
  fielders_choice: "reaches on a fielder's choice",
  fielders_choice_out: "reaches on a fielder's choice",
  grounded_into_double_play: 'grounds into a double play',
  grounded_into_triple_play: 'grounds into a triple play',
  double_play: 'hits into a double play',
  triple_play: 'hits into a triple play',
  field_error: 'reaches on an error',
  sac_fly: 'hits a sacrifice fly',
  sac_fly_double_play: 'hits a sacrifice fly',
  sac_bunt: 'lays down a sacrifice bunt',
  sac_bunt_double_play: 'lays down a sacrifice bunt',
  catcher_interf: "reaches on catcher's interference",
  batter_interference: 'is out on batter interference',
  ts_batter_out: 'is out',
  ts_manual_placement: 'is placed on base',
  ts_hr_over_limit: 'homers over the limit and is out'
}

/** Whether a result is the batter's: a plate appearance he completed. */
function isBatterResult(eventType: string): boolean {
  return eventType === 'field_out' || Object.hasOwn(BATTER_DID, eventType)
}

/** The base a batter's result puts him on, for the results that do. */
const REACHES: Record<string, string> = {
  single: '1B',
  double: '2B',
  triple: '3B',
  home_run: 'score',
  walk: '1B',
  intent_walk: '1B',
  hit_by_pitch: '1B',
  force_out: '1B',
  fielders_choice: '1B',
  fielders_choice_out: '1B',
  field_error: '1B',
  catcher_interf: '1B'
}

/** Results whose hits take the flight of the ball after them. */
const HITS: ReadonlySet<string> = new Set([
  'single',
  'double',
  'triple',
  'home_run'
])

const STRIKEOUTS: ReadonlySet<string> = new Set([
  'strikeout',
  'strike_out',
  'strikeout_double_play',
  'strikeout_triple_play'
])

const BASES = ['1B', '2B', '3B', 'score']

/** How far round a base is: `1B` is 0, `score` is 3; -1 for none. */
function baseRank(base: string | null): number {
  return base == null ? -1 : BASES.indexOf(base)
}

/** `1B` → `1st`, `score` → `home`. */
function baseName(base: string | null | undefined): string {
  switch (base) {
    case '1B':
      return '1st'
    case '2B':
      return '2nd'
    case '3B':
      return '3rd'
    default:
      return 'home'
  }
}

/** Where a move sits among the play's events; unknown ones go last. */
function playIndexOf(move: RunnerMove): number {
  const at = move.details?.playIndex
  return isNumber(at) ? at : Number.MAX_SAFE_INTEGER
}

/**
 * A play's runner moves in the order they were made. A feed lists a
 * runner's move on the ball in play before his steal earlier in the at-bat;
 * each move's `playIndex` is the event it belongs to, so that order is kept,
 * and the listed order among moves of the same event or of none.
 */
function runnersOf(play: PlayDocument): RunnerMove[] {
  if (!Array.isArray(play.runners)) return []
  return play.runners
    .filter((move): move is RunnerMove => isObject(move))
    .map((move, order) => ({ move, order }))
    .sort((a, b) => {
      const by = playIndexOf(a.move) - playIndexOf(b.move)
      return by !== 0 ? by : a.order - b.order
    })
    .map(item => item.move)
}

function inPlayEvent(play: PlayDocument): PlayEvent | undefined {
  return eventsOf(play).findLast(event => event.details?.isInPlay === true)
}

/**
 * The batter's clause: `grounds out`, `doubles on a line drive`. `story` is
 * the batter's own path, which tells a dropped third strike he reached on.
 */
function batterDid(
  play: PlayDocument,
  story: RunnerStory | undefined
): string | null {
  const eventType = eventTypeOf(play)
  const trajectory = inPlayEvent(play)?.hitData?.trajectory ?? ''
  if (eventType === 'field_out') {
    const named = OUT_BY_EVENT[text(play.result?.event).toLowerCase()]
    return (
      named ??
      OUT_BY_TRAJECTORY[trajectory] ??
      OUT_BY_EVENT[labelledOut(play)] ??
      'is out'
    )
  }
  if (STRIKEOUTS.has(eventType) && reachedSafely(story))
    return 'strikes out and reaches on a dropped third strike'
  const did = BATTER_DID[eventType]
  if (did == null) return null
  const phrase = HITS.has(eventType) ? TRAJECTORY_PHRASES[trajectory] : null
  return phrase == null ? did : `${did} ${phrase}`
}

/** The batter got on base and was not put out on the play. */
function reachedSafely(story: RunnerStory | undefined): boolean {
  return story?.end != null && story.outAt == null
}

/**
 * What the batter did after his result, when it took him further than the
 * result does or he was put out past it: `Max Muncy to 2nd`,
 * `Max Muncy out at 2nd`. Null when there is nothing more to say.
 */
function batterAfter(
  eventType: string,
  story: RunnerStory | undefined
): string | null {
  if (story == null || story.name === '') return null
  const base =
    REACHES[eventType] ??
    (STRIKEOUTS.has(eventType) && reachedSafely(story) ? '1B' : null)
  if (base == null) return null
  if (story.outAt != null)
    return story.end != null || baseRank(story.outAt) > baseRank(base)
      ? `${story.name} out at ${baseName(story.outAt)}`
      : null
  if (baseRank(story.end) <= baseRank(base)) return null
  return story.end === 'score'
    ? `${story.name} scores`
    : `${story.name} to ${baseName(story.end)}`
}

/**
 * A runner out on a play that is no batter's: caught stealing, picked off,
 * or put out between pitches some other way (`other_out`).
 */
function runnerOutDid(eventType: string, base: string): string | null {
  if (eventType.startsWith('caught_stealing'))
    return `caught stealing ${baseName(base)}`
  if (eventType.startsWith('pickoff_caught_stealing'))
    return `picked off stealing ${baseName(base)}`
  if (eventType.startsWith('pickoff')) return `picked off at ${baseName(base)}`
  if (eventType === 'other_out') return `out at ${baseName(base)}`
  return null
}

interface RunnerStory {
  name: string
  id: number | null
  stole: string | null
  /** The last base he reached safely on the play. */
  end: string | null
  outAt: string | null
  moved: boolean
  /** The batter's own path from home, which the batter's clause tells. */
  batter: boolean
  /** The base he was placed on to start an extra half, if he was. */
  placed: string | null
}

/**
 * Whose path is the batter's: by the matchup's batter id; with none, by the
 * batter's name; with neither, null, and the runner who starts from home is
 * taken for him.
 */
function batterKeyOf(play: PlayDocument, moves: RunnerMove[]): string | null {
  const id = play.matchup?.batter?.id
  if (isNumber(id)) return `id:${id}`
  const name = batterOf(play).name
  if (
    name !== '' &&
    moves.some(
      move =>
        move.details?.runner?.id == null &&
        move.details?.runner?.fullName === name
    )
  )
    return `name:${name}`
  return null
}

/** The key a runner's moves are gathered under: his id, or his name. */
function runnerKeyOf(move: RunnerMove): string {
  const runner = move.details?.runner
  return runner?.id != null
    ? `id:${runner.id}`
    : `name:${runner?.fullName ?? ''}`
}

/**
 * Whether a move is the batter's own: by `batterKey`, or, with none, any move
 * from home but a runner's placement to start an extra half.
 */
function isBatterMove(move: RunnerMove, batterKey: string | null): boolean {
  if (batterKey != null) return runnerKeyOf(move) === batterKey
  return (
    baseOf(move.movement?.start) == null &&
    move.details?.eventType !== 'runner_placed'
  )
}

/**
 * Each runner's part in the play, in the order the play first moves them.
 * A runner placed on base to start an extra half moves from home too, but is
 * no batter: his placement is no part of the play, what he did after it is.
 */
function runnerStories(play: PlayDocument): RunnerStory[] {
  const stories = new Map<string, RunnerStory>()
  const moves = runnersOf(play)
  const batterKey = batterKeyOf(play, moves)
  // A runner named by neither id nor name is followed by his own path: each
  // of his moves starts where his last one ended.
  const anonymousAt = new Map<string, string>()
  let anonymous = 0
  for (const move of moves) {
    const runner = move.details?.runner
    const name = runner?.fullName ?? ''
    let key = runnerKeyOf(move)
    if (runner?.id == null && name === '') {
      const from = text(move.movement?.start)
      key = anonymousAt.get(from) ?? `anon:${anonymous++}`
      anonymousAt.delete(from)
      const to = text(move.movement?.end)
      if (move.movement?.isOut !== true && to !== '') anonymousAt.set(to, key)
    }
    let story = stories.get(key)
    if (story == null) {
      story = {
        name,
        id: runner?.id ?? null,
        stole: null,
        end: null,
        outAt: null,
        moved: false,
        batter: false,
        placed: null
      }
      stories.set(key, story)
    }
    const start = baseOf(move.movement?.start)
    const end = baseOf(move.movement?.end)
    const fromHome = start == null
    if (isBatterMove(move, batterKey)) story.batter = true
    if (move.movement?.isOut === true) {
      story.outAt = baseOf(move.movement.outBase)
      story.moved = true
      continue
    }
    if (end == null || end === start) continue
    if (fromHome && !story.batter) {
      story.placed = end
      continue
    }
    if (text(move.details?.movementReason).includes('stolen_base'))
      story.stole = end
    story.end = end
    story.moved = true
  }
  return [...stories.values()].filter(
    story => story.moved || story.placed != null
  )
}

/** One runner's clause: `Juan Soto scores`, `Juan Soto out at 2nd`. */
function runnerClause(story: RunnerStory): string | null {
  if (story.name === '' || !story.moved) return null
  const parts: string[] = []
  if (story.stole != null)
    parts.push(
      story.stole === 'score'
        ? 'steals home'
        : `steals ${baseName(story.stole)}`
    )
  if (story.outAt != null)
    parts.push(
      `${parts.length > 0 ? 'is out' : 'out'} at ${baseName(story.outAt)}`
    )
  else if (story.end != null && story.end !== story.stole)
    parts.push(
      story.end === 'score'
        ? 'scores'
        : `${story.stole == null ? 'to' : 'advances to'} ${baseName(story.end)}`
    )
  return parts.length === 0 ? null : `${story.name} ${parts.join(' and ')}`
}

/**
 * The runners' clauses: each runner the play moves, by name, but the batter
 * and those in `skip`, told already. A play that carries no runners, or
 * runners it does not name (an opponent not on TeamStation), says them from
 * its runner credits (`Run: Juan Soto`).
 */
function runnerClauses(
  play: PlayDocument,
  all: RunnerStory[],
  skip: ReadonlySet<RunnerStory>,
  skipName: string
): string[] {
  const stories = all.filter(
    story =>
      !story.batter &&
      !skip.has(story) &&
      (story.id != null || story.name !== skipName)
  )
  const told = stories
    .map(runnerClause)
    .filter((clause): clause is string => clause != null)
  if (stories.length > 0 && stories.every(story => story.name !== ''))
    return told
  const named = new Set(all.map(story => story.name))
  const credits = namedCredits(play).filter(
    credit =>
      credit.credit?.role === 'runner' &&
      credit.credit.name !== skipName &&
      !named.has(credit.credit.name)
  )
  if (credits.length === 0) return told
  return [
    ...told,
    ...describePlay({ eventType: null, credits }).replace(/\.$/, '').split('. ')
  ]
}

/**
 * The main play of a result that is no batter's, told by the runner it
 * names: caught stealing, picked off, put out or taking a base on an error
 * between pitches, placed on base to start an extra half.
 */
function runnerLead(
  eventType: string,
  stories: RunnerStory[]
): { clause: string; story: RunnerStory } | null {
  const out = stories.find(story => story.outAt != null)
  const said = out == null ? null : runnerOutDid(eventType, out.outAt ?? '')
  if (out != null && said != null && out.name !== '')
    return { clause: `${out.name} ${said}`, story: out }
  if (eventType === 'error') {
    const safe = stories.find(story => !story.batter && reachedSafely(story))
    const clause = safe == null ? null : runnerClause(safe)
    if (safe != null && clause != null)
      return { clause: `${clause} on an error`, story: safe }
  }
  if (eventType === 'runner_placed') {
    const placed = stories.find(
      story => story.placed != null && story.name !== ''
    )
    if (placed != null)
      return {
        clause: `${placed.name} is placed on ${baseName(placed.placed)}`,
        story: placed
      }
  }
  return null
}

/**
 * The play from the side at bat: the batter's clause, then each runner's,
 * then what the batter did after his result. A play no batter's or runner's
 * clause fits is said as `describePlay` says it.
 */
function headlineOf(play: PlayDocument): { sentence: string; lead?: string } {
  const batter = batterOf(play)
  const eventType = eventTypeOf(play)
  // Nobody batted.
  if (eventType === 'ts_automatic_out') {
    const sentence = 'Empty spot — automatic out.'
    return { sentence, lead: sentence }
  }
  const stories = runnerStories(play)
  const own = stories.find(story => story.batter)
  const skip = new Set<RunnerStory>()
  let first: string | null = null
  let after: string | null = null
  const did = batterDid(play, own)
  if (did != null) {
    // A batter the play does not name (an opponent's out credits only the
    // fielders) is still the subject: `Strikes out.`
    first =
      batter.name === ''
        ? `${did.charAt(0).toUpperCase()}${did.slice(1)}`
        : `${batter.name} ${did}`
    after = batterAfter(eventType, own)
  } else {
    const lead = runnerLead(eventType, stories)
    if (lead != null) {
      first = lead.clause
      skip.add(lead.story)
    }
  }
  if (first == null) return { sentence: sentenceOf(play) }
  // The batter's own run on a home run is in his clause already.
  const clauses = [first, ...runnerClauses(play, stories, skip, batter.name)]
  if (after != null) clauses.push(after)
  return { sentence: `${clauses.join('. ')}.`, lead: `${first}.` }
}

/**
 * `Max Muncy (3B)`; the position alone, `2B`, for a fielder the play does not
 * name (an imported play often credits only where the ball went).
 */
function fielder(name: string, position: string): string {
  if (position == null || position === '') return name
  return name === '' ? position : `${name} (${position})`
}

/** Fielders from a credit's label, `Out at 1st: A (1B) from B (3B)`. */
function chainOfLabel(credit: DescribedCredit): string[] {
  const at = credit.label.indexOf(':')
  if (at < 0) return []
  const rest = credit.label.slice(at + 1).trim()
  const to = rest.split(' to ')
  if (to.length > 1) return to.map(part => part.trim())
  const [who, from] = rest.split(' from ')
  const assists = from == null ? [] : from.split(', ').map(part => part.trim())
  return [...assists, who.trim()].filter(part => part !== '')
}

/** Chains that share an end, `A to B` and `B to C`, joined as `A to B to C`. */
function joined(chains: string[][]): string[][] {
  const out: string[][] = []
  for (const chain of chains) {
    if (chain.length === 0) continue
    const last = out.at(-1)
    if (last?.at(-1) === chain[0]) last?.push(...chain.slice(1))
    else out.push([...chain])
  }
  return out
}

/**
 * Whether a move's fielding credits are the catcher's putout alone: how a
 * feed credits the out of a batter who strikes out.
 */
function isLoneCatcherPutout(credits: RunnerCredit[]): boolean {
  const fielding = credits.filter(
    c => c.credit === 'f_assist' || c.credit === 'f_putout'
  )
  return (
    fielding.length === 1 &&
    fielding[0].credit === 'f_putout' &&
    text(fielding[0].position?.abbreviation) === 'C'
  )
}

/**
 * Who fielded the play's outs and who threw to whom, and who erred; the
 * pitcher on a strikeout. Null when neither fielder nor pitcher took part.
 * A strikeout's batter put out by the catcher alone, as a feed credits it,
 * names the pitcher instead. A home run over the limit is the engine's out,
 * not a fielder's, so the putout it is credited with names nobody.
 */
function detailOf(play: PlayDocument): string | null {
  const eventType = eventTypeOf(play)
  const strikeout = STRIKEOUTS.has(eventType)
  const overLimit = eventType === 'ts_hr_over_limit'
  const chains: string[][] = []
  const errors: string[] = []
  let credited = false
  const who = (c: RunnerCredit): string =>
    fielder(text(c.player?.fullName), text(c.position?.abbreviation))
  const moves = runnersOf(play)
  const batterKey = batterKeyOf(play, moves)
  for (const move of moves) {
    // Skip what is no credit, as `errorCredits` does.
    const credits: RunnerCredit[] = Array.isArray(move.credits)
      ? move.credits.filter((c): c is RunnerCredit => isObject(c))
      : []
    const batterMove = isBatterMove(move, batterKey)
    const unfielded =
      (strikeout && batterMove && isLoneCatcherPutout(credits)) ||
      (overLimit && batterMove)
    if (unfielded) credited = true
    const chain = unfielded
      ? []
      : credits
          .filter(c => c.credit === 'f_assist' || c.credit === 'f_putout')
          .map(who)
          .filter(part => part !== '')
    if (chain.length > 0) chains.push(chain)
    for (const c of credits)
      if (text(c.credit).includes('error')) errors.push(`Error by ${who(c)}`)
  }
  if (!credited && chains.length === 0 && errors.length === 0) {
    // No runner credits: the engine's labels name the same fielders.
    for (const credit of namedCredits(play))
      if (credit.credit?.role === 'fielder') {
        const chain = chainOfLabel(credit)
        if (chain.length > 0) chains.push(chain)
      }
  }
  const parts = joined(chains).map(chain => chain.join(' to '))
  parts.push(...errors)
  if (parts.length === 0 && strikeout) {
    const credit = namedCredits(play).find(
      one => one.credit?.role === 'pitcher'
    )
    const name = credit?.credit?.name ?? play.matchup?.pitcher?.fullName ?? ''
    if (name !== '') parts.push(fielder(name, 'P'))
  }
  return parts.length === 0 ? null : parts.join(' · ')
}

/** The pill's words: the play's own name for its result, or its type's. */
function outcomeOf(play: PlayDocument): string {
  const event = text(play.result?.event)
  return event !== '' ? event : eventTypeName(nullableTypeOf(play))
}

function lineOf(
  play: PlayDocument,
  input: PlaysStreamInput,
  outsBefore: number
): PlayLine {
  const rows = withoutFinalCount(play, rowsOf(play))
  const outs = play.count?.outs ?? null
  const line: PlayLine = {
    kind: 'atBat',
    key: String(play.about.atBatIndex),
    atBatIndex: play.about.atBatIndex,
    batter: batterOf(play),
    outcome: outcomeOf(play),
    ...headlineOf(play),
    ...(eventTypeOf(play) === 'ts_automatic_out'
      ? { noBatter: true as const }
      : {}),
    detail: detailOf(play),
    outs,
    newOuts: outs != null && outs > outsBefore ? outs : null,
    rows,
    expandable: rows.some(row => row.kind === 'pitch'),
    inProgress: false
  }
  const away = play.result?.awayScore
  const home = play.result?.homeScore
  if (play.about.isScoringPlay === true && isNumber(away) && isNumber(home)) {
    const top = play.about.halfInning === 'top'
    line.score = `${input.away.name} ${away}, ${input.home.name} ${home}`
    line.scoreSides = [
      { name: input.away.name, runs: away, scored: top },
      { name: input.home.name, runs: home, scored: !top }
    ]
  }
  return line
}

function inProgressLineOf(play: PlayDocument): PlayLine {
  const rows = rowsOf(play)
  const batter = batterOf(play)
  const outs = play.count?.outs ?? 0
  return {
    kind: 'atBat',
    key: String(play.about.atBatIndex),
    atBatIndex: play.about.atBatIndex,
    batter,
    outcome: null,
    sentence: sprintf(
      lstrings.plays_batting,
      batter.name,
      play.count?.balls ?? 0,
      play.count?.strikes ?? 0,
      plural(outs, lstrings.plays_outs_one, lstrings.plays_outs_other)
    ),
    detail: null,
    outs,
    newOuts: null,
    rows,
    expandable: rows.some(row => row.kind === 'pitch'),
    inProgress: true
  }
}

/** Lineup changes, which swap one player for another. */
const SWAPS: ReadonlySet<string> = new Set([
  'pitching_substitution',
  'offensive_substitution',
  'defensive_substitution',
  'defensive_switch',
  'pitcher_switch',
  'umpire_substitution',
  'ts_courtesy_runner',
  'ts_batting_order'
])

/** The icon for a change of type `eventType`. */
function changeIcon(eventType: string): ChangeIcon {
  const listed = normalizeEventType(eventType)
  if (SWAPS.has(listed)) return 'swap_horiz'
  if (NOTES.has(listed)) return 'mic'
  return 'sports_baseball'
}

/** A lineup change or a note, of a play's own type or an event's. */
function isChangeType(eventType: unknown): boolean {
  const type = normalizeEventType(text(eventType))
  return SWAPS.has(type) || NOTES.has(type)
}

/** The lineup changes and notes made during an at-bat, as lines of their own. */
function liftedChangesOf(play: PlayDocument): PlayLine[] {
  const lines: PlayLine[] = []
  for (const event of eventsOf(play)) {
    if (!isLineupEvent(event)) continue
    const description = text(event.details?.description)
    if (description === '') continue
    const eventType = text(event.details?.eventType)
    lines.push({
      kind: 'change',
      key: `${play.about.atBatIndex}.${lines.length}`,
      atBatIndex: play.about.atBatIndex,
      batter: { gumboId: null, name: '' },
      outcome: null,
      label: eventTypeName(eventType),
      icon: changeIcon(eventType),
      sentence: description,
      detail: null,
      outs: null,
      newOuts: null,
      rows: [],
      expandable: false,
      inProgress: false
    })
  }
  return lines
}

/**
 * A play that is no turn at bat, as lines of its own: one for each lineup
 * change or note among its events, or, when it holds none, one said by its
 * description or its type.
 */
function changeLinesOf(play: PlayDocument): PlayLine[] {
  const batter = batterOf(play)
  const outs = play.count?.outs ?? null
  const own = liftedChangesOf(play)
  if (own.length > 0)
    return own.map((line, n) => ({
      ...line,
      // The play's own index, as a line of one play; a second change of it
      // keeps its `<index>.<n>`.
      key: n === 0 ? String(play.about.atBatIndex) : line.key,
      batter,
      outs
    }))
  return [changeLineOf(play)]
}

/** A play that is no turn at bat and holds no change event, as a line. */
function changeLineOf(play: PlayDocument): PlayLine {
  const eventType = nullableTypeOf(play)
  const events = rowsOf(play)
    .filter((row): row is EventRow => row.kind === 'event')
    .map(row => row.description)
  // An empty description is none, as `liftedChangesOf` reads it.
  const own = text(play.result?.description)
  const description =
    own !== ''
      ? own
      : events.length > 0
        ? events.join(' ')
        : describePlay({ eventType, credits: namedCredits(play) })
  const listed = normalizeEventType(eventType ?? '')
  return {
    kind: 'change',
    key: String(play.about.atBatIndex),
    atBatIndex: play.about.atBatIndex,
    batter: batterOf(play),
    outcome: null,
    label: eventTypeName(eventType),
    icon: changeIcon(listed),
    sentence: description,
    detail: null,
    outs: play.count?.outs ?? null,
    newOuts: null,
    rows: [],
    expandable: false,
    inProgress: false
  }
}

/** Notes a scorekeeper adds between plays, shown as lines of their own. */
const NOTES: ReadonlySet<string> = new Set(['game_advisory', 'injury'])

/**
 * Plays that stand for no turn at bat, change nobody and note nothing: a
 * score put right.
 */
function isPlaceholder(play: PlayDocument): boolean {
  return (
    isRealPlay(play) &&
    !isTurnAtBat(play as GumboPlay) &&
    !isChangeType(eventTypeOf(play))
  )
}

function halfKey(inning: number, half: 'top' | 'bottom'): string {
  return `${half}-${inning}`
}

function figures(side: InningSide | undefined): HalfSummary {
  const summary: HalfSummary = {}
  if (isNumber(side?.runs)) summary.runs = side.runs
  if (isNumber(side?.hits)) summary.hits = side.hits
  if (isNumber(side?.leftOnBase)) summary.leftOnBase = side.leftOnBase
  return summary
}

/** The stream of a game's plays, oldest first, grouped by half-inning. */
export function playsStream(input: PlaysStreamInput): HalfInning[] {
  const stored = [...(input.plays as PlayDocument[])]
    .filter(
      play =>
        isNumber(play.about.inning) &&
        (play.about.halfInning === 'top' ||
          play.about.halfInning === 'bottom') &&
        !isPlaceholder(play)
    )
    .sort((a, b) => a.about.atBatIndex - b.about.atBatIndex)
  const current = input.currentPlay as PlayDocument | null
  // A stored play for the at-bat in progress (one reopened by an undo) no
  // longer stands: the at-bat in progress takes its place. A current play
  // with no batter is no at-bat: the engine's placeholder while none can
  // open (the batter due is on base, or the fielding side has no pitcher).
  const ordered =
    current?.matchup?.batter != null &&
    isNumber(current.about.inning) &&
    (current.about.halfInning === 'top' ||
      current.about.halfInning === 'bottom')
      ? [
          ...stored.filter(
            play => play.about.atBatIndex !== current.about.atBatIndex
          ),
          current
        ]
      : stored

  const halves: HalfInning[] = []
  const byKey = new Map<string, HalfInning>()
  for (const play of ordered) {
    const inning = play.about.inning!
    const side = play.about.halfInning!
    const key = halfKey(inning, side)
    let half = byKey.get(key)
    if (half == null) {
      half = {
        key,
        inning,
        half: side,
        label: sprintf(
          side === 'top' ? lstrings.plays_half_top : lstrings.plays_half_bottom,
          ordinal(inning)
        ),
        battingTeam: side === 'top' ? input.away.name : input.home.name,
        lines: []
      }
      byKey.set(key, half)
      halves.push(half)
    }
    const inProgress = play === current
    // A lineup change or a note is a line of its own, where it happened.
    if (
      !inProgress &&
      (!isTurnAtBat(play as GumboPlay) || isChangeType(eventTypeOf(play)))
    ) {
      half.lines.push(...changeLinesOf(play))
      continue
    }
    // The outs before the play: the last count the half knows, 0 at its
    // start. A line whose count is unknown says nothing of them.
    const before = half.lines.findLast(
      line => line.kind === 'atBat' && line.outs != null
    )?.outs
    half.lines.push(...liftedChangesOf(play))
    half.lines.push(
      inProgress ? inProgressLineOf(play) : lineOf(play, input, before ?? 0)
    )
  }
  summarize(halves, input)
  return halves
}

/**
 * Ends each half that has ended with its runs, hits, errors and runners
 * left. A half no one batted in, one that holds only lineup changes (a
 * pitching change before the game was called), was never played: it keeps
 * its lines but has no summary.
 */
function summarize(halves: HalfInning[], input: PlaysStreamInput): void {
  const ended = halves.filter(
    (half, index) =>
      (input.final || index < halves.length - 1) &&
      half.lines.some(line => line.kind === 'atBat')
  )
  if (ended.length === 0) return
  // The plays of the halves that ended, which come before the one being
  // played: their line score is the scoreboard's up to there.
  const keys = new Set(ended.map(half => half.key))
  const innings = lineScoreOfPlays(
    input.plays.filter(
      play =>
        play.about.inning != null &&
        (play.about.halfInning === 'top' ||
          play.about.halfInning === 'bottom') &&
        keys.has(halfKey(play.about.inning, play.about.halfInning))
    )
  ).innings
  // The runs, from the scores put right outside those halves too: a reopened
  // game's carried score stands in halves that hold nothing else, and is no
  // part of what the next half scored. All of it counts, though one of its
  // halves is being played again: the inning can be corrected to an earlier
  // one.
  const playing = input.final ? undefined : halves.at(-1)?.key
  const scored = lineScoreOfPlays(
    input.plays.filter(play => {
      const { about, result } = play
      const { inning, halfInning } = about
      if (inning == null || (halfInning !== 'top' && halfInning !== 'bottom'))
        return false
      const key = halfKey(inning, halfInning)
      return (
        keys.has(key) ||
        isCarriedScore(play) ||
        (key !== playing && result.eventType === 'score_correction')
      )
    })
  ).innings
  for (const half of ended) {
    const inning = innings.find(one => one.num === half.inning)
    const inningScored = scored.find(one => one.num === half.inning)
    const batting = half.half === 'top' ? inning?.away : inning?.home
    const fielding = half.half === 'top' ? inning?.home : inning?.away
    const scoring =
      half.half === 'top' ? inningScored?.away : inningScored?.home
    const summary = figures(batting)
    if (isNumber(scoring?.runs)) summary.runs = scoring.runs
    // Errors are charged to the side in the field.
    if (isNumber(fielding?.errors)) summary.errors = fielding.errors
    half.summary = summary
  }
}
