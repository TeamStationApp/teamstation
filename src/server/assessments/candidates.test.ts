import { mock } from 'node:test'

import { expect } from 'chai'
import { sql } from 'kysely'
import { afterEach, describe, it } from 'mocha'

import { withQueryReplies } from '../../test/queryReplies'
import * as rights from '../groups/rights'
import * as names from '../users/nameBook'
import * as access from './access'
import {
  assessmentCandidates,
  draftTeamCandidates,
  selectionQuery
} from './candidates'

const actor = { userId: 'admin', isAdmin: false, scopes: [] }
const player = { poolLeague: 'league', poolRole: 'player' }
describe('league participant search contracts', () => {
  afterEach(() => {
    mock.restoreAll()
  })
  it('requires explicit scopes, accepts only their own filters and bounds every page', () => {
    const team = { draftLeague: 'league', season: 'season' }
    for (const [q, teams] of [
      [{ poolRole: 'player' }, false],
      [{ poolLeague: 'l' }, false],
      [{ ...player, after: ['two'] }, false],
      [{ ...player, sourceSeason: ' ' }, false],
      [{ ...player, limit: '0' }, false],
      [{ ...player, limit: '101' }, false],
      [{ ...player, limit: 'x' }, false],
      [{ ...player, forTeam: 'team' }, false],
      [{ ...player, poolRole: 'assessor', sourceDivision: '12U' }, false],
      [{ draftLeague: 'league' }, true],
      [{ ...team, season: ['one', 'two'] }, true]
    ] as const)
      expect(() => selectionQuery(q, teams)).to.throw()
    expect(selectionQuery({ ...team, q: 'HawKs', limit: '5' }, true)).includes({
      leagueId: 'league',
      season: 'season',
      q: 'hawks',
      limit: 5
    })
  })
  it('paginates matching visible names across batches while keeping each displayed source', async () => {
    mock.method(rights, 'requireGroupAdmin', async () => {})
    mock.method(access, 'eligiblePoolPlayer', async () => sql`true`)
    mock.method(
      names,
      'shortNamesOf',
      async (_db: unknown, ids: string[]) =>
        new Map(
          ids.map(id => [id, id.startsWith('show') ? 'Tim Raines' : 'other'])
        )
    )
    const first = Array.from({ length: 100 }, (_, i) => ({
      id: 'hidden-' + String(i).padStart(3, '0'),
      sources: []
    }))
    const visible = [
      { id: 'show-a', sources: ['Comets'] },
      { id: 'show-b', sources: ['Owls'] }
    ]
    await withQueryReplies(
      [
        [
          'from "users"',
          [...first, visible[0]],
          q => expect(q.parameters).includes(101)
        ],
        [
          'from "users"',
          visible,
          q => expect(q.parameters).includes('hidden-099')
        ],
        [
          'from "users"',
          [visible[1]],
          q => expect(q.parameters).includes('show-a')
        ]
      ],
      async db => {
        const query = {
          ...player,
          q: 'TIM',
          limit: '1',
          sourceTeam: 'team',
          sourceSeason: 'year',
          sourceDivision: '12U'
        }
        const empty = await assessmentCandidates(db, actor, query)
        expect(empty).deep.eq({ items: [], nextCursor: 'hidden-099' })
        const result = await assessmentCandidates(db, actor, {
          ...query,
          after: empty.nextCursor
        })
        expect(result).deep.eq({
          items: [{ ...visible[0], name: 'Tim Raines' }],
          nextCursor: 'show-a'
        })
        expect(
          await assessmentCandidates(db, actor, {
            ...query,
            after: result.nextCursor
          })
        ).deep.eq({
          items: [{ ...visible[1], name: 'Tim Raines' }],
          nextCursor: null
        })
      }
    )
    await withQueryReplies([['from "users"', []]], async db => {
      expect(
        await assessmentCandidates(db, actor, {
          poolRole: 'assessor',
          poolLeague: 'league',
          after: 'end'
        })
      ).deep.eq({ items: [], nextCursor: null })
    })
    await withQueryReplies(
      [
        ['from "seasons"', [{ id: 'year' }]],
        [
          'from "teams"',
          [
            { id: 'a', name: 'Comets' },
            { id: 'b', name: 'Foxes' }
          ]
        ]
      ],
      async db => {
        expect(
          await draftTeamCandidates(db, actor, {
            draftLeague: 'league',
            season: 'year',
            q: '',
            after: '0',
            limit: '1'
          })
        ).deep.eq({
          items: [{ id: 'a', name: 'Comets', sources: [] }],
          nextCursor: 'a'
        })
      }
    )
  })
})
