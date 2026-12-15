import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  BASEBALL_GAME_RULES,
  type GameRulesForGame
} from '../../common/gameRules/forGame'
import { newSetup } from '../../common/scoring/lineup'
import type { SessionContext, StoredGame } from '../../common/scoring/session'
import type { GameSetup } from '../../common/scoring/state'
import { assertAuthoredRosters } from './rosterWrites'

describe('the placements a saved setup authors', function () {
  const teams = {
    away: { id: 'tem_away', name: 'Owls' },
    home: { id: 'tem_home', name: 'Hawks' }
  }
  const roster = (
    start: number
  ): Array<{ gumboId: number; shortName: string }> =>
    Array.from({ length: 9 }, (_, i) => ({
      gumboId: start + i,
      shortName: 'Mike T'
    }))
  const setup = newSetup(teams, { away: roster(101), home: roster(110) })
  const TEN: GameRulesForGame = {
    ...BASEBALL_GAME_RULES,
    rules: { ...BASEBALL_GAME_RULES.rules, fielders: 10 }
  }
  const contextOf = (rules: GameRulesForGame): SessionContext => ({
    gamePk: 'gam_authored_rosters',
    teams,
    setup,
    rules
  })
  const nothing: StoredGame = { plays: [], currentPlay: null }
  const posting = (setupBefore: GameSetup): StoredGame =>
    ({
      plays: [],
      currentPlay: {
        about: {
          atBatIndex: 0,
          inning: 1,
          halfInning: 'top',
          isComplete: false
        },
        teamStation: {
          version: 2,
          setupBefore,
          actions: [{ type: 'pitch', call: 'B' }]
        }
      }
    }) as unknown as StoredGame
  // The away pitcher also at SF: a second placement only where SF is a position.
  const withSF = structuredClone(setup)
  ;(withSF.sides.away.defense as Record<string, unknown>).SF = 101
  const check = (game: StoredGame, rules: GameRulesForGame) => (): void => {
    assertAuthoredRosters(nothing, game, contextOf(rules))
  }

  it('reads a baseball setup without the SF its defence names, as the fold does', function () {
    expect(check(posting(withSF), BASEBALL_GAME_RULES)).not.to.throw()
  })

  it('counts the SF of a ten-fielder setup as a placement', function () {
    expect(check(posting(withSF), TEN)).to.throw(
      'A saved setup cannot introduce duplicate lineup placements'
    )
  })

  it('still refuses a duplicate among the nine', function () {
    const duplicate = structuredClone(setup)
    duplicate.sides.away.battingOrder[1] = 101
    expect(check(posting(duplicate), BASEBALL_GAME_RULES)).to.throw(
      'A saved setup cannot introduce duplicate lineup placements'
    )
  })
})
