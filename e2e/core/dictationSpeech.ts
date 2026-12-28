import { spawnSync } from 'node:child_process'

import NodeSocket from 'ws'

import {
  atRest,
  initialScoringState,
  scoringReducer
} from '../../src/app/scoring/scoringMachine'
import type { ScoringState } from '../../src/app/scoring/scoringTypes'
import {
  asDictationReply,
  DEFAULT_DICTATION_MODEL,
  type DictationReply,
  type DictationUp,
  TeamStationClient
} from '../../src/common/api'
import {
  keyterms,
  promptContext,
  SCORING_FEATURES,
  shortName
} from '../../src/common/scoring/actions'
import {
  explicitPlaceholders,
  resolveRosterCommands,
  type RosterCommand,
  rosterPrompt,
  rosterSituation,
  type SaidRosterCommand
} from '../../src/common/scoring/rosterCommands'
import type { GameState } from '../../src/common/scoring/state'
import { HARNESS_MAILBOX } from '../../src/server/dev/fixtures/address'
import { type SpeechSettings, synthesize } from '../../src/server/replay/speech'
import { DICTATION_PATH } from '../../src/server/socket/upgradePaths'
import { nodePasswordKdf } from '../rigs/passwordKdfStub'
import { readHandleFile } from './attach'
import { retryWhileBusy } from './busyRetry'
import {
  type From,
  gameOf,
  type PlayExpected,
  type RosterExpected,
  SPEECH_CASES,
  type SpeechCase
} from './dictationSpeechCases'
import {
  requireDropletHandle,
  seedOnStack,
  withOpenStack
} from './dropletStack'
import type { FixtureManifest } from './fixtures'
import { BlockedError, HarnessError } from './result'
import { loadSettings, readSecret } from './settings'
import { toolPath } from './tools'

/**
 * What dictated sentences score, spoken aloud: each case of
 * `dictationSpeechCases.ts` is synthesised, sent to a stack's dictation
 * socket as a microphone's audio is, and its reply scored by the app's own
 * reducer. The recogniser, the prompt and the model are the stack's, the
 * reducer this checkout's; no browser or device takes part. Run under the
 * end-to-end runner, against a stack brought up with `real-dictation`:
 *
 *   npm run e2e -- exec --secret-names speech -- npm run test.speech -- \
 *     --stack-handle <file> [--only <case>]… [--samples <n>] [--jobs <n>]
 *
 * It exits 0 when every case passes, 1 when one is under its rate, and 2
 * when it could not be run: no stack, no key, or arguments it cannot read.
 */

const DEFAULT_SAMPLES = 5
const DEFAULT_PASS_PERCENT = 80
const DEFAULT_JOBS = 4

/** The socket's audio: 16 kHz mono 16-bit, 100 ms a frame. */
const BYTES_PER_MS = 32
const FRAME_MS = 100
const SILENCE_MS = 500
/** How long a reply may take once the audio has ended. */
const REPLY_MS = 60_000
const OPEN_MS = 15_000

/** What a sample's reply came to, once the app has scored it. */
export type Outcome =
  | PlayOutcome
  | { kind: 'asked'; question: string }
  | { kind: 'refused'; message: string }
  | RosterOutcome

export interface PlayOutcome {
  kind: 'play'
  eventType?: string
  foulCaught: boolean
  outs: number
  batterOut: boolean
  caughtBy?: string
  credits: string[]
  ends: Partial<Record<From, string>>
  calls: string[]
}

export interface RosterOutcome {
  kind: 'roster'
  /** How the name said fits: a player's own, near one, near several, or nobody's. */
  name: 'exact' | 'near' | 'tied' | 'nobody'
  commands?: RosterCommand[]
  problem?: string
}

export interface Sample {
  result: 'passed' | 'missed' | 'error'
  heard?: string
  misheard: boolean
  reply?: DictationReply
  outcome?: Outcome
  /** What was not as expected, or the error. */
  why: string[]
}

export interface CaseReport {
  id: string
  samples: number
  passed: number
  needed: number
  misheard: number
  errors: number
  misses: string[]
  /** An unplaced caught foul was an outfielder's in some sample. */
  outfielder: boolean
  ok: boolean
}

// ---------------------------------------------------------------------------
// Scoring a reply

