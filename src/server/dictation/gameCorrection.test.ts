import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { ScoringAction } from '../../common/scoring/actions'
import { tagOf } from '../../common/scoring/playerTags'
import { judgeCorrection } from './gameCorrection'
import type { Turn } from './interpreter'

type Settled = Extract<Turn, { kind: 'actions' }>
type Base = '1B' | '2B' | '3B'

const ALEX = 1
const CASEY = 3
const EVAN = 5
const NAMES = new Map([
  [tagOf(ALEX), 'Alex Rodriguez'],
  [tagOf(CASEY), 'Casey Stengel'],
  [tagOf(EVAN), 'Evan Longoria']
])
/** Casey is on first, and nobody else is on. */
const NOW = [CASEY, undefined, undefined]

const single: ScoringAction = { type: 'result', eventType: 'single' }
const outs: ScoringAction = {
  type: 'gameFlow',
  kind: 'override',
  outs: 2,
  keepBases: true
}
type GameFlow = Extract<ScoringAction, { type: 'gameFlow' }>
const list = (...bases: Array<number | null>): GameFlow => ({
  type: 'gameFlow',
  kind: 'override',
  bases
})
const place = (runner: number, base: Base): ScoringAction => ({
  type: 'gameFlow',
  kind: 'placeRunner',
  runner,
  base
})
const half: ScoringAction = { type: 'gameFlow', kind: 'endHalf' }
const same = list(CASEY, null, null)
const other = list(null, EVAN, null)
const placed = place(ALEX, '3B')

const UNDO_LEFT = 'the undo, so the last play still stands'
const PLAY_LEFT = 'the play, which was not recorded'
const PLACED_LEFT = 'the runner placed on base'
const HALF_LEFT = 'the end of the half'
const ROSTER_LEFT = 'the roster change, which has to be said by itself'
const ALREADY = 'a change of who is on base, which is already so'

const reply = (
  actions: ScoringAction[],
  { undo = false, roster = false } = {}
): Settled => ({
  kind: 'actions',
  actions,
  dropped: [],
  ...(undo ? { undo: true as const } : {}),
  ...(roster ? { roster: [{ type: 'addPlayer', name: 'Babe Ruth' }] } : {})
})
const judge = (
  said: string,
  turn: Settled
): ReturnType<typeof judgeCorrection> =>
  judgeCorrection(said, turn, { chosen: false, now: NOW, names: NAMES })
const messages = (turn: Settled): string[] =>
  turn.dropped.map(problem => problem.message)

/** What a sentence is: whether it is only about the outs, and what it asks. */
const OUTS_ONLY = "That's two outs, fix it."
const BASES_ONLY = 'Fix the bases, Casey on second.'
const BOTH = 'Fix the bases, Casey on second, two outs.'
const WITH_PLAY = 'Fix the bases, Casey on second, Single.'
const TAKE_BACK = 'Undo that, fix the bases, two outs.'
const SENTENCES = [OUTS_ONLY, BASES_ONLY, BOTH, WITH_PLAY, TAKE_BACK]
const asksOuts = (said: string): boolean => said.includes('two outs')
const asksBases = (said: string): boolean => said.includes('bases')

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length < 2) return [[...items]]
  return items.flatMap((item, index) =>
    permutations(items.filter((_, at) => at !== index)).map(rest => [
      item,
      ...rest
    ])
  )
}

/**
 * Who is on base after a list and the runners placed, in order, as the
 * engine applies them: it refuses a runner placed on a base that is taken.
 */
function basesAfter(actions: readonly ScoringAction[]): string[] {
  let on: Array<number | null | undefined> = [...NOW]
  for (const action of actions) {
    if (action.type !== 'gameFlow') continue
    if (action.bases != null) on = [...action.bases]
    if (action.kind !== 'placeRunner') continue
    const base = Number(action.base?.[0]) - 1
    if (on[base] != null || on.includes(action.runner))
      throw new Error('The game refuses the runner placed')
    on[base] = action.runner
  }
  return on.flatMap((id, base) =>
    id == null
      ? []
      : [`${NAMES.get(tagOf(id))} on ${['first', 'second', 'third'][base]}`]
  )
}

const isFlow = (action: ScoringAction): boolean => action.type === 'gameFlow'
const hasList = (actions: readonly ScoringAction[]): boolean =>
  actions.some(action => action.type === 'gameFlow' && action.bases != null)

