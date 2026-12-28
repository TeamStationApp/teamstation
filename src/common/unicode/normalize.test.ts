import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { withoutEngineNormalize } from '../../test/engineNormalize'
import { nfc, nfd } from './normalize'
import { COMBINING_CLASSES, DECOMPOSITIONS } from './normalizeTables'

const {
  unicodeTables
}: {
  unicodeTables: (
    unicodeData: string,
    compositionExclusions: string
  ) => { decompositions: string; classes: string }
} = require('../../../scripts/unicodeTables.mjs')

/** Unicode's own test file: each line's source, NFC, NFD, NFKC and NFKD. */
const lines = gunzipSync(
  readFileSync(
    join(__dirname, '../../test/unicode/NormalizationTest-18.0.0.txt.gz')
  )
)
  .toString('utf8')
  .split('\n')
const part1 = lines.findIndex(line => line.startsWith('@Part1'))
const part2 = lines.findIndex(line => line.startsWith('@Part2'))
const isCase = (line: string): boolean => /^[0-9A-F]/.test(line)
const columnsOf = (line: string): string[] =>
  line
    .split(';')
    .slice(0, 5)
    .map(column =>
      String.fromCodePoint(
        ...column.split(' ').map(code => Number.parseInt(code, 16))
      )
    )

/** The lines that break a rule of the file's own header. */
function failingLines(): string[] {
  return lines.filter(isCase).filter(line => {
    const [source, composed, decomposed, kComposed, kDecomposed] =
      columnsOf(line)
    return !(
      [source, composed, decomposed].every(
        text => nfc(text) === composed && nfd(text) === decomposed
      ) &&
      [kComposed, kDecomposed].every(
        text => nfc(text) === kComposed && nfd(text) === kDecomposed
      )
    )
  })
}

/** The code points a form changes though the file's part 1 lists none for them. */
function changedUnlisted(): string[] {
  const listed = new Set(
    lines
      .slice(part1, part2)
      .filter(isCase)
      .map(line => columnsOf(line)[0].codePointAt(0)!)
  )
  const changed: string[] = []
  for (let code = 0; code <= 0x10ffff; code++) {
    if (listed.has(code)) continue
    const text = String.fromCodePoint(code)
    if (nfc(text) !== text || nfd(text) !== text)
      changed.push(code.toString(16))
  }
  return changed
}

describe('Unicode 18.0 normalization from fixed tables', () => {
  it("passes every line of Unicode's normalization test file", () => {
    expect(lines.filter(isCase)).length(20171)
    expect(failingLines()).deep.equals([])
  })

  it('leaves every character the file does not list as it is', () => {
    expect(part1).greaterThan(0)
    expect(part2).greaterThan(part1)
    expect(changedUnlisted()).deep.equals([])
  })

  it("passes both with the engine's own normalize throwing", async () => {
    await withoutEngineNormalize(() => {
      expect(() => 'a'.normalize('NFC')).throws('was called')
      expect(failingLines()).deep.equals([])
      expect(changedUnlisted()).deep.equals([])
    })
    expect('e\u0301'.normalize('NFC')).equals('\u00e9')
  })

  it('keeps lone surrogates and unassigned characters, with class 0', () => {
    // U+0378 is not assigned. Marks on either side do not cross one.
    for (const kept of ['\ud83d', '\ude00', '\u0378', '\u{e0fff}']) {
      const text = `a\u0301${kept}\u0323\u0301`
      expect(nfc(text)).equals(`\u00e1${kept}\u0323\u0301`)
      expect(nfd(text)).equals(text)
    }
  })

  it('gives ASCII and empty text back', () => {
    for (const text of ['', 'abc XYZ 019 ~\u007f']) {
      expect(nfc(text)).equals(text)
      expect(nfd(text)).equals(text)
    }
  })

  it('holds the tables passwords were first hashed with', () => {
    const digest = (text: string): string =>
      createHash('sha256').update(text).digest('hex')
    const reason =
      'The tables never change: a changed one gives stored passwords other bytes'
    expect(digest(DECOMPOSITIONS), reason).equals(
      '801729409670112f927cd54ae44dcaee95dd2cb4e1bb3ae8cb4f4ee1050cb5fb'
    )
    expect(digest(COMBINING_CLASSES), reason).equals(
      '3cfa9c0bcf6d5045181e3e9259c1acd94a5231243c74024ed7fb5208148c2476'
    )
  })
})

describe("the tables' generator", () => {
  it('writes gaps, parts, classes and which pairs never compose', () => {
    const { decompositions, classes } = unicodeTables(
      [
        '0041;LATIN CAPITAL LETTER A;Lu;0;L;;;;;N;;;;0061;',
        '00A8;DIAERESIS;Sk;0;ON;<compat> 0020 0308;;;;N;SPACING DIAERESIS;;;;',
        '00C0;LATIN CAPITAL LETTER A WITH GRAVE;Lu;0;L;0041 0300;;;;N;;;;00E0;',
        '0300;COMBINING GRAVE ACCENT;Mn;230;NSM;;;;;N;;;;;',
        '0301;COMBINING ACUTE ACCENT;Mn;230;NSM;;;;;N;;;;;',
        '0308;COMBINING DIAERESIS;Mn;230;NSM;;;;;N;;;;;',
        '0344;COMBINING GREEK DIALYTIKA TONOS;Mn;230;NSM;0308 0301;;;;N;;;;;',
        '0345;COMBINING GREEK YPOGEGRAMMENI;Mn;240;NSM;;;;;N;;;0399;;0399',
        '0915;DEVANAGARI LETTER KA;Lo;0;L;;;;;N;;;;;',
        '093C;DEVANAGARI SIGN NUKTA;Mn;7;NSM;;;;;N;;;;;',
        '0958;DEVANAGARI LETTER QA;Lo;0;L;0915 093C;;;;N;;;;;',
        '212B;ANGSTROM SIGN;Lu;0;L;00C5;;;;N;ANGSTROM UNIT;;;00E5;',
        ''
      ].join('\n'),
      '# A comment\n\n0958    #  DEVANAGARI LETTER QA\n# 2126  OHM SIGN\n'
    )
    expect(decompositions).equals('5c,1t,lc hw,lk,ld! 178,1sl,1to! 4pf,5h')
    expect(classes).equals('lc,2,6e 6,1,6e 1n,1,6e 0,1,6o 16e,1,7')
  })
})
