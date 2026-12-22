import type { Problem, ScoringAction } from '../../common/scoring/actions'
import { tagOf } from '../../common/scoring/playerTags'
import type { Turn } from './interpreter'

/**
 * A correction of the game: how many are out, or who is on base. A sentence
 * that may be one is offered it (`mayCorrectGame`).
 *
 * The rule (`judgeCorrection`): nothing in a reply disappears in silence.
 * Only a number of outs is applied at once, and only when it is the one the
 * sentence asks for and the sentence says nothing else. Who is on base is
 * never read out of the words: a change of it is always asked about, and the
 * question shows who will be on each base. So is a reply that holds anything
 * more. Each answer then tells him what it left out, and what he asked for
 * that the reply did not set.
 */

/** Words that say the game is wrong. */
const CORRECTION_SAID =
  /\b(?:fix|correct|should\s+be|supposed\s+to\s+be|actually|wrong)\b/i
const SMALL_WORD = '(?:only|just|still|now|really|already)'
/** "Should be" with a few words inside it: "There should only be one out." */
const SHOULD_BE_SAID = new RegExp(
  `\\b(?:should(?:['’]ve)?|supposed\\s+to)\\s+(?:(?:${SMALL_WORD}|have)\\s+)*be(?:en)?\\b`,
  'i'
)
const CHANGE = `set|reset|change|update|make|should(?:n['’]t|['’]ve)?|(?:is|are)n['’]t|not|sorry|wait|hold\\s+on`
/**
 * Words that ask for a change, in a sentence that says nothing but the count
 * of outs. "No" is one unless it counts: "no outs", "no runners".
 */