const BASE_NAMES = ['batter', '1B', '2B', '3B', 'home'] as const
const OUTFIELD: readonly string[] = ['LF', 'CF', 'RF']
/** A sentence's picture never takes near this many steps. */
const MAX_STEPS = 300

/** Runs a dictated play's pictures and runners to their end, as the screen does. */
function settled(start: ScoringState): ScoringState {
  let state = start
  for (let step = 0; step < MAX_STEPS && !atRest(state); step++) {
    const shown = state.presentation
    if (shown == null) {
      const motion = state.motions.find(m => !m.complete && m.held !== true)
      if (motion == null) break
      state = scoringReducer(state, {
        type: 'MOTION_DONE',
        id: motion.id,
        generation: motion.generation
      })
      continue
    }
    if (shown.kind === 'hit' && shown.stage === 'swing')
      state = scoringReducer(state, {
        type: 'PRESENTATION_CONTACT',
        id: shown.id,
        generation: shown.generation
      })
    const now = state.presentation ?? shown
    state = scoringReducer(state, {
      type: 'PRESENTATION_DONE',
      id: now.id,
      generation: now.generation,
      stage: now.stage
    })
  }
  return state
}

/** What the app has scored once a dictated sentence is played out. */
function playOutcome(state: ScoringState): PlayOutcome {
  const { allPlays, currentPlay } = state.session.liveData.plays
  const plays = [...allPlays, ...(currentPlay == null ? [] : [currentPlay])]
  const outcome: PlayOutcome = {
    kind: 'play',
    foulCaught: state.log.some(
      action => action.type === 'result' && action.foulCaught === true
    ),
    outs: 0,
    batterOut: false,
    credits: [],
    ends: {},
    calls: state.log.flatMap(action =>
      action.type === 'pitch' ? [action.call] : []
    )
  }
  for (const play of plays) {
    if (play.result.eventType !== '') outcome.eventType = play.result.eventType
    for (const { movement, credits } of play.runners) {
      const from = BASE_NAMES[movement.originBase] as From
      const to = BASE_NAMES[movement.end]
      if (movement.isOut) outcome.outs++
      outcome.ends[from] = movement.isOut ? `out ${to}` : to
      if (from === 'batter' && movement.isOut) outcome.batterOut = true
      for (const { credit, position } of credits) {
        const what = credit.replace(/^f_/, '')
        outcome.credits.push(`${from} ${what} ${position}`)
        if (from === 'batter' && what === 'putout') outcome.caughtBy = position
      }
    }
  }
  return outcome
}

const lettersOf = (text: string): string =>
  text
    .normalize('NFD')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')

/** The names said in a roster command. */
function namesSaid(command: SaidRosterCommand): string[] {
  if (command.type === 'addPlayer') return []
  const said =
    command.type === 'setLineup'
      ? command.order
      : 'places' in command
        ? command.places.map(place => place.player)
        : [command.player]
  return said.flatMap(({ name }) => (name == null ? [] : [name]))
}

/** The players a name is exactly one of the names of. */
function namedExactly(game: GameState, name: string): number[] {
  const said = lettersOf(name)
  return Object.values(game.gameData.players)
    .filter(player =>
      [player.fullName, player.firstName, player.lastName, shortName(player)]
        .filter(own => own != null)
        .some(own => lettersOf(own) === said)
    )
    .map(player => player.id)
}

function rosterOutcome(
  game: GameState,
  transcript: string,
  roster: SaidRosterCommand[]
): RosterOutcome | { kind: 'asked'; question: string } {
  const found = resolveRosterCommands(
    game,
    explicitPlaceholders(roster, transcript),
    rosterSituation(game)
  )
  if ('question' in found)
    return { kind: 'asked', question: found.question.question }
  const exact = roster
    .flatMap(namesSaid)
    .every(name => namedExactly(game, name).length > 0)
  if ('problem' in found)
    return {
      kind: 'roster',
      name: found.problem.includes(' could be ')
        ? 'tied'
        : exact
          ? 'exact'
          : 'nobody',
      problem: found.problem
    }
  return {
    kind: 'roster',
    name: exact ? 'exact' : 'near',
    commands: found.commands
  }
}

