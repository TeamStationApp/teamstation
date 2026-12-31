import { readFileSync } from 'node:fs'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { BASEBALL_GAME_RULES } from '../../common/gameRules/forGame'
import {
  type DictatedAction as ScoringAction,
  namesFieldersById,
  promptContext,
  type ScoringAction as EngineAction,
  toolSchema
} from '../../common/scoring/actions'
import { depthOf } from '../../common/scoring/dictatedDepth'
import { playerRef } from '../../common/scoring/lineup'
import { writtenTag } from '../../common/scoring/playerTags'
import {
  type PlayerSaid,
  rosterPrompt,
  rosterToolSchema,
  type SaidRosterCommand
} from '../../common/scoring/rosterCommands'
import type { GameState } from '../../common/scoring/state'
import { placePhrases } from '../../test/dictationPlacePhrases'
import { choiceRelayPhrases } from '../../test/fieldersChoicePhrases'
import { gameFixture } from '../../test/gameFixture'
import { scoringSession } from '../../test/scoringSession'
import { softballGame } from '../../test/softballRules'
import { Interpretation, type Turn } from './interpreter'

/**
 * Real-model evals for dictation. Each sentence goes to Claude Haiku 5.5
 * with the real prompt and invented players, and the test checks the actions
 * the model returns. Nothing here launches the app: that is a `.e2e.ts`
 * file. A sentence whose reply cannot be scored is said once more, including
 * a batted ball that came back with no result. Not part of `npm test`,
 * which runs `*.test.ts` only: `npm run test.models` runs it
 * (scripts/testModels.mjs), or by hand:
 *
 *   node_modules/.bin/mocha -r sucrase/register --extension ts --timeout 180000 \
 *     src/server/dictation/promptCases.models.ts
 *
 * The key is `dictation.anthropic` in serverConfig.json, which is not in git.
 * Without it the file skips.
 */
const keys = anthropic()
const scoringTools = toolSchema(BASEBALL_GAME_RULES).filter(
  tool => tool.name !== 'lineup'
)
const rosterTools = rosterToolSchema(BASEBALL_GAME_RULES)

const who = (id: number, name: string, jersey: string): string =>
  `${name} #${jersey} ${writtenTag(id)}`

const alex = who(1, 'Alex Lee', '11')
const blake = who(2, 'Blake Kim', '61')
const casey = who(3, 'Casey Ng', '96')
const evan = who(5, 'Evan Cole', '32')
const fran = who(6, 'Fran Diaz', '46')
const glen = who(7, 'Glen Ibarra', '67')
const harper = who(8, 'Harper Quinn', '62')
const indigo = who(9, 'Indigo Sato', '8')
const nico = who(10, 'Nico Voss', '3')
const noa = who(11, 'Noa Singh', '10')
const cam = who(12, 'Cam Ortiz', '52')
const rio = who(13, 'Rio Paz', '28')
const remy = who(14, 'Remy Cho', '20')
const sol = who(15, 'Sol Park', '90')
const mattChen = who(16, 'Matt Chen', '50')
const ren = who(17, 'Ren Lee', '65')
const sam = who(18, 'Sam Ruiz', '9')
const will = who(19, 'Will Costa', '2')

const ROSTERS = `AWAY — Hawks
  Alex Lee #11 — bats 1st, plays 2B
  Blake Kim #61 — bats 2nd, plays C
  Casey Ng #96 — bats 3rd, plays 1B
  Matt Brooks #12 — bats 4th
  Evan Cole #32 — bats 5th, plays 3B
  Fran Diaz #46 — bats 6th, plays LF
  Glen Ibarra #67 — bats 7th, plays CF
  Harper Quinn #62 — bats 8th, plays RF
  Indigo Sato #8 — bats 9th, plays SS
  Nico Voss #3 — plays P
HOME — Owls
  Noa Singh #10 — bats 1st, plays 1B
  Cam Ortiz #52 — bats 2nd, plays C
  Rio Paz #28 — bats 3rd, plays P
  Remy Cho #20 — bats 4th, plays 2B
  Sol Park #90 — bats 5th, plays SS
  Matt Chen #50 — bats 6th, plays 3B
  Ren Lee #65 — bats 7th, plays LF
  Sam Ruiz #9 — bats 8th, plays CF
  Will Costa #2 — bats 9th, plays RF
  Jared Hale #56 — bench
  Morgan Ellis #19 — bench`

const hawksField = {
  P: nico,
  C: blake,
  '1B': casey,
  '2B': alex,
  SS: indigo,
  '3B': evan,
  LF: fran,
  CF: glen,
  RF: harper
}
const owlsField = {
  P: rio,
  C: cam,
  '1B': noa,
  '2B': remy,
  SS: sol,
  '3B': mattChen,
  LF: ren,
  CF: sam,
  RF: will
}

function anthropic(): { apiKey: string; baseUrl: string } | undefined {
  try {
    const raw = JSON.parse(
      readFileSync(
        process.env.TS_DICTATION_CONFIG ?? 'serverConfig.json',
        'utf8'
      )
    ) as {
      dictation?: { anthropic?: { apiKey?: string; baseUrl?: string } }
    }
    const apiKey = raw.dictation?.anthropic?.apiKey
    if (apiKey == null || apiKey === '') return undefined
    return {
      apiKey,
      baseUrl:
        raw.dictation?.anthropic?.baseUrl ?? 'https://api.anthropic.com/v1'
    }
  } catch {
    return undefined
  }
}

function game(input: {
  half: 'Top' | 'Bottom'
  inning: string
  outs: number
  count: string
  batting: string
  fielding: string
  batter: string
  pitcher: string
  first?: string
  second?: string
  third?: string
  next: string
  fielders: Record<string, string>
}): string {
  const fielders = ['P', 'C', '1B', '2B', 'SS', '3B', 'LF', 'CF', 'RF']
    .map(position => `${position} ${input.fielders[position]}`)
    .join(', ')
  return [
    `${input.half} of the ${input.inning}, ${input.outs} ${input.outs === 1 ? 'out' : 'outs'}, count ${input.count}.`,
    `${input.batting} batting, ${input.fielding} in the field.`,
    `Batter: ${input.batter}. Pitcher: ${input.pitcher}.`,
    `On first: ${input.first ?? 'nobody'}. On second: ${input.second ?? 'nobody'}. On third: ${input.third ?? 'nobody'}.`,
    `Next batter: ${input.next}.`,
    `Fielders: ${fielders}.`,
    'ROSTERS',
    ROSTERS
  ].join('\n')
}

async function say(
  scope: 'scoring' | 'roster',
  context: string,
  said: string
): Promise<Turn> {
  const first = await ask(scope, context, said)
  if (scoreable(first)) return first
  // Haiku sometimes invents a tag, or calls undo on a sentence that is not
  // one. A second sample is the same sentence; a repeat of the miss fails.
  return await ask(scope, context, said)
}

async function ask(
  scope: 'scoring' | 'roster',
  context: string,
  said: string
): Promise<Turn> {
  return await interpreting(scope, context, said).start()
}

/**
 * A play said with a correction, as the scorer has it scored: asked whether
 * to correct the game or record a play, he records the play.
 */
async function recorded(context: string, said: string): Promise<Turn> {
  const conversation = interpreting('scoring', context, said)
  const turn = await conversation.start()
  const play =
    turn.kind === 'ask'
      ? turn.options.findIndex(option => option.label === 'Record the play')
      : -1
  if (play >= 0) console.log(`      "${said}" asks which`)
  return play < 0 ? turn : await conversation.answer(play)
}

function interpreting(
  scope: 'scoring' | 'roster',
  context: string,
  said: string
): Interpretation {
  const endpoint = keys
  if (endpoint == null) throw new Error('no key')
  return new Interpretation(
    {
      apiKey: endpoint.apiKey,
      model: 'claude-haiku-5-5',
      api: 'messages',
      baseUrl: endpoint.baseUrl,
      tools: scope === 'scoring' ? scoringTools : [],
      rosterTools,
      // As the app says of itself in the scoring scope.
      keepsBases: scope === 'scoring'
    },
    context,
    said
  )
}

function ballWithoutResult(actions: readonly EngineAction[]): boolean {
  return (
    actions.some(action => action.type === 'ballInPlay') &&
    !actions.some(action => action.type === 'result')
  )
}

