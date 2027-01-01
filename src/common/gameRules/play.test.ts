import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  emptySpotIsOut,
  fieldersOf,
  forfeitScoreOf,
  freeFoulOf,
  startCountOf
} from './play'
import { SET_SETTINGS } from './sets'
import type { GameRules } from './types'

const BASEBALL: GameRules = { set: 'baseball' }
const USA: GameRules = { set: 'usaSoftball', ...SET_SETTINGS.usaSoftball }
const IPRIDE: GameRules = { set: 'ipride', ...SET_SETTINGS.ipride }

describe('what the engine reads of the rules', function () {
  it('plays Baseball from 0-0 with nine, no free foul and no automatic out', function () {
    expect(startCountOf(BASEBALL)).deep.equals({ balls: 0, strikes: 0 })
    expect(fieldersOf(BASEBALL)).equals(9)
    expect(freeFoulOf(BASEBALL)).equals(false)
    expect(emptySpotIsOut(BASEBALL)).equals(false)
  })

  it('follows each softball setting', function () {
    expect(startCountOf(USA)).deep.equals({ balls: 1, strikes: 1 })
    expect(startCountOf({ ...USA, startCount: '0-0' })).deep.equals({
      balls: 0,
      strikes: 0
    })
    expect(fieldersOf(USA)).equals(10)
    expect(fieldersOf({ ...USA, fielders: 9 })).equals(9)
    expect(freeFoulOf(USA)).equals(false)
    expect(freeFoulOf(IPRIDE)).equals(true)
    expect(emptySpotIsOut(USA)).equals(true)
    expect(emptySpotIsOut({ ...USA, missingBatter: 'skipped' })).equals(false)
  })

  it('scores a forfeit 7-0 in softball and 9-0 in Baseball', function () {
    expect(forfeitScoreOf(IPRIDE)).deep.equals({ winner: 7, loser: 0 })
    expect(forfeitScoreOf(BASEBALL)).deep.equals({ winner: 9, loser: 0 })
  })
})
