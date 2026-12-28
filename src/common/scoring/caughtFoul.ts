import { type BaseName, baseSaid, depthSaid } from './dictatedDepth'
import { namesPitchType } from './pitchType'
import { type ListedPlayer, playersNamed } from './rosterNames'
import type { Position } from './state'

/**
 * Words that name a part of the field a ball went to: a side, a gap, the
 * hole, a corner, up the middle, over second, a foul line. "Left fielder"
 * names a fielder and "line drive" how the ball travelled; "left" and
 * "right" are a side only where they name one — "to right", "shallow
 * left", "right field", "left center" — never "right back to the pitcher",
 * "right in front of the plate" or "the runner left early".
 */
const PLACE_SAID =
  /\b(?:center|centre)\b(?![\s-]+field(?:er|ers)\b)|\b(?:to|into|down|toward|towards|through|short|shallow|deep|the|in|at|over|past)\s+(?:left|right)\b(?![\s-]+field(?:er|ers)\b)(?!\s+(?:back|in\s+front|behind|over|on\s+top|to|through|at|there|early|on\s+base)\b)|\b(?:left|right)[\s-]+(?:field|center|centre|side|line)\b(?!er)|\bcorners?\b|\bfoul\s+territory\b|\b(?:toward|towards|near)\s+the\s+(?:(?:left|right|first|third)[\s-](?:field|base)\s+)?line\b|\bmiddle\b|\bgaps?\b|\balley\b|\bhole\b|\bside\b|\bover\s+second\b|\b(?:down|along|on|up|hugging)\s+the\s+(?:(?:left|right|first|third)[\s-](?:field|base)\s+)?line\b|\bfoul\s+line\b/i
/**
 * Words with a place word in them that say nothing of where the ball went:
 * where the pitch crossed the plate, runners left on, the side retired.
 */
const NOT_A_PLACE =
  /\bdown\s+the\s+middle\b|\bmiddle\s+of\s+the\s+plate\b|\b(?:inside|outside)\s+corner\b|\b(?:on|paints?|painted|nicks?|nicked)\s+the\s+(?:\w+\s+)?corner\b|\b(?:left|stranded)\s+on(?:\s+(?:base|first|second|third))\b|\bleft\s+(?:stranded|aboard)\b|\b(?:retire[sd]?|retiring|sits?|sat)\s+the\s+side\b|\bside\s+(?:is\s+)?retired\b|\bmiddle\s+of\s+the\s+(?:order|lineup|count|inning)\b/gi

/** Whether the words name a part of the field the ball went to. */
export function placeSaid(transcript: string): boolean {
  return PLACE_SAID.test(transcript.replace(NOT_A_PLACE, ' '))
}

/**
 * Words that end what is said of the ball: a joining word, a runner or his
 * verb, a throw.
 */
const NOT_OF_THE_BALL =
  'and|but|while|as|then|he|she|they|runners?|man|guy|kid|girl|boy|' +
  'tags?|tagged|tagging|goes|went|advances?|advanced|moves?|moved|' +
  'runs?|ran|takes?|took|heads?|headed|scores?|scored|slides?|slid|' +
  'sliding|throws?|thrown|safe'

/**
 * A foul's side, said of the foul: a side word within a few words after it —
 * "foul pop to first", "fouls out to third", "foul popout to third", "in
 * foul territory near third", "fouled out, caught near third", "foul ball
 * caught by the third baseman" — or "the third base line"; never a runner's
 * or a throw's "to third": the words between stop at "and", "he", a runner,
 * a runner's verb ("tags up to third"), a throw, "safe", or a comma — one
 * that is followed by "caught", or straight by the side ("foul pop, near
 * third"), is crossed.
 */
export const FOUL_SIDE = new RegExp(
  String.raw`\bfoul(?:s|ed)?\b(?:(?:[\s-]+|,\s*(?=(?:caught|grabbed|snagged|taken)\b))(?!(?:${NOT_OF_THE_BALL})\b)[\w']+){0,4}?(?:[\s-]+|,\s*)(?:over (?:by|near)|to|at|near|by|down) (?:the )?(first|third)\b|\b(first|third) base (?:line|side)\b`,
  'i'
)