const CHANGE_ASKED = new RegExp(
  `\\b(?:${CHANGE}|no(?![\\s-]+(?:outs?|one|runners?)\\b))\\b`,
  'i'
)
/** A count of outs, as a scorer says it or the recogniser writes it. */
const OUT_COUNT_SAID =
  /\b(?:nobody(?:['’]s|\s+is)?|no|zero|0|one|1|two|2)[\s-]+outs?\b/i
/** The outs, and a number of them said apart: "Correct the outs to two." */
const OUTS_SAID = /\b(?:outs|out\s+count)\b/i
const OUTS_NUMBER = '(?:zero|one|two|[0-2])'
const OUTS_NUMBER_SAID = new RegExp(`\\b${OUTS_NUMBER}\\b`, 'i')
const BASE_OR_RUNNER_SAID = /\b(?:bases?|first|second|third|runners?|on)\b/i

/** Whether a sentence says a number of outs, together or apart. */
export const saysOuts = (transcript: string): boolean =>
  OUT_COUNT_SAID.test(transcript) ||
  (OUTS_SAID.test(transcript) && OUTS_NUMBER_SAID.test(transcript))

/**
 * Whether a sentence may correct the outs or who is on base. It may when it
 * has a word of correction, with a number of outs or a base or runner word.
 * With a number of outs, "should only be" and the like are words of
 * correction too, and a sentence that says nothing but the count may ask for
 * the change in any words: "Set the outs to two." A plain "Two outs." asks
 * for none. Only such a sentence is offered `gameFlow`'s `outs` and `bases`.
 * Offered to every sentence, they moved how the model read plays that
 * correct nothing.
 */
export function mayCorrectGame(transcript: string): boolean {
  if (CORRECTION_SAID.test(transcript))
    return saysOuts(transcript) || BASE_OR_RUNNER_SAID.test(transcript)
  return (
    saysOuts(transcript) &&
    (SHOULD_BE_SAID.test(transcript) ||
      (CHANGE_ASKED.test(transcript) && !saysMore(transcript)))
  )
}

/**
 * Any hint of a base, of a runner or of a place on the field. It is meant to
 * take too much: "that was the second out" and "wait a second" have one. A
 * sentence without one cannot mean the bases.
 */
const BASES_HINT =
  /\b(?:base\w*|bags?|runn\w*|runs?|corners?|aboard|loaded|empty|occupied|clear\w*|(?<!hold\s+)on|onto|off|first|second|third|1st|2nd|3rd|[123]b|home(?!\s+team)|plate|safe|scores?|scored|scoring|position|man|men)\b/i

const leftBlank = (value: unknown): boolean =>
  typeof value === 'string' && value.trim() === ''

/** What the scorer is told was not done. */
const tell = (message: string): Problem => ({ code: 'notNow', message })
const RUNNERS_UNSAID = tell(
  'a change of who is on base that the words did not ask for'
)

/**
 * A model's call without bases that cannot be meant: any list, when the
 * sentence gives no hint of a base or a runner, and a list of nothing but
 * blank strings, which is a field left blank. The runners then stay
 * (`keepBases`). `told` is what the scorer is told when the list named a
 * player. A blank beside anything else is an empty base, in its place, and a
 * list of nulls, or an empty one, clears the bases.
 */
export function withSaidBases<T extends Record<string, unknown>>(
  transcript: string,
  raw: T
): { raw: T; told?: Problem } {
  const { bases } = raw
  if (raw.type !== 'gameFlow' || raw.kind !== 'override' || bases == null)
    return { raw }
  const list = Array.isArray(bases) ? bases : [bases]
  const without = { ...raw, bases: undefined }
  if (list.length > 0 && list.every(leftBlank)) return { raw: without }
  if (!BASES_HINT.test(transcript))
    return list.some(base => base != null && !leftBlank(base))
      ? { raw: without, told: RUNNERS_UNSAID }
      : { raw: without }
  return Array.isArray(bases)
    ? {
        raw: {
          ...raw,
          bases: bases.map(base => (leftBlank(base) ? null : base))
        }
      }
    : { raw }
}

const BASE = '(?:first|second|third)(?:\\s+base)?'
const BASES = `(?:${BASE}(?:(?:,?\\s+and|,)?\\s+${BASE})*|the\\s+corners)`
const BALLS_OR_STRIKES = '(?:zero|oh|one|two|three|[0-3])'
/** A number that is what the outs are, not part of a count or a play. */
const LONE_NUMBER = `${OUTS_NUMBER}(?![\\s-]+outs?\\b|\\W+(?:at|on|to)\\b)`
/** Who is on base, in the words of a sentence that only corrects the game. */
const RUNNERS_STATEMENT = [
  `(?:(?:the|a|no|one|two|both)\\s+)?runners?(?:\\s+(?:is|are))?\\s+(?:only\\s+)?(?:on|at)\\s+${BASES}`,
  `nobody(?:['’]s|\\s+is)?\\s+on(?:\\s+(?:base|${BASES}))?`
]
/** The balls and strikes, in such a sentence. No tool field sets them. */
const COUNT_STATEMENT = `count(?:['’]s|\\s+is)\\s+${BALLS_OR_STRIKES}(?:\\s+and\\s+|[\\s-]+)${BALLS_OR_STRIKES}`
/**
 * All that a sentence which only corrects the outs is made of. A number is
 * here only as part of a count or as what the outs are ("it should be two"),
 * and "out" only as part of a count of outs: "five three" and "one out at
 * second" are plays. A runner is only on a base.
 */
const OUTS_STATEMENT = [
  `${OUT_COUNT_SAID.source}(?!\\W+(?:at|on)\\b)`,
  ...RUNNERS_STATEMENT,
  COUNT_STATEMENT,
  `(?:out\\s+count|(?:the|number\\s+of|count\\s+of)\\s+outs)(?:\\s+from\\s+${OUTS_NUMBER})?(?:\\s+(?:to|at))?(?:\\s+${LONE_NUMBER})?`,
  `(?:is|are|be|been|(?:that|it|there)['’]s)\\s+(?:${SMALL_WORD}\\s+)?${LONE_NUMBER}`,
  `(?:not|${SMALL_WORD})\\s+${LONE_NUMBER}`,
  '(?:I|we)\\s+(?:missed\\s+one|got\\s+(?:it|that)\\s+wrong)',
  "(?:he|she)(?:['’]s|\\s+is)\\s+still\\s+(?:up|batting)",
  '(?:the\\s+)?(?:home|away)\\s+team',
  "we(?:['’]re|\\s+are)\\s+at|(?:go\\s+back|it|that|this)\\s+to",
  "(?:that|it|there)['’]s|supposed\\s+to",
  CHANGE,
  'fix|correct|actually|wrong|please',
  'the|that|this|it|there|we|is|are|was|were|be|been|has|have|for|and|but|so',
  SMALL_WORD,
  'no|number|count'
]

const wordsOf = (phrases: readonly string[]): RegExp =>
  new RegExp(`\\b(?:${phrases.join('|')})\\b`, 'gi')
const OUTS_WORDS = wordsOf(OUTS_STATEMENT)

/** Whether the sentence says anything a correction of the outs does not. */
const saysMore = (transcript: string): boolean =>
  /[\p{L}\p{N}]/u.test(transcript.replace(OUTS_WORDS, ' '))

const STATES_COUNT = new RegExp(`\\b${COUNT_STATEMENT}\\b`, 'i')

/** The words for no, one and two outs. "No, one out" is one. */
const NONE = 'nobody|no\\s+one|zero|0|no(?=[\\s-]+outs?\\b)'
const NUMBER_SAID = new RegExp(`\\b(?:(${NONE})|(one|1)|(?:two|2))\\b`, 'gi')
const ANY_NUMBER = `(?:${NONE}|one|two|1|2)`
/** The numbers in a correction of the outs that are not the outs he wants. */
const NOT_ASKED = wordsOf([
  ...RUNNERS_STATEMENT,
  COUNT_STATEMENT,
  'missed\\s+one',
  `(?:not|from|(?:should|is|are)n['’]t)\\s+(?:(?:${SMALL_WORD}|supposed\\s+to|have|be|been|at|the)\\s+)*${ANY_NUMBER}`,
  `${ANY_NUMBER}(?:[\\s-]+outs?)?\\s+(?:is|are|was|were)\\s+(?:${SMALL_WORD}\\s+)*wrong`
])

/** The outs a plain correction asks for, if it is one number and no other. */
function outsAskedFor(transcript: string): number | undefined {
  const said = new Set(
    [...transcript.replace(NOT_ASKED, ' ').matchAll(NUMBER_SAID)].map(
      ([, none, one]) => (none != null ? 0 : one != null ? 1 : 2)
    )
  )
  return said.size === 1 ? [...said][0] : undefined
}

/** The runner on each base now, first to third. */
export type OnBase = ReadonlyArray<number | undefined>

type GameFlow = Extract<ScoringAction, { type: 'gameFlow' }>

/**
 * Whether an action says how the game stands, not what happened in it. An
 * override does; beside one, so does every other `gameFlow` call: a runner
 * placed on a base, and the end of the half or of the game, which move the
 * game on without a batter or a runner doing anything. All else is the play.
 */
const standing = (action: ScoringAction): action is GameFlow =>
  action.type === 'gameFlow'

/** A play closes itself: the call is never the scorer's to report. */
const closes = (action: ScoringAction): boolean =>
  action.type === 'gameFlow' && action.kind === 'closePlay'

const overrides = (action: ScoringAction): action is GameFlow =>
  action.type === 'gameFlow' && action.kind === 'override'

const ends = (action: GameFlow): boolean =>
  action.kind === 'endHalf' || action.kind === 'endGame'

const changesBases = (action: GameFlow): boolean =>
  action.bases != null || action.kind === 'placeRunner'

const changesHalf = (action: GameFlow): boolean =>
  (action.inning ?? action.top) != null

const changesCount = (action: GameFlow): boolean =>
  (action.balls ?? action.strikes) != null

/**
 * What a correction may do besides setting the outs and the bases, as the
 * scorer reads it.
 */
const CHANGES: ReadonlyArray<[string, (action: GameFlow) => boolean]> = [
  ['change the count', changesCount],
  [
    'change the score',
    action => (action.awayScore ?? action.homeScore) != null
  ],
  ['change the inning', changesHalf],
  [
    'change the batter',
    action => (action.batter ?? action.batterIndex) != null
  ],
  [
    'change the pitcher',
    action => action.pitcher != null || action.clearPitcher === true
  ],
  ['end the half', action => action.kind === 'endHalf'],
  ['end the game', action => action.kind === 'endGame']
]

const changesMore = (action: GameFlow): boolean =>
  CHANGES.some(([, does]) => does(action))

/**
 * A reply that is one override and nothing else, without its list of bases
 * when that is who is on base now: the list changes nothing, so the runners
 * stay (`keepBases`) and he is told, not asked. Beside anything else the list
 * may change something, and is left to be asked about.
 */
function withoutSameBases(
  transcript: string,
  turn: Settled,
  now: OnBase
): Settled {
  const actions = turn.actions.filter(action => !closes(action))
  const [only] = actions
  if (
    actions.length !== 1 ||
    turn.roster != null ||
    !overrides(only) ||
    only.bases == null ||
    changesHalf(only) ||
    [0, 1, 2].some(base => (only.bases?.[base] ?? undefined) !== now[base])
  )
    return turn
  const { bases: _same, ...rest } = only
  return rest.outs != null || changesMore(rest)
    ? { ...turn, actions: [{ ...rest, keepBases: true }] }
    : {
        ...turn,
        actions: [],
        dropped: [...turn.dropped, SAME_BASES, ...notSet(transcript, [only])]
      }
}

const BASE_NAMES = ['first', 'second', 'third']

/** The name of each player in the game, by tag (`taggedNames`). */
type Names = ReadonlyMap<string, string>

const baseOf = (action: GameFlow): number => Number(action.base?.[0]) - 1

/**
 * Who is on each base (`on`) once the last list of bases and the runners
 * placed are applied in the order of the reply, and the calls that come to it
 * (`sets`). A list takes off a runner placed before it, and the game refuses
 * one placed on a base that is taken, with the whole sentence, so neither is
 * in `sets`. One the list has where he is placed is said twice, and is not in
 * `flow`. Without a list, the runners stay and `on` is not known.
 */
function settledBases(said: readonly GameFlow[]): {
  flow: readonly GameFlow[]
  sets: readonly GameFlow[]
  on?: ReadonlyArray<number | undefined>
} {
  const last = said.findLastIndex(action => action.bases != null)
  if (last < 0) return { flow: said, sets: said }
  const on = BASE_NAMES.map((_, base) => said[last].bases?.[base] ?? undefined)
  const sets = said.filter((action, index) => {
    const { kind, runner } = action
    if (kind !== 'placeRunner') return true
    if (index < last || on[baseOf(action)] != null || on.includes(runner))
      return false
    on[baseOf(action)] = runner
    return true
  })
  const flow = said.filter(
    action =>
      sets.includes(action) ||
      action.runner == null ||
      on[baseOf(action)] !== action.runner
  )
  return { flow, sets, on }
}

/**
 * A change of who is on base, as what will be on each base after it, so that
 * a runner who would come off is seen. Placing a runner takes nobody off.
 */
function basesOf(
  flow: readonly GameFlow[],
  names: Names,
  on?: ReadonlyArray<number | undefined>
): string[] {
  const player = (id: number): string => names.get(tagOf(id)) ?? 'a runner'
  if (on == null)
    return flow.flatMap(action =>
      action.kind === 'placeRunner' && action.runner != null
        ? [
            `put ${player(action.runner)} on ${BASE_NAMES[baseOf(action)] ?? 'base'}`
          ]
        : []
    )
  const runners = BASE_NAMES.flatMap((base, index) => {
    const id = on[index]
    return id == null ? [] : [`${player(id)} on ${base}`]
  })
  if (runners.length === 0) return ['bases empty']
  return runners.length === 3 ? runners : [...runners, 'nobody else on base']
}

/** All that a correction does, as the scorer reads it. */
function changesOf(
  flow: readonly GameFlow[],
  names: Names,
  on?: ReadonlyArray<number | undefined>
): string[] {
  const outs = flow.findLast(action => action.outs != null)?.outs
  const count =
    on != null
      ? ['no outs', 'one out', 'two outs']
      : ['zero', 'one', 'two'].map(number => `set the outs to ${number}`)
  return [
    ...(outs == null ? [] : [count[outs] ?? `${outs} outs`]),
    ...basesOf(flow, names, on),
    ...CHANGES.flatMap(([label, does]) => (flow.some(does) ? [label] : []))
  ]
}

/**
 * A sentence that opens by taking back — "scratch that, it was a called
 * strike", "undo that" — takes back the last thing scored, whether or not
 * the model called undo: nothing before it in the sentence is what it takes
 * back. "Scratch hit" and "scratch single" are plays, not take-backs, and
 * "never mind" may drop only the sentence being said.
 */
export const OPENS_WITH_TAKE_BACK =
  /^[\s"'“(]*(?:undo|undue|un-do|scratch (?:that|it|the last)|take (?:that|it) back)\b/i

/**
 * Words that can only take back the last play, anywhere in the sentence: "No,
 * undo that, ...". "Wrong", "mistake" and "correction" are said of the outs
 * too, and "strike that" with no pause after it may be a strike.
 */
const TAKES_BACK =
  /\b(?:undo|undue|un-do|(?:scratch|erase|delete|remove|cancel|reverse|revert|disregard) (?:that|it|the last)|take (?:that|it) back|take back (?:that|the last))\b|\bstrike that(?=\s*(?:[,.;:!?–—-]|$))/i

/** What the scorer is told of an undo in a sentence that takes nothing back. */
export const UNDO_IGNORED: Problem = {
  code: 'malformed',
  message: 'An undo the words did not ask for was ignored'
}

/** And of what he said, or the model sent, that his answer did not take. */
const UNDO_LEFT = tell('the undo, so the last play still stands')
const PLAY_LEFT = tell('the play, which was not recorded')
const NO_PLAY = tell('the play, not found')
const SAME_BASES = tell('a change of who is on base, which is already so')
const ROSTER_APART = tell('the roster change, which has to be said by itself')
const FLOW_LEFT: Partial<Record<GameFlow['kind'], Problem>> = {
  placeRunner: tell('the runner placed on base'),
  endHalf: tell('the end of the half'),
  endGame: tell('the end of the game')
}
const flowLeft = (flow: readonly GameFlow[]): Problem[] =>
  flow.flatMap(action => FLOW_LEFT[action.kind] ?? [])

/**
 * What the scorer asked for that the correction he gets (`sets`) does not
 * set. With a list dropped for being who is on base now (`same`), that is so
 * whatever he said. After an undo or the end of the half it is not known to
 * be as it was, only that it was not set.
 */
const notSet = (
  transcript: string,
  sets: readonly GameFlow[],
  { same = false, undoes = false } = {}
): Problem[] =>
  (
    [
      [
        'the outs',
        saysOuts(transcript) && !sets.some(action => action.outs != null)
      ],
      [
        'who is on base',
        (same || BASES_HINT.test(transcript)) && !sets.some(changesBases)
      ],
      [
        'the balls and strikes',
        STATES_COUNT.test(transcript) && !sets.some(changesCount)
      ]
    ] as const
  ).flatMap(([what, left]) =>
    left
      ? [
          tell(
            undoes || sets.some(action => ends(action) || changesHalf(action))
              ? `${what}, not set`
              : `${what}, which did not change`
          )
        ]
      : []
  )

type Settled = Extract<Turn, { kind: 'actions' }>

/**
 * An answer to the question, and what it comes to. With `again` the model
 * sent no play, and the sentence is read again for it (`playOnly`).
 */
export interface Choice {
  label: string
  turn: Settled
  again: boolean
}

/**
 * A reply about to be applied, or the question to put to the scorer in its
 * place, by the rule above. Without an override in it, a reply to a sentence
 * that may correct the game is still asked about, but for what is his to say
 * there: a play, with the undo of the one it replaces, in a sentence that
 * says more than the outs, and an undo in so many words. The words cannot
 * tell whether he said such a play. One he picked (`chosen`) is his.
 */
export function judgeCorrection(
  transcript: string,
  reply: Settled,
  { chosen, now, names }: { chosen: boolean; now: OnBase; names: Names }
): Settled | { question: string; choices: Choice[] } {
  const plain = !saysMore(transcript)
  const undo =
    reply.undo === true || (plain && reply.dropped.includes(UNDO_IGNORED))
  const turn = undo ? reply : withoutSameBases(transcript, reply, now)
  const same = turn !== reply
  const actions = turn.actions.filter(action => !closes(action))
  // A roster change by itself opens the roster screen, which asks.
  if (actions.length === 0 && !undo) return turn
  const corrects = actions.some(overrides)
  const { flow, sets, on } = settledBases(actions.filter(standing))
  const play = actions.filter(action => !standing(action))
  const takesBack = TAKES_BACK.test(transcript)
  const his = play.length > 0 || takesBack
  if (
    !corrects &&
    (chosen ||
      !mayCorrectGame(transcript) ||
      (!plain && flow.length === 0 && his))
  )
    return turn
  const { roster } = turn
  const [first] = actions
  if (
    plain &&
    !undo &&
    roster == null &&
    actions.length === 1 &&
    overrides(first) &&
    first.outs != null &&
    first.outs === outsAskedFor(transcript) &&
    !changesBases(first) &&
    !changesMore(first)
  )
    return {
      ...turn,
      actions,
      dropped: [...turn.dropped, ...notSet(transcript, [first], { same })]
    }

  /** The answer that takes these, and tells him of the rest. */
  const choice = (
    does: string[],
    taken: ScoringAction[],
    undoes: boolean,
    { again = false, moves = false } = {}
  ): Choice => ({
    label: does.join(', ').replace(/, ([^,]*)$/, ' and $1'),
    again,
    turn: {
      kind: 'actions',
      actions: taken,
      ...(moves && roster != null ? { roster } : {}),
      dropped: [
        ...(again
          ? []
          : turn.dropped.filter(told => !undo || told !== UNDO_IGNORED)),
        ...((undo || takesBack) && !undoes ? [UNDO_LEFT] : []),
        ...(play.every(action => taken.includes(action)) ? [] : [PLAY_LEFT]),
        ...flowLeft(flow.filter(action => !taken.includes(action))),
        ...(roster != null && !moves ? [ROSTER_APART] : []),
        // Beside a play, the play may be what sets them.
        ...(taken.length > 0 && taken.every(standing)
          ? notSet(transcript, taken, { same, undoes })
          : [])
      ],
      ...(undoes ? { undo: true as const } : {})
    }
  })
  const undoing = undo ? ['undo the last play'] : []
  const playing = play.length > 0 ? ['record the play'] : []
  const moving =
    roster == null
      ? []
      : [choice(['change the roster'], [], false, { moves: true })]
  if (!corrects) {
    // Named in the order they are applied, which is the reply's.
    const doing = [
      { of: play, does: playing },
      ...[flow.filter(action => !ends(action)), flow.filter(ends)].map(of => ({
        of,
        does: changesOf(of, names)
      }))
    ].sort((a, b) => actions.indexOf(a.of[0]) - actions.indexOf(b.of[0]))
    return asking([
      choice([...undoing, ...doing.flatMap(({ does }) => does)], actions, undo),
      ...moving,
      choice(['leave the game as it is'], [], false)
    ])
  }
  // An undo he said goes with either answer. One he did not is its own.
  const said = undo && takesBack
  return asking([
    choice(
      [...(said ? undoing : []), ...changesOf(sets, names, on)],
      // The half ends after what is set in it, as the label has it.
      [...sets.filter(action => !ends(action)), ...sets.filter(ends)],
      said
    ),
    choice([...(said ? ['undo it'] : []), 'record the play'], play, said, {
      again: play.length === 0
    }),
    ...(undo && !said ? [choice([...undoing, ...playing], play, true)] : []),
    ...moving
  ])
}

/** The question that names each answer. */
function asking(choices: Choice[]): { question: string; choices: Choice[] } {
  const capital = (text: string): string =>
    `${text.charAt(0).toUpperCase()}${text.slice(1)}`
  const labels = choices.map(({ label }) => label)
  const last = labels.pop()
  return {
    question: `${capital(labels.join(', '))}, or ${last}?`.replace(
      /(record) the play/i,
      '$1 a play'
    ),
    choices: choices.map(one => ({ ...one, label: capital(one.label) }))
  }
}

/**
 * A sentence the scorer said is a play, read again, without any correction in
 * it. An undo is taken only if his words ask for it: the one the question
 * named (`picked`), or one this reading called for. He is told of anything
 * left out but the correction, which the answer turned down: of this reading
 * and, once each, of the first.
 */
export function playOnly(
  transcript: string,
  turn: Turn,
  picked: Settled
): Turn {
  if (turn.kind !== 'actions') return turn
  const { roster } = turn
  const actions = turn.actions.filter(action => !standing(action))
  const called = picked.undo === true || turn.undo === true
  const said = TAKES_BACK.test(transcript)
  const undo = called && said
  const nothing = actions.length === 0 && roster == null
  if (nothing && !undo)
    return { kind: 'error', message: `No play was found in "${transcript}"` }
  const apart = roster != null && actions.length > 0
  const told = [
    ...flowLeft(turn.actions.filter(standing)),
    ...(called === said ? [] : [UNDO_LEFT]),
    ...(apart ? [ROSTER_APART] : []),
    ...(nothing ? [NO_PLAY] : [])
  ]
  const before = picked.dropped.filter(
    problem =>
      !told.includes(problem) &&
      !(problem === UNDO_LEFT && undo) &&
      !(problem === ROSTER_APART && roster != null)
  )
  return {
    kind: 'actions',
    actions,
    ...(roster == null || apart ? {} : { roster }),
    dropped: [...turn.dropped, ...before, ...told],
    ...(undo ? { undo: true as const } : {})
  }
}