function scoreable(turn: Turn): boolean {
  if (turn.kind === 'ask' || turn.kind === 'error') return false
  if (problems(turn).length > 0) return false
  if (turn.kind === 'actions' && ballWithoutResult(turn.actions)) return false
  const ignoredUndo = turn.dropped.some(
    item => item.message === 'An undo the words did not ask for was ignored'
  )
  return !(
    ignoredUndo &&
    turn.actions.length === 0 &&
    (turn.roster ?? []).length === 0
  )
}

/** An undo the server ignored is not a missed play. Anything else dropped is. */
function problems(turn: Turn): Extract<Turn, { kind: 'actions' }>['dropped'] {
  if (turn.kind === 'ask' || turn.kind === 'error') return []
  return turn.dropped.filter(
    item => item.message !== 'An undo the words did not ask for was ignored'
  )
}

function decided(turn: Turn): {
  actions: ScoringAction[]
  roster: SaidRosterCommand[]
} {
  if (turn.kind === 'ask')
    expect.fail(`asked: ${turn.question} ${JSON.stringify(turn.options)}`)
  if (turn.kind === 'error') expect.fail(turn.message)
  expect(problems(turn), JSON.stringify(problems(turn))).deep.equals([])
  // A dictated play names every fielder by player.
  const actions = turn.actions.filter(namesFieldersById)
  expect(actions).has.length(turn.actions.length)
  return { actions, roster: turn.roster ?? [] }
}

function resultType(actions: readonly ScoringAction[]): string | undefined {
  const result = actions.find(action => action.type === 'result')
  return result?.type === 'result' ? result.eventType : undefined
}

function ofType<T extends ScoringAction['type']>(
  action: ScoringAction | undefined,
  type: T
): Extract<ScoringAction, { type: T }> {
  if (action?.type === type)
    return action as Extract<ScoringAction, { type: T }>
  expect.fail(`${type} missing from ${JSON.stringify(action)}`)
  throw new Error(type)
}

function ball(
  actions: readonly ScoringAction[]
): ScoringAction & { type: 'ballInPlay' } {
  return ofType(
    actions.find(action => action.type === 'ballInPlay'),
    'ballInPlay'
  )
}

function running(
  actions: readonly ScoringAction[]
): Array<ScoringAction & { type: 'baseRunning' }> {
  return actions
    .filter(action => action.type === 'baseRunning')
    .map(action => ofType(action, 'baseRunning'))
}

function movements(
  actions: readonly ScoringAction[]
): Array<ScoringAction & { type: 'runnerMovement' }> {
  return actions
    .filter(action => action.type === 'runnerMovement')
    .map(action => ofType(action, 'runnerMovement'))
}

function resultOf(
  actions: readonly ScoringAction[]
): ScoringAction & { type: 'result' } {
  return ofType(
    actions.find(action => action.type === 'result'),
    'result'
  )
}

/**
 * Fielders left off are the game's to fill. A chain the model did send has
 * to be one of these, in order.
 */
function credited(
  fielders: readonly number[] | undefined,
  accepted: ReadonlyArray<readonly number[]>,
  dumped: string
): void {
  const got = fielders ?? []
  if (got.length === 0) return
  const ok = accepted.some(
    one =>
      one.length === got.length && one.every((id, index) => id === got[index])
  )
  expect(ok, `${dumped} fielders ${JSON.stringify([...got])}`).equals(true)
}

function handledBy(
  id: number | undefined,
  accepted: number,
  dumped: string
): void {
  expect(
    id == null || id === accepted,
    `${dumped} fielder ${String(id)}`
  ).equals(true)
}

/** Hawks batting, Owls in the field: Matt Chen at third, Remy at second, Sol at short. */
function hawksBatting(input: {
  batter: string
  next: string
  first?: string
  second?: string
  third?: string
  outs?: number
}): string {
  return game({
    half: 'Top',
    inning: '4th',
    outs: input.outs ?? 0,
    count: '0-0',
    batting: 'Hawks',
    fielding: 'Owls',
    batter: input.batter,
    pitcher: rio,
    next: input.next,
    first: input.first,
    second: input.second,
    third: input.third,
    fielders: owlsField
  })
}

function places(
  roster: SaidRosterCommand[],
  position: string,
  fieldingSide?: 'home' | 'away'
): PlayerSaid {
  expect(roster, JSON.stringify(roster)).to.have.length(1)
  const command = roster[0]
  expect(command.type, JSON.stringify(command)).equals('setPositions')
  if (command.type !== 'setPositions') throw new Error('setPositions')
  expect(
    command.side == null || command.side === fieldingSide,
    JSON.stringify(command)
  ).equals(true)
  expect(command.places).to.have.length(1)
  expect(command.places[0].position).equals(position)
  return command.places[0].player
}

const CASEY = 3
const EVAN = 5
const NOA = 11
const CAM = 12
const RIO_ID = 13
const REMY = 14
const SOL = 15
const MATT = 16
const REN = 17
const SAM = 18

const live = keys != null

