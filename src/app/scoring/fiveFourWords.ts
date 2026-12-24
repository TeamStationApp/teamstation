/**
 * What a scorer's words say of a 5-4 double play. They are two outs, the
 * batter safe at first, unless plain words unmake one: the play itself denied,
 * a try that got only one man, the relay or the throw to second late, or a
 * runner said safe. Words that are not plain say nothing here; the model's own
 * reading settles those.
 *
 * The words come with their players already named by where they started ("the
 * batter", "the runner from first"). Only a try is read from before the
 * numbers: pitches, pickoffs and the ball in play are no part of the play.
 */
export interface FiveFourWords {
  /** The runner from second, forced at third. */
  lead?: 'safe' | 'out'
  /** The runner from first, forced at second. */
  trail?: 'safe' | 'out'
  /** The try got the batter and nobody else. */
  batterOnly?: true
  /** The runner from third did not score. */
  thirdHolds?: true
}

/**
 * Words just before a double play that only try for it — "they try to turn
 * two", "they go for the double play" — which the words after it say failed
 * ("but the relay is late", "but only get the lead runner").
 */
export const TRIED =
  /\b(?:tr(?:y|ies|ied|ying)|attempt(?:s|ed|ing)?|go(?:es|ing)?|went)\s+(?:to|for)(?:\s+(?:a|an|the|get|turn))*\s*$/i

const FIVE_FOUR =
  /\b(?:5|five)(?:\s*[-–]\s*|\s+to\s+|\s*)(?:4|four)\W*(?:double(?:[- ]?plays?)?|d\.? ?p\b\.?)(\s+(?:attempt(?:s|ed)?|tr(?:y|ies|ied))\b)?/i
/** A 5-4 tried outright: "they tried a", "they attempt the". */
const ATTEMPTED =
  /\b(?:tr(?:y|ies|ied|ying)|attempt(?:s|ed|ing)?)(?:\s+(?:a|an|the))?\s*$/i

const PLACES =
  '(?:\\s+(?:who|was|coming|going|headed|on|at|from|to|the|base|first|second|third|1st|2nd|3rd))*'
const RUNNER = `(?:(?:lead|trail)(?:ing)?\\s+)?runner\\b${PLACES}`
const SAFE =
  "(?:['’]s)?(?:\\s+(?:is|was|are|were|gets?|got|slides?|slid|comes?|came|in|also|both|all|just|barely|still|called|ruled|there))*\\s+safe\\b"

const RUNNER_SAFE = new RegExp(
  `\\b(${RUNNER})${SAFE}(?:\\s+(?:at|on|into)\\s+(?:the\\s+)?(first|second|third|1st|2nd|3rd|home|plate)\\b)?`,
  'gi'
)
/** The first of two said safe together: "the runner from first and the batter are safe". */
const PAIR_SAFE = new RegExp(
  `\\b(${RUNNER})\\s+and\\s+(?:the\\s+)?(?:batter|${RUNNER})(?=\\s+(?:are|were|both)\\b)${SAFE}`,
  'gi'
)
const SO_IS = new RegExp(
  `\\bsafe\\b[^.;]*\\bso\\s+(?:is|was)\\s+(?:the\\s+)?(${RUNNER})`,
  'gi'
)
const EVERYONE_SAFE = new RegExp(
  `\\b(?:everyone|everybody|(?:both|all)\\s+(?:the\\s+)?runners|the\\s+runners|(?<!\\b(?:batter|runner)\\b[^.,;]*)(?:both|all))${SAFE}`,
  'i'
)

const TO_SECOND =
  '\\s+(?:to|into|at)\\s+(?:the\\s+)?(?:second|2nd)(?:\\s+base(?:man)?)?\\b'
const TO_FIRST = '\\s+(?:at|to)\\s+(?:first|1st)\\b'
const RELAY = `(?:relay(?:\\s+throw)?(?:${TO_SECOND})?|throw${TO_SECOND})`
const LATE =
  "(?:['’]s)?(?:\\s+(?:is|was|comes|came|gets|got|there|in|just|too|way|a|step|bit|little))*\\s+(?:late\\b(?!\\s+in\\b)|(?:not|(?:is|was)n[’']t)\\s+(?:\\w+\\s+)?in\\s+time\\b)"
