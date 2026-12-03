import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  asCreateSeason,
  asSeasonDetail,
  asSeasonPage,
  asSeasonRef,
  asUpdateSeason
} from './seasons'

const division = {
  id: 'div_regular',
  name: 'Regular',
  logoUrl: null,
  leaguePictureUrl: 'https://media.example/league.png',
  teams: 4
}
const summary = {
  id: 'szn_spring',
  name: 'Spring 2027',
  startsOn: '2027-03-01',
  endsOn: '2027-05-31',
  timezone: 'America/Chicago',
  leagueId: 'lea_metro',
  divisions: [division]
}
const create = {
  leagueId: 'lea_metro',
  name: '  Spring   2027 ',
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

describe('season cleaners', () => {
  it('reads a page of seasons, a season and a division’s season', () => {
    expect(asSeasonRef({ id: 'szn_spring', name: 'Spring 2027' })).deep.equals({
      id: 'szn_spring',
      name: 'Spring 2027'
    })
    expect(asSeasonPage({ seasons: [summary], more: true })).deep.equals({
      seasons: [summary],
      more: true
    })
    const detail = {
      ...summary,
      league: { id: 'lea_metro', name: 'Metro', logoUrl: null },
      canManage: false
    }
    expect(asSeasonDetail(detail)).deep.equals(detail)
    expect(() =>
      asSeasonPage({ seasons: [{ ...summary, divisions: [{}] }], more: false })
    ).throws(TypeError)
    expect(() => asSeasonDetail(summary)).throws(TypeError)
  })

  it('takes a new season with its league, a tidy name, its dates and timezone', () => {
    expect(asCreateSeason(create)).deep.equals({
      ...create,
      name: 'Spring 2027'
    })
    expect(
      asCreateSeason({ ...create, endsOn: create.startsOn }).endsOn
    ).equals('2027-03-01')
  })

  it('refuses a new season without what it needs', () => {
    expect(refusal(() => asCreateSeason(null))).equals(
      'Enter the season details'
    )
    expect(refusal(() => asCreateSeason([create]))).equals(
      'Enter the season details'
    )
    for (const leagueId of [undefined, '', 7, 'x'.repeat(101)])
      expect(refusal(() => asCreateSeason({ ...create, leagueId }))).equals(
        'Choose a league'
      )
    expect(refusal(() => asCreateSeason({ ...create, name: ' ' }))).equals(
      'Enter a name between 1 and 120 characters'
    )
    expect(refusal(() => asCreateSeason({ ...create, startsOn: null }))).equals(
      'A season needs a start and an end'
    )
    expect(
      refusal(() => asCreateSeason({ ...create, endsOn: undefined }))
    ).equals('A season needs a start and an end')
    expect(
      refusal(() => asCreateSeason({ ...create, startsOn: 'March' }))
    ).equals('Choose a calendar date')
    expect(
      refusal(() => asCreateSeason({ ...create, endsOn: '2027-02-30' }))
    ).equals('Choose a valid calendar date')
    expect(
      refusal(() => asCreateSeason({ ...create, endsOn: '2027-02-28' }))
    ).equals('End date must not precede start date')
    expect(refusal(() => asCreateSeason({ ...create, timezone: 5 }))).equals(
      'Choose a timezone'
    )
    expect(
      refusal(() => asCreateSeason({ ...create, timezone: 'Mars/Olympus' }))
    ).equals('Choose a valid timezone')
  })

  it('keeps only the fields an edit sends', () => {
    expect(asUpdateSeason({})).deep.equals({})
    expect(asUpdateSeason({ name: ' Fall ' })).deep.equals({ name: 'Fall' })
    expect(asUpdateSeason({ endsOn: '2027-01-01' })).deep.equals({
      endsOn: '2027-01-01'
    })
    expect(
      asUpdateSeason({
        name: 'Fall 2027',
        startsOn: '2027-09-01',
        endsOn: '2027-11-30',
        timezone: 'UTC'
      })
    ).deep.equals({
      name: 'Fall 2027',
      startsOn: '2027-09-01',
      endsOn: '2027-11-30',
      timezone: 'UTC'
    })
  })

  it('refuses an edit with a missing or bad field', () => {
    expect(refusal(() => asUpdateSeason('Fall'))).equals(
      'Enter the season details'
    )
    expect(refusal(() => asUpdateSeason({ name: '' }))).equals(
      'Enter a name between 1 and 120 characters'
    )
    expect(refusal(() => asUpdateSeason({ startsOn: null }))).equals(
      'A season needs a start and an end'
    )
    expect(refusal(() => asUpdateSeason({ endsOn: '2027-13-01' }))).equals(
      'Choose a valid calendar date'
    )
    expect(
      refusal(() =>
        asUpdateSeason({ startsOn: '2027-09-01', endsOn: '2027-08-31' })
      )
    ).equals('End date must not precede start date')
    expect(refusal(() => asUpdateSeason({ timezone: null }))).equals(
      'Choose a timezone'
    )
    expect(refusal(() => asUpdateSeason({ timezone: 'Nowhere/Else' }))).equals(
      'Choose a valid timezone'
    )
  })
})