;(live ? describe : describe.skip)(
  'dictation prompt cases, Haiku 5.5',
  function () {
    this.timeout(180_000)

    for (const example of choiceRelayPhrases)
      it(`preserves each fielder-choice throw: ${example.said}`, async function () {
        const turn = await say(
          'scoring',
          game({
            half: 'Top',
            inning: 'first',
            outs: 0,
            count: '0-0',
            batting: 'Hawks',
            fielding: 'Owls',
            batter: alex,
            pitcher: rio,
            first: (example.mask & 1) !== 0 ? evan : undefined,
            second: (example.mask & 2) !== 0 ? fran : undefined,
            third: (example.mask & 4) !== 0 ? glen : undefined,
            next: blake,
            fielders: owlsField
          }),
          example.said
        )
        expect(turn.kind, JSON.stringify(turn)).equals('actions')
        if (turn.kind !== 'actions') return
        expect(problems(turn)).deep.equals([])
        expect(
          turn.actions.some(
            a => a.type === 'result' && a.eventType === 'fielders_choice'
          )
        ).equals(true)
        expect(
          turn.actions.filter(
            a => a.type === 'runnerMovement' && a.out === true
          )
        ).length(example.outs)
        const safe = turn.actions.find(
          a => a.type === 'runnerMovement' && a.runner === 1 && a.out !== true
        )
        // The game repairs omitted relay details from these explicit words;
        // the app integration suite checks the complete animated/stored chain.
        if (safe?.type === 'runnerMovement' && safe.fielders != null)
          expect(
            safe.fielders.every(
              id => typeof id === 'number' && id >= 11 && id <= 19
            )
          ).equals(true)
        expect(
          turn.actions.some(
            a => a.type === 'runnerMovement' && a.runner === 1 && a.out === true
          )
        ).equals(false)
      })

    for (const placeholder of [false, true]) {
      const phrase = `Create a ${placeholder ? 'placeholder ' : ''}player named Shohei Ohtani, number 17`
      it(`distinguishes roster creation: ${phrase}`, async function () {
        const { roster } = decided(
          await say(
            'roster',
            `The game has not begun.\nROSTERS\n${ROSTERS}`,
            phrase
          )
        )
        expect(roster).length(1)
        expect(roster[0]).includes({
          type: 'addPlayer',
          name: 'Shohei Ohtani',
          jersey: '17'
        })
        expect(
          roster[0].type === 'addPlayer' && roster[0].placeholder === true
        ).equals(placeholder)
      })
    }

    const owlsUp = game({
      half: 'Bottom',
      inning: '2nd',
      outs: 0,
      count: '0-0',
      batting: 'Owls',
      fielding: 'Hawks',
      batter: ren,
      pitcher: nico,
      next: sam,
      fielders: hawksField
    })

    it('scores a bunt safe at first, with the bases empty, as a single', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          owlsUp,
          "A bunt down the third baseline and he's safe at first."
        )
      )
      expect(ball(actions).contact).equals('bunt')
      expect(resultType(actions)).equals('single')
      expect(actions.some(action => action.type === 'runnerMovement')).equals(
        false
      )
    })

    it('does not make a force out of a bunt the scorer only called safe', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          game({
            half: 'Bottom',
            inning: '2nd',
            outs: 0,
            count: '0-0',
            batting: 'Owls',
            fielding: 'Hawks',
            batter: sam,
            pitcher: nico,
            first: ren,
            next: will,
            fielders: hawksField
          }),
          "He bunted down to third. And he's safe at first."
        )
      )
      expect(ball(actions).contact).equals('bunt')
      expect(resultType(actions)).equals('single')
      expect(
        actions.some(
          action => action.type === 'runnerMovement' && action.out === true
        )
      ).equals(false)
    })

    it('records one called strike and the steal when four pitches were mentioned', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          game({
            half: 'Bottom',
            inning: '2nd',
            outs: 1,
            count: '0-0',
            batting: 'Owls',
            fielding: 'Hawks',
            batter: will,
            pitcher: nico,
            first: sam,
            next: noa,
            fielders: hawksField
          }),
          'Four pitches a strike and Sam steals second.'
        )
      )
      const pitches = actions.filter(action => action.type === 'pitch')
      expect(pitches.map(action => ofType(action, 'pitch').call)).deep.equals([
        'C'
      ])
      const steal = ofType(
        actions.find(action => action.type === 'baseRunning'),
        'baseRunning'
      )
      expect(steal.kind).equals('steal')
      expect(steal.runner).equals(18)
      expect(steal.to).equals('2B')
    })

    it('sends the pitch with a wild pitch when the count is empty', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          game({
            half: 'Bottom',
            inning: '2nd',
            outs: 2,
            count: '0-0',
            batting: 'Owls',
            fielding: 'Hawks',
            batter: rio,
            pitcher: nico,
            third: sam,
            next: remy,
            fielders: hawksField
          }),
          'Wild pitch and Sam takes home.'
        )
      )
      const pitches = actions.filter(action => action.type === 'pitch')
      expect(pitches).to.have.length(1)
      expect(ofType(pitches[0], 'pitch').call).equals('B')
      const event = ofType(
        actions.find(action => action.type === 'batteryEvent'),
        'batteryEvent'
      )
      expect(event.kind).equals('wild_pitch')
      expect(event.advances).deep.equals([{ runner: 18, to: 'home' }])
    })

    it('calls the third disengagement a balk', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          game({
            half: 'Bottom',
            inning: '3rd',
            outs: 1,
            count: '0-0',
            batting: 'Owls',
            fielding: 'Hawks',
            batter: mattChen,
            pitcher: nico,
            first: sol,
            next: ren,
            fielders: hawksField
          }),
          'And Sol takes second due to the third disengagement.'
        )
      )
      expect(
        actions.some(
          action => action.type === 'batteryEvent' && action.kind === 'balk'
        )
      ).equals(true)
      expect(actions.some(action => action.type === 'baseRunning')).equals(
        false
      )
    })

    it('scores a ground out without moving a runner to the batter', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          game({
            half: 'Top',
            inning: '3rd',
            outs: 0,
            count: '0-0',
            batting: 'Hawks',
            fielding: 'Owls',
            batter: indigo,
            pitcher: rio,
            next: alex,
            fielders: owlsField
          }),
          'Grounder to third. And Matt throws him out at first.'
        )
      )
      expect(ball(actions).contact).equals('swing')
      expect(ball(actions).trajectory).equals('ground_ball')
      const result = ofType(
        actions.find(action => action.type === 'result'),
        'result'
      )
      expect(result.eventType).equals('field_out')
      expect(result.outBy).equals('throw')
      const moved = actions.filter(action => action.type === 'runnerMovement')
      expect(moved.length, JSON.stringify(moved)).equals(0)
    })

    it('puts a ground ball in trajectory, and the force where it was said', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          game({
            half: 'Top',
            inning: '4th',
            outs: 0,
            count: '0-0',
            batting: 'Hawks',
            fielding: 'Owls',
            batter: indigo,
            pitcher: rio,
            first: casey,
            next: nico,
            fielders: owlsField
          }),
          "And it's a ground ball to third. The throw gets him out at second. But the throw to first is late, and he's safe at first."
        )
      )
      expect(ball(actions).contact).equals('swing')
      expect(ball(actions).trajectory).equals('ground_ball')
      expect(resultType(actions), JSON.stringify(actions)).equals(
        'fielders_choice'
      )
      const out = ofType(
        actions.find(
          action => action.type === 'runnerMovement' && action.out === true
        ),
        'runnerMovement'
      )
      expect(out.runner).equals(3)
      expect(out.to).equals('2B')
    })

    it("scores the bat hitting the catcher's mitt as interference alone", async function () {
      const { actions } = decided(
        await say(
          'scoring',
          game({
            half: 'Top',
            inning: '4th',
            outs: 1,
            count: '0-0',
            batting: 'Hawks',
            fielding: 'Owls',
            batter: indigo,
            pitcher: rio,
            first: casey,
            next: nico,
            fielders: owlsField
          }),
          "And the bat hits the catcher's mitt. For interference and the runner advances."
        )
      )
      expect(resultType(actions), JSON.stringify(actions)).equals(
        'catcher_interference'
      )
      expect(actions.some(action => action.type === 'gameFlow')).equals(false)
      expect(actions.some(action => action.type === 'runnerMovement')).equals(
        false
      )
    })

    it('puts a misheard bench player into the lineup instead of adding him', async function () {
      const { roster } = decided(
        await say(
          'roster',
          game({
            half: 'Bottom',
            inning: '2nd',
            outs: 2,
            count: '0-0',
            batting: 'Owls',
            fielding: 'Hawks',
            batter: noa,
            pitcher: nico,
            third: sam,
            next: cam,
            fielders: hawksField
          }),
          'Add Jarrett to the lineup.'
        )
      )
      const spelled = JSON.stringify(roster)
      expect(spelled.toLowerCase(), spelled).to.not.include('jarrett')
      expect(roster).to.have.length(1)
      const command = roster[0]
      expect(command.type).equals('placeInLineup')
      if (command.type !== 'placeInLineup') return
      expect(command.places).to.have.length(1)
      expect(command.places[0].player.name?.toLowerCase()).to.include('jared')
      const slot = command.places[0].slot
      expect(slot === 'end' || (typeof slot === 'number' && slot >= 10)).equals(
        true
      )
    })

    it('puts that same misheard player third, still without adding him', async function () {
      const { roster } = decided(
        await say(
          'roster',
          game({
            half: 'Bottom',
            inning: '2nd',
            outs: 2,
            count: '0-0',
            batting: 'Owls',
            fielding: 'Hawks',
            batter: noa,
            pitcher: nico,
            third: sam,
            next: cam,
            fielders: hawksField
          }),
          'Add Jarrett third in the lineup.'
        )
      )
      const spelled = JSON.stringify(roster)
      expect(spelled.toLowerCase(), spelled).to.not.include('jarrett')
      const command = roster[0]
      expect(command.type).equals('placeInLineup')
      if (command.type !== 'placeInLineup') return
      expect(command.places[0].player.name?.toLowerCase()).to.include('jared')
      expect(command.places[0].slot).equals(3)
    })

    it('replaces the named batter in the order instead of inserting beside him', async function () {
      const { roster } = decided(
        await say(
          'roster',
          game({
            half: 'Bottom',
            inning: '2nd',
            outs: 2,
            count: '0-0',
            batting: 'Owls',
            fielding: 'Hawks',
            batter: noa,
            pitcher: nico,
            third: sam,
            next: cam,
            fielders: hawksField
          }),
          'Substitute Nico for Matt in the lineup.'
        )
      )
      expect(roster).to.have.length(1)
      const command = roster[0]
      expect(command.type).equals('setLineup')
      if (command.type !== 'setLineup') return
      const order = command.order.map(player => said(player))
      const listed = order.join(', ')
      expect(
        order.some(name => name.includes('nico')),
        listed
      ).equals(true)
      expect(
        order.some(name => name.includes('matt')),
        listed
      ).equals(false)
      for (const name of ['alex', 'blake', 'casey', 'evan'])
        expect(
          order.some(item => item.includes(name)),
          name
        ).equals(true)
    })

    it('brings Matt in to pitch without choosing which Matt or naming a team', async function () {
      const { actions, roster } = decided(
        await say(
          'scoring',
          game({
            half: 'Bottom',
            inning: '2nd',
            outs: 2,
            count: '0-0',
            batting: 'Owls',
            fielding: 'Hawks',
            batter: rio,
            pitcher: nico,
            third: sam,
            next: remy,
            fielders: hawksField
          }),
          'And Matt comes in as pitcher.'
        )
      )
      expect(actions).to.have.length(0)
      expect(roster).to.have.length(1)
      const command = roster[0]
      expect(command.type).equals('setPositions')
      if (command.type !== 'setPositions') return
      expect(command.side).equals(undefined)
      expect(command.places).to.have.length(1)
      expect(command.places[0].position).equals('P')
      expect(command.places[0].player.name?.toLowerCase()).to.include('matt')
    })

    it('credits a caught fly in right center to the center fielder', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex }),
          "Pop fly to right center field, it's caught."
        )
      )
      const played = ball(actions)
      expect(played.direction).equals('right_center')
      expect(played.contact).equals('swing')
      handledBy(played.fielder, SAM, JSON.stringify(played))
      const result = resultOf(actions)
      expect(result.eventType).equals('field_out')
      expect(result.outBy).equals('catch')
    })

    it('credits a caught fly in left center to the center fielder', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex }),
          "Pop fly to left center field, it's caught."
        )
      )
      const played = ball(actions)
      expect(played.direction).equals('left_center')
      expect(played.contact).equals('swing')
      handledBy(played.fielder, SAM, JSON.stringify(played))
      const result = resultOf(actions)
      expect(result.eventType).equals('field_out')
      expect(result.outBy).equals('catch')
    })

    it('credits the second baseman when a ground ball to third is out at second', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex, first: casey }),
          'Ground ball to third. Runner is out at second, but safe at first.'
        )
      )
      const played = ball(actions)
      expect(played.contact).equals('swing')
      expect(played.trajectory).equals('ground_ball')
      handledBy(played.fielder, MATT, JSON.stringify(played))
      expect(resultType(actions), JSON.stringify(actions)).equals(
        'fielders_choice'
      )
      const out = outAt(actions, CASEY, '2B')
      credited(out.fielders, [[MATT, REMY], [REMY]], JSON.stringify(out))
    })

    it("credits Sol's putout when his throw to first is late", async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex, first: casey }),
          "Ground ball to third, out at second, but Sol's throw to first is late."
        )
      )
      const played = ball(actions)
      expect(played.contact).equals('swing')
      expect(played.trajectory).equals('ground_ball')
      handledBy(played.fielder, MATT, JSON.stringify(played))
      expect(resultType(actions), JSON.stringify(actions)).equals(
        'fielders_choice'
      )
      const out = outAt(actions, CASEY, '2B')
      credited(out.fielders, [[MATT, SOL], [SOL]], JSON.stringify(out))
    })

    it('keeps a grounder a swing when the throw at second goes to Remy', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex, first: casey }),
          'Grounder to third. The throw out to second to Remy, but the throw to first is late.'
        )
      )
      const played = ball(actions)
      expect(played.contact).equals('swing')
      expect(played.trajectory).equals('ground_ball')
      handledBy(played.fielder, MATT, JSON.stringify(played))
      expect(resultType(actions), JSON.stringify(actions)).equals(
        'fielders_choice'
      )
      const out = outAt(actions, CASEY, '2B')
      credited(out.fielders, [[MATT, REMY], [REMY]], JSON.stringify(out))
    })

    it('scores a sacrifice bunt to third as a throw out at first', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex }),
          'Sacrifice bunt to third base, and thrown out at first.'
        )
      )
      const played = ball(actions)
      expect(played.contact).equals('bunt')
      handledBy(played.fielder, MATT, JSON.stringify(played))
      const result = resultOf(actions)
      expect(result.eventType).equals('field_out')
      expect(result.outBy).equals('throw')
      expect(movements(actions), JSON.stringify(actions)).to.have.length(0)
    })

    it('records a safe pickoff as no out', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex, first: casey }),
          "Pickoff attempt at first, and he's safe."
        )
      )
      const plays = running(actions)
      expect(plays, JSON.stringify(plays)).to.have.length(1)
      expect(plays[0].kind).equals('pickoff_safe')
      expect(plays[0].runner).equals(CASEY)
      credited(plays[0].fielders, [], JSON.stringify(plays[0]))
      expect(actions.some(action => action.type === 'result')).equals(false)
    })

    it('splits a double steal when the lead runner is thrown out at third', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({
            batter: fran,
            next: glen,
            first: casey,
            second: evan
          }),
          'Double steal, but Evan is thrown out at third.'
        )
      )
      const plays = running(actions)
      const caught = plays.find(play => play.kind === 'caught_stealing')
      const stole = plays.find(play => play.kind === 'steal')
      expect(caught, JSON.stringify(plays)).to.not.equal(undefined)
      expect(stole, JSON.stringify(plays)).to.not.equal(undefined)
      if (caught == null || stole == null) return
      expect(caught.runner).equals(EVAN)
      expect(caught.to).equals('3B')
      credited(caught.fielders, [[CAM, MATT]], JSON.stringify(caught))
      expect(stole.runner).equals(CASEY)
      expect(stole.to).equals('2B')
      expect(plays.some(play => (play.fielders ?? []).includes(RIO_ID))).equals(
        false
      )
    })

    it('credits the shortstop when a ground ball to first is out at second', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex, first: casey }),
          'Ground ball to first. The runner is out at second, but safe at first.'
        )
      )
      const played = ball(actions)
      expect(played.contact).equals('swing')
      expect(played.trajectory).equals('ground_ball')
      handledBy(played.fielder, NOA, JSON.stringify(played))
      expect(resultType(actions), JSON.stringify(actions)).equals(
        'fielders_choice'
      )
      const out = outAt(actions, CASEY, '2B')
      credited(out.fielders, [[NOA, SOL], [SOL]], JSON.stringify(out))
    })

    it('credits a tag out at home to the left fielder and the catcher', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex, third: casey }),
          'Pop fly to left. The runner tags and is thrown out at home.'
        )
      )
      const played = ball(actions)
      expect(played.contact).equals('swing')
      expect(played.direction).equals('left')
      handledBy(played.fielder, REN, JSON.stringify(played))
      const result = resultOf(actions)
      expect(result.eventType).equals('field_out')
      expect(result.outBy).equals('catch')
      const out = outAt(actions, CASEY, 'home')
      credited(out.fielders, [[REN, CAM]], JSON.stringify(out))
    })

    it('credits a tag out at second to the left fielder and the shortstop', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex, first: casey }),
          'Pop fly to left. The runner tags and is thrown out at second.'
        )
      )
      const played = ball(actions)
      expect(played.contact).equals('swing')
      expect(played.direction).equals('left')
      handledBy(played.fielder, REN, JSON.stringify(played))
      expect(resultOf(actions).outBy).equals('catch')
      const out = outAt(actions, CASEY, '2B')
      credited(out.fielders, [[REN, SOL]], JSON.stringify(out))
    })

    it('credits a tag out at second to the third baseman and the second baseman', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex, first: casey }),
          'Pop up to third. The runner tags and is thrown out at second.'
        )
      )
      const played = ball(actions)
      expect(played.contact).equals('swing')
      handledBy(played.fielder, MATT, JSON.stringify(played))
      expect(resultOf(actions).outBy).equals('catch')
      const out = outAt(actions, CASEY, '2B')
      credited(out.fielders, [[MATT, REMY]], JSON.stringify(out))
    })

    it("credits a left-center single's throw to the center fielder and the shortstop", async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex, first: casey }),
          'Single to left center. The runner is thrown out at second.'
        )
      )
      const played = ball(actions)
      expect(played.contact).equals('swing')
      expect(played.direction).equals('left_center')
      handledBy(played.fielder, SAM, JSON.stringify(played))
      expect(resultType(actions)).equals('single')
      const out = outAt(actions, CASEY, '2B')
      credited(out.fielders, [[SAM, SOL], [SOL]], JSON.stringify(out))
    })

    it('credits a pickoff at second to the pitcher and the shortstop', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex, second: evan }),
          'Picked off at second.'
        )
      )
      const plays = running(actions)
      expect(plays, JSON.stringify(plays)).to.have.length(1)
      expect(plays[0].kind).equals('pickoff')
      expect(plays[0].runner).equals(EVAN)
      expect(plays[0].to).equals('2B')
      credited(plays[0].fielders, [[RIO_ID, SOL]], JSON.stringify(plays[0]))
    })

    it('credits a caught stealing at second to the catcher and the shortstop', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex, first: casey }),
          'Caught stealing at second.'
        )
      )
      const plays = running(actions)
      expect(plays, JSON.stringify(plays)).to.have.length(1)
      expect(plays[0].kind).equals('caught_stealing')
      expect(plays[0].runner).equals(CASEY)
      expect(plays[0].to).equals('2B')
      credited(plays[0].fielders, [[CAM, SOL]], JSON.stringify(plays[0]))
    })

    it('puts number 3 in at third base, not the third baseman already there', async function () {
      const { actions, roster } = decided(
        await say('scoring', owlsUp, 'Number 3 subs in at third base.')
      )
      expect(actions).to.have.length(0)
      const player = places(roster, '3B')
      const name = (player.name ?? '').toLowerCase()
      expect(
        player.jersey === '3' || name.includes('nico'),
        JSON.stringify(player)
      ).equals(true)
      expect(name.includes('evan'), JSON.stringify(player)).equals(false)
    })

    it('moves Jared to short without naming a team', async function () {
      const { actions, roster } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex }),
          'Jared moves to short.'
        )
      )
      expect(actions).to.have.length(0)
      const name = (places(roster, 'SS').name ?? '').toLowerCase()
      expect(name, JSON.stringify(roster)).to.include('jared')
      expect(name.includes('sol'), JSON.stringify(roster)).equals(false)
    })

    it('brings Morgan in for the pitcher without a scoring play', async function () {
      const { actions, roster } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex }),
          'Morgan subs in for the pitcher.'
        )
      )
      expect(actions).to.have.length(0)
      const name = (places(roster, 'P', 'home').name ?? '').toLowerCase()
      expect(name, JSON.stringify(roster)).to.include('morgan')
      expect(name.includes('rio'), JSON.stringify(roster)).equals(false)
    })

    it('scores the runner who comes home on a sacrifice bunt', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex, third: casey }),
          'Sacrifice bunt to third base, and thrown out at first. But Casey scores.'
        )
      )
      const played = ball(actions)
      expect(played.contact).equals('bunt')
      handledBy(played.fielder, MATT, JSON.stringify(played))
      const result = resultOf(actions)
      expect(result.eventType).equals('field_out')
      expect(result.outBy).equals('throw')
      moved(actions, CASEY, 'home')
    })

    it('advances the runner who tags on a caught fly in right center', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex, second: casey }),
          "Pop fly to right center field, it's caught. Casey tags up and takes third."
        )
      )
      const played = ball(actions)
      expect(played.contact).equals('swing')
      expect(played.direction).equals('right_center')
      handledBy(played.fielder, SAM, JSON.stringify(played))
      const result = resultOf(actions)
      expect(result.eventType).equals('field_out')
      expect(result.outBy).equals('catch')
      expect(result.foulCaught).not.equals(true)
      moved(actions, CASEY, '3B')
    })

    it('scores a line drive triple to right center and the runner who scores', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex, first: casey }),
          'Line drive, triple to right center field, and Casey takes home.'
        )
      )
      const played = ball(actions)
      expect(played.contact).equals('swing')
      expect(played.direction).equals('right_center')
      expect(played.trajectory).equals('line_drive')
      handledBy(played.fielder, SAM, JSON.stringify(played))
      expect(resultType(actions)).equals('triple')
      moved(actions, CASEY, 'home')
    })

    it('advances the runner on a sacrifice bunt to the shortstop', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex, second: casey }),
          'Sacrifice bunt to the shortstop, and Casey takes third.'
        )
      )
      const played = ball(actions)
      expect(played.contact).equals('bunt')
      handledBy(played.fielder, SOL, JSON.stringify(played))
      const result = resultOf(actions)
      expect(result.eventType).equals('field_out')
      expect(result.outBy).equals('throw')
      moved(actions, CASEY, '3B')
    })

    it('keeps a named center fielder on a catch that robs a home run', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex }),
          'Popped up to left center, at the wall, but Sam catches it, robbing the home run.'
        )
      )
      const played = ball(actions)
      expect(played.contact).equals('swing')
      expect(played.direction).equals('left_center')
      expect(played.fielder, JSON.stringify(played)).equals(SAM)
      const result = resultOf(actions)
      expect(result.eventType).equals('field_out')
      expect(result.outBy).equals('catch')
      expect(movements(actions), JSON.stringify(actions)).to.have.length(0)
    })

    it('records a second safe pickoff at the base the runner is on', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex, first: casey }),
          "A second pickoff attempt, and he's safe."
        )
      )
      const plays = running(actions)
      expect(plays, JSON.stringify(plays)).to.have.length(1)
      expect(plays[0].kind).equals('pickoff_safe')
      expect(plays[0].runner).equals(CASEY)
      expect(
        plays[0].to == null || plays[0].to === '1B',
        JSON.stringify(plays[0])
      ).equals(true)
      credited(plays[0].fielders, [], JSON.stringify(plays[0]))
      expect(actions.some(action => action.type === 'result')).equals(false)
    })

    it('records a third safe pickoff as another attempt, not an out at third', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex, first: casey }),
          "Third pickoff attempt and he's still safe."
        )
      )
      const plays = running(actions)
      expect(plays, JSON.stringify(plays)).to.have.length(1)
      expect(plays[0].kind).equals('pickoff_safe')
      expect(plays[0].runner).equals(CASEY)
      expect(
        plays[0].to == null || plays[0].to === '1B',
        JSON.stringify(plays[0])
      ).equals(true)
      credited(plays[0].fielders, [], JSON.stringify(plays[0]))
      expect(actions.some(action => action.type === 'result')).equals(false)
    })

    it('puts Jared at the position of the fielder he comes in for', async function () {
      const { actions, roster } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex }),
          'Jared comes in for Sol.'
        )
      )
      expect(actions).to.have.length(0)
      const name = (places(roster, 'SS', 'home').name ?? '').toLowerCase()
      expect(name, JSON.stringify(roster)).to.include('jared')
      expect(name.includes('sol'), JSON.stringify(roster)).equals(false)
    })

    // Where a ball and a pitch went: two sentences for every depth, foul
    // place, pitch location and kind of pitch, the model's own calls. A
    // depth is the one the play ends with: the words', when they say one,
    // over the model's.
    for (const example of placePhrases)
      it(`says where it went: ${example.said}`, async function () {
        const { actions } = decided(
          await say(
            'scoring',
            hawksBatting({ batter: indigo, next: alex }),
            example.said
          )
        )
        const dumped = JSON.stringify(actions)
        if (example.kind === 'ball') {
          const played = ball(actions)
          if (example.depth != null)
            expect(depthOf(example.said, played.depth), dumped).equals(
              example.depth
            )
          if (example.distanceFeet != null)
            expect(played.distanceFeet, dumped).equals(example.distanceFeet)
          if (example.direction != null)
            expect(played.direction, dumped).equals(example.direction)
          return
        }
        const pitch = ofType(
          actions.find(action => action.type === 'pitch'),
          'pitch'
        )
        if (example.kind === 'foul') {
          expect(actions.some(action => action.type === 'ballInPlay')).equals(
            false
          )
          expect(pitch.call, dumped).equals('F')
          expect(pitch.direction, dumped).equals(example.direction)
          expect(depthOf(example.said, pitch.depth), dumped).equals(
            example.depth
          )
          return
        }
        expect(pitch.call, dumped).equals(example.call)
        if (example.location != null)
          expect(pitch.pitchLocation, dumped).deep.include(example.location)
        if (example.pitchType !== undefined)
          expect(pitch.pitchType, dumped).equals(example.pitchType ?? undefined)
      })
  }
)

