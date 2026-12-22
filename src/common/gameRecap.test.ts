import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  asGameRecap,
  asRecapDocument,
  MAX_RECAP_WORDS,
  type RecapDocument,
  recapPlay,
  type RecapSentence,
  recapWords,
  validateRecap
} from './gameRecap'

const sentence = (over: Partial<RecapSentence> = {}): RecapSentence => ({
  text: 'Aaron J doubled home a run.',
  kind: 'play',
  plays: [1],
  ...over
})
const recap = (over: Partial<RecapDocument> = {}): RecapDocument => ({
  headline: 'Harbor Hawks Edge Valley Pines',
  dateLine: 'April 18, 2026',
  paragraphs: [[sentence()]],
  ...over
})
const game = { dateLine: 'April 18, 2026', plays: new Set([0, 1, 2]) }

describe('gameRecap', function () {
  it('reads a recap, and refuses one that is misshapen or too large', function () {
    expect(asRecapDocument(recap())).deep.equals(recap())
    const long = 'word '.repeat(390)
    for (const [why, raw] of Object.entries({
      'no headline': recap({ headline: ' ' }),
      'a long headline': recap({ headline: 'x'.repeat(2001) }),
      'no paragraph': recap({ paragraphs: [] }),
      'an empty paragraph': recap({ paragraphs: [[sentence()], []] }),
      'too many paragraphs': recap({
        paragraphs: Array.from({ length: 31 }, () => [sentence()])
      }),
      'too many sentences': recap({
        paragraphs: [Array.from({ length: 101 }, () => sentence())]
      }),
      'too large a document': recap({
        paragraphs: [Array.from({ length: 30 }, () => sentence({ text: long }))]
      }),
      'too many plays': recap({
        paragraphs: [
          [sentence({ plays: Array.from({ length: 101 }, (_, i) => i) })]
        ]
      }),
      'a repeated play': recap({ paragraphs: [[sentence({ plays: [1, 1] })]] }),
      'a play below 0': recap({ paragraphs: [[sentence({ plays: [-1] })]] }),
      'half a play': recap({ paragraphs: [[sentence({ plays: [0.5] })]] }),
      'another kind': recap({
        paragraphs: [[sentence({ kind: 'quote' as 'play' })]]
      })
    }))
      expect(() => asRecapDocument(raw), why).throws()
  })

  it('takes a model’s recap only when it is plain, dated, bounded and about this game', function () {
    expect(validateRecap(recap(), game)).deep.equals(recap())
    // A score, a line and an apostrophe are plain text.
    const plain = recap({
      paragraphs: [
        [
          sentence({
            text: "The Hawks' 3-2 win: Aaron J went 2-for-3 (1 1/3)."
          })
        ]
      ]
    })
    expect(validateRecap(plain, game)).deep.equals(plain)
    expect(() =>
      validateRecap(recap({ dateLine: 'April 19, 2026' }), game)
    ).throws('another date')
    expect(() =>
      validateRecap(recap({ paragraphs: [[sentence({ plays: [3] })]] }), game)
    ).throws('unknown play')
    for (const text of [
      '**Aaron J** doubled.',
      '# The first',
      '- Aaron J doubled.',
      '[Aaron J](/x) doubled.',
      'See https://example.test now.',
      'See www.example.test now.',
      '<b>Aaron J</b> doubled.',
      'Aaron J `doubled`.',
      'Two\nlines.'
    ])
      expect(
        () =>
          validateRecap(recap({ paragraphs: [[sentence({ text })]] }), game),
        text
      ).throws('plain text')
    expect(() =>
      validateRecap(recap({ headline: '**Hawks Win**' }), game)
    ).throws('plain text')
  })

  it('counts the words of the paragraphs, and refuses more than the limit', function () {
    const words = (count: number): RecapDocument =>
      recap({
        paragraphs: [
          [sentence({ text: 'one two' })],
          [
            sentence({
              text: Array(count - 2)
                .fill('word')
                .join(' ')
            })
          ]
        ]
      })
    expect(recapWords(words(MAX_RECAP_WORDS))).equals(MAX_RECAP_WORDS)
    validateRecap(words(MAX_RECAP_WORDS), game)
    expect(() => validateRecap(words(MAX_RECAP_WORDS + 1), game)).throws(
      'too long'
    )
  })

  it('gives a play only for a sentence of kind play about exactly one', function () {
    expect(recapPlay(sentence())).equals(1)
    expect(recapPlay(sentence({ plays: [0] }))).equals(0)
    expect(recapPlay(sentence({ plays: [] }))).equals(null)
    expect(recapPlay(sentence({ plays: [1, 2] }))).equals(null)
    expect(recapPlay(sentence({ kind: 'summary' }))).equals(null)
    expect(recapPlay(sentence({ kind: 'totals' }))).equals(null)
  })

  it('reads an answer, whose document is there exactly when it is ready', function () {
    const clips = { 1: { videoId: 'vid_a', start: 3, end: 9.5 } }
    const ready = { status: 'ready', document: recap(), clips }
    expect(asGameRecap(ready)).deep.equals(ready)
    for (const status of ['absent', 'pending', 'failed']) {
      const answer = { status, document: null, clips: {} }
      expect(asGameRecap(answer)).deep.equals(answer)
      expect(() => asGameRecap({ ...answer, document: recap() })).throws()
    }
    expect(() => asGameRecap({ ...ready, document: null })).throws()
    for (const wrong of [
      null,
      [],
      { one: clips[1] },
      { 1: { ...clips[1], start: -1 } },
      { 1: { ...clips[1], end: 3 } },
      { 1: { ...clips[1], end: Infinity } },
      { 1: { ...clips[1], videoId: '' } }
    ])
      expect(
        () => asGameRecap({ ...ready, clips: wrong }),
        JSON.stringify(wrong)
      ).throws()
  })
})
