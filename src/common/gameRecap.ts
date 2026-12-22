import { asArray, asNumber, asObject, asString } from 'cleaners'

import { asLiteral } from './asLiteral'

/** One sentence of a recap, with the plays it tells of. */
export interface RecapSentence {
  text: string
  /** `totals` is a statistic, `summary` several plays, `play` just one. */
  kind: 'play' | 'summary' | 'totals'
  /** Those plays' numbers, their `atBatIndex`. */
  plays: number[]
}

/** A written recap, in the order it is read. */
export interface RecapDocument {
  headline: string
  dateLine: string
  paragraphs: RecapSentence[][]
}

/** Where a play is in a recording, in seconds. */
export interface RecapClip {
  videoId: string
  start: number
  end: number
}

/** What a game's recap is answered as. */
export interface GameRecap {
  status: 'absent' | 'pending' | 'failed' | 'ready'
  /** Null unless `ready`. */
  document: RecapDocument | null
  /** By play number, for the plays that are on video. */
  clips: Record<string, RecapClip>
}

/** The most words the paragraphs of a new recap may hold. */
export const MAX_RECAP_WORDS = 400

const MAX_TEXT = 2000
const MAX_DOCUMENT = 40000
const MAX_PARAGRAPHS = 30
const MAX_SENTENCES = 100
const MAX_PLAYS = 100

/** Markup, a link or a control character: nothing a sentence is written with. */
const NOT_PLAIN =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u001f\u007f]|\*\*|__|`|\]\(|https?:\/\/|\bwww\.|<\/?[a-z][^>]*>|^(?:#{1,6}|[-*>])\s/i

const asText = (raw: unknown): string => {
  const value = asString(raw).trim()
  if (value === '' || value.length > MAX_TEXT)
    throw new TypeError('Expected a sentence of bounded length')
  return value
}

const asDocumentShape = asObject({
  headline: asText,
  dateLine: asText,
  paragraphs: asArray(
    asArray(
      asObject({
        text: asText,
        kind: asLiteral('play', 'summary', 'totals'),
        plays: asArray(asNumber)
      })
    )
  )
})

/** A recap of bounded size, whose sentences name each play once. */
export function asRecapDocument(raw: unknown): RecapDocument {
  const value = asDocumentShape(raw)
  const { paragraphs } = value
  const sentences = paragraphs.flat()
  if (paragraphs.length === 0 || paragraphs.some(each => each.length === 0))
    throw new TypeError('A recap has no empty paragraph')
  if (
    paragraphs.length > MAX_PARAGRAPHS ||
    sentences.length > MAX_SENTENCES ||
    JSON.stringify(value).length > MAX_DOCUMENT
  )
    throw new TypeError('The recap is too large')
  for (const { plays } of sentences)
    if (
      plays.length > MAX_PLAYS ||
      plays.some(play => !Number.isInteger(play) || play < 0) ||
      new Set(plays).size !== plays.length
    )
      throw new TypeError('A sentence names its plays wrongly')
  return value
}

/** The words of a recap's paragraphs. */
export function recapWords(recap: RecapDocument): number {
  return recap.paragraphs
    .flat()
    .reduce((sum, { text }) => sum + text.split(/\s+/).length, 0)
}

/**
 * What a model wrote, taken as a recap of the game it was given: plain text
 * of at most `MAX_RECAP_WORDS`, dated as it was told to be, naming only plays
 * the game has. Throws, saying which of these it is not, never its text.
 */
export function validateRecap(
  raw: unknown,
  game: { dateLine: string; plays: ReadonlySet<number> }
): RecapDocument {
  const value = asRecapDocument(raw)
  const sentences = value.paragraphs.flat()
  if (value.dateLine !== game.dateLine)
    throw new TypeError('The recap has another date')
  if (
    [value.headline, ...sentences.map(({ text }) => text)].some(text =>
      NOT_PLAIN.test(text)
    )
  )
    throw new TypeError('The recap is not plain text')
  if (sentences.some(({ plays }) => plays.some(play => !game.plays.has(play))))
    throw new TypeError('The recap names an unknown play')
  if (recapWords(value) > MAX_RECAP_WORDS)
    throw new TypeError('The recap is too long')
  return value
}

/** The play a sentence can show: only one about exactly one play has one. */
export function recapPlay(sentence: RecapSentence): number | null {
  return sentence.kind === 'play' && sentence.plays.length === 1
    ? sentence.plays[0]
    : null
}

const asClip = asObject({
  videoId: asText,
  start: asNumber,
  end: asNumber
})

function asClips(raw: unknown): Record<string, RecapClip> {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw))
    throw new TypeError('Expected clips by play number')
  const clips: Record<string, RecapClip> = {}
  for (const [play, value] of Object.entries(raw)) {
    const clip = asClip(value)
    if (
      !/^\d+$/.test(play) ||
      !Number.isFinite(clip.start) ||
      !Number.isFinite(clip.end) ||
      clip.start < 0 ||
      clip.end <= clip.start
    )
      throw new TypeError('Expected a clip of a play')
    clips[play] = clip
  }
  return clips
}

const asGameRecapShape = asObject({
  status: asLiteral('absent', 'pending', 'failed', 'ready'),
  document: (raw: unknown): RecapDocument | null =>
    raw === null ? null : asRecapDocument(raw),
  clips: asClips
})

export function asGameRecap(raw: unknown): GameRecap {
  const value = asGameRecapShape(raw)
  if ((value.status === 'ready') !== (value.document != null))
    throw new TypeError('Only a ready recap has a document')
  return value
}
