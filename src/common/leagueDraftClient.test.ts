import { expect } from 'chai'
import type { Cleaner } from 'cleaners'
import { describe, it } from 'mocha'

import { nativeQuery } from '../test/nativeQuery'
import { leagueDraftClient } from './leagueDraftClient'

describe('typed draft requests', () => {
  it('encodes both identifiers, preserves reviewed versions and separates publication and family confirmation', async () => {
    const calls: Array<[string, string, unknown]> = []
    let response: unknown = { version: 12, state: 'live' }
    const api = leagueDraftClient(
      async <T>(
        method: string,
        path: string,
        read: Cleaner<T>,
        body?: unknown
      ): Promise<T> => {
        calls.push([method, path, body])
        return read(response)
      }
    )
    const league = 'A/B'
    const id = 'Draft #9'
    const root = '/leagues/A%2FB/drafts/Draft%20%239'
    await api.state(league, id, 11, 'undo', 'pick')
    await api.setup(league, id, 10, 'teams', { teamIds: ['one'] })
    const pick = {
      pickId: 'unique',
      version: 11,
      teamId: 'one',
      playerId: 'ted',
      proxy: false
    }
    await api.pick(league, id, pick)
    expect(calls).deep.eq([
      [
        'POST',
        root + '/state',
        { version: 11, action: 'undo', pickId: 'pick' }
      ],
      ['PATCH', root, { version: 10, action: 'teams', teamIds: ['one'] }],
      ['POST', root + '/picks', pick]
    ])
    response = { sources: [], players: [], metrics: [] }
    await api.importPreview(league, id, ['closed'])
    expect(calls.at(-1)).deep.eq([
      'POST',
      root + '/import-preview',
      { assessmentIds: ['closed'] }
    ])
    for (const mode of ['publish', 'announce'] as const) {
      response = {
        version: 20,
        token: 'checked',
        unpicked: 0,
        rows: [
          {
            pickId: 'pick',
            playerName: 'Ted Williams',
            teamName: 'Comets',
            status: 'existing',
            recipients: [{ name: 'Cal Ripken', sent: false }]
          }
        ]
      }
      const review = await api.review(league, id, mode)
      expect(review.rows[0].recipients[0].sent).eq(false)
      response = { version: 21 }
      await api.confirmReview(league, id, mode, review.version, review.token)
      const action = mode === 'publish' ? 'publication' : 'announcements'
      expect(calls.at(-2)?.[1]).eq(root + '/' + action + '/preview')
      expect(calls.at(-1)).deep.eq([
        'POST',
        root + '/' + action + '/' + (mode === 'publish' ? 'commit' : 'send'),
        { version: 20, token: 'checked' }
      ])
    }
    response = { canAdmin: true, drafts: [] }
    expect((await api.list(league)).drafts).length(0)
    expect(calls.at(-1)?.[1]).eq('/leagues/A%2FB/drafts')
    // One `state=` per state asked for.
    await api.list(league, { state: ['live', 'paused'] })
    expect(calls.at(-1)).deep.eq([
      'GET',
      '/leagues/A%2FB/drafts?state=live&state=paused',
      undefined
    ])
    response = {
      divisions: [
        {
          id: 'majors',
          name: 'Majors',
          logoUrl: null,
          leaguePictureUrl: 'https://cdn.example.test/league.png',
          teams: [{ id: 'comets', name: 'Comets' }]
        }
      ]
    }
    expect(await api.divisions(league, id)).deep.eq(response)
    expect(calls.at(-1)).deep.eq(['GET', root + '/divisions', undefined])
    response = { id: 'new' }
    expect((await api.create(league, 'new', 'Sunday draft', 'season')).id).eq(
      'new'
    )
    response = {
      id,
      leagueId: league,
      name: 'Draft',
      season: { id: 'spring', name: 'Spring' },
      state: 'setup',
      version: 0,
      canAdmin: false,
      nextTeamId: null,
      teams: [],
      picks: [],
      mappings: [],
      metrics: [],
      players: [],
      editableSources: []
    }
    expect((await api.board(league, id)).unavailablePlayerIds).deep.eq([])
    expect((await api.board(league, id)).pickedElsewhere).deep.eq([])
    // The board since a token: the whole of it, or that nothing changed.
    expect((await api.boardSince(league, id, 'a+b'))?.name).eq('Draft')
    expect(calls.at(-1)?.[1]).eq(root + '?since=a%2Bb')
    const changed = response
    response = { unchanged: true }
    expect(await api.boardSince(league, id, 'a+b')).eq(null)
    response = changed
    response = {
      ...(response as Record<string, unknown>),
      unavailablePlayerIds: ['disabled'],
      pickedElsewhere: [
        { userId: 'disabled', draft: { id: 'minors', name: 'Minors' } }
      ],
      mappingWarnings: ['spring rubric']
    }
    const cleaned = await api.board(league, id)
    expect(cleaned.pickedElsewhere).deep.eq([
      { userId: 'disabled', draft: { id: 'minors', name: 'Minors' } }
    ])
    expect(cleaned.unavailablePlayerIds).deep.eq(['disabled'])
    expect(cleaned.mappingWarnings).deep.eq(['spring rubric'])
    const source = {
      assessmentId: 'day',
      assessmentName: 'Saturday',
      number: 1
    }
    const observation = {
      assessorId: 'coach',
      author: 'Ozzie Smith',
      included: false,
      scores: {
        arm: { value: 0 },
        composite: { value: null, reason: 'missing' }
      }
    }
    response = {
      ...(response as Record<string, unknown>),
      players: [
        {
          userId: 'p',
          name: 'Ted Williams',
          combined: {},
          notes: [],
          sources: [
            { ...source, state: 'open', observations: [observation] },
            { ...source, assessmentId: 'older' }
          ]
        }
      ]
    }
    const sources = (await api.board(league, id)).players[0].sources
    expect(sources[0].state).eq('open')
    const original = sources[0].observations[0]
    expect(original).deep.include({
      assessorId: 'coach',
      author: 'Ozzie Smith',
      included: false
    })
    expect(original.scores.arm.value).eq(0)
    expect(original.scores.composite).deep.eq({
      value: null,
      reason: 'missing'
    })
    expect(sources[1].observations).deep.eq([])
    // An assessment is setup, open or closed; the retired completed state is refused.
    const board = response as { players: Array<{ sources: object[] }> }
    response = {
      ...board,
      players: [
        {
          ...board.players[0],
          sources: [{ ...board.players[0].sources[0], state: 'completed' }]
        }
      ]
    }
    let refused = false
    await api.board(league, id).catch(() => {
      refused = true
    })
    expect(refused).eq(true)
  })
  it('asks the draft team search for one division and keeps the lines Search draws a team with', async () => {
    const paths: string[] = []
    const api = leagueDraftClient(
      async <T>(
        _method: string,
        path: string,
        read: Cleaner<T>
      ): Promise<T> => {
        paths.push(path)
        return read({
          items: [
            {
              id: 'comets',
              name: 'Comets',
              sources: [],
              imageUrl: 'https://example.test/comets.png',
              cityLine: 'Demo City',
              associations: 'Spring · Demo League',
              extra: true
            },
            {
              id: 'foxes',
              name: 'Foxes',
              sources: [],
              imageUrl: null,
              cityLine: null,
              associations: ''
            }
          ],
          nextCursor: 'foxes'
        })
      }
    )
    const page = await api.teams(
      'A/B',
      'spring',
      new URLSearchParams({ q: 'o', after: 'astros' })
    )
    expect(paths).deep.eq([
      '/teams?q=o&after=astros&draftLeague=A%2FB&season=spring'
    ])
    // Q1: React Native's URLSearchParams keeps its pairs in an own field;
    // copied as an object, that field would become a stray query key.
    await api.teams('A/B', 'spring', nativeQuery('q=o&after=astros'))
    expect(paths.at(-1)).eq(
      '/teams?q=o&after=astros&draftLeague=A%2FB&season=spring'
    )
    expect(page).deep.eq({
      items: [
        {
          id: 'comets',
          name: 'Comets',
          sources: [],
          imageUrl: 'https://example.test/comets.png',
          cityLine: 'Demo City',
          associations: 'Spring · Demo League'
        },
        {
          id: 'foxes',
          name: 'Foxes',
          sources: [],
          imageUrl: null,
          cityLine: null,
          associations: ''
        }
      ],
      nextCursor: 'foxes'
    })
  })
  it('reads a draft’s team or player choices with the picture and lines Search draws them with', async () => {
    const calls: Array<[string, string]> = []
    let response: unknown
    const api = leagueDraftClient(
      async <T>(method: string, path: string, read: Cleaner<T>): Promise<T> => {
        calls.push([method, path])
        return read(response)
      }
    )
    const comets = {
      teamId: 'comets',
      imageUrl: 'https://example.test/comets.png',
      cityLine: 'Demo City',
      associations: 'Spring · Demo League'
    }
    const foxes = {
      teamId: 'foxes',
      imageUrl: null,
      cityLine: null,
      associations: ''
    }
    response = { teams: [{ ...comets, extra: true }, foxes] }
    expect(await api.choices('A/B', 'Draft #9', 'team')).deep.eq({
      teams: [comets, foxes]
    })
    const ted = {
      userId: 'ted',
      avatarUrl: null,
      associations: 'Family of Ted'
    }
    response = { players: [ted] }
    expect(await api.choices('A/B', 'Draft #9', 'player')).deep.eq({
      players: [ted]
    })
    expect(calls).deep.eq([
      ['GET', '/leagues/A%2FB/drafts/Draft%20%239/choices?kind=team'],
      ['GET', '/leagues/A%2FB/drafts/Draft%20%239/choices?kind=player']
    ])
    response = { players: [{ userId: 'ted', avatarUrl: 1, associations: '' }] }
    let refused = false
    await api.choices('A/B', 'Draft #9', 'player').catch(() => {
      refused = true
    })
    expect(refused).eq(true)
  })
})
