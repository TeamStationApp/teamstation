import { expect } from 'chai'
import { describe, it } from 'mocha'

import { refusingSource, withSecureSource } from '../../test/secureSource'
import { SecureRandomUnavailable } from '../secureRandom'
import { authoredScoringMutation } from './authoredMutation'
import { asScoringMutation, compareScoringMutations } from './scoringMutation'

describe('the identity of a new scoring change', () => {
  it('is a count and sixteen bytes of the secure source', async () => {
    const made = await withSecureSource(
      piece => piece.fill(0xab),
      () => authoredScoringMutation(1000)
    )
    expect(made).to.include({ at: 1000, revision: 0, frontier: 0 })
    expect(made.id).matches(/^\d{16}-(ab){16}$/)
    expect(asScoringMutation(made)).deep.equals(made)
  })

  it('differs for two in one millisecond, the later one ordered last', () => {
    const a = authoredScoringMutation(1000)
    const b = authoredScoringMutation(1000)
    expect(a.at).equals(b.at)
    expect(a.id).not.equals(b.id)
    expect(a.id.split('-')[1]).not.equals(b.id.split('-')[1])
    expect(compareScoringMutations(a, b)).below(0)
  })

  it('is not made without a secure source', async () => {
    for (const source of [undefined, refusingSource])
      await withSecureSource(source, () => {
        expect(() => authoredScoringMutation(1000)).throws(
          SecureRandomUnavailable
        )
      })
  })

  it('compares with one an earlier version stored by time, then by id', () => {
    const made = authoredScoringMutation(1000)
    const stored = {
      at: 1000,
      id: `${'0'.repeat(16)}-${'f'.repeat(32)}`,
      revision: 0,
      frontier: 0
    }
    expect(asScoringMutation(stored)).deep.equals(stored)
    expect(compareScoringMutations(stored, made)).below(0)
    expect(compareScoringMutations({ ...stored, at: 1001 }, made)).above(0)
  })
})
