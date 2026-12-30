import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  allowsForfeit,
  asForfeitAnswer,
  asGameForfeit,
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
  awayScore: 0
}
const double: OfficialResult = {
  kind: 'doubleForfeit',
  forfeitingTeamId: null,
  homeScore: 0,
  awayScore: 0
}

describe('an official result', function () {
  it('reads a forfeit and a double forfeit, and nothing it cannot read', function () {
    expect(asOfficialResult(forfeit)).deep.equals(forfeit)
    expect(asOfficialResult(double)).deep.equals(double)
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

  it('reads what a caller may forfeit, with or without anything allowed or held', function () {
    const allowed = {
      teamIds: ['tem_home', 'tem_away'],
      both: true,
      undo: false,
      result: null,
      score: { winner: 7, loser: 0 }
    }
    expect(asGameForfeit(allowed)).deep.equals(allowed)
    expect(allowsForfeit(asGameForfeit(allowed))).equals(true)
    const held = { ...allowed, undo: true, result: forfeit }
    expect(asGameForfeit(held)).deep.equals(held)
    const nothing = {
      teamIds: [],
      both: false,
      undo: false,
      result: forfeit,
      score: null
    }
    expect(asGameForfeit(nothing)).deep.equals(nothing)
    expect(allowsForfeit(asGameForfeit(nothing))).equals(false)
    for (const one of [
      { teamIds: ['tem_home'], both: false, undo: false },
      { teamIds: [], both: true, undo: false },
      { teamIds: [], both: false, undo: true }
    ])
      expect(allowsForfeit(one), JSON.stringify(one)).equals(true)
    // Fields a newer server adds are left out.
    expect(asGameForfeit({ ...allowed, notes: 'Bring water' })).deep.equals(
      allowed
    )
  })

  it('refuses a read of what may be forfeited that it cannot trust', function () {
    const read = {
      teamIds: ['tem_home'],
      both: true,
      undo: false,
      result: null,
      score: { winner: 7, loser: 0 }
    }
    for (const raw of [
      null,
      { ...read, teamIds: 'tem_home' },
      { ...read, teamIds: [''] },
      { ...read, both: undefined },
      { ...read, undo: 1 },
      { ...read, result: { kind: 'walkover' } },
      { ...read, score: null },
      { ...read, score: { winner: 7 } },
      { ...read, score: { winner: 7, loser: -1 } }
    ])
      expect(() => asGameForfeit(raw), JSON.stringify(raw)).to.throw(TypeError)
  })

  it('gives the forfeiter a loss and the other team a win, and both a loss for a double forfeit', function () {
    expect(officialOutcome(forfeit, 'tem_away')).equals('l')
    expect(officialOutcome(forfeit, 'tem_home')).equals('w')
    expect(officialOutcome(double, 'tem_away')).equals('l')
    expect(officialOutcome(double, 'tem_home')).equals('l')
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
