import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { DictationReply } from '../../src/common/api'
import type { ScoringAction } from '../../src/common/scoring/actions'
import type { SaidRosterCommand } from '../../src/common/scoring/rosterCommands'
import {
  type Answer,
  judge,
  outcomeOf,
  pcmOf,
  reportOf,
  type Sample,
  type SpeechDeps,
  SpeechLine,
  speechMain,
  speechOptions,
  type SpeechSocket,
  speechStack,
  tableOf
} from './dictationSpeech'
import { gameOf, SPEECH_CASES, type SpeechCase } from './dictationSpeechCases'
import { BlockedError, HarnessError } from './result'

type Final = Answer['reply']

const caseOf = (id: string): SpeechCase => {
  const one = SPEECH_CASES.find(one => one.id === id)
  if (one == null) throw new Error(`no case ${id}`)
  return one
}

const actionsReply = (
  transcript: string,
  actions: ScoringAction[],
  more: Partial<Extract<Final, { kind: 'actions' }>> = {}
): Final => ({
  kind: 'actions',
  id: 'x',
  transcript,
  actions,
  dropped: [],
  ...more
})

/** A ball caught by a fielder, by player id, or by nobody the model named. */
const caught = (fielder?: number, foulCaught = false): ScoringAction[] => [
  {
    type: 'ballInPlay',
    contact: 'swing',
    trajectory: 'popup',
    ...(fielder == null ? {} : { fielder })
  },
  {
    type: 'result',
    eventType: 'field_out',
    outBy: 'catch',
    ...(foulCaught ? { foulCaught } : {})
  }
]
const REMY = 14
const MATT = 16
const REN = 17
const INDIGO = 9

/** Judges `reply` as what came back for a case whose words were all heard. */
const judged = (id: string, reply: Final, heard = caseOf(id).said): Sample =>
  judge(caseOf(id), gameOf(caseOf(id).game), { heard, reply })

const rosterReply = (id: string, command: SaidRosterCommand): Final =>
  actionsReply(caseOf(id).said, [], { roster: [command] })

describe('the dictation speech cases', function () {
  it('have ids of their own', function () {
    const ids = SPEECH_CASES.map(one => one.id)
    expect(new Set(ids).size).equals(ids.length)
  })

  for (const one of SPEECH_CASES)
    it(`builds the game of ${one.id}`, function () {
      const { liveData, gameData, meta } = gameOf(one.game)
      const { offense, defense, outs, isTopInning } = liveData.linescore
      expect(isTopInning).equals(true)
      expect(outs).equals(one.game?.outs ?? 0)
      for (const base of ['first', 'second', 'third'] as const)
        expect(offense[base]?.id).equals(one.game?.on?.[base])
      expect(gameData.players[offense.batter!.id].fullName).equals('Alex Lee')
      const fielding = {
        ...{ P: 'Rio Paz', C: 'Cam Ortiz', '1B': 'Noa Singh' },
        ...{ '2B': 'Remy Cho', '3B': 'Matt Chen', SS: 'Sol Park' },
        ...{ LF: 'Ren Lee', CF: 'Sam Ruiz', RF: 'Will Costa' }
      }
      expect(
        Object.fromEntries(
          Object.entries(defense).map(([at, ref]) => [
            at,
            gameData.players[ref!.id].fullName
          ])
        )
      ).deep.equals(fielding)
      const { away, home } = liveData.boxscore.teams
      expect(away.battingOrder).has.length(9)
      expect(home.battingOrder).has.length(9)
      expect(meta.tagOrder).has.length(Object.keys(gameData.players).length)
      if (one.expected.kind === 'roster')
        for (const id of one.expected.players)
          expect([...away.players, ...home.players]).includes(id)
    })
})