/** Scores a reply in `game` as the scoring screen does. */
export function outcomeOf(
  game: GameState,
  reply: Extract<DictationReply, { kind: 'actions' | 'ask' | 'error' }>
): Outcome {
  if (reply.kind === 'ask') return { kind: 'asked', question: reply.question }
  if (reply.kind === 'error') return { kind: 'refused', message: reply.message }
  const { transcript, actions, roster = [] } = reply
  if (roster.length > 0)
    return actions.length > 0
      ? { kind: 'refused', message: 'A roster change was sent with a play' }
      : rosterOutcome(game, transcript, roster)
  if (reply.undo === true)
    return { kind: 'refused', message: 'The last play was taken back' }
  if (actions.length === 0)
    return {
      kind: 'refused',
      message: `Nothing was scored: ${reply.dropped.map(problem => problem.message).join('; ')}`
    }
  const state = settled(
    scoringReducer(initialScoringState(game, true), {
      type: 'DICTATED',
      transcript,
      actions
    })
  )
  if (state.dictationQuestion != null)
    return { kind: 'asked', question: state.dictationQuestion.question }
  if (state.dictation?.problem != null)
    return { kind: 'refused', message: state.dictation.problem.message }
  if (!atRest(state))
    return { kind: 'refused', message: 'The play never came to rest' }
  return playOutcome(state)
}

// ---------------------------------------------------------------------------
// Checking an outcome

const described = (outcome: Outcome): string =>
  outcome.kind === 'asked'
    ? `asked "${outcome.question}"`
    : outcome.kind === 'refused'
      ? `refused: ${outcome.message}`
      : JSON.stringify(outcome)

function playMisses(expected: PlayExpected, outcome: Outcome): string[] {
  if (outcome.kind !== 'play')
    return expected.mayScoreNothing === true && outcome.kind !== 'roster'
      ? []
      : [described(outcome)]
  const misses: string[] = []
  type Value = string | number | boolean | undefined
  const same = (what: string, wanted: Value, got: Value): void => {
    if (wanted !== undefined && wanted !== got)
      misses.push(`${what} is ${String(got)}, not ${String(wanted)}`)
  }
  const among = (
    what: string,
    wanted: readonly string[] | undefined,
    got: string | undefined
  ): void => {
    if (wanted != null && (got == null || !wanted.includes(got)))
      misses.push(`${what} is ${got ?? 'nobody'}, not ${wanted.join(' or ')}`)
  }
  same('caught foul', expected.foulCaught, outcome.foulCaught)
  among('the event', expected.eventTypes, outcome.eventType)
  same('outs', expected.outs, outcome.outs)
  same('batter out', expected.batterOut, outcome.batterOut)
  among('the catch', expected.caughtBy, outcome.caughtBy)
  same('the pitches', expected.calls?.join(), outcome.calls.join())
  for (const credit of expected.credits ?? [])
    if (!outcome.credits.includes(credit))
      misses.push(`no ${credit} in ${outcome.credits.join(', ')}`)
  for (const [from, to] of Object.entries(expected.ends ?? {}))
    same(`the runner from ${from}`, to, outcome.ends[from as From])
  return misses
}

function rosterMisses(
  game: GameState,
  expected: RosterExpected,
  outcome: Outcome,
  said: string[]
): string[] {
  if (outcome.kind !== 'roster') return [described(outcome)]
  const { name, commands, problem } = outcome
  if (commands == null) {
    if (expected.tieEnds == null || name !== 'tied') return [described(outcome)]
    return problem?.endsWith(expected.tieEnds) === true
      ? []
      : [`"${problem ?? ''}" does not end "${expected.tieEnds}"`]
  }
  // A name near several is found only when it was heard as one's own.
  const wanted =
    expected.tieEnds == null
      ? expected.players
      : expected.players.filter(id =>
          said.some(one => namedExactly(game, one).includes(id))
        )
  const [command] = commands
  const place = command.type === 'placeInLineup' ? command.places[0] : undefined
  const player =
    place?.player ??
    (command.type === 'pinchHitter' ? command.player : undefined)
  const right =
    commands.length === 1 &&
    command.type === expected.command &&
    player != null &&
    wanted.includes(player) &&
    place?.slot === expected.slot
  return right ? [] : [described(outcome)]
}

/** Errors the scorer's words can cause: every other one is the services'. */
const WORDS_ERROR =
  /^(?:Nothing (?:was heard|usable|to score)|The model asked|The player tags)/