describe('a reply to a sentence that may correct the game', function () {
  /** Every reply made of the parts, in every order of its actions. */
  const replies: Settled[] = []
  for (const bases of [[], [same], [other]])
    for (let mask = 0; mask < 16; mask++) {
      const more = [single, outs, placed, half].filter(
        (_, bit) => (mask & (1 << bit)) !== 0
      )
      for (const actions of permutations([...bases, ...more]))
        for (const undo of [false, true])
          for (const roster of [false, true])
            if (actions.length > 0 || undo || roster)
              replies.push(reply(actions, { undo, roster }))
    }
  // The outs and the bases in one override.
  for (const bases of [same, other])
    for (const more of [[], [single], [placed], [half]])
      for (const actions of permutations([{ ...bases, outs: 2 }, ...more]))
        for (const undo of [false, true]) replies.push(reply(actions, { undo }))

  it('applies each part where that is allowed, names it in an answer, or tells him', function () {
    for (const said of SENTENCES)
      for (const sent of replies) {
        const name = `${said} ${JSON.stringify(sent)}`
        const judged = judge(said, sent)
        const flow = sent.actions.filter(isFlow)
        const plays = sent.actions.filter(action => !isFlow(action))

        if ('kind' in judged) {
          // Nothing is lost.
          expect(judged.undo, name).equals(sent.undo)
          expect(judged.roster, name).equals(sent.roster)
          expect(
            judged.actions.filter(action => !isFlow(action)),
            name
          ).deep.equals(plays)
          // An undo is his when he said it, or with the play in its place.
          if (sent.undo === true)
            expect(said === TAKE_BACK || plays.length > 0, name).equals(true)
          // A play is taken but for a sentence that says only the outs.
          if (plays.length > 0) expect(said, name).not.equals(OUTS_ONLY)
          if (flow.length === 0) continue
          // One override alone is all of a correction that is not asked about,
          // and a list in it is who is on base now.
          expect(sent.actions, name).has.length(1)
          expect(sent.undo ?? sent.roster, name).equals(undefined)
          const told = messages(judged)
          if (hasList(flow)) {
            expect(basesAfter(flow), name).deep.equals(basesAfter([]))
            expect(told.join(), name).match(/who is on base/)
          }
          if (judged.actions.length > 0) {
            expect(judged.actions, name).deep.equals([outs])
            expect(said, name).equals(OUTS_ONLY)
          } else {
            expect(told, name).include(ALREADY)
            if (asksOuts(said)) expect(told.join(), name).match(/the outs/)
          }
          continue
        }

        const { question, choices } = judged
        // Each part is in an answer, or that answer tells him why it is not.
        const correction = choices[0].turn
        for (const action of sent.actions)
          expect(
            choices.some(({ turn }) => turn.actions.includes(action)) ||
              (action === placed &&
                messages(correction).includes(PLACED_LEFT)) ||
              // One override with who is on base now sets its outs alone.
              (sent.actions.length === 1 &&
                hasList([action]) &&
                JSON.stringify(correction.actions) === JSON.stringify([outs]) &&
                messages(correction).includes(
                  'who is on base, which did not change'
                )),
            name
          ).equals(true)
        for (const part of ['undo', 'roster'] as const)
          if (sent[part] != null)
            expect(
              choices.some(({ turn }) => turn[part] != null),
              `${name} ${part}`
            ).equals(true)

        for (const { label, turn, again } of choices) {
          const what = `${name} ${label}`
          const told = messages(turn)
          const { actions } = turn
          // The question has the answer, and the answer all that it does.
          expect(
            question.toLowerCase().replace('a play', 'the play'),
            what
          ).include(label.toLowerCase())
          const does = (pattern: RegExp, done: boolean): unknown =>
            expect(pattern.test(label), `${what} ${pattern}`).equals(done)
          does(/undo/i, turn.undo === true)
          does(/record the play/i, again || actions.includes(single))
          does(/roster/i, turn.roster != null)
          does(/end the half/i, actions.includes(half))
          does(
            /two/i,
            actions.some(
              action => action.type === 'gameFlow' && action.outs === 2
            )
          )
          if (hasList(actions)) {
            const on = basesAfter(actions)
            for (const runner of ['Alex', 'Casey', 'Evan'])
              expect(
                new RegExp(`${runner} \\w+ on \\w+`).exec(label)?.[0],
                what
              ).equals(on.find(one => one.startsWith(runner)))
            does(/nobody else on base/i, on.length < 3)
          } else does(/put Alex Rodriguez on third/i, actions.includes(placed))
          // What it does not take is told. An override is not: another answer
          // turned it down, and the correction's own always has it.
          const tells = (message: string, left: boolean): unknown =>
            expect(told.includes(message), `${what} ${message}`).equals(left)
          tells(
            UNDO_LEFT,
            (sent.undo === true || said === TAKE_BACK) && turn.undo !== true
          )
          tells(PLAY_LEFT, plays.length > 0 && !actions.includes(single))
          tells(
            PLACED_LEFT,
            sent.actions.includes(placed) && !actions.includes(placed)
          )
          tells(HALF_LEFT, flow.includes(half) && !actions.includes(half))
          tells(ROSTER_LEFT, sent.roster != null && turn.roster == null)
          // Nor is what he asked for and a correction does not set.
          if (actions.length === 0 || !actions.every(isFlow)) continue
          expect(
            told.some(one => one.startsWith('the outs, ')),
            what
          ).equals(asksOuts(said) && !/two/i.test(label))
          expect(
            told.some(one => one.startsWith('who is on base, ')),
            what
          ).equals(
            asksBases(said) && !hasList(actions) && !actions.includes(placed)
          )
        }
      }
  })

  it('takes a play sent alone, or with the undo of the one it replaces, as his, unless he said only the outs', function () {
    for (const undo of [false, true])
      for (const said of SENTENCES) {
        const sent = reply([single], { undo })
        const judged = judge(said, sent)
        if (said === OUTS_ONLY)
          expect('choices' in judged && judged.choices.length).equals(2)
        else expect(judged, said).equals(sent)
      }
    // The app refuses a roster change beside a play, and says so.
    const both = reply([single], { roster: true })
    expect(judge(WITH_PLAY, both)).equals(both)
    // A roster change alone opens the roster screen, which asks.
    const change = reply([], { roster: true })
    expect(judge(OUTS_ONLY, change)).equals(change)
  })

  it('asks about an undo sent alone, unless he took the play back in so many words', function () {
    const undo = reply([], { undo: true })
    expect(judge(TAKE_BACK, undo)).equals(undo)
    for (const said of [
      'The bases are wrong, Casey is on second.',
      'The scoreboard is wrong, two outs.',
      OUTS_ONLY
    ]) {
      const judged = judge(said, undo)
      if ('kind' in judged) throw new Error(said)
      expect(judged.question).equals(
        'Undo the last play, or leave the game as it is?'
      )
      expect(messages(judged.choices[1].turn)).deep.equals([UNDO_LEFT])
    }
    // A sentence that corrects nothing is read as it was.
    expect(judge("That's wrong.", undo)).equals(undo)
  })

  it('names the bases as the reply leaves them, in either order', function () {
    const casey = list(null, CASEY, null)
    const on = 'Casey Stengel on second'
    const both = `${on}, Alex Rodriguez on third and nobody else on base`
    const only = `${on} and nobody else on base`
    for (const [actions, label, taken, dropped] of [
      [[casey, placed], both, [casey, placed], []],
      // The list takes off a runner placed before it.
      [[placed, casey], only, [casey], [PLACED_LEFT]],
      // The game would refuse one placed on a base that is taken.
      [[casey, place(EVAN, '2B')], only, [casey], [PLACED_LEFT]],
      [[place(EVAN, '2B'), casey], only, [casey], [PLACED_LEFT]],
      // Nor is a runner on two bases.
      [[casey, place(CASEY, '3B')], only, [casey], [PLACED_LEFT]],
      // He is where he was placed, said twice.
      [[casey, place(CASEY, '2B')], only, [casey], []],
      [[place(CASEY, '2B'), casey], only, [casey], []]
    ] as Array<[ScoringAction[], string, ScoringAction[], string[]]>) {
      const judged = judge(BASES_ONLY, reply(actions))
      if ('kind' in judged) throw new Error(label)
      const [{ label: named, turn }] = judged.choices
      expect(named).equals(label)
      expect(turn.actions).deep.equals(taken)
      expect(messages(turn)).deep.equals(dropped)
    }
  })

  it('names what a reply with no override does in the order it is applied', function () {
    for (const [actions, label] of [
      [[single, placed], 'Record the play and put Alex Rodriguez on third'],
      [[placed, single], 'Put Alex Rodriguez on third and record the play'],
      [[half, placed], 'End the half and put Alex Rodriguez on third'],
      [[single, half], 'Record the play and end the half']
    ] as Array<[ScoringAction[], string]>) {
      const judged = judge(WITH_PLAY, reply(actions))
      if ('kind' in judged) throw new Error(label)
      expect(judged.choices[0].label).equals(label)
      expect(judged.choices[0].turn.actions).deep.equals(actions)
    }
  })
})