describe('scoring a dictation reply', function () {
  it('reads the outs, credits and runners of a scored play', function () {
    const one = caseOf('pop-third-tag-second')
    const outcome = outcomeOf(
      gameOf(one.game),
      actionsReply(one.said, [
        ...caught(MATT),
        { type: 'runnerMovement', runner: INDIGO, to: '2B', out: true }
      ])
    )
    expect(outcome).deep.equals({
      kind: 'play',
      eventType: 'double_play',
      foulCaught: false,
      outs: 2,
      batterOut: true,
      caughtBy: '3B',
      credits: ['batter putout 3B', '1B assist 3B', '1B putout 2B'],
      ends: { batter: 'out batter', '1B': 'out 2B' },
      calls: []
    })
    expect(
      judged(
        one.id,
        actionsReply(one.said, [
          ...caught(MATT),
          { type: 'runnerMovement', runner: INDIGO, to: '2B', out: true }
        ])
      ).result
    ).equals('passed')
  })

  it('passes a hit still open to its runners, and a pitch', function () {
    expect(
      judged(
        'single-left-center',
        actionsReply('Single to left center.', [
          { type: 'ballInPlay', contact: 'swing', direction: 'left_center' },
          { type: 'result', eventType: 'single' }
        ])
      ).why
    ).deep.equals([])
    expect(
      judged(
        'foul-tip',
        actionsReply('Foul tip.', [{ type: 'pitch', call: 'F' }])
      ).why
    ).deep.equals([])
  })

  it('counts the outs of a play that ends the inning', function () {
    const sample = judged(
      'foul-end-inning-1',
      actionsReply('Fouls out to end the inning.', caught(undefined, true))
    )
    expect(sample.why).deep.equals([])
  })

  it('says each thing that was not as expected', function () {
    // Heard with no fielder named, so the app leaves the model's.
    const sample = judged(
      'foul-caught-by-remy',
      actionsReply('Pop fly, caught.', caught(MATT))
    )
    expect(sample.result).equals('missed')
    expect(sample.why).deep.equals([
      'caught foul is false, not true',
      'the catch is 3B, not 2B'
    ])
    const credit = judged(
      'pop-third-tag-second',
      actionsReply('Pop up, caught.', caught(REMY))
    )
    expect(credit.why).deep.equals([
      'outs is 1, not 2',
      'the catch is 2B, not 3B',
      'no 1B assist 3B in batter putout 2B',
      'no 1B putout 2B in batter putout 2B',
      'the runner from 1B is undefined, not out 2B'
    ])
  })

  it('misses a play refused, asked about, dropped or undone', function () {
    const said = 'Pops up to second.'
    const why = (reply: Final): string[] => judged('pops-up-second', reply).why
    expect(
      why({
        kind: 'ask',
        id: 'x',
        question: 'Who caught it?',
        options: [{ label: 'Remy' }]
      })
    ).deep.equals(['asked "Who caught it?"'])
    expect(
      why({ kind: 'error', id: 'x', message: 'Nothing to score in "x"' })
    ).deep.equals(['refused: Nothing to score in "x"'])
    expect(why({ kind: 'error', id: 'x', message: 'Nothing was heard' }))
      .deep // the recogniser's miss
      .equals(['Nothing was heard'])
    expect(
      why(
        actionsReply(said, [], {
          dropped: [{ code: 'malformed', message: 'No such base' }]
        })
      )
    ).deep.equals(['refused: Nothing was scored: No such base'])
    expect(why(actionsReply(said, caught(REMY), { undo: true }))).deep.equals([
      'refused: The last play was taken back'
    ])
    expect(
      why(
        actionsReply(said, caught(REMY), {
          roster: [{ type: 'pinchHitter', player: { name: 'Kit' } }]
        })
      )
    ).deep.equals(['refused: A roster change was sent with a play'])
    // The rules refuse a move of a runner who is on no base.
    expect(
      why(
        actionsReply(said, [
          ...caught(REMY),
          { type: 'runnerMovement', runner: INDIGO, to: '2B' }
        ])
      )[0]
    ).matches(/^refused: /)
  })

  it('misses a play the app asks about, unless it may score nothing', function () {
    const nobody = caught()
    expect(
      judged('pops-up-second', actionsReply('He pops out.', nobody)).why
    ).deep.equals(['asked "Who caught it?"'])
    expect(
      judged('foul-ball-pops-out', actionsReply('He pops out.', nobody)).result
    ).equals('passed')
    expect(
      judged('foul-ball-pops-out', actionsReply('x', caught(REMY, true))).result
    ).equals('missed')
  })

  it("tells the services' errors from the words'", function () {
    for (const message of [
      'The recogniser disconnected',
      'The model service answered 529: overloaded',
      'That game is not one you can dictate for'
    ]) {
      const sample = judged('foul-tip', { kind: 'error', id: 'x', message })
      expect(sample.result).equals('error')
      expect(sample.why).deep.equals([message])
    }
  })

  it('marks a sentence misheard by its letters and digits', function () {
    const reply = actionsReply('', caught(REMY))
    const heard = (words: string): boolean =>
      judged('pops-up-second', reply, words).misheard
    expect(heard('pops up, to SECOND')).equals(false)
    expect(heard('Pops up the second.')).equals(true)
    expect(judged('pops-up-second', reply, 'Pops up a second.').result).equals(
      'passed'
    )
  })
})

