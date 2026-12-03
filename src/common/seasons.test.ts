import { expect } from 'chai'
import { describe, it } from 'mocha'

import { resolveGameRules } from './gameRules/resolve'
import {
  asAddSeasonPlayer,
  asCreateSeason,
  asSeasonDetail,
  asSeasonPage,
  asSeasonPlayerPage,
  asSeasonRef,
  asUpdateSeason,
  MOST_SEASONS,
  readEverySeason,
  seasonBeside,
  type SeasonPage,
  seasonTeamsLine
} from './seasons'
import { userIdOfGumbo } from './userId'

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
  timezone: 'America/Chicago',
  idempotencyKey: 'create-season-1'
}

function refusal(read: () => unknown): string {
  try {
    read()
  } catch (error) {
    return (error as Error).message
  }
  return 'accepted'
}

describe('a season beside its division', () => {
  it('names a season only when it is not named as its division', () => {
    expect(seasonBeside('C', { id: 'szn_a', name: 'Spring 2027' })).equals(
      'Spring 2027'
    )
    expect(seasonBeside('C', { id: 'szn_c', name: 'C' })).equals(undefined)
    expect(seasonBeside('C', null)).equals(undefined)
    expect(seasonBeside('C', undefined)).equals(undefined)
  })
})

describe('every season of a league', () => {
  it('reads page after page, the most a page holds, until none remain', async () => {
    const all = Array.from({ length: MOST_SEASONS + 3 }, (unused, i) => ({
      ...summary,
      id: `szn_${i}`
    }))
    const asked: unknown[] = []
    const seasons = async (
      leagueId: string,
      page: { limit: number; offset: number }
    ): Promise<SeasonPage> => {
      asked.push([leagueId, page])
      return {
        seasons: all.slice(page.offset, page.offset + page.limit),
        more: page.offset + page.limit < all.length
      }
    }
    expect(
      (await readEverySeason({ seasons }, 'lea_metro')).map(one => one.id)
    ).deep.equals(all.map(one => one.id))
    expect(asked).deep.equals([
      ['lea_metro', { limit: MOST_SEASONS, offset: 0 }],
      ['lea_metro', { limit: MOST_SEASONS, offset: MOST_SEASONS }]
    ])
    // A page that says more but holds none ends the reading.
    expect(
      await readEverySeason(
        { seasons: async () => ({ seasons: [], more: true }) },
        'lea_metro'
      )
    ).deep.equals([])
  })
})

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
      canManage: false,
      canOpenAssessments: false,
      canOpenDrafts: true
    }
    expect(asSeasonDetail(detail)).deep.equals(detail)
    expect(() =>
      asSeasonPage({ seasons: [{ ...summary, divisions: [{}] }], more: false })
    ).throws(TypeError)
    expect(() => asSeasonDetail(summary)).throws(TypeError)
  })

  it('takes a new season with its league, a tidy name, its dates, timezone and retry key', () => {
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
    for (const idempotencyKey of [undefined, 7, 'short', 'x'.repeat(121)])
      expect(
        refusal(() => asCreateSeason({ ...create, idempotencyKey }))
      ).equals('Creation needs a retry key')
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

  it('reads a page of players, and who to add', () => {
    const player = {
      userId: 'usr_demo',
      name: 'Mookie B',
      avatarUrl: null,
      teams: [{ id: 'tem_hawks', name: 'Hawks', division: 'Majors' }],
      added: true
    }
    const page = {
      items: [player],
      nextCursor: null,
      prevCursor: null,
      anchorId: null,
      counts: null
    }
    expect(asSeasonPlayerPage(page)).deep.include({ items: [player] })
    expect(asSeasonPlayerPage({ ...page, total: 4 }).total).equals(4)
    expect(() =>
      asSeasonPlayerPage({ ...page, items: [{ ...player, teams: null }] })
    ).throws(TypeError)
    const userId = userIdOfGumbo(7)
    expect(asAddSeasonPlayer({ userId, name: 'ignored' })).deep.equals({
      userId
    })
    for (const raw of [null, 'x', {}, { userId: '' }, { userId: 7 }])
      expect(() => asAddSeasonPlayer(raw)).throws(TypeError)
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

describe('the line under a season player’s name', () => {
  it('names their teams in the season, or says that they have none', () => {
    expect(seasonTeamsLine([])).equals('Not on a team')
    expect(
      seasonTeamsLine([
        { id: 'tea_1', name: 'Demo Hawks', division: 'Majors' },
        { id: 'tea_2', name: 'Demo Lakes', division: '12U' }
      ])
    ).equals('Demo Hawks · Majors, Demo Lakes · 12U')
  })
})
