import { expect } from 'chai'
import { describe, it } from 'mocha'

import { type DraftPickOrder, teamOnTurn } from './leagueDrafts'

function turns(teams: string[], picks: number, order: DraftPickOrder): string {
  return Array.from({ length: picks }, (_, i) =>
    teamOnTurn(teams, i, order)
  ).join('')
}

describe('teamOnTurn', function () {
  it('runs every other snake round from the last team back to the first', function () {
    expect(turns(['1', '2', '3', '4'], 10, 'snake')).eq('1234432112')
    expect(turns(['A', 'B', 'C'], 9, 'snake')).eq('ABCCBAABC')
  })

  it('starts every round robin round with the first team', function () {
    expect(turns(['1', '2', '3', '4'], 10, 'round_robin')).eq('1234123412')
    expect(turns(['A', 'B', 'C'], 7, 'round_robin')).eq('ABCABCA')
  })

  it('gives every pick to a single team and none without teams', function () {
    expect(turns(['solo'], 3, 'snake')).eq('solosolosolo')
    expect(teamOnTurn<string>([], 0, 'snake')).eq(undefined)
    expect(teamOnTurn<string>([], 5, 'round_robin')).eq(undefined)
  })
})