const RELAY_LATE = new RegExp(
  [
    `\\b${RELAY}${LATE}(?!${TO_FIRST})`,
    `\\bthrow${LATE}${TO_SECOND}`,
    `\\blate\\s+(?:(?:on|with)\\s+)?(?:the\\s+)?${RELAY}(?!(?:\\s+throw)?${TO_FIRST})`
  ].join('|'),
  'i'
)
/** Not of a triple play: "they couldn't turn it into a triple play". */
const NOT_TURNED =
  /\b(?:(?:(?:could|did|ca|do|does)n[’']t|(?:could|did|can|do|does)\s*not)\s+(?:quite\s+)?(?:turn|complete)|(?:almost|nearly)\s+(?:turn|complete)(?:s|d|ed)?)\s+(?:it|two|the\s+double(?:\s+play)?)\b(?!\s+(?:play\s+)?in\s*to\b(?!\s+(?:a\s+|the\s+)?(?:double|two)\b))/i
const ONLY_GOT = new RegExp(
  `\\b(?:(?:only|just)\\s+(?:gets?|got)|(?:gets?|got)\\s+(?:only|just)|(?:only|just)(?=\\s+one\\b))\\s+(?:(?:the|an?)\\s+)?(batter\\b|${RUNNER}|(?:one|out|force)\\b(?!\\s+(?:runs?|scor\\w+|(?:is|was)\\s+safe)\\b)(?:\\s+out\\b)?${PLACES})`,
  'i'
)

const STAYS =
  '(?:(?:is|was|gets)\\s+held|holds?|held|stays?|stayed|stops?|stopped|remains?|remained)\\b'
const HELD_AT_THIRD = new RegExp(
  `\\brunner(?:\\s+(?:on|at|from)\\s+(?:third|3rd)(?:\\s+base)?)?\\s+${STAYS}(?!\\s+(?:at|on)\\s+(?:first|second|1st|2nd)\\b)|\\b${STAYS}(?:\\s+the\\s+runner)?\\s+(?:at|on)\\s+(?:third|3rd)\\b|(?:n[’']t|\\b(?:can)?not|\\bnever)\\s+score\\b|\\bno\\s+runs?\\b|\\b(?:nobody|no\\s+one)\\s+scor`,
  'i'
)

/**
 * The runner a phrase names: by where he stood, as the lead or trail runner,
 * or by the base he was going to, `safeAt` when the words say one. "The runner
 * at third" is the one who was there already when somebody was (`loaded`).
 */
function runnerNamed(
  phrase: string,
  loaded: boolean,
  safeAt = ''
): 'lead' | 'trail' | undefined {
  // Safe at first is the batter, and at home the runner from third.
  if (/^(?:first|1st|home|plate)$/i.test(safeAt)) return undefined
  if (/^lead/i.test(phrase)) return 'lead'
  if (/^trail/i.test(phrase)) return 'trail'
  const stood = /\b(?:on|from)\s+(\w+)/i.exec(phrase)?.[1]
  if (stood != null)
    return /^(?:first|1st)$/i.test(stood)
      ? 'trail'
      : /^(?:second|2nd)$/i.test(stood)
        ? 'lead'
        : undefined
  const to = `${phrase} at ${safeAt}`
  if (/\b(?:at|to)\s+(?:third|3rd)\b/i.test(to))
    return loaded && safeAt === '' ? undefined : 'lead'
  return /\b(?:at|to)\s+(?:second|2nd)\b/i.test(to) ? 'trail' : undefined
}

export function fiveFourWords(words: string, loaded: boolean): FiveFourWords {
  const said: FiveFourWords = {}
  const play = FIVE_FOUR.exec(words)
  const led = words.slice(0, play?.index ?? 0)
  const after = words.slice(led.length + (play?.[0].length ?? 0))
  const tried = play?.[1] != null || TRIED.test(led) || ATTEMPTED.test(led)
  const got = tried ? ONLY_GOT.exec(after)?.[1] : undefined
  if (got != null) {
    if (/^batter|\b(?:at|to)\s+(?:first|1st)\b/i.test(got))
      said.batterOnly = true
    else if (runnerNamed(got, false) === 'trail') {
      said.lead = 'safe'
      said.trail = 'out'
    } else if (!/\b(?:on|from)\s+(?:third|3rd)\b/i.test(got)) {
      said.lead = 'out'
      said.trail = 'safe'
    }
  }
  if (RELAY_LATE.test(after) || NOT_TURNED.test(after)) said.trail ??= 'safe'
  for (const pattern of [RUNNER_SAFE, PAIR_SAFE, SO_IS])
    for (const [, phrase, safeAt] of after.matchAll(pattern)) {
      const runner = runnerNamed(phrase, loaded, safeAt)
      if (runner != null) said[runner] = 'safe'
    }
  if (EVERYONE_SAFE.test(after)) said.lead = said.trail = 'safe'
  if (HELD_AT_THIRD.test(after) && !/\bthen\s+scores?\b/i.test(after))
    said.thirdHolds = true
  return said
}

/** Where a batter's words begin: "next batter", or his name (`names`, as patterns). */
const batterBegins = (names: readonly string[]): RegExp =>
  new RegExp(
    ['\\b(?:next|following)\\s+(?:batter|hitter)\\b', ...names].join('|'),
    'gi'
  )

/** Whether the words after a double play call a runner from third safe at home. */
export function safeAtHome(after: string): boolean {
  return [...after.matchAll(RUNNER_SAFE)].some(
    ([, phrase, safeAt]) =>
      /^(?:home|plate)$/i.test(safeAt ?? '') &&
      !/\b(?:on|from)\s+(?:first|second|1st|2nd)\b/i.test(phrase)
  )
}

/**
 * The words up to where a later batter's begin after a 5-4, else to the end of
 * the play's sentence.
 */
export function upToNextBatter(
  words: string,
  names: readonly string[]
): string {
  const play = FIVE_FOUR.exec(words)
  const end = play == null ? 0 : play.index + play[0].length
  const rest = words.slice(end)
  const next = rest.search(batterBegins(names))
  const cut = next < 0 ? rest.search(/[.;!?]\s+\w/) : next
  return cut < 0 ? words : words.slice(0, end + cut)
}

/** The words from where the 5-4's own batter's begin, else from its sentence. */
export function fromHisTurn(words: string, names: readonly string[]): string {
  const led = words.slice(0, FIVE_FOUR.exec(words)?.index ?? 0)
  const his =
    [...led.matchAll(batterBegins(names))].at(-1) ??
    [...led.matchAll(/[.;!?]\s/g)].at(-1)
  return words.slice(his?.index ?? 0)
}
