import { expect } from 'chai'
import { describe, it } from 'mocha'

import { ipride, usaSoftball } from '../../test/softballRules'
import { rulesSummary } from './summary'

describe('game rules summary', function () {
  it('names the set and its six settings, and Baseball by itself', function () {
    expect(rulesSummary({ set: 'baseball' })).equals('Baseball rules')
    expect(rulesSummary(usaSoftball())).equals(
      'USA Softball · Count starts 1-1 · Two-strike foul is an out · 10 fielders · Missing batter is an out'
    )
    expect(
      rulesSummary(
        ipride({
          homeRunLimit: 0,
          overLimit: 'out',
          startCount: '0-0',
          fielders: 9,
          missingBatter: 'skipped'
        })
      )
    ).equals(
      'iPride · Count starts 0-0 · One free foul with two strikes · HR limit 0, extra HR is an out · 9 fielders · Missing batter is skipped'
    )
  })

  it("names each side's home run limit where a game's two differ", function () {
    const limitOf = (home: number | null, away: number | null): string =>
      rulesSummary(ipride({ homeRunLimit: home }), { home, away })
        .split(' · ')
        .filter(part => part.startsWith('HR'))
        .join()
    expect(limitOf(2, 2)).equals('HR limit 2, extra HR ends the inning')
    expect(limitOf(2, 5)).equals(
      'HR limit 2 home, 5 away, extra HR ends the inning'
    )
    expect(limitOf(null, 5)).equals(
      'HR limit none home, 5 away, extra HR ends the inning'
    )
    expect(limitOf(null, null)).equals('')
  })
})
