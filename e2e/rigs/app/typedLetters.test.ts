import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { Node } from './keyboardDock'
import type { Picture } from './pageKeyboard'
import {
  countRounds,
  expectAllKept,
  gapsBetween,
  keyPlaces,
  keysOf,
  mixOf,
  partly,
  pictureAt,
  type Round,
  roundsReport,
  sharesAcross,
  topsOf
} from './typedLetters'

const box = (x: number, y: number, width = 33): Node['bounds'] => ({
  x,
  y,
  width,
  height: 42
})

/** A phone's page with a keyboard whose keys are `letters`, in rows of ten. */
function phone(letters: string): Node[] {
  return [
    { type: 'Application', bounds: { x: 0, y: 0, width: 393, height: 852 } },
    // A page's own single letters and digits, above the keyboard.
    { type: 'StaticText', text: 'a', bounds: box(20, 300, 12) },
    { type: 'StaticText', text: '4', bounds: box(60, 300, 12) },
    {
      type: 'inputView',
      bounds: { x: 0, y: 540, width: 393, height: 312 }
    },
    ...Array.from(letters, (letter, n) => ({
      type: 'Key',
      text: letter,
      bounds: box((n % 10) * 39, 560 + Math.floor(n / 10) * 54)
    })),
    { type: 'Key', text: 'shift', bounds: box(0, 700, 45) },
    { type: 'Key', text: 'x', bounds: box(100, 760, 190) },
    { type: 'Key', text: 'z' }
  ]
}

const ALL = 'QWERTYUIOPASDFGHJKLZXCVBNM1234567890'

/** `height` rows of ground, with a mark a row for each of `text`'s letters. */
function drawn(
  text: string,
  { at = 0, top = 4, height = 60, share = 1, level = 240, columns = 3 } = {}
): Picture {
  const picture: Picture = {
    at,
    columns: Array.from({ length: columns }, () =>
      new Uint8Array(height).fill(level)
    )
  }
  Array.from(text).forEach((letter, n) => {
    const code = letter.charCodeAt(0)
    picture.columns.forEach((column, i) => {
      if (((code >> i) & 1) === 1) column[top + n] = level - 200 * share
    })
  })
  return picture
}

/** Two pictures of one ground drawn over each other, each at its share. */
function over(a: Picture, b: Picture, level = 240): Picture {
  return {
    at: a.at,
    columns: a.columns.map((column, i) =>
      column.map((v, y) => v + b.columns[i][y] - level)
    )
  }
}

describe('letters typed into a field that has just opened', function () {
  it('R1 finds one place for each letter and digit key of an iPhone, and names one that is missing', function () {
    const places = keyPlaces(phone(ALL))
    expect([...places.keys()].sort().join('')).equals(
      '0123456789abcdefghijklmnopqrstuvwxyz'
    )
    // The keys, not the page's own letters, nor a wide or a nameless one.
    expect(places.get('a')).deep.equals(box(0, 614))
    expect(places.get('4')).deep.equals(box(9 * 39, 668))
    expect(places.get('x')).deep.equals(box(0, 668))
    expect(keysOf(places, 'Qw4')).deep.equals([
      places.get('q'),
      places.get('w'),
      places.get('4')
    ])
    const letters = keyPlaces(phone('qwe'))
    expect(() => keysOf(letters, 'We4')).throws('no key "4"')
    // By its id, where a key has no text.
    const byId = phone('q').map(({ text, ...node }) => ({ ...node, id: text }))
    expect([...keyPlaces(byId).keys()]).deep.equals(['q'])
  })

  const kept: Round = { typed: 'Navyb', saved: 'Navyb', ms: 26000 }
  const lost: Round = { typed: 'Hatsd', saved: 'atsd', ms: 25000 }
  const gone: Round = { typed: 'Limeg', saved: null, ms: 24000 }
  const broke: Round = {
    typed: 'Keysc',
    saved: null,
    ms: 9000,
    broken: 'no keyboard'
  }

  it('R2 lists what each round typed and saved, and counts kept and lost', function () {
    expect(roundsReport([kept, lost, gone])).equals(
      [
        'ROUND 1 typed=Navyb KEPT saved="Navyb" 26000ms',
        'ROUND 2 typed=Hatsd LOST saved="atsd" 25000ms',
        'ROUND 3 typed=Limeg LOST saved=null 24000ms',
        '1 kept, 2 lost, 0 broken',
        ''
      ].join('\n')
    )
    expect(() => {
      expectAllKept([kept, lost], 2)
    }).throws('1 kept, 1 lost, 0 broken')
    expectAllKept([kept, kept], 2)
  })

  it('R3 counts a round whose steps broke as neither, and fails the run', function () {
    expect(countRounds([kept, broke])).deep.equals({
      kept: 1,
      lost: 0,
      broken: 1
    })
    expect(roundsReport([broke])).contains('BROKEN no keyboard')
    expect(() => {
      expectAllKept([kept, broke], 2)
    }).throws('1 kept, 0 lost, 1 broken')
    // Nor does a run that stopped early pass.
    expect(() => {
      expectAllKept([kept], 2)
    }).throws('of 2 rounds')
  })

  it('R4 reads how much of each text a cross-fade shows, on a dimmed page too', function () {
    const rows = { top: 0, bottom: 60 }
    const old = drawn('navy field')
    const next = drawn('gate by the plate', { top: 9 })
    const read = (frame: Picture): string => {
      const { old: a, next: b } = mixOf(frame, old, next, rows)
      return `${Math.abs(a).toFixed(1)} ${Math.abs(b).toFixed(1)}`
    }
    expect(read(old)).equals('1.0 0.0')
    expect(read(next)).equals('0.0 1.0')
    const both = over(
      drawn('navy field', { share: 0.3 }),
      drawn('gate by the plate', { top: 9, share: 0.6 })
    )
    expect(read(both)).equals('0.3 0.6')
    const dim = { level: 220, share: 0.5 }
    expect(read(drawn('navy field', dim))).equals('0.5 0.0')
    expect([0, 0.05, 0.3, 0.9, 1].map(partly)).deep.equals([
      false,
      false,
      true,
      true,
      false
    ])
    expect(() => mixOf(old, old, old, rows)).throws('look the same')
    expect(() => mixOf(old, old, drawn(''), rows)).throws('shows nothing')
  })

  it('R5 follows a row by its look, and none where it is not', function () {
    const film = [4, 4, 19, 30].map((top, n) =>
      drawn('plate', { top, at: n / 10 })
    )
    const rows = { top: 2, bottom: 12 }
    const within = { top: 0, bottom: 60 }
    const tops = topsOf(
      [...film, drawn(''), drawn('mound', { top: 20 })],
      film[0],
      rows,
      within
    )
    expect(tops).deep.equals([2, 2, 17, 28, undefined, undefined])
    // The whole page darker, as under a sheet.
    const dark = drawn('plate', { top: 9, level: 210 })
    expect(topsOf([dark], film[0], rows, within)).deep.equals([7])
    expect(gapsBetween([1, undefined, 3, 4], [11, 12, undefined, 20])).eql([
      10, 16
    ])
  })

  it('R6 takes the picture on show at a time, and columns across a cell', function () {
    const film = [0.5, 1, 3].map(at => drawn('a', { at }))
    expect([0, 1, 2.9, 9].map(at => pictureAt(film, at).at)).deep.equals([
      0.5, 1, 1, 3
    ])
    const screen = { x: 0, y: 0, width: 400, height: 800 }
    expect(
      sharesAcross({ x: 100, y: 0, width: 200, height: 48 }, screen, 2)
    ).deep.equals([0.375, 0.625])
  })
})