/** Scores one reply and says whether it is what its case expects. */
export function judge(
  one: SpeechCase,
  game: GameState,
  answer: Answer
): Sample {
  const { heard, reply } = answer
  const misheard = heard != null && lettersOf(heard) !== lettersOf(one.said)
  if (reply.kind === 'error' && !WORDS_ERROR.test(reply.message))
    return { result: 'error', heard, misheard, reply, why: [reply.message] }
  const outcome = outcomeOf(game, reply)
  const { expected } = one
  const heardNothing =
    reply.kind === 'error' && reply.message === 'Nothing was heard'
  const why = heardNothing
    ? [reply.message]
    : expected.kind === 'play'
      ? playMisses(expected, outcome)
      : rosterMisses(
          game,
          expected,
          outcome,
          reply.kind === 'actions'
            ? (reply.roster ?? []).flatMap(namesSaid)
            : []
        )
  return {
    result: why.length === 0 ? 'passed' : 'missed',
    heard,
    misheard,
    reply,
    outcome,
    why
  }
}

/** A case's samples as its row of the table. */
export function reportOf(one: SpeechCase, samples: Sample[]): CaseReport {
  const passed = samples.filter(sample => sample.result === 'passed').length
  const needed = Math.ceil(
    (samples.length * (one.passPercent ?? DEFAULT_PASS_PERCENT)) / 100
  )
  const outfielder =
    one.unplacedFoul === true &&
    samples.some(
      ({ outcome }) =>
        outcome?.kind === 'play' &&
        outcome.caughtBy != null &&
        OUTFIELD.includes(outcome.caughtBy)
    )
  return {
    id: one.id,
    samples: samples.length,
    passed,
    needed,
    misheard: samples.filter(sample => sample.misheard).length,
    errors: samples.filter(sample => sample.result === 'error').length,
    misses: samples.flatMap(sample =>
      sample.result === 'missed' ? [sample.why.join('; ')] : []
    ),
    outfielder,
    ok: passed >= needed && !outfielder
  }
}

export function tableOf(reports: readonly CaseReport[]): string {
  const width = Math.max(4, ...reports.map(report => report.id.length))
  const lines = [`${'case'.padEnd(width)}  passed  need  misheard  errors`]
  for (const report of reports) {
    lines.push(
      [
        report.id.padEnd(width),
        `${report.passed}/${report.samples}`.padEnd(6),
        String(report.needed).padEnd(4),
        String(report.misheard).padEnd(8),
        String(report.errors).padEnd(6),
        report.ok ? 'ok' : 'UNDER'
      ].join('  ')
    )
    if (report.outfielder)
      lines.push('    an outfielder was credited with an unplaced foul')
    for (const miss of report.misses) lines.push(`    ${miss}`)
  }
  return lines.join('\n')
}

// ---------------------------------------------------------------------------
// Speaking to the socket

/** The part of a `ws` socket this uses, so a test can stand in for it. */
export interface SpeechSocket {
  send: (data: Buffer | string) => void
  close: () => void
  on: ((event: 'message', listener: (data: unknown) => void) => unknown) &
    ((event: 'error', listener: (error: Error) => void) => unknown) &
    ((event: 'open' | 'close', listener: () => void) => unknown)
}

export interface Utterance {
  id: string
  gameId: string
  game: GameState
  pcm: Buffer
}

/** The last frame of an utterance, and the words the recogniser heard. */
export interface Answer {
  heard?: string
  reply: Extract<DictationReply, { kind: 'actions' | 'ask' | 'error' }>
}

export interface Pace {
  frameMs?: number
  replyMs?: number
  openMs?: number
}

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** The game's context, as the app sends it with a sentence. */
const contextOf = (game: GameState): string =>
  `${promptContext(game)}\nROSTERS\n${rosterPrompt(game, ['away', 'home'])}`

/** One dictation socket, which takes one sentence after another. */
export class SpeechLine {
  /** Why the socket can take no more, once it cannot. */
  broken: string | undefined
  private opened = false
  private failure: string | undefined
  private terms = ''
  private hear: ((frame: DictationReply) => void) | undefined
  private fail: ((error: Error) => void) | undefined
  private onOpen: (() => void) | undefined