/**
 * The plate as a place a ball came down: by it, never a runner's ("crosses
 * the plate"). The backstop and the screen are the catcher's ground too.
 */
const PLATE_PLACE =
  /\b(?:behind|back\s+of|in\s+front\s+of|near|by|over|around|up\s+by)\s+(?:the\s+)?(?:home\s+)?plate\b|\bbackstop\b|\bscreen\b|\bby\s+home\b/i

/**
 * The edge of foul ground, where a foul is caught far from the plate: a
 * wall, a fence, the stands or the seats, a dugout, a rail, the bullpen,
 * the tarp, or "shy of" a line. "Stands" is the seats only after "the",
 * "in" or "into", never a runner who "stands at first".
 */
const EDGE_PLACE =
  /\b(?:walls?|fences?|seats|dugouts?|rails?|railings?|bullpens?|tarps?)\b|\b(?:the|in|into)\s+stands\b|\bshy\s+of\b/i

/** A fielder said by his position. */
const FIELDER_NOUN =
  /\b(?:pitcher|catcher|(?:first|second|third)[\s-]?baseman|shortstop|(?:left|center|centre|right)[\s-]?fielder|fielder|baseman)\b/i

/**
 * A fielder said by where the ball went to him, by his base or his name
 * ("pops out to second", "fouls out to Remy"), or by who caught it
 * ("caught by Remy", "Remy makes the catch").
 */
const FIELDER_SAID =
  /\b(?:pop(?:s|ped)?|pop\s?outs?|popups?|fl(?:y|ies|ied)|foul(?:s|ed)?)\s+(?:up\s+|out\s+)?(?:foul\s+)?to\s+(?:the\s+)?\S|\bcaught\s+by\s+\S|\b\S+\s+(?:makes|made|make)\s+the\s+catch\b/i

/** A foul tip: the catcher's alone. */
const FOUL_TIP = /\bfoul[\s-]+tip/i

/** What a sentence's words say of a caught foul's place and fielder. */
export interface CaughtFoulWords {
  /** A part of the field, a side, a base, a depth, the plate or the edge of foul ground. */
  placed: boolean
  /** A fielder, by position, by his base or name the ball went to, or as the one who caught it. */
  fielderNamed: boolean
  /** A foul tip. */
  tip: boolean
}

/**
 * What the words say of a caught foul. The app (which fields it) and the
 * server (which tells the model whether to place it) both read it, so they
 * agree on which caught fouls the words placed. "Foul territory" and "the
 * foul line" say only that it was foul; words with a place word that say
 * nothing of the ball ("retires the side", "left on base") place nothing.
 */
export function caughtFoulWords(transcript: string): CaughtFoulWords {
  const text = transcript
    .replace(NOT_A_PLACE, ' ')
    .replace(/\bfoul\s+(?:territory|line)\b/gi, ' ')
  return {
    placed:
      PLACE_SAID.test(text) ||
      PLATE_PLACE.test(transcript) ||
      EDGE_PLACE.test(transcript) ||
      // A fielder's title ("the first baseman") names him, not a side.
      FOUL_SIDE.test(
        transcript.replace(
          /\b(?:first|second|third)[\s-]?baseman\b/gi,
          'baseman'
        )
      ) ||
      baseSaid(transcript) != null ||
      depthSaid(transcript) != null,
    fielderNamed:
      FIELDER_NOUN.test(transcript) || FIELDER_SAID.test(transcript),
    tip: FOUL_TIP.test(transcript)
  }
}

