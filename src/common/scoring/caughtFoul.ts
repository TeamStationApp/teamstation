import { baseSaid, depthSaid } from './dictatedDepth'

/**
 * Words that name a part of the field a ball went to: a side, a gap, the
 * hole, a corner, up the middle, over second, a foul line. "Left fielder"
 * names a fielder and "line drive" how the ball travelled; "left" and
 * "right" are a side only where they name one — "to right", "shallow
 * left", "right field", "left center" — never "right back to the pitcher",
 * "right in front of the plate" or "the runner left early".
 */
export const PLACE_SAID =
  /\b(?:center|centre)\b(?![\s-]+field(?:er|ers)\b)|\b(?:to|into|down|toward|towards|through|short|shallow|deep|the|in|at|over|past)\s+(?:left|right)\b(?![\s-]+field(?:er|ers)\b)(?!\s+(?:back|in\s+front|behind|over|on\s+top|to|through|at|there|early|on\s+base)\b)|\b(?:left|right)[\s-]+(?:field|center|centre|side|line)\b(?!er)|\bcorners?\b|\bfoul\s+territory\b|\b(?:toward|towards|near)\s+the\s+(?:(?:left|right|first|third)[\s-](?:field|base)\s+)?line\b|\bmiddle\b|\bgaps?\b|\balley\b|\bhole\b|\bside\b|\bover\s+second\b|\b(?:down|along|on|up|hugging)\s+the\s+(?:(?:left|right|first|third)[\s-](?:field|base)\s+)?line\b|\bfoul\s+line\b/i
/**
 * Words with a place word in them that say nothing of where the ball went:
 * where the pitch crossed the plate, runners left on, the side retired.
 */
export const NOT_A_PLACE =
  /\bdown\s+the\s+middle\b|\bmiddle\s+of\s+the\s+plate\b|\b(?:inside|outside)\s+corner\b|\b(?:on|paints?|painted|nicks?|nicked)\s+the\s+(?:\w+\s+)?corner\b|\b(?:left|stranded)\s+on(?:\s+(?:base|first|second|third))\b|\bleft\s+(?:stranded|aboard)\b|\b(?:retire[sd]?|retiring|sits?|sat)\s+the\s+side\b|\bside\s+(?:is\s+)?retired\b|\bmiddle\s+of\s+the\s+(?:order|lineup|count|inning)\b/gi

/** Whether the words name a part of the field the ball went to. */
export function placeSaid(transcript: string): boolean {
  return PLACE_SAID.test(transcript.replace(NOT_A_PLACE, ' '))
}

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
export const FOUL_SIDE =
  /\bfoul(?:s|ed)?\b(?:(?:[\s-]+|,\s*(?=(?:caught|grabbed|snagged|taken)\b))(?!(?:and|but|while|as|then|he|she|they|runners?|man|guy|kid|girl|boy|tags?|tagged|tagging|goes|went|advances?|advanced|moves?|moved|runs?|ran|takes?|took|heads?|headed|scores?|scored|slides?|slid|sliding|throws?|thrown|safe)\b)[\w']+){0,4}?(?:[\s-]+|,\s*)(?:over (?:by|near)|to|at|near|by|down) (?:the )?(first|third)\b|\b(first|third) base (?:line|side)\b/i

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