/** A runner the scorer said advanced, and did not call out. */
function moved(
  actions: readonly ScoringAction[],
  runner: number,
  to: string
): ScoringAction & { type: 'runnerMovement' } {
  const advances = movements(actions).filter(move => move.out !== true)
  expect(advances, JSON.stringify(actions)).to.have.length(1)
  expect(advances[0].runner).equals(runner)
  expect(advances[0].to).equals(to)
  expect(movements(actions).some(move => move.out === true)).equals(false)
  expect(movements(actions).some(move => move.to === 'batter')).equals(false)
  return advances[0]
}

function outAt(
  actions: readonly ScoringAction[],
  runner: number,
  to: string
): ScoringAction & { type: 'runnerMovement' } {
  const outs = movements(actions).filter(move => move.out === true)
  expect(outs, JSON.stringify(actions)).to.have.length(1)
  expect(outs[0].runner).equals(runner)
  expect(outs[0].to).equals(to)
  expect(movements(actions).some(move => move.to === 'batter')).equals(false)
  return outs[0]
}

function said(player: PlayerSaid): string {
  return (player.name ?? '').toLowerCase()
}

const BLAKE = 2

;(live ? describe : describe.skip)(
  'dictation prompt cases: base outs and the third out, Haiku 5.5',
  function () {
    this.timeout(180_000)

    it("puts the runner out at second when the shortstop tags second for a fielder's choice", async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex, first: casey }),
          "Grounder to the shortstop, who tags second for a fielder's choice."
        )
      )
      handledBy(ball(actions).fielder, SOL, JSON.stringify(actions))
      expect(resultType(actions), JSON.stringify(actions)).equals(
        'fielders_choice'
      )
      const out = outAt(actions, CASEY, '2B')
      credited(out.fielders, [[SOL]], JSON.stringify(out))
    })

    it('puts the runner from second out at third when the third baseman takes third for the out', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({
            batter: indigo,
            next: alex,
            first: casey,
            second: blake
          }),
          'Grounder to third, and the third baseman takes third base for the out.'
        )
      )
      handledBy(ball(actions).fielder, MATT, JSON.stringify(actions))
      expect(resultType(actions), JSON.stringify(actions)).equals(
        'fielders_choice'
      )
      // The out at third. A runner on no base is the model's guess, which the
      // screen puts on the runner from second; the runner from first is wrong.
      const out = movements(actions).find(
        move => move.out === true && move.to === '3B'
      )
      expect(out, JSON.stringify(actions)).not.equals(undefined)
      expect(out!.runner, JSON.stringify(actions)).not.equals(CASEY)
      credited(out!.fielders, [[MATT]], JSON.stringify(out))
    })

    it('puts the runner out at second when the second baseman steps on second for the force', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex, first: casey }),
          'Ground ball to second, he steps on second for the force.'
        )
      )
      // A batting player sent as the fielder is no fielder: the screen
      // finds the second baseman the words name.
      const fielder = ball(actions).fielder
      if (fielder == null || fielder > 9)
        handledBy(fielder, REMY, JSON.stringify(actions))
      const out = outAt(actions, CASEY, '2B')
      credited(out.fielders, [[REMY]], JSON.stringify(out))
    })

    it('charges the shortstop for his overthrow at first after the force at second', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex, first: casey }),
          'Grounder to short, he tags second for the out but overthrows first, error, batter safe.'
        )
      )
      handledBy(ball(actions).fielder, SOL, JSON.stringify(actions))
      expect(resultType(actions), JSON.stringify(actions)).equals('field_error')
      outAt(actions, CASEY, '2B')
      const error = actions.find(action => action.type === 'fieldingPlay')
      expect(
        error?.type === 'fieldingPlay' ? error.error : undefined,
        JSON.stringify(actions)
      ).equals(SOL)
    })

    it('scores the catch for the third out', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({
            batter: indigo,
            next: alex,
            second: blake,
            third: casey,
            outs: 2
          }),
          'Pop fly to left, caught for the third out, the runner tags and scores.'
        )
      )
      const result = ofType(
        actions.find(action => action.type === 'result'),
        'result'
      )
      expect(result.eventType).equals('field_out')
      expect(result.outBy).equals('catch')
      // A run the model sends after it is the screen's to leave out (L5).
    })

    it('puts the runner out at third and the batter out at first on a double play from third', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({
            batter: indigo,
            next: alex,
            first: casey,
            second: blake
          }),
          'Grounder to third, he steps on third and throws to first, double play.'
        )
      )
      expect(
        movements(actions).some(
          move => move.out === true && move.runner === BLAKE && move.to === '3B'
        ),
        JSON.stringify(actions)
      ).equals(true)
      expect(resultType(actions), JSON.stringify(actions)).equals('field_out')
    })

    for (const said of [
      '5-4 double play.',
      '5-4 double play, batter safe at first.'
    ])
      it(`puts the runners from second and first out: ${said}`, async function () {
        const { actions } = decided(
          await say(
            'scoring',
            hawksBatting({
              batter: indigo,
              next: alex,
              first: casey,
              second: blake
            }),
            said
          )
        )
        expect(
          movements(actions)
            .filter(move => move.out === true)
            .map(move => `${move.runner} ${move.to}`)
            .sort(),
          JSON.stringify(actions)
        ).deep.equals([`${BLAKE} 3B`, `${CASEY} 2B`])
        expect(resultType(actions), JSON.stringify(actions)).equals(
          'fielders_choice'
        )
      })

    it('puts one runner out when the 5-4 double play is tried and not turned', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({
            batter: indigo,
            next: alex,
            first: casey,
            second: blake
          }),
          'They try for the 5-4 double play but only get the runner at third.'
        )
      )
      expect(
        movements(actions)
          .filter(move => move.out === true)
          .map(move => `${move.runner} ${move.to}`),
        JSON.stringify(actions)
      ).deep.equals([`${BLAKE} 3B`])
    })

    it('puts the runner from third and the batter out on a 1-2-3 double play', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({
            batter: indigo,
            next: alex,
            first: fran,
            second: blake,
            third: casey
          }),
          '1-2-3 double play.'
        )
      )
      const outs = movements(actions).filter(move => move.out === true)
      expect(
        outs.some(move => move.runner === CASEY && move.to === 'home'),
        JSON.stringify(actions)
      ).equals(true)
      expect(
        outs.every(move => move.runner === CASEY || move.to === '1B'),
        JSON.stringify(actions)
      ).equals(true)
      expect(resultType(actions), JSON.stringify(actions)).equals('field_out')
    })

    it('puts the runner out at home when he tags up on a fly to right', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex, third: casey }),
          'Fly out to right, the runner tags and is thrown out at home.'
        )
      )
      expect(resultType(actions), JSON.stringify(actions)).equals('field_out')
      outAt(actions, CASEY, 'home')
    })

    it('hears "potential walk" as an intentional walk', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex }),
          'Potential walk.'
        )
      )
      expect(resultType(actions), JSON.stringify(actions)).equals('intent_walk')
      expect(actions.some(action => action.type === 'pitch')).equals(false)
    })

    for (const said of [
      "Wild pitch, he steals third, but the batter's swinging",
      "Steals third on a wild pitch, but the batter's still swinging"
    ])
      it(`#223 scores a swing on a wild pitch as pitch S and the advance: ${said}`, async function () {
        const { actions } = decided(
          await say(
            'scoring',
            hawksBatting({ batter: indigo, next: alex, second: casey }),
            said
          )
        )
        const dumped = JSON.stringify(actions)
        const pitches = actions.filter(action => action.type === 'pitch')
        expect(pitches, dumped).has.length(1)
        expect(ofType(pitches[0], 'pitch').call, dumped).equals('S')
        expect(running(actions), dumped).deep.equals([])
        const battery = ofType(
          actions.find(action => action.type === 'batteryEvent'),
          'batteryEvent'
        )
        expect(battery.kind, dumped).equals('wild_pitch')
        expect(battery.advances, dumped).deep.equals([
          { runner: CASEY, to: '3B' }
        ])
      })

    it('#223 keeps a wild pitch with no swing a ball and the advance', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex, second: casey }),
          'Wild pitch, he steals third'
        )
      )
      const dumped = JSON.stringify(actions)
      const pitch = ofType(
        actions.find(action => action.type === 'pitch'),
        'pitch'
      )
      expect(pitch.call, dumped).equals('B')
      expect(running(actions), dumped).deep.equals([])
      expect(
        actions.some(
          action =>
            action.type === 'batteryEvent' && action.kind === 'wild_pitch'
        ),
        dumped
      ).equals(true)
    })

    for (const [said, fielder, trajectories] of [
      ['Flies out to the pitcher', RIO_ID, ['fly_ball']],
      ['Pop fly caught by the catcher', CAM, ['popup', 'fly_ball']]
    ] as const)
      it(`#223 sends no direction for a fielder said with no place: ${said}`, async function () {
        const { actions } = decided(
          await say(
            'scoring',
            hawksBatting({ batter: indigo, next: alex }),
            said
          )
        )
        const dumped = JSON.stringify(actions)
        const inPlay = ball(actions)
        expect(inPlay.direction, dumped).equals(undefined)
        expect(inPlay.fielder, dumped).equals(fielder)
        expect(trajectories, dumped).includes(inPlay.trajectory)
        const result = resultOf(actions)
        expect(result.eventType, dumped).equals('field_out')
        expect(result.outBy, dumped).equals('catch')
      })

    it('#223 keeps the place said with a fly out to left center', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex }),
          'Fly out to left center'
        )
      )
      expect(ball(actions).direction, JSON.stringify(actions)).equals(
        'left_center'
      )
    })

    it('#223 reads a loop single as a fly ball at bloop depth', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex }),
          'Loop single to center'
        )
      )
      const dumped = JSON.stringify(actions)
      const inPlay = ball(actions)
      expect(inPlay.trajectory, dumped).equals('fly_ball')
      expect(depthOf('Loop single to center', inPlay.depth), dumped).equals(
        'bloop'
      )
      expect(inPlay.direction, dumped).equals('center')
      expect(resultType(actions), dumped).equals('single')
    })

    for (const said of [
      'Single to deep right center',
      "Fielder's choice, runner out at second"
    ])
      it(`#223 sends no trajectory the words do not say: ${said}`, async function () {
        const { actions } = decided(
          await say(
            'scoring',
            hawksBatting({ batter: indigo, next: alex, first: casey }),
            said
          )
        )
        expect(ball(actions).trajectory, JSON.stringify(actions)).equals(
          undefined
        )
      })

    it('#223 keeps a runner who holds at third on a double there', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex, second: casey }),
          'Double to left center, and the runner on second holds at third'
        )
      )
      const dumped = JSON.stringify(actions)
      expect(resultType(actions), dumped).equals('double')
      const held = movements(actions).filter(move => move.runner === CASEY)
      expect(held, dumped).has.length(1)
      expect(held[0].to, dumped).equals('3B')
      expect(held[0].out === true, dumped).equals(false)
    })

    // A correction of the game, with runners on first and second.
    const twoOnWith = (outs: number): string =>
      hawksBatting({
        batter: indigo,
        next: alex,
        first: casey,
        second: evan,
        outs
      })
    const twoOn = twoOnWith(1)

    for (const [said, before, outs] of [
      ["That's two outs, fix it.", 1, 2],
      ['There should be two outs, not one.', 1, 2],
      ['There should only be one out.', 2, 1],
      ['Correct the outs to two.', 1, 2],
      ['Set the outs to two.', 1, 2]
    ] as const)
      it(`corrects the outs and leaves the runners out of it: ${said}`, async function () {
        const turn = await say('scoring', twoOnWith(before), said)
        const { actions, roster } = decided(turn)
        console.log(`      "${said}" → ${JSON.stringify(actions)}`)
        // One override, marked to keep the runners because it has no bases.
        expect(actions).deep.equals([
          { type: 'gameFlow', kind: 'override', outs, keepBases: true }
        ])
        expect(roster).deep.equals([])
        expect(turn.kind === 'actions' && turn.undo).equals(undefined)
      })

    it('corrects who is on base with the bases the scorer says', async function () {
      const said = 'Fix the bases, only Casey is on, at second.'
      const turn = await ask('scoring', twoOn, said)
      const dumped = JSON.stringify(turn)
      console.log(`      "${said}" → ${dumped}`)
      if (turn.kind !== 'ask') throw new Error(dumped)
      expect(turn.question).equals(
        'Casey Ng on second and nobody else on base, or record a play?'
      )
      const actions = turn.options[0].actions ?? []
      expect(actions, dumped).has.length(1)
      const override = ofType(actions.find(namesFieldersById), 'gameFlow')
      expect(override.kind, dumped).equals('override')
      expect(
        [0, 1, 2].map(base => override.bases?.[base] ?? null),
        dumped
      ).deep.equals([null, CASEY, null])
    })

    it('scores a play said with a corrected out count as the play alone', async function () {
      const said = 'Ground out to short, that should be two outs.'
      const { actions } = decided(await say('scoring', twoOn, said))
      const dumped = JSON.stringify(actions)
      console.log(`      "${said}" → ${dumped}`)
      const result = resultOf(actions)
      expect(result.eventType, dumped).equals('field_out')
      expect(result.outBy, dumped).equals('throw')
      handledBy(ball(actions).fielder, SOL, dumped)
      expect(
        actions.some(action => action.type === 'gameFlow'),
        dumped
      ).equals(false)
    })

    // Sol, the shortstop, to first: a ground out, or a fielder's choice.
    it('scores a throw said by position numbers with a corrected out count as the ball in play', async function () {
      const said = '6 to 3, that should be two outs.'
      const { actions } = decided(await recorded(twoOn, said))
      const dumped = JSON.stringify(actions)
      console.log(`      "${said}" → ${dumped}`)
      handledBy(ball(actions).fielder, SOL, dumped)
      expect(['field_out', 'fielders_choice'], dumped).includes(
        resultType(actions)
      )
      expect(dumped).not.includes('"override"')
    })

    // The count is behind the strikeout, so what comes back varies: a strike,
    // or a question about it. It is never the out count in place of the play.
    for (const said of [
      'Strike three, that should be two outs.',
      'Strike three, there should only be two outs.'
    ])
      it(`never corrects the outs in place of a strikeout said with them: ${said}`, async function () {
        const turn = await recorded(twoOn, said)
        const dumped = JSON.stringify(turn)
        console.log(`      "${said}" → ${dumped}`)
        expect(turn.kind, dumped).not.equals('error')
        expect(
          turn.kind === 'actions' &&
            turn.actions.some(action => action.type === 'gameFlow'),
          dumped
        ).equals(false)
      })

    // A word of correction and a base, and a play: the play alone.
    it('scores a steal said with a word of correction as the steal alone', async function () {
      const said = 'Actually the runner on first steals second.'
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex, first: casey }),
          said
        )
      )
      console.log(`      "${said}" → ${JSON.stringify(actions)}`)
      expect(actions).deep.equals([
        { type: 'baseRunning', kind: 'steal', runner: CASEY, to: '2B' }
      ])
    })

    // A caught foul nobody places: a popup caught for the out, with no
    // direction made up and no gameFlow override in its place (e2e E21).
    const unplacedFoul = (actions: readonly ScoringAction[]): void => {
      const dumped = JSON.stringify(actions)
      const result = resultOf(actions)
      expect(result.eventType, dumped).equals('field_out')
      expect(result.foulCaught, dumped).equals(true)
      expect(ball(actions).direction, dumped).equals(undefined)
      expect(
        actions.some(
          action => action.type === 'gameFlow' && action.kind === 'override'
        ),
        dumped
      ).equals(false)
    }

    it('scores a runner tagging up on a foul popout nobody placed', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex, second: casey }),
          'The runner on second tags up to third on the foul popout.'
        )
      )
      unplacedFoul(actions)
      moved(actions, CASEY, '3B')
    })

    it('scores a foul pop caught, with nowhere said, as a caught foul', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex }),
          'Foul pop up, caught.'
        )
      )
      unplacedFoul(actions)
    })

    it('scores a batter who fouls out while the runner tags', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex, second: casey }),
          'He fouls out, the runner tags to third.'
        )
      )
      unplacedFoul(actions)
      moved(actions, CASEY, '3B')
    })

    it('scores a foul pop caught near the foul line as a caught foul nobody placed', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex }),
          'Foul pop up near the foul line, caught.'
        )
      )
      unplacedFoul(actions)
    })

    it("keeps a foul pop behind the plate the catcher's", async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex }),
          'Foul popup behind the plate, caught.'
        )
      )
      const dumped = JSON.stringify(actions)
      const result = resultOf(actions)
      expect(result.eventType, dumped).equals('field_out')
      expect(result.foulCaught, dumped).equals(true)
      handledBy(ball(actions).fielder, CAM, dumped)
    })

    // The edge of foul ground places a caught foul: it gets no
    // "no place" rule, and stays a caught foul with no override.
    for (const said of [
      'Foul fly caught at the wall.',
      'Foul fly caught against the fence.'
    ])
      it(`scores "${said}" as a caught foul placed at the edge of foul ground`, async function () {
        const { actions } = decided(
          await say(
            'scoring',
            hawksBatting({ batter: indigo, next: alex }),
            said
          )
        )
        const dumped = JSON.stringify(actions)
        const result = resultOf(actions)
        expect(result.eventType, dumped).equals('field_out')
        expect(result.foulCaught, dumped).equals(true)
        expect(
          actions.some(
            action => action.type === 'gameFlow' && action.kind === 'override'
          ),
          dumped
        ).equals(false)
      })

    it('scores a foul popout that retires the side as a caught foul nobody placed', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex, outs: 2 }),
          'Foul popout retires the side.'
        )
      )
      unplacedFoul(actions)
    })

    it('scores a foul popout a runner scores on as a caught foul nobody placed', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex, third: casey }),
          'Foul popout, the runner on third tags and crosses the plate.'
        )
      )
      unplacedFoul(actions)
      moved(actions, CASEY, 'home')
    })

    it('credits a foul pop caught by a fielder said by name to him', async function () {
      const { actions } = decided(
        await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex }),
          'Foul pop caught by Remy.'
        )
      )
      const dumped = JSON.stringify(actions)
      const result = resultOf(actions)
      expect(result.eventType, dumped).equals('field_out')
      expect(result.foulCaught, dumped).equals(true)
      handledBy(ball(actions).fielder, REMY, dumped)
    })

    for (const sentence of [
      'Foul ball, then he pops out.',
      'Foul ball, strike two, and the runner is caught stealing second.',
      "Foul ball, then he's caught looking.",
      'Foul ball, the runner is caught trying to steal second.',
      'Fouled off two pitches, then pops up to second.',
      'Foul ball. Fly out to second.',
      'Foul ball, strike one. Then he pops out to first.'
    ])
      it(`does not make a caught foul of "${sentence}"`, async function () {
        // Only that no caught foul comes back: a reply the model got wrong
        // otherwise is another case's to judge.
        const turn = await say(
          'scoring',
          hawksBatting({ batter: indigo, next: alex, first: casey }),
          sentence
        )
        const actions = turn.kind === 'actions' ? turn.actions : []
        const dumped = JSON.stringify(turn)
        expect(
          actions.some(
            action => action.type === 'result' && action.foulCaught === true
          ),
          dumped
        ).equals(false)
      })
  }
)