describe('scoring a roster reply', function () {
  it('finds a player by his own name, or one heard near it', function () {
    const heardAs = (heard: string): Sample =>
      judged(
        'near-oneill',
        actionsReply(`${heard} pinch hits.`, [], {
          roster: [{ type: 'pinchHitter', player: { name: "O'Neill" } }]
        })
      )
    for (const [heard, name] of [
      ["O'Neill", 'exact'],
      ["O'Nell", 'near']
    ]) {
      const sample = heardAs(heard)
      expect(sample.result, heard).equals('passed')
      expect(sample.outcome, heard).includes({ kind: 'roster', name })
    }
  })

  it('misses a name that is nobody and another player', function () {
    const nobody = judged(
      'near-oneill',
      rosterReply('near-oneill', {
        type: 'pinchHitter',
        player: { name: 'Zimmerman' }
      })
    )
    expect(nobody.result).equals('missed')
    expect(nobody.outcome).includes({ kind: 'roster', name: 'nobody' })
    const another = judged(
      'near-oneill',
      rosterReply('near-oneill', {
        type: 'pinchHitter',
        player: { name: 'Ana' }
      })
    )
    expect(another.result).equals('missed')
    expect(
      judged('near-oneill', actionsReply('A single.', caught(REMY))).result
    ).equals('missed')
  })

  it('takes a near tie by how its refusal ends, or the player heard exactly', function () {
    const place = (heard: string, name: string, slot = 3): Sample =>
      judged(
        'near-tie-team',
        actionsReply(`Put number seven ${heard} third in the order.`, [], {
          roster: [
            {
              type: 'placeInLineup',
              places: [{ player: { name, jersey: '7' }, slot }]
            }
          ]
        })
      )
    const tied = place('Miller', 'Miller')
    expect(tied.outcome).includes({ kind: 'roster', name: 'tied' })
    const { problem } = tied.outcome as { problem: string }
    expect(tied.result).equals(
      problem.endsWith('say the team') ? 'passed' : 'missed'
    )
    expect(place('Millar', 'Millar').result).equals('passed')
    expect(place('Millar', 'Millar', 4).result).equals('missed')
    // The model's own pick of a player the words did not settle.
    const picked = place('miller', 'Ari M.')
    expect(picked.outcome).includes({ kind: 'roster', name: 'near' })
    expect(picked.result).equals('missed')
  })

  it('hears a name of several words however they are joined', function () {
    for (const heard of ['Smith Jones', 'Smith-Jones', 'SmithJones']) {
      const sample = judged(
        'near-smith-jones',
        actionsReply(`${heard} pinch hits.`, [], {
          roster: [{ type: 'pinchHitter', player: { name: 'Smith-Jones' } }]
        })
      )
      expect(sample.outcome, heard).includes({ name: 'exact' })
    }
  })

  it('asks which when a name is two players', function () {
    const sample = judged(
      'near-oneill',
      rosterReply('near-oneill', {
        type: 'setLineup',
        side: 'away',
        order: [{ name: 'Matt' }, { name: 'Lee' }]
      })
    )
    expect(sample.outcome?.kind).equals('roster')
    const both = judged(
      'near-oneill',
      rosterReply('near-oneill', {
        type: 'placeInLineup',
        places: [{ player: { name: 'Matt' }, slot: 1 }]
      })
    )
    expect(both.outcome).deep.equals({ kind: 'asked', question: 'Which Matt?' })
  })
})