  constructor(
    private readonly socket: SpeechSocket,
    private readonly pace: Pace = {}
  ) {
    socket.on('open', () => {
      this.opened = true
      this.onOpen?.()
    })
    socket.on('message', data => {
      try {
        this.hear?.(asDictationReply(JSON.parse(String(data))))
      } catch (error) {
        this.end(`An unreadable frame came back: ${String(error)}`)
      }
    })
    socket.on('error', error => {
      this.failure = error.message
    })
    socket.on('close', () => {
      this.end(
        `The socket closed${this.failure == null ? '' : `: ${this.failure}`}`
      )
    })
  }

  async open(): Promise<void> {
    if (this.opened) return
    await this.waitFor<true>(
      done => {
        this.onOpen = () => {
          done(true)
        }
      },
      this.pace.openMs ?? OPEN_MS,
      'The socket did not open'
    )
  }

  /** Speaks one sentence at speaking pace, and waits for what it came to. */
  async speak({ id, gameId, game, pcm }: Utterance): Promise<Answer> {
    const terms = keyterms(game)
    if (JSON.stringify(terms) !== this.terms) {
      this.terms = JSON.stringify(terms)
      this.send({ kind: 'keyterms', keyterms: terms })
    }
    let heard: string | undefined
    const frameMs = this.pace.frameMs ?? FRAME_MS
    const frameBytes = FRAME_MS * BYTES_PER_MS
    const frames = Math.ceil(pcm.length / frameBytes)
    const until = { answered: false }
    const answer = this.waitFor<Answer>(
      done => {
        this.hear = frame => {
          if (frame.id !== id && !(frame.kind === 'error' && frame.id == null))
            return
          if (frame.kind === 'transcript') heard = frame.text
          else if (frame.kind !== 'partial') done({ heard, reply: frame })
        }
      },
      frames * frameMs + (this.pace.replyMs ?? REPLY_MS),
      'No answer came'
    ).finally(() => {
      until.answered = true
    })
    // Read below, once the audio is out: a socket that goes meanwhile must
    // not be an unhandled rejection.
    answer.catch(() => undefined)
    this.send({
      kind: 'start',
      id,
      scope: 'scoring',
      target: { gameId },
      context: contextOf(game),
      tagOrder: [...game.meta.tagOrder],
      scoringFeatures: SCORING_FEATURES,
      model: DEFAULT_DICTATION_MODEL
    })
    const began = Date.now()
    for (let at = 0; at < frames && !until.answered; at++) {
      this.socket.send(pcm.subarray(at * frameBytes, (at + 1) * frameBytes))
      await pause(Math.max(0, began + (at + 1) * frameMs - Date.now()))
    }
    if (!until.answered) this.send({ kind: 'release', id })
    const result = await answer
    // An open question would hold the socket: the next sentence needs it.
    if (result.reply.kind === 'ask') this.send({ kind: 'dismiss', id })
    return result
  }

  close(): void {
    this.end('The socket was closed here')
    this.socket.close()
  }

  private send(frame: DictationUp): void {
    if (this.broken == null) this.socket.send(JSON.stringify(frame))
  }

  private end(why: string): void {
    this.broken ??= why
    this.fail?.(new Error(this.broken))
  }

  /** What `start` hands on, or an error once the socket goes or time is up. */
  private async waitFor<T>(
    start: (done: (value: T) => void) => void,
    ms: number,
    late: string
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await new Promise<T>((resolve, reject) => {
        this.fail = reject
        if (this.broken != null) {
          reject(new Error(this.broken))
          return
        }
        timer = setTimeout(() => {
          // What comes late would be taken for the next sentence's.
          this.end(`${late} within ${Math.round(ms / 1000)} s`)
        }, ms)
        start(resolve)
      })
    } finally {
      clearTimeout(timer)
      this.fail = undefined
      this.hear = undefined
    }
  }
}

// ---------------------------------------------------------------------------
// The audio

/** An MP3 as the socket's PCM, with half a second of silence at each end. */
export function pcmOf(mp3: Buffer, run: typeof spawnSync = spawnSync): Buffer {
  const ran = run(
    toolPath('ffmpeg'),
    [
      ...['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0'],
      ...['-ac', '1', '-ar', '16000', '-f', 's16le', 'pipe:1']
    ],
    { input: mp3, maxBuffer: 1 << 26 }
  )
  if (ran.status !== 0 || ran.stdout.length === 0)
    throw new HarnessError(
      `FFmpeg made no audio: ${ran.error?.message ?? String(ran.stderr)}`
    )
  const silence = Buffer.alloc(SILENCE_MS * BYTES_PER_MS)
  return Buffer.concat([silence, ran.stdout, silence])
}

