import { expect } from 'chai'
import type { Cleaner } from 'cleaners'
import { describe, it } from 'mocha'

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
    response = { id: 'new' }
    expect((await api.create(league, 'new', 'Sunday draft', 'season')).id).eq(
      'new'
    )
    response = {
      id,
      leagueId: league,
      name: 'Draft',
      seasonId: 'spring',
      state: 'setup',
      version: 0,
      canAdmin: false,
      seasonName: 'Spring',
      nextTeamId: null,
      teams: [],
      picks: [],
      mappings: [],
      metrics: [],
      players: [],
      editableSources: []
    }
    expect((await api.board(league, id)).nextTeamId).eq(null)
  })
})