describe('the rate of a speech case', function () {
  const sample = (result: Sample['result'], more: object = {}): Sample => ({
    result,
    misheard: false,
    why: result === 'passed' ? [] : ['why'],
    ...more
  })
  const samples = (passed: number, of: number): Sample[] =>
    Array.from({ length: of }, (_, at) =>
      sample(at < passed ? 'passed' : 'missed')
    )

  it('is 4 of 5, 16 of 20, and for a credit case 9 of 10, 18 of 20', function () {
    const ok = (id: string, passed: number, of: number): boolean =>
      reportOf(caseOf(id), samples(passed, of)).ok
    expect([ok('foul-tip', 4, 5), ok('foul-tip', 3, 5)]).deep.equals([
      true,
      false
    ])
    expect([ok('foul-tip', 16, 20), ok('foul-tip', 15, 20)]).deep.equals([
      true,
      false
    ])
    const credit = 'fly-left-center'
    expect([ok(credit, 9, 10), ok(credit, 8, 10)]).deep.equals([true, false])
    expect([ok(credit, 18, 20), ok(credit, 17, 20)]).deep.equals([true, false])
  })

  it('counts an error apart from a miss', function () {
    const report = reportOf(caseOf('foul-tip'), [
      sample('error'),
      sample('missed', { misheard: true }),
      ...samples(3, 3)
    ])
    expect(report).deep.includes({
      errors: 1,
      misses: ['why'],
      misheard: 1,
      passed: 3
    })
  })

  it("fails an unplaced foul that was once an outfielder's", function () {
    const byLeft = judged(
      'foul-ball-caught',
      actionsReply('Foul ball caught by Ren.', caught(REN, true))
    )
    expect(byLeft.outcome).includes({ caughtBy: 'LF' })
    const report = reportOf(caseOf('foul-ball-caught'), [
      byLeft,
      ...samples(4, 4)
    ])
    expect(report.passed).equals(4)
    expect(report.ok).equals(false)
    expect(tableOf([report])).includes('an outfielder was credited')
  })

  it('is a row of the table, with its misses under it', function () {
    expect(
      tableOf([
        reportOf(caseOf('foul-tip'), samples(5, 5)),
        reportOf(caseOf('fly-left-center'), samples(9, 10)),
        reportOf(caseOf('caught-between'), samples(1, 5).slice(0, 2))
      ]).split('\n')
    ).deep.equals([
      'case             passed  need  misheard  errors',
      'foul-tip         5/5     4     0         0       ok',
      'fly-left-center  9/10    9     0         0       ok',
      '    why',
      'caught-between   1/2     2     0         0       UNDER',
      '    why'
    ])
  })
})

/** What a fake socket does once the audio of an utterance has ended. */
type Behaviour =
  | ((start: { id: string }) => DictationReply[])
  | 'closes'
  | 'garbles'
  | 'says nothing'

class FakeSocket extends EventEmitter implements SpeechSocket {
  readonly frames: Array<Record<string, unknown>> = []
  /** The order of what was sent, by kind; audio by its bytes. */
  readonly order: string[] = []
  closed = false
  private start = { id: '' }

  constructor(
    private readonly behaviour: Behaviour,
    opens: 'opens' | 'refuses' | 'hangs' = 'opens'
  ) {
    super()
    setImmediate(() => {
      if (opens === 'opens') this.emit('open')
      if (opens === 'refuses') {
        this.emit('error', new Error('Unexpected server response: 401'))
        this.emit('close')
      }
    })
  }