// ---------------------------------------------------------------------------
// The stack

export interface SpeechStack {
  socketUrl: string
  token: string
  gameId: string
}

export interface StackSteps {
  /** Seeds the `scoring-game` world on the stack a handle file names. */
  seed: (entry: ReturnType<typeof readHandleFile>) => Promise<FixtureManifest>
  signIn: (
    origin: string,
    account: { email: string; password: string }
  ) => Promise<string>
}

const STACK_STEPS: StackSteps = {
  seed: async entry =>
    await withOpenStack(entry, async ({ handle }) => {
      if (handle == null) throw new HarnessError('the stack has no handle')
      return await seedOnStack(
        requireDropletHandle(handle),
        'scoring-game',
        HARNESS_MAILBOX
      )
    }),
  signIn: async (origin, { email, password }) => {
    const client = new TeamStationClient({
      baseUrl: `${origin}/api/v1`,
      passwordKdf: nodePasswordKdf
    })
    const session = await retryWhileBusy(
      'Signing in as the scorer',
      async () => await client.signInWithPassword(email, password)
    )
    return session.token
  }
}

/** A stack with real dictation, a scorer signed in on it and a game of his. */
export async function speechStack(
  handleFile: string,
  steps: StackSteps = STACK_STEPS
): Promise<SpeechStack> {
  const entry = readHandleFile(handleFile)
  const services = entry.handle?.services
  if (!Array.isArray(services) || !services.includes('real-dictation'))
    throw new BlockedError(
      `stack "${entry.id}" was not brought up with --services real-dictation`
    )
  const world = await steps.seed(entry)
  return {
    socketUrl: `${entry.origin.replace(/^http/, 'ws')}${DICTATION_PATH}`,
    token: await steps.signIn(entry.origin, world.accounts.scorer),
    gameId: world.ids.game
  }
}

// ---------------------------------------------------------------------------
// The run

export interface SpeechOptions {
  stackHandle: string
  cases: readonly SpeechCase[]
  samples?: number
  jobs: number
}

/** Reads the command's arguments; Blocked, naming it, on one it cannot. */
export function speechOptions(argv: readonly string[]): SpeechOptions {
  const only: string[] = []
  const options: Partial<Record<string, string>> = {}
  for (let at = 0; at < argv.length; at += 2) {
    const [flag, value] = [argv[at], argv[at + 1]]
    if (!['--stack-handle', '--only', '--samples', '--jobs'].includes(flag))
      throw new BlockedError(`unknown argument ${flag}`)
    if (value == null) throw new BlockedError(`${flag} needs a value`)
    if (flag === '--only') only.push(value)
    else options[flag] = value
  }
  const count = (flag: string): number | undefined => {
    const value = options[flag]
    if (value == null) return undefined
    if (!/^[1-9]\d*$/.test(value))
      throw new BlockedError(`${flag} needs a count, not ${value}`)
    return Number(value)
  }
  const stackHandle = options['--stack-handle']
  if (stackHandle == null)
    throw new BlockedError('--stack-handle <file> is needed: a stack to ask')
  for (const id of only)
    if (!SPEECH_CASES.some(one => one.id === id))
      throw new BlockedError(`there is no case ${id}`)
  return {
    stackHandle,
    cases:
      only.length === 0
        ? SPEECH_CASES
        : SPEECH_CASES.filter(one => only.includes(one.id)),
    samples: count('--samples'),
    jobs: count('--jobs') ?? DEFAULT_JOBS
  }
}

export interface SpeechDeps {
  stack: (handleFile: string) => Promise<SpeechStack>
  /** A sentence spoken, as the socket's PCM. */
  voice: () => (text: string) => Promise<Buffer>
  connect: (stack: SpeechStack) => SpeechSocket
  pace?: Pace
  log: (line: string) => void
}

