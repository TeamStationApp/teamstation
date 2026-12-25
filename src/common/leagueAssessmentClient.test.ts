import { expect } from 'chai'
import type { Cleaner } from 'cleaners'
import { describe, it } from 'mocha'

import { fieldExample } from '../test/assessmentExamples'
import { nativeQuery } from '../test/nativeQuery'
import { leagueAssessmentClient } from './leagueAssessmentClient'

describe('league assessment client', () => {
  it('encodes identities and query parameters and sends versioned edits to the collection they belong to', async () => {
    const captured: Array<{ method: string; path: string; body: unknown }> = []
    let response: unknown = { version: 2 }
    const api = leagueAssessmentClient(
      async <T>(
        method: string,
        path: string,
        clean: Cleaner<T>,
        body?: unknown
      ): Promise<T> => {
        captured.push({ method, path, body })
        return clean(response)
      }
    )
    const league = 'my/league'
    const record = 'Saturday #1'
    const root = '/leagues/my%2Fleague/assessments/Saturday%20%231'
    await api.update(league, record, { version: 1, state: 'closed' })
    await api.rubric(league, record, { version: 1, ratings: [] })
    await api.participant(league, record, 'players', 'a/b', false, {
      version: 1,
      number: 0
    })
    await api.participant(league, record, 'assessors', 'c', true, {
      version: 1
    })
    response = { version: 2, numbered: 3 }
    expect(await api.number(league, record, 1)).deep.eq(response)
    response = { version: 2, added: 11 }
    expect(
      await api.addFromSeason(league, record, {
        version: 1,
        all: true,
        exceptIds: ['p']
      })
    ).deep.eq(response)
    response = { version: 2 }
    await api.entry(league, record, 'p', 'A', 0, 1, 'c')
    await api.include(league, record, 'p', 'c', false, 1)
    await api.enroll(league, record, 'batch', [])
    expect(captured.map(c => [c.method, c.path.replace(root, '')])).deep.eq([
      ['PATCH', ''],
      ['PUT', '/rubric'],
      ['PUT', '/players/a%2Fb'],
      ['DELETE', '/assessors/c'],
      ['POST', '/numbering'],
      ['POST', '/season-players'],
      ['PUT', '/entries/p/A'],
      ['PUT', '/inclusions/p/c'],
      ['POST', '/enrollment/commit']
    ])
    expect(captured[5].body).deep.eq({
      version: 1,
      all: true,
      exceptIds: ['p']
    })
    expect(captured[6].body).deep.eq({
      version: 1,
      value: 0,
      expectedAssessorId: 'c'
    })
    const fixture = fieldExample()
    response = fixture.assessment
    expect((await api.detail(league, record)).assigned).eq(true)
    response = fixture
    expect(
      (await api.results(league, record)).players[0].observations[0].note
    ).eq('Clean throw')
    expect(captured.at(-1)?.path).eq(root + '/results')
    // A server from before the token sends none.
    expect((await api.results(league, record)).token).eq(undefined)
    response = { ...fixture, token: 'held.1' }
    expect((await api.results(league, record)).token).eq('held.1')
    // A poll sends it back, and reads the results or that they stand.
    const next = await api.resultsSince(league, record, 'held/1')
    expect(captured.at(-1)?.path).eq(root + '/results?since=held%2F1')
    expect([next?.token, next?.players.length]).deep.eq(['held.1', 2])
    response = { unchanged: true }
    expect(await api.resultsSince(league, record, 'held.1')).eq(null)
    response = fixture
    // Narrowed to some players: one repeated filter each, encoded.
    await api.results(league, record, ['a/b', 'c d'])
    expect(captured.at(-1)?.path).eq(
      root + '/results?player=a%2Fb&player=c%20d'
    )
    // The caller's own readings alone.
    expect((await api.myResults(league, record)).players).length.greaterThan(0)
    expect(captured.at(-1)?.path).eq(root + '/results?assessor=me')
    const runner = {
      userId: 'runner',
      avatarUrl: 'https://example.test/runner.png',
      associations: 'Guardian of Ted'
    }
    response = { people: [{ ...runner, extra: true }] }
    expect(await api.people(league, record, 'assessor')).deep.eq({
      people: [runner]
    })
    expect(captured.at(-1)?.path).eq(root + '/people?role=assessor')
    response = { people: [{ ...runner, avatarUrl: null }] }
    expect((await api.people(league, record, 'player')).people[0]).deep.eq({
      ...runner,
      avatarUrl: null
    })
    expect(captured.at(-1)).deep.eq({
      method: 'GET',
      path: root + '/people?role=player',
      body: undefined
    })
    response = { canAdmin: false, assessments: [fixture.assessment] }
    expect((await api.list(league)).assessments).length(1)
    expect(captured.at(-1)?.path).eq('/leagues/my%2Fleague/assessments')
    // A summary from a server that does not send `assigned` still parses.
    const summary: Record<string, unknown> = { ...fixture.assessment }
    delete summary.assigned
    response = { canAdmin: false, assessments: [summary] }
    const [plain] = (await api.list(league)).assessments
    expect(plain.assigned).eq(undefined)
    expect(plain.name).eq(summary.name)
    // `assigned` is kept, and each state asked for is its own `state=`.
    response = {
      canAdmin: false,
      assessments: [{ ...summary, assigned: true, extra: 1 }]
    }
    const [mine] = (await api.list(league, { state: ['open', 'closed'] }))
      .assessments
    expect(mine.assigned).eq(true)
    expect(mine).not.have.property('extra')
    expect(captured.at(-1)?.path).eq(
      '/leagues/my%2Fleague/assessments?state=open&state=closed'
    )
    response = { canAdmin: false, assessments: [{ ...summary, assigned: 1 }] }
    let refused: unknown
    await api.list(league).catch((error: unknown) => {
      refused = error
    })
    expect(refused).instanceOf(TypeError)
    response = { id: 'new' }
    expect(
      await api.create(league, {
        id: 'new',
        seasonId: 'season',
        name: 'Sunday'
      })
    ).deep.eq(response)
    response = { rows: [] }
    await api.preview(league, record, [])
    response = { csv: 'Player #' }
    expect(
      (await api.csv(league, record, new URLSearchParams('format=csv-json')))
        .csv
    ).eq('Player #')
    response = {
      items: [{ id: 'p', name: 'Frank Thomas', sources: ['Fall'] }],
      nextCursor: null
    }
    const search = new URLSearchParams({ q: 'Frank Thomas' })
    expect(
      (await api.search(league, 'player', search)).items[0].sources
    ).deep.eq(['Fall'])
    await api.teams(league, 'season', search)
    expect(captured.at(-2)?.path).eq(
      '/users?q=Frank+Thomas&poolLeague=my%2Fleague&poolRole=player'
    )
    expect(captured.at(-1)?.path).eq(
      '/teams?q=Frank+Thomas&draftLeague=my%2Fleague&season=season'
    )
    // Q1: a React Native URLSearchParams is copied by its string, so its own
    // pairs field never becomes a query key.
    const native = nativeQuery('q=Frank+Thomas&limit=20&after=p')
    await api.search(league, 'player', native)
    expect(captured.at(-1)?.path).eq(
      '/users?q=Frank+Thomas&limit=20&after=p&poolLeague=my%2Fleague&poolRole=player'
    )
    await api.teams(league, 'season', native)
    expect(captured.at(-1)?.path).eq(
      '/teams?q=Frank+Thomas&limit=20&after=p&draftLeague=my%2Fleague&season=season'
    )
    response = [{ id: 'winter', name: 'Winter team' }]
    expect(await api.priorTeams(league)).deep.eq(response)
    expect(captured.at(-1)?.path).eq('/teams?poolLeague=my%2Fleague')
    expect(search.has('poolRole')).eq(false)
    response = { version: 3 }
    await api.participant(league, record, 'players', 'a/b', true, {
      version: 2,
      discardEntries: true
    })
    expect(captured.at(-1)).deep.eq({
      method: 'DELETE',
      path: root + '/players/a%2Fb',
      body: { version: 2, discardEntries: true }
    })
  })
})
