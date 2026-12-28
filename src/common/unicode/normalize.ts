import { COMBINING_CLASSES, DECOMPOSITIONS } from './normalizeTables'

/*
 * Unicode's NFC and NFD from this repository's own tables, for text whose
 * bytes must be the same on every device. An engine's `normalize` follows the
 * Unicode version it was built with, and Hermes uses the phone's library, so
 * two devices can give one string two forms. Nothing here calls the engine's.
 *
 * The algorithm is that of Unicode Standard Annex #15. A lone surrogate, and
 * a character the tables' version does not assign, is kept as it is, with
 * combining class 0.
 */

// Hangul syllables are worked out by arithmetic (the Unicode Standard, 3.12).
const HANGUL_BASE = 0xac00
const LEAD_BASE = 0x1100
const VOWEL_BASE = 0x1161
const TRAIL_BASE = 0x11a7
const LEAD_COUNT = 19
const VOWEL_COUNT = 21
const TRAIL_COUNT = 28
const HANGUL_COUNT = LEAD_COUNT * VOWEL_COUNT * TRAIL_COUNT

interface Tables {
  /** Each character's full decomposition. */
  decompositions: Map<number, number[]>
  /** The character a pair composes to, by its first and then its second. */
  compositions: Map<number, Map<number, number>>
  /** The combining classes other than 0. */
  classes: Map<number, number>
}

const base36 = (text: string): number => parseInt(text, 36)

function readTables(): Tables {
  const decompositions = new Map<number, number[]>()
  const compositions = new Map<number, Map<number, number>>()
  let code = 0
  for (const entry of DECOMPOSITIONS.split(' ')) {
    const composes = !entry.endsWith('!')
    const [gap, ...parts] = entry.replace('!', '').split(',').map(base36)
    code += gap
    decompositions.set(code, parts)
    if (!composes || parts.length !== 2) continue
    const [first, second] = parts
    const seconds = compositions.get(first) ?? new Map<number, number>()
    seconds.set(second, code)
    compositions.set(first, seconds)
  }
  // The file gives one step at a time: follow each to its end.
  const full = (character: number): number[] =>
    decompositions.get(character)?.flatMap(full) ?? [character]
  for (const character of decompositions.keys())
    decompositions.set(character, full(character))

  const classes = new Map<number, number>()
  let end = 0
  for (const run of COMBINING_CLASSES.split(' ')) {
    const [gap, length, combiningClass] = run.split(',').map(base36)
    const start = end + gap
    end = start + length
    for (let c = start; c < end; c++) classes.set(c, combiningClass)
  }
  return { decompositions, compositions, classes }
}

let loaded: Tables | undefined
/** Built by the first text that is not ASCII. */
function tables(): Tables {
  loaded ??= readTables()
  return loaded
}

function isAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++)
    if (text.charCodeAt(i) > 0x7f) return false
  return true
}

/** The text's code points decomposed, with each run of marks in class order. */
function decompose(
  text: string,
  { decompositions, classes }: Tables
): number[] {
  const out: number[] = []
  let marks: number[] = []
  const classOf = (code: number): number => classes.get(code) ?? 0
  const endMarks = (): void => {
    // A stable sort: marks of one class keep their order.
    if (marks.length > 1) marks.sort((a, b) => classOf(a) - classOf(b))
    for (const mark of marks) out.push(mark)
    marks = []
  }
  const add = (code: number): void => {
    if (classes.has(code)) marks.push(code)
    else {
      endMarks()
      out.push(code)
    }
  }
  for (const character of text) {
    const code = character.codePointAt(0)!
    const syllable = code - HANGUL_BASE
    if (syllable >= 0 && syllable < HANGUL_COUNT) {
      const vowels = Math.floor(syllable / TRAIL_COUNT)
      add(LEAD_BASE + Math.floor(vowels / VOWEL_COUNT))
      add(VOWEL_BASE + (vowels % VOWEL_COUNT))
      const trail = syllable % TRAIL_COUNT
      if (trail !== 0) add(TRAIL_BASE + trail)
    } else for (const part of decompositions.get(code) ?? [code]) add(part)
  }
  endMarks()
  return out
}

/** The character two compose to, if any. */
function pairOf(
  first: number,
  second: number,
  { compositions }: Tables
): number | undefined {
  const lead = first - LEAD_BASE
  const vowel = second - VOWEL_BASE
  if (lead >= 0 && lead < LEAD_COUNT && vowel >= 0 && vowel < VOWEL_COUNT)
    return HANGUL_BASE + (lead * VOWEL_COUNT + vowel) * TRAIL_COUNT
  const syllable = first - HANGUL_BASE
  const trail = second - TRAIL_BASE
  if (
    syllable >= 0 &&
    syllable < HANGUL_COUNT &&
    syllable % TRAIL_COUNT === 0 &&
    trail > 0 &&
    trail < TRAIL_COUNT
  )
    return first + trail
  return compositions.get(first)?.get(second)
}

/** Decomposed code points, composed again where nothing blocks a pair. */
function compose(codes: number[], unicode: Tables): number[] {
  const out: number[] = []
  // The last character of class 0, which later ones may compose with.
  let starter = -1
  let lastClass = 0
  for (const code of codes) {
    const combiningClass = unicode.classes.get(code) ?? 0
    const adjacent = starter === out.length - 1
    if (starter >= 0 && (adjacent || lastClass < combiningClass)) {
      const pair = pairOf(out[starter], code, unicode)
      if (pair != null) {
        out[starter] = pair
        continue
      }
    }
    if (combiningClass === 0) starter = out.length
    lastClass = combiningClass
    out.push(code)
  }
  return out
}

function textOf(codes: number[]): string {
  let text = ''
  for (const code of codes) text += String.fromCodePoint(code)
  return text
}

/** The text's NFD form in Unicode 18.0, the same on every engine. */
export function nfd(text: string): string {
  return isAscii(text) ? text : textOf(decompose(text, tables()))
}

/** The text's NFC form in Unicode 18.0, the same on every engine. */
export function nfc(text: string): string {
  if (isAscii(text)) return text
  const unicode = tables()
  return textOf(compose(decompose(text, unicode), unicode))
}
