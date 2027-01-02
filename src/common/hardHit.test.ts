import { expect } from 'chai'
import { describe, it } from 'mocha'

import { asHardHitChoice, asHardHitMph, DEFAULT_HARD_HIT_MPH } from './hardHit'
import { asGroupDetail } from './publicGroups'

describe('U18 a division’s hard-hit speed', function () {
  it('is a whole number of mph from 30 to 120', function () {
    for (const mph of [30, DEFAULT_HARD_HIT_MPH, 63, 120])
      expect(asHardHitMph(mph)).equals(mph)
    for (const raw of [29, 121, 50.5, '50', null, undefined, Number.NaN])
      expect(() => asHardHitMph(raw), String(raw)).throws(
        TypeError,
        'Choose a whole number of mph from 30 to 120.'
      )
  })

  it('says which of its page’s choices it is, counted from 1', function () {
    const choice = { page: 'demo-page', nth: 3 }
    expect(asHardHitChoice({ ...choice, more: true })).deep.equals(choice)
    for (const raw of [
      null,
      { page: 'demo-page' },
      { ...choice, page: '' },
      { ...choice, page: 'x'.repeat(65) },
      { ...choice, nth: 0 },
      { ...choice, nth: 1.5 },
      { ...choice, nth: 2e9 }
    ])
      expect(() => asHardHitChoice(raw), JSON.stringify(raw)).throws(TypeError)
  })

  it('is null on a group’s detail that sets none, or from a server that knows none', function () {
    const detail = {
      group: {
        kind: 'division',
        id: 'div_1',
        name: 'Demo Division',
        imageUrl: null,
        locality: null
      },
      parents: [],
      children: [],
      competingTeams: [],
      participatingDivisions: [],
      games: [],
      staff: [],
      canManage: true,
      nonMemberView: false
    }
    expect(asGroupDetail(detail).hardHitMph).equals(null)
    expect(asGroupDetail({ ...detail, hardHitMph: null }).hardHitMph).equals(
      null
    )
    expect(asGroupDetail({ ...detail, hardHitMph: 65 }).hardHitMph).equals(65)
  })
})
