import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  asForfeitAnswer,
  asOfficialResult,
  checkForfeitBody,
  officialOutcome,
  type OfficialResult
} from './officialResult'
import { asPublicGame } from './publicGroups'

const forfeit: OfficialResult = {
  kind: 'forfeit',
  forfeitingTeamId: 'tem_away',
  homeScore: 7,
  awayScore: 0,
  doubleForfeit: null
}
const double = (doubleForfeit: 'lossForBoth' | 'noResult'): OfficialResult => ({
  kind: 'doubleForfeit',
  forfeitingTeamId: null,
  homeScore: 0,
  awayScore: 0,
  doubleForfeit
})

describe('an official result', function () {
  it('reads a forfeit and a double forfeit, and nothing it cannot read', function () {
    expect(asOfficialResult(forfeit)).deep.equals(forfeit)
    expect(asOfficialResult(double('noResult'))).deep.equals(double('noResult'))
    // A double forfeit whose way of counting is unknown counts as Baseball's.
    expect(
      asOfficialResult({ ...double('noResult'), doubleForfeit: undefined })
    ).deep.equals(double('lossForBoth'))
    for (const raw of [
      null,
      undefined,
      'forfeit',
      [],
      { ...forfeit, kind: 'walkover' },
      { ...forfeit, homeScore: undefined },
      { ...forfeit, awayScore: -1 },
      { ...forfeit, homeScore: 1.5 },
      { ...forfeit, forfeitingTeamId: '' },
      { ...forfeit, forfeitingTeamId: null }
    ])
      expect(asOfficialResult(raw), JSON.stringify(raw)).equals(null)
  })

  it('takes a forfeit of one team or of both, and refuses anything else naming the field', function () {
    expect(checkForfeitBody({ forfeitingTeamId: 'tem_away' })).deep.equals({
      forfeitingTeamId: 'tem_away'
    })
    expect(checkForfeitBody({ both: true })).deep.equals({ both: true })
    for (const [raw, field] of [
      [{}, 'forfeitingTeamId'],
      [{ forfeitingTeamId: 'tem_away', both: true }, 'both'],
      [{ forfeitingTeamId: '' }, 'forfeitingTeamId'],
      [{ both: false }, 'both'],
      [{ forfeitingTeamId: 'tem_away', reason: 'rain' }, 'reason'],
      [null, 'body']
    ] as const) {
      expect(() => checkForfeitBody(raw), JSON.stringify(raw))
        .to.throw(TypeError)
        .with.property('message')
        .that.includes(field)
    }
  })

  it('cleans a forfeit answer strictly', function () {
    expect(
      asForfeitAnswer({ status: 'final', officialResult: forfeit })
    ).deep.equals({ status: 'final', officialResult: forfeit })
    expect(
      asForfeitAnswer({ status: 'scheduled', officialResult: null })
    ).deep.equals({ status: 'scheduled', officialResult: null })
    expect(() => asForfeitAnswer({ officialResult: null })).to.throw(TypeError)
    expect(() =>
      asForfeitAnswer({ status: 'final', officialResult: { kind: 'x' } })
    ).to.throw(TypeError)
  })

  it('gives the forfeiter a loss and the other team a win, both a loss under lossForBoth, and nobody anything under noResult', function () {
    expect(officialOutcome(forfeit, 'tem_away')).equals('l')
    expect(officialOutcome(forfeit, 'tem_home')).equals('w')
    expect(officialOutcome(double('lossForBoth'), 'tem_away')).equals('l')
    expect(officialOutcome(double('lossForBoth'), 'tem_home')).equals('l')
    expect(officialOutcome(double('noResult'), 'tem_home')).equals(null)
  })

  it('is read by a public game, and is null when a server sends none', function () {
    const game = {
      id: 'gam_1',
      homeTeam: { id: 'tem_home', name: 'Demo Home' },
      awayTeam: { id: 'tem_away', name: 'Demo Away' },
      divisionId: null,
      startAt: '2026-05-10T18:00:00Z',
      venue: null,
      status: 'final',
      homeScore: 7,
      awayScore: 0,
      cancellationReason: null,
      withdrawnByTeamId: null
    }
    expect(
      asPublicGame({ ...game, officialResult: forfeit }).officialResult
    ).deep.equals(forfeit)
    expect(asPublicGame(game).officialResult).equals(null)
  })
})
