import { expect } from 'chai'
import { describe, it } from 'mocha'

import { rulesForGame } from '../../common/gameRules/forGame'
import type { GameRules } from '../../common/gameRules/types'
import { BASEBALL_GAME_RULES } from '../../common/scoring/gameRules'
import type { GameState } from '../../common/scoring/state'
import { scoringSession } from '../../test/scoringSession'
import { ipride, usaSoftball } from '../../test/softballRules'
import { gameFixture } from './isUnscoredGame.test'
import { moreLabel, OWN_BALL, pitchLabels } from './ruleLabels'

const BASEBALL = BASEBALL_GAME_RULES.rules
const IPRIDE = ipride({ homeRunLimit: 1 })

function game(
  rules: GameRules,
  strikes: number,
  courtesyFoulsUsed?: number
): GameState {
  const session = scoringSession(gameFixture)
  session.gameData.rules = rulesForGame({
    homeRules: rules,
    awayRules: rules
  })
  session.liveData.linescore.strikes = strikes
  if (courtesyFoulsUsed != null)
    session.liveData.linescore.courtesyFoulsUsed = courtesyFoulsUsed
  return session
}

describe('the rules’ labels', function () {
  it('keeps Baseball’s pitch labels at every count', function () {
    for (const strikes of [0, 1, 2])
      expect(pitchLabels(game(BASEBALL, strikes))).deep.equals({
        ball: { label: 'Ball' },
        called: { label: 'Called Strike' },
        swing: { label: 'Swing and Miss' },
        foul: { label: 'Foul Ball' }
      })
  })

  it('reads "Foul — Out" with two strikes where a two-strike foul is an out', function () {
    const rules = usaSoftball()
    expect(pitchLabels(game(rules, 2)).foul).deep.equals({
      label: 'Foul — Out',
      face: 'FOUL —\nOUT'
    })
    expect(pitchLabels(game(rules, 1)).foul.label).equals('Foul Ball')
    expect(pitchLabels(game(rules, 2)).ball.label).equals('Ball')
  })

  it('reads "Free Foul" while a courtesy foul is left, then "Foul — Out"', function () {
    expect(pitchLabels(game(IPRIDE, 2, 0)).foul).deep.equals({
      label: 'Free Foul',
      face: 'FREE\nFOUL'
    })
    expect(pitchLabels(game(IPRIDE, 2)).foul.label).equals('Free Foul')
    expect(pitchLabels(game(IPRIDE, 2, 1)).foul.label).equals('Foul — Out')
    for (const strikes of [0, 1])
      expect(pitchLabels(game(IPRIDE, strikes, 0)).foul.label).equals(
        'Foul Ball'
      )
  })

  it('names Pitch Hit Batter in softball and leaves other rows their names', function () {
    expect(moreLabel('Hit by Pitch', IPRIDE)).equals('Pitch Hit Batter')
    expect(moreLabel('Hit by Pitch', BASEBALL)).equals('Hit by Pitch')
    expect(moreLabel('Illegal Pitch', IPRIDE)).equals('Illegal Pitch')
    expect(moreLabel(OWN_BALL, IPRIDE)).equals('Batter Hit by Own Ball')
  })
})