/**
 * An iPride game with a home-run limit of 1 as the app sends it: its own tools
 * (`toolSchema` of its rules, no steal), its rules in the context
 * (`promptContext`'s rules lines) and its count starting 1-1, one free foul
 * with two strikes and a foul after it an out.
 */
const IPRIDE = softballGame({ homeRunLimit: 1 })

function iprideGame(input: {
  strikes?: number
  runnerOnFirst?: boolean
}): GameState {
  const state = scoringSession(gameFixture)
  state.gameData.rules = IPRIDE
  const line = state.liveData.linescore
  line.balls = 1
  line.strikes = input.strikes ?? 1
  if (input.runnerOnFirst === true) line.offense.first = playerRef(state, 5)
  return state
}

async function sayIpride(state: GameState, said: string): Promise<Turn> {
  const endpoint = keys
  if (endpoint == null) throw new Error('no key')
  const ask = async (): Promise<Turn> =>
    await new Interpretation(
      {
        apiKey: endpoint.apiKey,
        model: 'claude-haiku-5-5',
        api: 'messages',
        baseUrl: endpoint.baseUrl,
        tools: toolSchema(IPRIDE).filter(tool => tool.name !== 'lineup'),
        rosterTools: rosterToolSchema(IPRIDE),
        rules: IPRIDE
      },
      `${promptContext(state)}\nROSTERS\n${rosterPrompt(state, ['away', 'home'])}`,
      said
    ).start()
  const first = await ask()
  return scoreable(first) ? first : await ask()
}

