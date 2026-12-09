import { expect } from 'chai'
import { describe, it } from 'mocha'

import { baseline, readBaselines } from './baselines'

const sha = 'e1886c106eb9d147c534c3d146b802fade0637e4'

describe('baselines', function () {
  it('answers a known name’s full commit', function () {
    const baselines = readBaselines(
      JSON.stringify({ pinned: { sha, reason: 'before the feature' } })
    )
    expect(baseline('pinned', baselines)).equals(sha)
  })

  it('throws for an unknown name, naming the ones it has', function () {
    const baselines = readBaselines(
      JSON.stringify({ pinned: { sha, reason: 'before the feature' } })
    )
    expect(() => baseline('other', baselines)).throws(
      'no baseline other in e2e/baselines.json (it has pinned)'
    )
  })

  it('refuses a short sha, and an entry with no reason', function () {
    expect(() =>
      readBaselines(
        JSON.stringify({ pinned: { sha: 'e1886c106', reason: 'short' } })
      )
    ).throws("pinned's sha must be a full 40-character commit")
    expect(() =>
      readBaselines(JSON.stringify({ pinned: { sha, reason: '' } }))
    ).throws('pinned gives no reason')
  })

  it('reads the repository’s file: the web and native pins', function () {
    const baselines = readBaselines()
    expect(Object.keys(baselines).sort()).deep.equals([
      'board-overlay-before',
      'chat-history-before-recovery',
      'native-upgrade-baseline'
    ])
    expect(baseline('chat-history-before-recovery')).equals(sha)
  })
})
