import { expect } from 'chai'
import { describe, it } from 'mocha'

import { asBattingRow, asPitchingRow } from '../../common/api'
import { BASEBALL_STAT_FLAGS } from '../../common/statFlags'
import { userIdOfGumbo } from '../../common/userId'
import {
  withAdvancedBatting,
  withAdvancedPitching
} from '../../test/advancedLines'
import {
  advancedPill,
  inScoringPosition,
  statColumnsOf,
  statsViewOf
} from './statsView'

const line = { userId: userIdOfGumbo(1), teamId: 't1', pa: 1, ab: 1, h: 0 }
const batter = asBattingRow({
  ...line,
  singles: 0,
  doubles: 0,
  triples: 0,
  hr: 0,
  bb: 0,
  k: 0,
  hbp: 0,
  rbi: 0,
  rates: {}
})
const pitcher = asPitchingRow({
  ...line,
  ip: '1.0',
  outs: 3,
  bf: 3,
  hr: 0,
  hbp: 0,
  r: 0,
  bb: 0,
  k: 0,
  rates: {}
})

describe('the simple and advanced views', function () {
  it('is advanced only where it was chosen and a line has been counted', function () {
    const counted = withAdvancedBatting(batter)
    expect(statsViewOf([batter, counted], true)).equals('advanced')
    expect(statsViewOf([batter, counted], false)).equals('simple')
    expect(statsViewOf([batter], true)).equals('simple')
    expect(statsViewOf([], true)).equals('simple')
  })

  it('has LBFP on the simple pitching table of single games alone', function () {
    const has = (
      view: 'simple' | 'advanced' | 'risp',
      singleGame?: boolean
    ): boolean =>
      statColumnsOf('pitching', view, BASEBALL_STAT_FLAGS, singleGame).some(
        column => column.label === 'LBFP'
      )
    expect(has('simple', true)).equals(true)
    expect(has('simple')).equals(false)
    expect(has('advanced', true)).equals(false)
    expect(has('risp', true)).equals(false)
  })

  it('counts a line with a plate appearance with a runner in scoring position, or a pitcher’s pitches there', function () {
    expect(inScoringPosition(batter)).equals(false)
    expect(inScoringPosition(withAdvancedBatting(batter))).equals(false)
    expect(
      inScoringPosition(withAdvancedBatting(batter, { risp: { pa: 1 } }))
    ).equals(true)
    expect(inScoringPosition(withAdvancedPitching(pitcher))).equals(false)
    expect(
      inScoringPosition(withAdvancedPitching(pitcher, { risp: { bf: 2 } }))
    ).equals(true)
    // To a batter who never finished; and pitches that are not known.
    for (const pitches of [3, null])
      expect(
        inScoringPosition(withAdvancedPitching(pitcher, { risp: { pitches } }))
      ).equals(true)
  })

  it('names the pill for the view a tap goes to, and stays one pill', function () {
    const chosen: boolean[] = []
    const pill = (
      kind: 'batting' | 'pitching',
      advanced: boolean
    ): ReturnType<typeof advancedPill> =>
      advancedPill(kind, advanced, next => chosen.push(next))
    expect(
      [
        pill('batting', false),
        pill('batting', true),
        pill('pitching', false),
        pill('pitching', true)
      ].map(({ label, accessibilityLabel }) => [label, accessibilityLabel])
    ).deep.equals([
      ['Advanced', 'Show advanced batting stats'],
      ['Simple', 'Show simple batting stats'],
      ['Advanced', 'Show advanced pitching stats'],
      ['Simple', 'Show simple pitching stats']
    ])
    expect(pill('batting', false).id).equals(pill('batting', true).id)
    pill('batting', false).onPress()
    pill('pitching', true).onPress()
    expect(chosen).deep.equals([true, false])
  })
})
