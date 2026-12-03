import { expect } from 'chai'
import { describe, it } from 'mocha'

import { resolveGameRules } from './gameRules/resolve'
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

  it('takes the Game Rules and division pairs an edit sends exactly, null kept', () => {
    expect(
      asUpdateSeason({ gameRules: null, divisionPairs: null })
    ).deep.equals({ gameRules: null, divisionPairs: null })
    const pair = {
      a: 'div_a',
      b: 'div_b',
      homeRuns: 'lower',
      runLimit: { runs: 5 },
      exhibition: false
    }
    expect(
      asUpdateSeason({
        gameRules: { preset: 'ipride.C', overrides: { homeRunLimit: 2 } },
        divisionPairs: [pair]
      })
    ).deep.equals({
      gameRules: { preset: 'ipride.C', overrides: { homeRunLimit: 2 } },
      divisionPairs: [pair]
    })
    // Neither a preset nor an override is none.
    expect(asUpdateSeason({ gameRules: { overrides: {} } })).deep.equals({
      gameRules: null
    })
  })

  it('refuses Game Rules or division pairs that do not clean exactly', () => {
    for (const [body, message] of [
      [
        { gameRules: { overrides: { homeRunLimit: 2, stealing: 'yes' } } },
        'gameRules.overrides.stealing is not valid'
      ],
      [
        { gameRules: { preset: 'cricket' } },
        'gameRules.preset is not a preset'
      ],
      [
        { gameRules: { preset: 'ipride.C', choices: { homeRuns: 'lower' } } },
        'gameRules.choices is not a field here'
      ],
      [
        {
          divisionPairs: [
            { a: 'div_a', b: 'div_b', homeRuns: 'lower', runLimit: { runs: 5 } }
          ]
        },
        'divisionPairs[0].exhibition is not valid'
      ],
      [{ divisionPairs: 'none' }, 'divisionPairs must be an array or null']
    ] as const)
      expect(() => asUpdateSeason(body), JSON.stringify(body)).throws(
        TypeError,
        message
      )
  })

  it('reads a season’s Game Rules, pairs and resolved rules when sent', () => {
    const resolved = resolveGameRules([
      { level: 'season', stored: { preset: 'ipride.C' } }
    ])
    const pair = {
      a: 'div_a',
      b: 'div_b',
      homeRuns: 'choose',
      runLimit: 'off',
      exhibition: true
    }
    const read = asSeasonDetail({
      ...summary,
      league: { id: 'lea_metro', name: 'Metro', logoUrl: null },
      canManage: true,
      gameRules: { preset: 'ipride.C' },
      divisionPairs: [pair],
      resolvedGameRules: { ...resolved, summary: 'Count starts 1-1' }
    })
    expect(read.gameRules).deep.equals({ preset: 'ipride.C' })
    expect(read.divisionPairs).deep.equals([pair])
    expect(read.resolvedGameRules?.presetId).equals('ipride.C')
    expect(read.resolvedGameRules?.source.homeRunLimit).deep.equals({
      level: 'season',
      kind: 'preset'
    })
    const none = asSeasonDetail({
      ...summary,
      league: { id: 'lea_metro', name: 'Metro', logoUrl: null },
      canManage: true,
      gameRules: null,
      divisionPairs: null,
      // An answer this app cannot read is left out, never refused.
      resolvedGameRules: { presetId: 'cricket' }
    })
    expect(none.gameRules).equals(null)
    expect(none.divisionPairs).equals(null)
    expect('resolvedGameRules' in none).equals(false)
  })
})