;(live ? describe : describe.skip)(
  'dictation prompt cases: an iPride Division C game, Haiku 5.5',
  function () {
    this.timeout(180_000)

    it('scores "Foul ball, he\'s out." with two strikes as the foul, not a caught foul or a ball in play', async function () {
      const turn = await sayIpride(
        iprideGame({ strikes: 2 }),
        "Foul ball, he's out."
      )
      const dumped = JSON.stringify(turn)
      const { actions } = decided(turn)
      expect(
        actions.some(action => action.type === 'pitch' && action.call === 'F'),
        dumped
      ).equals(true)
      expect(
        actions.some(
          action =>
            action.type === 'ballInPlay' ||
            (action.type === 'result' && action.foulCaught === true)
        ),
        dumped
      ).equals(false)
    })

    it('scores "Courtesy foul." with two strikes as one foul and nothing more', async function () {
      const turn = await sayIpride(iprideGame({ strikes: 2 }), 'Courtesy foul.')
      const dumped = JSON.stringify(turn)
      const { actions } = decided(turn)
      expect(
        actions.map(action =>
          action.type === 'pitch' ? `pitch ${action.call}` : action.type
        ),
        dumped
      ).deep.equals(['pitch F'])
    })

    it('credits "Flies out to the short fielder." to the short fielder, with no direction made up', async function () {
      const state = iprideGame({})
      const SHORT_FIELDER = 19
      state.meta.tagOrder.push(SHORT_FIELDER)
      const left = state.liveData.linescore.defense.LF!
      state.gameData.players[SHORT_FIELDER] = {
        ...state.gameData.players[left.id],
        id: SHORT_FIELDER,
        fullName: 'Mookie Betts',
        jersey: '50'
      }
      state.liveData.linescore.defense.SF = playerRef(state, SHORT_FIELDER)
      const turn = await sayIpride(state, 'Flies out to the short fielder.')
      const dumped = JSON.stringify(turn)
      const { actions } = decided(turn)
      const ball = actions.find(action => action.type === 'ballInPlay')
      expect(ball?.type === 'ballInPlay' && ball.fielder, dumped).equals(
        state.meta.tagOrder.indexOf(SHORT_FIELDER)
      )
      expect(
        actions.some(
          action =>
            action.type === 'result' &&
            action.eventType === 'field_out' &&
            action.outBy === 'catch'
        ),
        dumped
      ).equals(true)
    })

    it('scores "Illegal pitch." as the illegal pitch, not a balk', async function () {
      const turn = await sayIpride(
        iprideGame({ runnerOnFirst: true }),
        'Illegal pitch.'
      )
      const dumped = JSON.stringify(turn)
      const { actions } = decided(turn)
      expect(
        actions.some(
          action =>
            action.type === 'batteryEvent' && action.kind === 'illegal_pitch'
        ),
        dumped
      ).equals(true)
      expect(
        actions.some(
          action => action.type === 'batteryEvent' && action.kind === 'balk'
        ),
        dumped
      ).equals(false)
    })

    it('answers "He steals second." with "Stealing is off in this game." and scores no steal', async function () {
      const turn = await sayIpride(
        iprideGame({ runnerOnFirst: true }),
        'He steals second.'
      )
      const dumped = JSON.stringify(turn)
      const actions = turn.kind === 'actions' ? turn.actions : []
      // Nothing moves him, a steal or a plain move, whichever the model called.
      expect(actions, dumped).deep.equals([])
      // A steal the model did call comes back dropped with the game's words.
      if (turn.kind === 'actions' && turn.dropped.length > 0)
        expect(
          turn.dropped.map(item => item.message),
          dumped
        ).includes('Stealing is off in this game.')
    })

    it('scores the runner out for leaving early when he was trying to steal', async function () {
      const turn = await sayIpride(
        iprideGame({ runnerOnFirst: true }),
        "The runner on first left early trying to steal, he's out."
      )
      const dumped = JSON.stringify(turn)
      const { actions } = decided(turn)
      expect(
        actions.some(
          action =>
            action.type === 'runnerMovement' &&
            action.out === true &&
            action.reason === 'Left Base Early'
        ),
        dumped
      ).equals(true)
    })

    it('gives "Foul out to the catcher." to the catcher, not a foul the batter is out on', async function () {
      const state = iprideGame({ strikes: 2 })
      const turn = await sayIpride(state, 'Foul out to the catcher.')
      const dumped = JSON.stringify(turn)
      const { actions } = decided(turn)
      const ball = actions.find(action => action.type === 'ballInPlay')
      expect(ball?.type === 'ballInPlay' && ball.fielder, dumped).equals(
        state.meta.tagOrder.indexOf(state.liveData.linescore.defense.C!.id)
      )
      expect(
        actions.some(
          action => action.type === 'result' && action.eventType === 'field_out'
        ),
        dumped
      ).equals(true)
    })

    it('sends one foul for a foul he is out on, whatever is said of the runner after it', async function () {
      const turn = await sayIpride(
        iprideGame({ strikes: 2, runnerOnFirst: true }),
        "Foul ball, he's out. Runner stays at first."
      )
      const dumped = JSON.stringify(turn)
      const { actions } = decided(turn)
      expect(
        actions.filter(
          action => action.type === 'pitch' && action.call === 'F'
        ),
        dumped
      ).has.length(1)
      expect(
        actions.some(
          action => action.type === 'ballInPlay' || action.type === 'result'
        ),
        dumped
      ).equals(false)
    })

    it('scores the ground out after a foul, not the foul as the out', async function () {
      const turn = await sayIpride(
        iprideGame({}),
        'Foul ball, then he grounds out to short.'
      )
      const dumped = JSON.stringify(turn)
      const { actions } = decided(turn)
      expect(
        actions.some(action => action.type === 'pitch' && action.call === 'F'),
        dumped
      ).equals(true)
      expect(
        actions.some(
          action => action.type === 'result' && action.eventType === 'field_out'
        ),
        dumped
      ).equals(true)
    })
  }
)