  send(data: Buffer | string): void {
    if (typeof data !== 'string') {
      this.order.push(`audio ${data.length}`)
      return
    }
    const frame = JSON.parse(data)
    this.frames.push(frame)
    this.order.push(frame.kind)
    if (frame.kind === 'start') this.start = frame
    if (frame.kind !== 'release') return
    const { behaviour } = this
    setImmediate(() => {
      if (behaviour === 'closes') this.emit('close')
      else if (behaviour === 'garbles') this.emit('message', 'not JSON')
      else if (behaviour !== 'says nothing')
        for (const reply of behaviour(this.start))
          this.emit('message', Buffer.from(JSON.stringify(reply)))
    })
  }

  close(): void {
    this.closed = true
    this.emit('close')
  }
}

const PACE = { frameMs: 0, replyMs: 40, openMs: 40 }
const answering =
  (reply: (id: string) => DictationReply, heard = 'Foul tip.'): Behaviour =>
  ({ id }) => [
    { kind: 'partial', id, text: 'Foul' },
    { kind: 'transcript', id, text: heard },
    { ...reply(id), id }
  ]
const foulTip = answering(() =>
  actionsReply('Foul tip.', [{ type: 'pitch', call: 'F' }])
)

async function failure(work: Promise<unknown>): Promise<string> {
  return await work.then(
    () => 'nothing failed',
    (error: unknown) => (error as Error).message
  )
}

describe('a dictation socket spoken to', function () {
  const speak = async (
    socket: FakeSocket,
    line = new SpeechLine(socket, PACE)
  ): Promise<Answer> => {
    await line.open()
    return await line.speak({
      id: 'u1',
      gameId: 'g1',
      game: gameOf(),
      pcm: Buffer.alloc(7000)
    })
  }

  it('sends the key terms, the start, the audio in 100 ms frames and the release', async function () {
    const socket = new FakeSocket(foulTip)
    const line = new SpeechLine(socket, PACE)
    const answer = await speak(socket, line)
    expect(answer.heard).equals('Foul tip.')
    expect(answer.reply.kind).equals('actions')
    const audio = ['audio 3200', 'audio 3200', 'audio 600']
    expect(socket.order).deep.equals(['keyterms', 'start', ...audio, 'release'])
    const [terms, start] = socket.frames
    expect(terms.keyterms).includes('Remy C.')
    expect(start).includes({
      id: 'u1',
      scope: 'scoring',
      model: 'claude-haiku-5-5'
    })
    expect(start.target).deep.equals({ gameId: 'g1' })
    expect(start.tagOrder).deep.equals(gameOf().meta.tagOrder)
    expect(start.scoringFeatures).is.a('string')
    expect(start.context)
      .includes('Hawks batting, Owls in the field.')
      .and.includes('ROSTERS\nAWAY — Hawks')
  })

  it('sends the audio at speaking pace', async function () {
    const socket = new FakeSocket(foulTip)
    const line = new SpeechLine(socket, { ...PACE, frameMs: 30 })
    await line.open()
    const began = Date.now()
    await line.speak({
      id: 'u1',
      gameId: 'g1',
      game: gameOf(),
      pcm: Buffer.alloc(3200 * 3)
    })
    expect(Date.now() - began).least(80)
  })

  it("passes on an error of no sentence's, and nothing of another's", async function () {
    const socket = new FakeSocket(() => [
      { kind: 'error', id: 'another', message: 'not this one' },
      { kind: 'error', id: null, message: 'Not a dictation frame' }
    ])
    const { reply } = await speak(socket)
    expect(reply).includes({ message: 'Not a dictation frame' })
  })

  it('fails when the socket is refused, does not open, closes, garbles or never answers', async function () {
    const refused = new FakeSocket(foulTip, 'refuses')
    expect(await failure(speak(refused))).equals(
      'The socket closed: Unexpected server response: 401'
    )
    expect(await failure(speak(new FakeSocket(foulTip, 'hangs')))).matches(
      /^The socket did not open/
    )
    expect(await failure(speak(new FakeSocket('closes')))).equals(
      'The socket closed'
    )
    expect(await failure(speak(new FakeSocket('garbles')))).matches(
      /^An unreadable frame/
    )
    const silent = new FakeSocket('says nothing')
    const line = new SpeechLine(silent, PACE)
    expect(await failure(speak(silent, line))).matches(/^No answer came/)
    expect(await failure(speak(silent, line))).matches(/^No answer came/)
  })
})

