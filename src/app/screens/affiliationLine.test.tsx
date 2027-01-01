import { expect } from 'chai'
import { describe, it } from 'mocha'

import { asSearchRow } from '../../common/publicGroups'
import { affiliationLine } from './affiliationLine'
import { teamRowContext } from './TeamSelectorScene'

describe('Practice Scoring: a team’s affiliation line', function () {
  it('joins a division and its league, and draws either alone', function () {
    expect(affiliationLine(['Demo Fall', 'Demo League'])).equals(
      'Demo Fall · Demo League'
    )
    expect(affiliationLine(['Demo Fall'])).equals('Demo Fall')
    expect(affiliationLine(['', 'Demo League'])).equals('Demo League')
  })

  it('names a repeated group once, and is empty with none', function () {
    expect(affiliationLine(['Demo Fall', 'Demo League', 'Demo Fall'])).equals(
      'Demo Fall · Demo League'
    )
    expect(affiliationLine([])).equals('')
  })

  it('leaves the game form’s rows as they were', function () {
    const row = (fields: Record<string, unknown>): string =>
      teamRowContext(
        asSearchRow({
          kind: 'team',
          id: 'tem_demo',
          name: 'Demo Owls',
          imageUrl: null,
          locality: {
            city: 'Demo City',
            region: 'Demo Region',
            country: 'US',
            placeId: null,
            timezone: 'UTC'
          },
          ...fields
        })
      )
    expect(
      row({ divisionNames: ['Demo Fall'], parentNames: ['Demo League'] })
    ).equals('Demo Fall · Demo League')
    expect(
      row({ divisionNames: ['Demo Fall'], parentNames: [], external: true })
    ).equals('Demo Fall · Placeholder')
    expect(row({ external: true })).matches(/^Demo City.* · Placeholder$/)
    expect(row({ locality: null })).equals('')
  })
})
