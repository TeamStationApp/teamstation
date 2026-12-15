import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  asDivisionPairs,
  higherHomeRunLimit,
  lowerHomeRunLimit,
  pairFor
} from './pairs'

const pair = {
  a: 'div-c',
  b: 'div-a',
  homeRuns: 'home',
  runLimit: { runs: 5 },
  exhibition: true
}

describe('division pairs', function () {
  it('keeps a valid pair, with a run limit or a choice', function () {
    expect(asDivisionPairs([pair])).deep.equals([pair])
    expect(
      asDivisionPairs([{ ...pair, homeRuns: 'choose', runLimit: 'choose' }])
    ).deep.equals([{ ...pair, homeRuns: 'choose', runLimit: 'choose' }])
  })

  it('reads a value that is not an array as no pairs', function () {
    for (const raw of [null, undefined, pair, 'div-a']) {
      expect(asDivisionPairs(raw), JSON.stringify(raw)).deep.equals([])
    }
  })

  it('drops an entry without two distinct division ids', function () {
    expect(
      asDivisionPairs([
        { ...pair, a: undefined },
        { ...pair, b: 7 },
        { ...pair, a: '' },
        { ...pair, b: 'div-c' }
      ])
    ).deep.equals([])
  })

  it('drops an entry that is not an object without throwing', function () {
    expect(asDivisionPairs([null, 7, 'x', ['div-a'], pair])).deep.equals([pair])
  })

  it('gives a bad field its default', function () {
    expect(
      asDivisionPairs([
        { a: 'div-c', b: 'div-a', homeRuns: 'most', runLimit: 'yes' },
        { a: 'div-c', b: 'div-b', runLimit: { runs: 0 }, exhibition: 'yes' },
        { a: 'div-c', b: 'div-d', runLimit: { runs: 2.5 } }
      ])
    ).deep.equals([
      {
        a: 'div-c',
        b: 'div-a',
        homeRuns: 'own',
        runLimit: 'off',
        exhibition: false
      },
      {
        a: 'div-c',
        b: 'div-b',
        homeRuns: 'own',
        runLimit: 'off',
        exhibition: false
      },
      {
        a: 'div-c',
        b: 'div-d',
        homeRuns: 'own',
        runLimit: 'off',
        exhibition: false
      }
    ])
  })

  it('keeps the last of two entries joining the same divisions', function () {
    const later = { ...pair, a: 'div-a', b: 'div-c', homeRuns: 'lower' }
    expect(asDivisionPairs([pair, later])).deep.equals([later])
  })

  it('finds the pair joining two divisions in either order', function () {
    const pairs = asDivisionPairs([pair, { ...pair, b: 'div-b' }])
    expect(pairFor(pairs, 'div-c', 'div-a')).deep.equals(pair)
    expect(pairFor(pairs, 'div-a', 'div-c')).deep.equals(pair)
    expect(pairFor(pairs, 'div-c', 'div-c')).equals(null)
    expect(pairFor(pairs, 'div-a', 'div-b')).equals(null)
    expect(pairFor(pairs, null, 'div-a')).equals(null)
    expect(pairFor(pairs, 'div-c', undefined)).equals(null)
  })

  it('compares home-run limits, a null limit being unlimited', function () {
    const cases: Array<
      [number | null, number | null, number | null, number | null]
    > = [
      [1, 5, 1, 5],
      [5, 1, 1, 5],
      [null, 3, 3, null],
      [3, null, 3, null],
      [null, null, null, null],
      [0, 0, 0, 0]
    ]
    for (const [x, y, lower, higher] of cases) {
      expect(lowerHomeRunLimit(x, y), `lower ${x} ${y}`).equals(lower)
      expect(higherHomeRunLimit(x, y), `higher ${x} ${y}`).equals(higher)
    }
  })
})
