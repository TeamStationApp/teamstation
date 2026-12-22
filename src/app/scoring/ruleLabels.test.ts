import { expect } from 'chai'
import { describe, it } from 'mocha'

import { rulesForGame } from '../../common/gameRules/forGame'
import { PRESETS } from '../../common/gameRules/presets'
import { GAME_RULE_KEYS, type GameRules } from '../../common/gameRules/types'
import { BASEBALL_GAME_RULES } from '../../common/scoring/gameRules'
import type { GameState } from '../../common/scoring/state'
import { scoringSession } from '../../test/scoringSession'
import { lstrings } from '../locales/strings'
import { gameFixture } from './isUnscoredGame.test'
import {
  moreLabel,
  OWN_BALL,
  pitchLabels,
  RULE_GROUPS,
  ruleLabel,
  ruleValue
} from './ruleLabels'

const BASEBALL = BASEBALL_GAME_RULES.rules
const IPRIDE = PRESETS['ipride.C'].rules

function game(
  rules: GameRules,
  strikes: number,
  courtesyFoulsUsed?: number
): GameState {
  const session = scoringSession(gameFixture)
  session.gameData.rules = rulesForGame({
    homeRules: { presetId: 'ipride.C', rules },
    awayRules: { presetId: 'ipride.C', rules }
  })
  session.liveData.linescore.strikes = strikes
  if (courtesyFoulsUsed != null)
    session.liveData.linescore.courtesyFoulsUsed = courtesyFoulsUsed
  return session
}

describe('the rules’ labels', function () {
  it('puts every switch in exactly one group, in the order GameRules declares them', function () {
    const listed = RULE_GROUPS.flatMap(group => group.keys)
    expect([...listed].sort()).deep.equals([...GAME_RULE_KEYS].sort())
    expect(new Set(listed).size).equals(listed.length)
    expect(listed).deep.equals([...GAME_RULE_KEYS])
    expect(RULE_GROUPS.map(group => lstrings[group.title])).deep.equals([
      'Game length',
      'Home runs',
      'Extra innings',
      'Count',
      'Pitching',
      'Running',
      'Lineup',
      'Stats'
    ])
  })

  it('names every switch and gives each a value, for Baseball and iPride', function () {
    for (const rules of [BASEBALL, IPRIDE, PRESETS['ipride.A'].rules])
      for (const key of GAME_RULE_KEYS) {
        expect(ruleLabel(key), key).to.be.a('string').with.length.above(0)
        expect(ruleValue(key, rules), key)
          .to.be.a('string')
          .with.length.above(0)
      }
    expect(ruleValue('stealing', IPRIDE)).equals('No')
    expect(ruleValue('stealing', BASEBALL)).equals('Yes')
    expect(ruleValue('twoStrikeFoul', IPRIDE)).equals('1 courtesy foul')
    expect(
      ruleValue('twoStrikeFoul', {
        ...BASEBALL,
        twoStrikeFoul: { courtesyFouls: 2 }
      })
    ).equals('2 courtesy fouls')
    expect(ruleValue('twoStrikeFoul', BASEBALL)).equals('Strike count stays')
    expect(
      ruleValue('twoStrikeFoul', { ...BASEBALL, twoStrikeFoul: 'out' })
    ).equals('Out')
    expect(ruleValue('homeRunLimit', BASEBALL)).equals('No limit')
    expect(ruleValue('homeRunLimit', { ...BASEBALL, homeRunLimit: 3 })).equals(
      '3'
    )
    expect(ruleValue('overLimit', IPRIDE)).equals('Batter out, inning over')
    expect(ruleValue('hitBatter', IPRIDE)).equals('Ball or strike')
    expect(
      ruleValue('pitchOutOfPlay', { ...BASEBALL, pitchOutOfPlay: 'none' })
    ).equals('No award')
    expect(
      ruleValue('pitchOutOfPlay', { ...BASEBALL, pitchOutOfPlay: 'oneBase' })
    ).equals('One base')
    expect(ruleValue('fielders', IPRIDE)).equals('10')
    expect(ruleValue('eraInnings', BASEBALL)).equals(
      lstrings.scoring_rule_era_default
    )
    expect(ruleValue('eraInnings', { ...BASEBALL, eraInnings: 7 })).equals('7')
    expect(
      ruleValue('runAhead', {
        ...BASEBALL,
        runAhead: [
          { afterInning: 3, lead: 20 },
          { afterInning: 4, lead: 15 }
        ]
      })
    ).equals('20 runs after inning 3; 15 runs after inning 4')
    expect(ruleValue('runAhead', { ...BASEBALL, runAhead: [] })).equals('None')
    expect(ruleValue('runsPerHalfInning', BASEBALL)).equals('No limit')
    expect(
      ruleValue('runsPerHalfInning', {
        ...BASEBALL,
        runsPerHalfInning: { runs: 5, innings: 'all', exemptLastAndExtra: true }
      })
    ).equals('5 runs, not the last or extra innings')
    expect(
      ruleValue('runsPerHalfInning', {
        ...BASEBALL,
        runsPerHalfInning: {
          runs: 5,
          innings: [1, 2],
          exemptLastAndExtra: false
        }
      })
    ).equals('5 runs in innings 1, 2')
    expect(
      ruleValue('forfeitScore', {
        ...BASEBALL,
        forfeitScore: { winner: 7, loser: 0 }
      })
    ).equals('7–0')
    expect(
      ruleValue('extraInningRunner', {
        ...BASEBALL,
        extraInningRunner: { fromInning: 10 }
      })
    ).equals('From inning 10')
    expect(
      ruleValue('extraInningRunner', { ...BASEBALL, extraInningRunner: null })
    ).equals('None')
    expect(
      ruleValue('winStarterInnings', {
        ...BASEBALL,
        winStarterInnings: { full: 5, shortGame: 4 }
      })
    ).equals('5 innings (4 in a short game)')
    expect(
      ruleValue('winStarterInnings', { ...BASEBALL, winStarterInnings: null })
    ).equals('None')
    expect(
      ruleValue('outReasons', {
        ...BASEBALL,
        outReasons: ['leftBaseEarly', 'lookBack']
      })
    ).equals('Left base early, Look-back')
    expect(ruleValue('outReasons', { ...BASEBALL, outReasons: [] })).equals(
      'None'
    )
    expect(
      ruleValue('regulationAfter', { ...BASEBALL, regulationAfter: 4 })
    ).equals('After inning 4')
    expect(
      ruleValue('regulationAfter', { ...BASEBALL, regulationAfter: null })
    ).equals('None')
  })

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
    const rules = { ...BASEBALL, twoStrikeFoul: 'out' as const }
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

  it('names Pitch Hit Batter under ball-or-strike and leaves other rows their names', function () {
    expect(moreLabel('Hit by Pitch', IPRIDE)).equals('Pitch Hit Batter')
    expect(moreLabel('Hit by Pitch', BASEBALL)).equals('Hit by Pitch')
    expect(moreLabel('Illegal Pitch', IPRIDE)).equals('Illegal Pitch')
    expect(moreLabel(OWN_BALL, IPRIDE)).equals('Batter Hit by Own Ball')
  })
})