/** A foul word, but not a pitch fouled off or a foul tip. */
const FOUL_WORD = /\bfoul(?:s|ed)?\b(?![\s-]+(?:[\w']+\s+)?(?:off|tip)\b)/i
/** A ball caught: a pop or a fly out, a foul out, or a catch; never a runner or a batter caught. */
const CATCH_WORD =
  /\b(?:pop ?outs?|popups?|pop(?:s|ped)? (?:up|out)|fl(?:y|ies|ied) out|foul(?:s|ed)? out|caught(?! (?:stealing|looking|napping|off|trying|in a rundown)\b)|catch(?:es)?)\b/i

/**
 * Whether a sentence is a caught foul its words do not place: a foul word
 * and a catch in one clause (split at . ; ! ? and "then", so a foul pitch
 * and a later fair out are two), and nothing that places it, names its
 * fielder, or makes it a foul tip.
 */
export function unplacedCaughtFoul(transcript: string): boolean {
  const caught = transcript
    .split(/[.;!?]|\bthen\b/i)
    .some(clause => FOUL_WORD.test(clause) && CATCH_WORD.test(clause))
  if (!caught) return false
  const words = caughtFoulWords(transcript)
  return !words.placed && !words.fielderNamed && !words.tip
}

/**
 * Each fielder as the words name him, and the base an infielder is named by
 * when a ball is hit to him ("pops out to second"). "Short" is the
 * shortstop, never a part of the field ("short left") or how far a ball went.
 */
export const FIELDER_NOUNS: ReadonlyArray<
  readonly [noun: string, position: Position, base?: BaseName]
> = [
  ['catcher', 'C'],
  ['pitcher', 'P'],
  ['first[\\s-]?baseman', '1B', 'first'],
  ['second[\\s-]?baseman', '2B', 'second'],
  [
    'shortstop|short(?![\\s-]+(?:left|right|center|centre|of|hop|field|pop|fly))',
    'SS'
  ],
  ['third[\\s-]?baseman', '3B', 'third'],
  ['left[\\s-]?fielder', 'LF'],
  ['(?:center|centre)[\\s-]?fielder', 'CF'],
  ['right[\\s-]?fielder', 'RF']
]

/** A fielder the words give a ball: by position, or a player listed. */
export type FielderSaid = { position: Position } | { player: ListedPlayer }

/** A sentence's caught foul: whether its words place it, and what they say. */
export interface CaughtFoulReading extends CaughtFoulWords {
  /** A caught foul with no place, no fielder and no tip. */
  unplaced: boolean
}

/** Someone the words name, where they name him. */
interface Mention {
  kind: 'position' | 'base' | 'player'
  start: number
  end: number
  fielders: FielderSaid[]
}

/**
 * A sentence with each mention overwritten by a mark of the same length, so
 * a pattern can ask for a fielder, a base or a player, and every offset is
 * the sentence's own.
 */
interface MarkedText {
  words: string
  marked: string
  mentions: Mention[]
}

// Characters no transcript has: a position, a base, a player.
const MARKS = { position: '\uE000', base: '\uE001', player: '\uE002' } as const
const ANYONE = '[\uE000-\uE002]+'
const BASE = `(?:${MARKS.base}+|home(?:\\s+plate)?|(?:the\\s+)?plate)`

/**
 * A base said as a base, or as its fielder: not "third base side", "the
 * second out" or "the first pitch".
 */
const baseNoun = (base: BaseName): string =>
  `${base}(?:[\\s-]+base)?(?![\\s-]*base)(?![\\s-]+(?:base|side|line|dugout|coach|outs?|strikes?|balls?|pitch|inning|time|batter|hitter|one|of|hit|run|half|straight|foul|pop|fly)\\b)`

const NOUN_PATTERNS = FIELDER_NOUNS.flatMap(([noun, position, base]) => [
  {
    kind: 'position' as const,
    position,
    // "The catcher's mitt" and "a short fly" are not the fielder.
    pattern: new RegExp(
      `(?<!\\b(?:a|just)\\s+)\\b(?:${noun})\\b(?!'s\\b(?!\\s+got\\b))`,
      'gi'
    )
  },
  ...(base == null
    ? []
    : [
        {
          kind: 'base' as const,
          position,
          pattern: new RegExp(`\\b${baseNoun(base)}\\b`, 'gi')
        }
      ])
])

function markFielders(
  transcript: string,
  names: readonly ListedPlayer[]
): MarkedText {
  // A recogniser's curly apostrophe is the patterns' straight one.
  const words = transcript.replace(/’/g, "'")
  const found: Mention[] = [
    ...NOUN_PATTERNS.flatMap(({ kind, position, pattern }) =>
      [...words.matchAll(pattern)].map(match => ({
        kind,
        start: match.index,
        end: match.index + match[0].length,
        fielders: [{ position }]
      }))
    ),
    ...playersNamed(words, names).map(({ start, end, players }) => ({
      kind: 'player' as const,
      start,
      end,
      fielders: players.map(player => ({ player }))
    }))
  ].sort((a, b) => (a.start === b.start ? b.end - a.end : a.start - b.start))
  const mentions: Mention[] = []
  let marked = words
  for (const mention of found) {
    const { kind, start, end } = mention
    if (start < (mentions.at(-1)?.end ?? 0)) continue
    mentions.push(mention)
    marked =
      marked.slice(0, start) +
      MARKS[kind].repeat(end - start) +
      marked.slice(end)
  }
  return { words, marked, mentions }
}

const THE_BALL = '(?:it|the\\s+ball)'
/** What a fielder catches: "it", "the ball", "the foul pop". */
const THE_CATCH =
  '(?:it|(?:the|that)\\s+(?:[\\w-]+\\s+){0,2}?(?:ball|pop(?:up|out)?|fly|foul|liner))'
/** A fielder with the ball, who may have caught it or taken a throw. */
const HOLDS = `(?:has|had|takes|took|gets|got)\\s+${THE_BALL}`
/** The one list of catch verbs, each with what is caught. */
const CATCHES = [
  '(?:makes?|made)\\s+(?:the|an?)(?:\\s+[\\w-]+){0,2}?\\s+catch',
  `(?:catch(?:es)?|caught|grabs?|grabbed|snags?|snagged|gloves?|gloved|squeezes?|squeezed)\\s+${THE_CATCH}`,
  `(?:hauls?|hauled|reels?|reeled)\\s+(?:${THE_CATCH}\\s+in|in\\s+${THE_CATCH})`
].join('|')
const CATCH_VERB = new RegExp(`\\b(?:(${HOLDS})|${CATCHES})\\b`, 'gi')
/** "Caught near the line by the first baseman": words of place between. */
const CAUGHT_BY = new RegExp(
  `\\b(?:caught|catch|grabbed|snagged|gloved|squeezed|taken|(?:hauled|reeled)\\s+in)(?:\\s+(?:in|near|at|by|on|over|against|behind|back|down|along|up|just|deep|shallow|front|of|the|foul|territory|ground|lines?|fence|wall|plate|home|dugout|rail|railing|stands|seats|screen|backstop|track|left|right|center|centre|field|side|corner|${MARKS.base}+)){0,8}?\\s+by\\s+(?:the\\s+(?:[\\w-]+\\s+)?)?(?=${ANYONE})`,
  'gi'
)
/** A clause that is only a position: "Foul popout, catcher." */
const ONLY_POSITION = new RegExp(
  `(?<=^|[.,;!?])\\s*(?:(?:to|by)\\s+)?(?:the\\s+)?(?=${MARKS.position}+\\s*(?:[.,;!?]|$))`,
  'gi'
)

/** A pop, a fly, a foul or a liner; the foul line is a place. */
const BALL_WORD =
  /\b(?:pop(?:s|ped|ups?|outs?)?|fl(?:y|ies|ied|youts?)|foul(?:s|ed)?(?![\s-]+(?:lines?|territory|ground|side|pole)\b)|line[\s-]?drives?|liners?|lines|lined)\b/gi
const THROW =
  /\b(?:throw(?:s|n|ing)?|threw|relay(?:s|ed|ing)?|fir(?:es?|ed|ing)|toss(?:es|ed|ing)?|flip(?:s|ped|ping)?)\b/i
const RUNNER =
  /\b(?:(?:base)?runners?|tag(?:s|ged|ging)?|scor(?:es?|ed|ing)|advanc(?:es?|ed|ing)|head(?:s|ed|ing)|slides?|slid|sliding)\b/i
/**
 * A runner only said to be on a base, the outs after it or not, with nothing
 * else of him before the clause ends.
 */
const RUNNER_ON = new RegExp(
  `\\b(?:runners?|man|men)\\s+(?:(?:is|are)\\s+)?(?:on|at)\\s+(?:the\\s+)?(?:${MARKS.base}+|corners)(?:\\s*(?:,\\s*and|,|and|or)\\s*${MARKS.base}+)*(?:\\s+(?:and|with)?\\s*(?:nobody|no|one|two)\\s+(?:outs?|away|down))?(?=\\s*(?:[.,;!?]|and\\b|$))`,
  'gi'
)
/** A play on a runner: a tag, a step on a base, or out or safe at one. */
const PLAY_ON_RUNNER = new RegExp(
  `\\b(?:tag(?:s|ged|ging)?(?!\\s+up\\b)|(?:steps?|stepped|stepping)\\s+on\\s+(?:the\\s+bag|${BASE})|(?:out|safe)\\s+at\\s+${BASE})`,
  'i'
)
/** The fielder who caught it throwing it himself. */
const THROWS_NEXT =
  /^[\s,]*(?:(?:and|then|he|she|who)[\s,]+)*(?:\w+ly\s+)?(?:throws?|threw|fires?|fired|relays|relayed|toss(?:es|ed)|flips|flipped)\b/i

/** The text with each runner only said to be on a base blanked. */
function withoutRunnersOn(marked: string): string {
  return marked.replace(RUNNER_ON, words => ' '.repeat(words.length))
}

/** Clauses a joining word or any stop ends, each with where it starts. */
function clausesOf(text: string): Array<{ start: number; text: string }> {
  return [...text.matchAll(/(?:(?!\b(?:and|but|then)\b)[^.,;!?])+/gi)].map(
    match => ({ start: match.index, text: match[0] })
  )
}

/** A player by the hand he throws or bats with. */
const HANDED = /\b(?:left|right)[\s-]?hand(?:ed|ers?)\b/gi

/**
 * Whether the words name a part of the field. That it was foul, and a
 * right-hander, are none.
 */
function partOfField(words: string): boolean {
  return PLACE_SAID.test(
    words
      .replace(NOT_A_PLACE, ' ')
      .replace(/\bfoul\s+(?:territory|line)\b/gi, ' ')
      .replace(HANDED, ' ')
  )
}

/** A catch the words give a fielder. */
interface CatchSaid {
  /** Where what is said of the catch starts, its fielder included. */
  start: number
  /** Where its verb starts. */
  verb: number
  end: number
  /** "Has it", which may be a throw taken. */
  holding: boolean
  mention: Mention
}

/** The catches the words give a fielder, in order. */
function catchesSaid({ marked, mentions }: MarkedText): CatchSaid[] {
  const catches: CatchSaid[] = []
  for (const match of marked.matchAll(CATCH_VERB)) {
    // The nearest fielder before the verb in its clause. A base after "at"
    // is where someone stood.
    const mention = mentions.findLast(
      ({ kind, start, end }) =>
        end <= match.index &&
        (kind !== 'base' ||
          !/\b(?:on|at|to|from|off|near|by|over|toward|towards|behind)\s+$/i.test(
            marked.slice(0, start)
          ))
    )
    if (mention == null) continue
    const between = marked.slice(mention.end, match.index)
    if (
      between.length > 20 ||
      /[.,;!?]|\b(?:he|she|they|runners?|not|never)\b|n't\b/i.test(between)
    )
      continue
    catches.push({
      start: marked.slice(0, mention.start).replace(/\bthe\s+$/i, '').length,
      verb: match.index,
      end: match.index + match[0].length,
      holding: match[1] != null,
      mention
    })
  }
  for (const pattern of [CAUGHT_BY, ONLY_POSITION])
    for (const match of marked.matchAll(pattern)) {
      const at = match.index + match[0].length
      const mention = mentions.find(({ start }) => start === at)
      if (mention != null)
        catches.push({
          start: match.index,
          verb: match.index,
          end: mention.end,
          holding: false,
          mention
        })
    }
  return catches.sort((a, b) => a.verb - b.verb)
}

/**
 * Whose catch it is: the ball's, or a throw's, whose fielder did not catch
 * the fly. What was said between the ball's words and the catch tells: a
 * throw, or a runner who ran, when the fielder is only said to have the ball
 * or makes a play on him next. The runner's words alone do not settle it, so
 * `maybe` is a catch that may be either.
 */
function catchOf(
  text: MarkedText,
  { start, verb, end, holding }: CatchSaid
): 'ball' | 'throw' | 'maybe' {
  const { words, marked } = text
  const ball = clausesOf(marked.slice(0, start))
    .filter(clause => !THROW.test(clause.text))
    .flatMap(clause =>
      [...clause.text.matchAll(BALL_WORD)].map(match => ({
        start: clause.start + match.index,
        end: clause.start + match.index + match[0].length
      }))
    )
    .at(-1) ?? { start: 0, end: 0 }
  if (THROW.test(marked.slice(ball.end, verb))) return 'throw'
  if (!RUNNER.test(withoutRunnersOn(marked.slice(ball.end, start))))
    return 'ball'
  const after = marked.slice(end)
  const next = /^[^.,;!?]*(?:[.,;!?]+[^.,;!?]*)?/.exec(after)?.[0] ?? ''
  if (!holding && !PLAY_ON_RUNNER.test(next)) return 'ball'
  // He caught it and threw it: the ball's, unless it was hit elsewhere.
  return THROWS_NEXT.test(after) &&
    !partOfField(words.slice(ball.start, start)) &&
    hitTo(text, ball.start, start).length === 0
    ? 'ball'
    : 'maybe'
}

/**
 * A batted ball's words, then the first "to" after them, and a fielder. The
 * words between stop where a runner or a throw is spoken of. A bare "out"
 * is the ball's only straight before "to".
 */
const HIT_TO = new RegExp(
  String.raw`(?:${BALL_WORD.source}|\bout(?=\s+to\b))(?:(?:[\s-]+|,\s*(?=(?:caught|grabbed|snagged|taken|to)\b))(?!(?:${NOT_OF_THE_BALL}|to|him|her|them|moving|sending|sends|advancing|scoring|going|heading)\b)(?:[\w']+|[${MARKS.position}${MARKS.base}]+)){0,6}?(?:[\s-]+|,\s*)to\s+(?:(?:the|deep|shallow)\s+)*(?=${ANYONE})`,
  'gi'
)

/** The fielders the words from `from` up to `to` say a ball was hit to. */
function hitTo(
  { marked, mentions }: MarkedText,
  from = 0,
  to = Infinity
): Mention[] {
  const text = marked.slice(0, to)
  return [...text.matchAll(HIT_TO)].flatMap(match => {
    const at = match.index + match[0].length
    const clause = text
      .slice(0, match.index)
      .split(/[.,;!?]|\b(?:and|then)\b/i)
      .at(-1)
    const running =
      /^out\b/i.test(match[0]) &&
      (THROW.test(clause ?? '') || RUNNER.test(clause ?? ''))
    return at <= from || running
      ? []
      : mentions.filter(({ start }) => start === at)
  })
}

/** The fielders the words give a ball, and any catch they leave unsettled. */
function readFielders(text: MarkedText): {
  fielders: FielderSaid[]
  unsettled: boolean
} {
  const catches = catchesSaid(text).map(said => ({
    mention: said.mention,
    of: catchOf(text, said)
  }))
  const caught = catches.filter(({ of }) => of === 'ball')
  const mentions =
    caught.length > 0 ? caught.map(({ mention }) => mention) : hitTo(text)
  const fielders = new Map<string, FielderSaid>()
  for (const fielder of mentions.flatMap(mention => mention.fielders))
    fielders.set(JSON.stringify(fielder), fielder)
  return {
    fielders: [...fielders.values()],
    unsettled: catches.some(({ of }) => of === 'maybe')
  }
}

/**
 * The fielders the words give a ball, each a position or a listed player,
 * from the strongest evidence there is: who caught it ("the catcher makes
 * the catch", "Remy hauls it in", "caught by short"), and with nobody there,
 * who it was hit to ("pops up to second"). Whoever caught a throw did not
 * catch the ball, and any other word ("caught by surprise", "out to end the
 * inning") is nobody.
 */
export function fieldersSaid(
  transcript: string,
  names: readonly ListedPlayer[]
): FielderSaid[] {
  return readFielders(markFielders(transcript, names)).fielders
}

/** What follows "caught" when a runner or a batter was, or nobody was. */
const NOT_THE_CATCH =
  '(?!\\s+(?:stealing|looking|napping|off(?!\\s+(?:the|his|her)\\s+(?:end\\s+of\\s+(?:the|his|her)\\s+)?bat\\b)|trying|leaning(?!\\s+over\\b)|between|in\\s+a\\s+(?:pickle|rundown)|by\\s+an?\\s+(?:fan|spectator))\\b)'
const CAUGHT = new RegExp(`\\b(?:caught${NOT_THE_CATCH}|catch(?:es)?)\\b`, 'gi')
/** A foul: not a foul tip, nor a pitch fouled off, which "off the bat" is not. */
const FOUL =
  /\bfoul(?:s|ed)?\b(?![\s-]+tip)(?!\s+(?:(?:it|one|two|three|four|five|\d+|several|another|a|a\s+few|(?:the|that)\s+ball|the|that|pitch|pitches)\s+){0,3}off\b(?!\s+(?:the|his|her)\s+(?:end\s+of\s+(?:the|his|her)\s+)?bat\b))/gi
/** A pop or a fly out, or a pop up. */
const AIR_OUT =
  '(?:pop[\\s-]?(?:ups?|outs?)|pop(?:s|ped)[\\s-]+(?:up|out)|fl(?:y|ies|ied)[\\s-]?outs?)'
/** The out said of the foul: "fouls out", "foul popout", "pops out foul". */
const FOUL_OUT = new RegExp(
  [
    '\\bfoul(?:s|ed)?[\\s-]+outs?\\b(?!\\s+of\\b)',
    `\\bfoul[\\s-]+(?:(?!(?:balls?|line|tip|off|it|one|strikes?|the|${NOT_OF_THE_BALL})\\b)[\\w'-]+\\s+){0,2}?${AIR_OUT}\\b`,
    `\\b${AIR_OUT}(?:\\s+(?!(?:after|following|on|${NOT_OF_THE_BALL})\\b)[^\\s.,;!?]+){0,6}?,?\\s+(?:in\\s+)?foul\\b(?![\\s-]+(?:tip|off|outs?)\\b)`,
    `\\b(?:it's|it\\s+(?:is|was)|fly(?:\\s+ball)?,?|pop(?:\\s+fly)?,?)\\s+caught${NOT_THE_CATCH}\\s+(?:in\\s+)?foul\\b`
  ].join('|'),
  'i'
)
/** A foul pop or a foul fly, which the next clause may say was caught. */
const FOUL_IN_AIR =
  /\bfoul[\s-]+(?:(?!(?:balls?|line|tip|off|it|one|the)\b)[\w'-]+\s+){0,2}?(?:pop|fly)|\b(?:pop|pops|popped|fly|flies|flied)\s+(?:it\s+)?foul\b/i
/** A clause that opens with the ball's catch: "Caught.", "It's caught." */
const OPENS_CAUGHT = new RegExp(
  `^\\s*(?:and\\s+)?(?:(?:(?:it|the\\s+ball)(?:'s|\\s+is|\\s+was)?\\s+)?(?:\\w+ly\\s+)?caught${NOT_THE_CATCH}|(?:what\\s+)?(?:an?\\s+)?(?:nice|great|good|easy|routine)\\s+catch)\\b`,
  'i'
)
/** The catch said of the ball itself, whatever was said before it. */
const ITS_CATCH = /\b(?:it|the\s+ball)(?:'s|\s+is|\s+was)\s+(?:\w+ly\s+)?$/i
/** A new subject between a foul and a catch, which is then not the foul's. */
const NEW_SUBJECT = new RegExp(
  `\\b(?:he|she|they|(?:base)?runners?|man|guy|kid|girl|boy|batter|hitter|throws?|relay|strikes?)\\b|${MARKS.player}`,
  'i'
)
/** Said of a catch nobody made. */
const NO_CATCH =
  /\b(?:not|never|nobody|no(?:\s+one)?)\b(?!\s+(?:outs?|on|away)\b)|n't\b/i

/** Whether a clause's foul was caught in that clause. */
function foulCaughtIn(clause: string): boolean {
  if (FOUL_OUT.test(clause)) return true
  const text = withoutRunnersOn(clause)
  const fouls = [...text.matchAll(FOUL)]
  return [...text.matchAll(CAUGHT)].some(caught =>
    fouls.some(foul => {
      if (foul.index > caught.index) return false
      const between = text.slice(foul.index, caught.index)
      if (NO_CATCH.test(between.split(',').at(-1) ?? '')) return false
      return ITS_CATCH.test(between) || !NEW_SUBJECT.test(between)
    })
  )
}

/** Whether the words say a foul was caught, by the foul's own catch. */
function foulCaught({ marked }: MarkedText): boolean {
  const clauses = marked.split(/[.;!?]|\bthen\b/i)
  return clauses.some(
    (clause, index) =>
      foulCaughtIn(clause) ||
      (FOUL_IN_AIR.test(clause) && OPENS_CAUGHT.test(clauses[index + 1] ?? ''))
  )
}

/**
 * The words without "over the plate" where it is where a pitch crossed: in
 * a clause of a pitch or a throw, with no batted ball in it.
 */
function withoutPitchPlace(words: string): string {
  return words
    .split(/([.,;!?]|\b(?:and|then)\b)/i)
    .map(clause =>
      (namesPitchType(clause) || /\bpitch(?:es)?\b|\bthrow/i.test(clause)) &&
      clause.search(BALL_WORD) < 0
        ? clause.replace(/\bover\s+(?:the\s+)?(?:home\s+)?plate\b/gi, ' ')
        : clause
    )
    .join('')
}

/**
 * What a sentence's words say of its caught foul, read with the players
 * listed. The app (which fields it) and the server (which tells the model
 * whether to place it) both read it, with the same names, so they agree on
 * which caught fouls the words placed. A fielder counts as named when the
 * words give him the ball, and when they give him a catch that may have been
 * a throw's: nobody is credited from it, but nor is it nobody's.
 */
export function caughtFoulReading(
  transcript: string,
  names: readonly ListedPlayer[]
): CaughtFoulReading {
  const text = markFielders(transcript, names)
  const { fielders, unsettled } = readFielders(text)
  const placed =
    partOfField(text.words) ||
    PLATE_PLACE.test(withoutPitchPlace(text.words)) ||
    EDGE_PLACE.test(text.words) ||
    // A fielder's title ("the first baseman") names him, not a side.
    FOUL_SIDE.test(
      text.words.replace(/\b(?:first|second|third)[\s-]?baseman\b/gi, 'baseman')
    ) ||
    baseSaid(text.words) != null ||
    depthSaid(text.words) != null
  const fielderNamed = fielders.length > 0 || unsettled
  const tip = FOUL_TIP.test(text.words)
  return {
    unplaced: foulCaught(text) && !placed && !fielderNamed && !tip,
    placed,
    fielderNamed,
    tip
  }
}
