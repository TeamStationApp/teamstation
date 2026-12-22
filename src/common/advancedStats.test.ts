import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  asAdvancedStats,
  emptyAdvancedStats,
  lastBatterFirstPitch
} from './advancedStats'

describe('stored advanced counts', function () {
  it('reads back what was stored', function () {
    const stats = emptyAdvancedStats()
    stats.batting.qab = 3
    stats.batting.risp.rbi = 2
    stats.pitching.fps = 7
    stats.pitching.risp.swings = 5
    stats.pitching.risp.pitches = null
    expect(asAdvancedStats(JSON.parse(JSON.stringify(stats)))).deep.equals(
      stats
    )
  })

  it('reads a count the build did not have as 0, and an unknown one as null', function () {
    const empty = emptyAdvancedStats()
    expect(
      asAdvancedStats({ batting: { risp: {} }, pitching: { risp: {} } })
    ).deep.equals({
      batting: empty.batting,
      pitching: {
        ...empty.pitching,
        risp: { ...empty.pitching.risp, pitches: null, strikes: null, kl: null }
      }
    })
  })

  it('refuses what is no count', function () {
    const stats = emptyAdvancedStats()
    for (const bad of [-1, 0.5, '1'])
      expect(() =>
        asAdvancedStats({ ...stats, batting: { ...stats.batting, qab: bad } })
      ).throws()
    expect(() => asAdvancedStats({ batting: stats.batting })).throws()
  })

  it('counts to the first pitch of the last batter', function () {
    expect(lastBatterFirstPitch(80, 1)).equals(80)
    expect(lastBatterFirstPitch(80, 6)).equals(75)
    expect(lastBatterFirstPitch(null, 6)).equals(null)
    expect(lastBatterFirstPitch(0, 0)).equals(null)
  })
})
