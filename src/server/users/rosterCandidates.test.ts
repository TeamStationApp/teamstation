import { expect } from 'chai'
import { describe, it } from 'mocha'

import { shownMatches, shownMatchWords } from './rosterCandidates'

describe('shownMatches', function () {
  // Manny Machado, shown to a reader who does not read him in full.
  const manny = { first_name: 'Manny', last_name: 'Machado' }

  it('finds him by words each starting a word of his shown name', function () {
    expect(shownMatches(['manny', 'm'], 'Manny M.', manny)).equals(true)
    expect(shownMatches(['m', 'manny'], 'Manny M.', manny)).equals(true)
  })

  it('gives each typed word a shown word of its own: "ma man" does not find "Manny M."', function () {
    // "ma" and "man" both start manny; the surname the reader does not see
    // confirms neither.
    expect(shownMatches(['ma', 'man'], 'Manny M.', manny)).equals(false)
  })

  it('finds him by his stored first and last names typed whole', function () {
    expect(shownMatches(['manny', 'machado'], 'M M', manny)).equals(true)
    expect(shownMatches(['machado', 'manny'], 'M M', manny)).equals(true)
  })

  it('gives each word beside his typed names a word of its own', function () {
    // "mach" starts machado, which "machado" has already.
    expect(shownMatches(['manny', 'machado', 'mach'], 'M M', manny)).equals(
      false
    )
  })

  it('finds a hyphenated surname by its words typed whole, not by half of it', function () {
    const stored = { first_name: 'Isiah', last_name: 'Kiner-Falefa' }
    expect(shownMatches(['kiner', 'falefa', 'isiah'], 'I K', stored)).equals(
      true
    )
    expect(shownMatches(['kiner', 'isiah'], 'I K', stored)).equals(false)
  })
})

describe('shownMatchWords', function () {
  const manny = { first_name: 'Manny', last_name: 'Machado' }

  it('names the shown words that found him', function () {
    expect(shownMatchWords(['manny', 'm'], 'Manny M.', manny)).deep.equals([
      'manny',
      'm'
    ])
  })

  it('names his stored first and last names, typed whole, and the shown words beside them', function () {
    expect(shownMatchWords(['machado', 'manny'], 'M M', manny)).deep.equals([
      'manny',
      'machado'
    ])
    expect(
      shownMatchWords(['manny', 'machado'], 'Manny M. (3B)', manny)
    ).deep.equals(['manny', 'machado', '3b'])
  })

  it('names nothing when the typed words do not find him', function () {
    expect(shownMatchWords(['ma', 'man'], 'Manny M.', manny)).equals(null)
  })
})
