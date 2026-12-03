import { expect } from 'chai'
import { describe, it } from 'mocha'

import { PRESETS } from './presets'
import { rulesSummary, statFlags } from './summary'

describe('game rules summary', function () {
  it('reads Baseball as baseball rules', function () {
    expect(rulesSummary(PRESETS.baseball.rules)).equals('Baseball rules')
  })

  it('reads usaSoftball.slowpitch.mens.C', function () {
    expect(rulesSummary(PRESETS['usaSoftball.slowpitch.mens.C'].rules)).equals(
      'Count starts 1-1 · Two-strike foul is an out · No stealing · HR limit 5, extra HR is an out · 10 fielders'
    )
  })

  it('reads ipride.C as the scoring screen and settings show it', function () {
    expect(rulesSummary(PRESETS['ipride.C'].rules)).equals(
      'Count starts 1-1 · 1 courtesy foul · No stealing · HR limit 1, extra HR ends the inning · 10 fielders'
    )
  })

  it('names walks, strikeouts and courtesy fouls that differ', function () {
    expect(
      rulesSummary({
        ...PRESETS.baseball.rules,
        ballsForWalk: 3,
        strikesForOut: 2,
        twoStrikeFoul: { courtesyFouls: 2 }
      })
    ).equals('Walk on 3 balls · Out on 2 strikes · 2 courtesy fouls')
    expect(
      rulesSummary({
        ...PRESETS.baseball.rules,
        ballsForWalk: 1,
        strikesForOut: 1
      })
    ).equals('Walk on 1 ball · Out on 1 strike')
  })

  it('reads a limit of none over the fence', function () {
    expect(rulesSummary({ ...PRESETS.baseball.rules, homeRunLimit: 0 })).equals(
      'HR limit 0, extra HR is an out'
    )
  })

  it('gives the stat columns their switches', function () {
    expect(statFlags(PRESETS.baseball.rules)).deep.equals({
      stealing: true,
      hitBatter: 'award',
      infraction: 'balk',
      bunting: true,
      sacrificeSlap: false,
      mba: false,
      eraInnings: null,
      decisions: 'none'
    })
    expect(statFlags(PRESETS['ipride.C'].rules)).deep.equals({
      stealing: false,
      hitBatter: 'ballOrStrike',
      infraction: 'illegalPitch',
      bunting: false,
      sacrificeSlap: false,
      mba: true,
      eraInnings: 7,
      decisions: 'ncaa'
    })
  })
})
