import { expect } from 'chai'
import { describe, it } from 'mocha'

import { type PresetId, PRESETS } from './presets'
import { rulesSummary, statFlags } from './summary'

describe('game rules summary', function () {
  const presetLines: Array<[PresetId, string]> = [
    ['baseball', 'Baseball rules'],
    [
      'usaSoftball.slowpitch.mens.C',
      'Count starts 1-1 · Two-strike foul is an out · No stealing · HR limit 5, extra HR is an out · 10 fielders'
    ],
    [
      'ipride.C',
      'Count starts 1-1 · 1 courtesy foul · No stealing · HR limit 1, extra HR ends the inning · 10 fielders'
    ]
  ]
  for (const [id, line] of presetLines) {
    it(`${id} reads "${line}"`, function () {
      expect(rulesSummary(PRESETS[id].rules)).equals(line)
    })
  }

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

  it("names each side's home-run limit when a game's two differ", function () {
    const rules = PRESETS['ipride.C'].rules
    const hr = (home: number | null, away: number | null): string =>
      rulesSummary({ ...rules, homeRunLimit: home }, { home, away })
        .split(' · ')
        .find(part => part.startsWith('HR limit')) ?? ''
    expect(hr(2, 2)).equals('HR limit 2, extra HR ends the inning')
    expect(hr(2, 5)).equals('HR limit 2 home, 5 away, extra HR ends the inning')
    expect(hr(2, null)).equals(
      'HR limit 2 home, none away, extra HR ends the inning'
    )
    // A visitor's limit alone still makes the summary's HR part.
    expect(hr(null, 5)).equals(
      'HR limit none home, 5 away, extra HR ends the inning'
    )
    expect(hr(null, null)).equals('')
    expect(
      rulesSummary(
        { ...rules, homeRunLimit: 3, overLimit: 'out' },
        { home: 3, away: 0 }
      )
    ).includes('HR limit 3 home, 0 away, extra HR is an out')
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
