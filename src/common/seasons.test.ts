import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  asAddSeasonPlayer,
  asCreateSeason,
  asSeasonDetail,
  asSeasonPage,
  asSeasonPlayerChanges,
  asSeasonPlayerPage,
  asSeasonRef,
  asUpdateSeason,
  currentSeason,
  isSeasonId,
  MOST_SEASONS,
  readEverySeason,
  SEASON_CHOICE_MAX,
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
    // An older server sends no slug.
    expect(asSeasonDetail(detail)).deep.equals({ ...detail, slug: undefined })
    const slug = 'spring2027-4f8m'
    expect(asSeasonDetail({ ...detail, slug }).slug).equals(slug)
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
    expect(asAddSeasonPlayer({ userId, note: 'ignored' })).deep.equals({
      userId
    })
    for (const raw of [null, 'x', {}, { userId: '' }, { userId: 7 }])
      expect(() => asAddSeasonPlayer(raw)).throws(TypeError)
  })

  it('reads a player to make by name, with the choice among the matches', () => {
    const userId = userIdOfGumbo(7)
    const name = { firstName: ' Hank ', lastName: 'Aaron' }
    const body = { name, operationId: 'form-1' }
    const read = { firstName: 'Hank', lastName: 'Aaron' }
    expect(asAddSeasonPlayer(body)).deep.equals({
      name: read,
      operationId: 'form-1'
    })
    expect(
      asAddSeasonPlayer({
        ...body,
        name: { ...name, birthDate: '2014-08-16' },
        matchUserId: userId,
        registrationVersion: 0,
        note: 'ignored'
      })
    ).deep.equals({
      name: { ...read, birthDate: '2014-08-16' },
      operationId: 'form-1',
      matchUserId: userId,
      registrationVersion: 0
    })
    expect(
      asAddSeasonPlayer({
        ...body,
        name: { ...name, birthDate: null },
        createDistinct: true
      })
    ).deep.equals({
      name: { ...read, birthDate: null },
      operationId: 'form-1',
      createDistinct: true
    })
    for (const wrong of [
      { userId },
      { operationId: undefined },
      { operationId: 'a b' },
      { operationId: 'x'.repeat(101) },
      { name: null },
      { name: 'Hank Aaron' },
      { name: { firstName: '', lastName: ' ' } },
      { name: { ...name, birthDate: '9999-01-01' } },
      { createDistinct: false },
      { matchUserId: '' },
      { matchUserId: 7 },
      { matchUserId: userId, createDistinct: true },
      { registrationVersion: 0 },
      { matchUserId: userId, registrationVersion: -1 },
      { matchUserId: userId, registrationVersion: '0' }
    ])
      expect(
        () => asAddSeasonPlayer({ ...body, ...wrong }),
        JSON.stringify(wrong)
      ).throws()
  })

  it('reads whom a Save adds and removes, each once, 5,000 together at most', () => {
    const [one, two] = [userIdOfGumbo(7), userIdOfGumbo(8)]
    expect(
      asSeasonPlayerChanges({ add: [one, one], remove: [two] })
    ).deep.equals({ add: [one], remove: [two] })
    expect(asSeasonPlayerChanges({ add: [], remove: [] })).deep.equals({
      add: [],
      remove: []
    })
    const many = Array.from({ length: SEASON_CHOICE_MAX }, (_, i) =>
      userIdOfGumbo(i + 1)
    )
    expect(asSeasonPlayerChanges({ add: many, remove: [] }).add).length(5000)
    expect(() =>
      asSeasonPlayerChanges({
        add: many,
        remove: [userIdOfGumbo(SEASON_CHOICE_MAX + 1)]
      })
    ).throws(TypeError, 'Choose at most 5,000 players at a time')
    expect(() => asSeasonPlayerChanges({ add: [one], remove: [one] })).throws(
      TypeError,
      'not both'
    )
    for (const raw of [
      null,
      {},
      { add: [one] },
      { add: one, remove: [] },
      { add: [7], remove: [] },
      { add: [], remove: ['usr_nobody'] }
    ])
      expect(() => asSeasonPlayerChanges(raw)).throws(TypeError)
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

describe('a league’s current season', () => {
  const season = (
    id: string,
    startsOn: string,
    endsOn: string
  ): { id: string; startsOn: string; endsOn: string } => ({
    id,
    startsOn,
    endsOn
  })
  const past = season('szn_past', '2026-03-01', '2026-05-31')
  const older = season('szn_older', '2025-03-01', '2025-05-31')
  const spring = season('szn_spring', '2027-03-01', '2027-05-31')
  const fall = season('szn_fall', '2027-09-01', '2027-11-30')
  const idOn = (
    today: string,
    seasons = [fall, spring, past, older]
  ): unknown => currentSeason(seasons, today)?.id

  it('is the one whose dates hold today, first and last day included', () => {
    expect(idOn('2027-03-01')).equals('szn_spring')
    expect(idOn('2027-05-31')).equals('szn_spring')
    // Of two that hold it, the one that started last.
    const year = season('szn_year', '2027-01-01', '2027-12-31')
    expect(idOn('2027-04-01', [year, spring])).equals('szn_spring')
  })

  it('is else the next to start, else the last to have ended, else none', () => {
    expect(idOn('2027-02-01')).equals('szn_spring')
    expect(idOn('2027-07-01')).equals('szn_fall')
    expect(idOn('2028-01-01')).equals('szn_fall')
    expect(idOn('2026-12-01', [older, past])).equals('szn_past')
    expect(idOn('2027-01-01', [])).equals(undefined)
  })
})

describe('a season’s id', () => {
  it('starts as a season’s does, and is nothing else', () => {
    expect(isSeasonId('szn_a-1_B')).equals(true)
    for (const other of ['sea_a', 'szn_', 'szn_a/b', '', 'none', null, 4])
      expect(isSeasonId(other), String(other)).equals(false)
  })
})