const DEPS: SpeechDeps = {
  stack: speechStack,
  voice: () => {
    const settings: SpeechSettings = {
      apiKey: readSecret(loadSettings(), 'speech'),
      baseUrl: 'https://api.x.ai/v1',
      voice: 'rex',
      speed: 1,
      bitRate: 64000
    }
    return async text =>
      pcmOf(await synthesize({ text, emphasis: 'calm' }, settings))
  },
  connect: ({ socketUrl, token }) =>
    new NodeSocket(socketUrl, {
      headers: { authorization: `Bearer ${token}` }
    }),
  log: line => {
    console.log(line)
  }
}

/** One sample as the log keeps it. */
function linesOf(one: SpeechCase, at: number, sample: Sample): string {
  const { reply } = sample
  return [
    `${one.id} #${at + 1} ${sample.result}${sample.misheard ? ' (misheard)' : ''}`,
    `  said:    ${one.said}`,
    `  heard:   ${sample.heard ?? '—'}`,
    ...(reply?.kind === 'actions'
      ? [
          `  actions: ${JSON.stringify(reply.actions)}`,
          ...(reply.roster == null
            ? []
            : [`  roster:  ${JSON.stringify(reply.roster)}`]),
          ...(reply.dropped.length === 0
            ? []
            : [`  dropped: ${JSON.stringify(reply.dropped)}`])
        ]
      : []),
    ...(sample.outcome == null
      ? []
      : [`  result:  ${described(sample.outcome)}`]),
    ...sample.why.map(
      why => `  ${sample.result === 'error' ? 'error' : 'miss'}:   ${why}`
    )
  ].join('\n')
}

/** Speaks every sample of every case, `jobs` sockets at once. */
export async function speakCases(
  options: SpeechOptions,
  deps: SpeechDeps
): Promise<CaseReport[]> {
  const voice = deps.voice()
  const stack = await deps.stack(options.stackHandle)
  const spoken = new Map<string, Promise<Buffer>>()
  /** The sentence's audio, made once; one that failed is made again. */
  const audioOf = async ({ said }: SpeechCase): Promise<Buffer> => {
    const made = spoken.get(said) ?? voice(said)
    spoken.set(said, made)
    try {
      return await made
    } catch (error) {
      spoken.delete(said)
      throw error
    }
  }
  const runs = options.cases.map(one => ({
    one,
    samples: Array.from<Sample>({
      length: options.samples ?? one.samples ?? DEFAULT_SAMPLES
    })
  }))
  const queue = runs.flatMap(({ one, samples }) =>
    Array.from(samples, (_, at) => ({ one, samples, at }))
  )
  const work = async (): Promise<void> => {
    let line: SpeechLine | undefined
    for (let job = queue.shift(); job != null; job = queue.shift()) {
      const { one, samples, at } = job
      const game = gameOf(one.game)
      try {
        const pcm = await audioOf(one)
        if (line == null || line.broken != null) {
          line = new SpeechLine(deps.connect(stack), deps.pace)
          await line.open()
        }
        const answer = await line.speak({
          id: `${one.id}-${at + 1}`,
          gameId: stack.gameId,
          game,
          pcm
        })
        samples[at] = judge(one, game, answer)
      } catch (error) {
        samples[at] = {
          result: 'error',
          misheard: false,
          why: [error instanceof Error ? error.message : String(error)]
        }
        // A socket that failed a sentence is not asked another.
        line?.close()
      }
      deps.log(linesOf(one, at, samples[at]))
    }
    line?.close()
  }
  await Promise.all(Array.from({ length: options.jobs }, work))
  return runs.map(({ one, samples }) => reportOf(one, samples))
}

/** Runs the command; its exit code. */
export async function speechMain(
  argv: readonly string[],
  deps: SpeechDeps = DEPS
): Promise<number> {
  let reports: CaseReport[]
  try {
    reports = await speakCases(speechOptions(argv), deps)
  } catch (error) {
    deps.log(
      `test.speech could not run: ${error instanceof Error ? error.message : String(error)}`
    )
    return 2
  }
  const under = reports.filter(report => !report.ok)
  deps.log(`\n${tableOf(reports)}`)
  deps.log(
    under.length === 0
      ? `\nevery case passed: ${reports.length}`
      : `\nunder their rate: ${under.map(report => report.id).join(', ')}`
  )
  return under.length === 0 ? 0 : 1
}

if (require.main === module) {
  speechMain(process.argv.slice(2)).then(
    code => {
      process.exit(code)
    },
    (error: unknown) => {
      console.error(error)
      process.exit(2)
    }
  )
}
