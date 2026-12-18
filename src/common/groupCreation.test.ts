import { expect } from 'chai'
import { describe, it } from 'mocha'

import { asCreateGroup } from './groupCreation'

const league = { kind: 'league', id: 'lea_metro' }
const inSeason = {
  kind: 'division',
  name: 'Regular',
  idempotencyKey: 'create-regular',
  parent: league,
  seasonId: 'szn_spring'
}
const dated = {
  kind: 'division',
  name: 'Regular',
  idempotencyKey: 'create-regular',
  startsOn: '2027-03-01',
  endsOn: '2027-05-31',
  timezone: 'America/Chicago'
}

function refusal(read: () => unknown): string {
  try {
    read()
  } catch (error) {
    return (error as Error).message
  }
  return 'accepted'
}

describe('creating a division in a season', () => {
  it('takes a season of its league parent, with no dates of its own', () => {
    expect(asCreateGroup(inSeason)).deep.equals({
      kind: 'division',
      name: 'Regular',
      idempotencyKey: 'create-regular',
      parent: league,
      seasonId: 'szn_spring'
    })
    const zoned = asCreateGroup({ ...inSeason, timezone: 'America/Chicago' })
    expect(zoned.seasonId).equals('szn_spring')
    expect(zoned).not.to.have.any.keys('startsOn', 'endsOn', 'timezone')
  })

  it('reads a null season as none', () => {
    expect(asCreateGroup({ ...dated, seasonId: null })).deep.equals({
      kind: 'division',
      name: 'Regular',
      idempotencyKey: 'create-regular',
      startsOn: '2027-03-01',
      endsOn: '2027-05-31',
      timezone: 'America/Chicago'
    })
  })

  it('refuses a season without a league parent or with dates', () => {
    const { parent: _parent, ...parentless } = inSeason
    expect(refusal(() => asCreateGroup(parentless))).equals(
      'Choose a season of this league'
    )
    expect(
      refusal(() => asCreateGroup({ ...inSeason, startsOn: '2027-03-01' }))
    ).equals("A division in a season takes the season's dates")
    expect(
      refusal(() => asCreateGroup({ ...inSeason, endsOn: '2027-05-31' }))
    ).equals("A division in a season takes the season's dates")
  })

  it('refuses a season that is not a season id, or on a team', () => {
    for (const seasonId of ['div_regular', 7, `szn_${'x'.repeat(97)}`])
      expect(
        refusal(() => asCreateGroup({ ...inSeason, seasonId })),
        String(seasonId)
      ).equals('Choose a season of this league')
    expect(
      refusal(() =>
        asCreateGroup({
          kind: 'team',
          name: 'Hawks',
          idempotencyKey: 'create-hawks',
          external: true,
          seasonId: 'szn_spring'
        })
      )
    ).equals('Only a division belongs to a season')
  })

  it('still needs the dates of a division without a season', () => {
    const { startsOn: _startsOn, ...undated } = dated
    expect(refusal(() => asCreateGroup({ ...undated, parent: league }))).equals(
      'Choose a calendar date'
    )
    expect(asCreateGroup({ ...dated, parent: league })).deep.equals({
      ...dated,
      parent: league
    })
  })
})
