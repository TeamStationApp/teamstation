import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  asLineup,
  type Lineup,
  type LineupPerson,
  SELF_PITCHER
} from '../../common/scoring/lineupHistory'
import { type Position, POSITIONS } from '../../common/scoring/state'
import { defaultOf, storedLineupOf } from './teamLineups'

const NINE = [...POSITIONS].sort()
const person = (gumboId: number | null, name: string): LineupPerson => ({
  gumboId,
  name,
  jersey: String(gumboId ?? '')
})
const empty = Object.fromEntries(
  POSITIONS.map(position => [position, null])
) as Record<Position, LineupPerson | null>
const baseball: Lineup = {
  batters: [person(1, 'Ann'), person(null, 'Guest')],
  defense: { ...empty, P: person(1, 'Ann'), C: person(null, 'Guest') }
}

describe('a team’s stored default lineup', function () {
  it('reads a stored baseball default with exactly the nine positions', function () {
    const stored = {
      lineup: storedLineupOf(baseball),
      fromGameId: 'g1',
      setAt: '2026-12-01T00:00:00.000Z'
    }
    const read = defaultOf(JSON.parse(JSON.stringify(stored)))
    expect(Object.keys(read!.lineup!.defense).sort()).deep.equals(NINE)
    expect(read!.lineup!.defense.C).deep.equals({
      gumboId: null,
      name: 'Guest',
      jersey: ''
    })
  })

  it('stores a baseball lineup with exactly the nine positions', function () {
    const stored = storedLineupOf(
      asLineup(JSON.parse(JSON.stringify(baseball)))
    )
    expect(Object.keys(stored.defense).sort()).deep.equals(NINE)
    expect(stored.defense.P).deep.equals({ gumboId: 1, jersey: '1' })
  })

  it('writes no key for a position the lineup holds as undefined, and keeps a softball SF', function () {
    const undefinedSF = storedLineupOf({
      ...baseball,
      defense: { ...baseball.defense, SF: undefined }
    })
    expect(undefinedSF.defense).not.have.property('SF')
    expect(Object.keys(undefinedSF.defense).sort()).deep.equals(NINE)
    const softball = storedLineupOf({
      ...baseball,
      defense: { ...baseball.defense, SF: person(2, 'Bo') }
    })
    expect(softball.defense.SF).deep.equals({ gumboId: 2, jersey: '2' })
  })
  it('leaves a game’s empty spots out of the team’s default', function () {
    const stored = storedLineupOf({
      ...baseball,
      batters: [
        person(1, 'Ann'),
        { gumboId: null, name: '', jersey: '', empty: true },
        person(null, 'Guest')
      ]
    })
    expect(stored.batters).deep.equals([
      { gumboId: 1, jersey: '1' },
      { gumboId: null, name: 'Guest', jersey: '' }
    ])
  })

  it('leaves nobody at P for a team that pitched to itself', function () {
    const stored = storedLineupOf({
      ...baseball,
      defense: { ...baseball.defense, P: { ...SELF_PITCHER } }
    })
    expect(stored.defense.P).equals(null)
    expect(stored.defense.C).deep.equals({
      gumboId: null,
      name: 'Guest',
      jersey: ''
    })
    expect(Object.keys(stored.defense).sort()).deep.equals(NINE)
    // A made-up pitcher of any other name is somebody.
    expect(
      storedLineupOf({
        ...baseball,
        defense: { ...baseball.defense, P: person(null, 'Guest') }
      }).defense.P
    ).deep.equals({ gumboId: null, name: 'Guest', jersey: '' })
  })
})