describe('the speech command', function () {
  const run = async (
    argv: string[],
    behaviour: (made: number) => Behaviour,
    more: Partial<SpeechDeps> = {}
  ): Promise<{ code: number; log: string; sockets: FakeSocket[] }> => {
    const sockets: FakeSocket[] = []
    const lines: string[] = []
    const code = await speechMain(['--stack-handle', 'h.json', ...argv], {
      stack: async () => ({ socketUrl: 'ws://x', token: 't', gameId: 'g1' }),
      voice: () => async () => Buffer.alloc(3200),
      connect: () => {
        const socket = new FakeSocket(behaviour(sockets.length))
        sockets.push(socket)
        return socket
      },
      pace: PACE,
      log: line => lines.push(line),
      ...more
    })
    return { code, log: lines.join('\n'), sockets }
  }

  it('exits 0 when every case passes, each sample in the log', async function () {
    let voices = 0
    const { code, log, sockets } = await run(
      ['--only', 'foul-tip', '--jobs', '2'],
      () => foulTip,
      {
        voice: () => async () => {
          voices++
          return Buffer.alloc(3200)
        }
      }
    )
    expect(code).equals(0)
    expect(voices, 'the sentence is spoken once').equals(1)
    expect(sockets, 'a socket for each sample').has.length(5)
    expect(sockets.every(socket => socket.closed)).equals(true)
    expect(log.match(/foul-tip #\d passed/g)).has.length(5)
    expect(log).includes('heard:   Foul tip.')
    expect(log).includes('actions: [{"type":"pitch","call":"F"}]')
    expect(log).includes('every case passed: 1')
  })

  it('exits 1 when a case is under its rate', async function () {
    const { code, log } = await run(
      ['--only', 'foul-tip', '--samples', '2', '--jobs', '1'],
      () =>
        answering(
          () =>
            actionsReply('Foul.', [{ type: 'pitch', call: 'C' }], {
              dropped: [{ code: 'malformed', message: 'left out' }]
            }),
          'Foul.'
        )
    )
    expect(code).equals(1)
    expect(log).includes('foul-tip #1 missed (misheard)')
    expect(log).includes('left out')
    expect(log).includes('miss:   the pitches is C, not F')
    expect(log).includes('under their rate: foul-tip')
  })

  it('logs what a roster change came to', async function () {
    const { code, log } = await run(
      ['--only', 'near-oneill', '--samples', '1'],
      () =>
        answering(() =>
          rosterReply('near-oneill', {
            type: 'pinchHitter',
            player: { name: "O'Neill" }
          })
        )
    )
    expect(code).equals(0)
    expect(log).includes('roster:  [{"type":"pinchHitter"')
    expect(log).includes('"name":"near"')
  })

  it('reports a socket that failed as an error, and speaks on', async function () {
    const { code, log, sockets } = await run(
      ['--only', 'foul-tip', '--jobs', '1'],
      made => (made === 0 ? 'closes' : foulTip)
    )
    expect(code).equals(0)
    expect(sockets).has.length(5)
    expect(log).includes('foul-tip #1 error')
    expect(log).includes('error:   The socket closed')
    expect(log).matches(/foul-tip +4\/5 +4 +0 +1 +ok/)
  })

  it('makes a sentence again when its speech failed', async function () {
    let voices = 0
    const { code, log } = await run(
      ['--only', 'foul-tip', '--jobs', '1'],
      () => foulTip,
      {
        voice: () => async () => {
          voices++
          if (voices === 1) throw new Error('Speech answered 429')
          return Buffer.alloc(3200)
        }
      }
    )
    expect(code).equals(0)
    expect(voices).equals(2)
    expect(log).includes('Speech answered 429')
  })

  it('exits 2 without a stack, a key or arguments it can read', async function () {
    const noStack = await run([], () => foulTip, {
      stack: async () => {
        throw new BlockedError('No handle h.json')
      }
    })
    expect(noStack.code).equals(2)
    expect(noStack.log).includes('could not run: No handle h.json')
    const noKey = await run([], () => foulTip, {
      voice: () => {
        throw new BlockedError('secret "speech" was not handed over')
      }
    })
    expect(noKey.code).equals(2)
    expect((await run(['--only', 'nobody'], () => foulTip)).code).equals(2)
  })

  it('reads its arguments', function () {
    expect(speechOptions(['--stack-handle', 'h'])).deep.equals({
      stackHandle: 'h',
      cases: SPEECH_CASES,
      samples: undefined,
      jobs: 4
    })
    const some = ['--only', 'foul-tip', '--only', 'fly-left-center']
    expect(
      speechOptions([
        ...some,
        ...['--stack-handle', 'h', '--samples', '20', '--jobs', '2']
      ])
    ).deep.equals({
      stackHandle: 'h',
      cases: [caseOf('fly-left-center'), caseOf('foul-tip')],
      samples: 20,
      jobs: 2
    })
    for (const [argv, message] of [
      [[], '--stack-handle <file> is needed'],
      [['--stack-handle'], '--stack-handle needs a value'],
      [['--stack-handle', 'h', '--jobs', '0'], '--jobs needs a count'],
      [['--stack-handle', 'h', '--only', 'x'], 'there is no case x'],
      [['--all', 'x'], 'unknown argument --all']
    ] as Array<[string[], string]>)
      expect(() => speechOptions(argv)).throws(BlockedError, message)
  })
})

describe('what the speech command is given', function () {
  it("turns an MP3 into the socket's audio, silence at each end", function () {
    const calls: unknown[][] = []
    const run = (answer: object): Parameters<typeof pcmOf>[1] =>
      ((...args: unknown[]) => {
        calls.push(args)
        return answer
      }) as unknown as Parameters<typeof pcmOf>[1]
    const pcm = pcmOf(
      Buffer.from('mp3'),
      run({ status: 0, stdout: Buffer.from([1, 2]) })
    )
    expect(pcm.length).equals(16000 + 2 + 16000)
    expect([...pcm.subarray(15999, 16003)]).deep.equals([0, 1, 2, 0])
    expect(calls[0][1]).includes.members(['16000', 's16le'])
    expect(calls[0][2]).deep.includes({ input: Buffer.from('mp3') })
    expect(() =>
      pcmOf(
        Buffer.from('x'),
        run({ status: 1, stdout: Buffer.alloc(0), stderr: 'bad header' })
      )
    ).throws(HarnessError, 'bad header')
  })

  it('takes a stack of real dictation, its scorer signed in', async function () {
    const dir = mkdtempSync(join(tmpdir(), 'dictation-speech-'))
    try {
      const handle = (services: string[]): string => {
        const file = join(dir, 'handle.json')
        writeFileSync(
          file,
          JSON.stringify({
            version: 4,
            id: 'one',
            origin: 'https://stack.example.test',
            services
          })
        )
        return file
      }
      const signedIn: unknown[] = []
      const steps: Parameters<typeof speechStack>[1] = {
        seed: async entry => ({
          world: 'scoring-game',
          nonce: entry.id,
          accounts: {
            scorer: {
              role: 'scorer',
              email: 'scorer@example.test',
              password: 'p',
              userId: 'u1',
              displayName: 'Joe Torre'
            }
          },
          ids: { game: 'g1' }
        }),
        signIn: async (origin, { email }) => {
          signedIn.push([origin, email])
          return 'token'
        }
      }
      expect(await speechStack(handle(['real-dictation']), steps)).deep.equals({
        socketUrl: 'wss://stack.example.test/api/v1/dictation',
        token: 'token',
        gameId: 'g1'
      })
      expect(signedIn).deep.equals([
        ['https://stack.example.test', 'scorer@example.test']
      ])
      expect(await failure(speechStack(handle([]), steps))).includes(
        'was not brought up with --services real-dictation'
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
