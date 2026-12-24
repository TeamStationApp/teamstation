import assert from 'node:assert/strict'
import { mock } from 'node:test'

import { expect } from 'chai'
import { sql } from 'kysely'
import { afterEach, describe, it } from 'mocha'

import { withQueryReplies } from '../../test/queryReplies'
import * as edits from '../admin/people'
import * as locks from '../db/advisoryLocks'
import * as rights from '../groups/rights'
import * as names from '../users/nameBook'
import * as access from './access'
import {
  assessmentCandidates,
  draftTeamCandidates,
  reviewRegistrationMatches,
  selectionQuery
} from './candidates'
import * as registrations from './playerRegistrations'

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
      [{ ...player, sourceDivision: ' ' }, false],
      [{ ...player, limit: '0' }, false],
      [{ ...player, limit: '101' }, false],
      [{ ...player, limit: 'x' }, false],
      [{ ...player, forTeam: 'team' }, false],
      [{ ...player, poolRole: 'assessor', sourceDivision: 'year' }, false],
      [{ ...player, sourceSeason: '12U' }, false],
      [{ draftLeague: 'league' }, true],
      [{ ...team, season: ['one', 'two'] }, true],
      [{ draftLeague: 'league', division: 'division' }, true]
    ] as const)
      expect(() => selectionQuery(q, teams)).to.throw()
    expect(selectionQuery({ ...team, q: 'HawKs', limit: '5' }, true)).includes({
      leagueId: 'league',
      season: 'season',
      q: 'hawks',
      limit: 5
    })
  })
  it('bounds exact review, compares single names to their visible spelling, and projects only registration versions', async () => {
    mock.method(edits, 'lockPlayerEdits', async () => {})
    mock.method(locks, 'lockKeysShared', async () => {})
    mock.method(rights, 'requireGroupAdmin', async () => {})
    mock.method(access, 'eligiblePoolPlayer', () => sql`true`)
    mock.method(
      names,
      'shortNamesOf',
      async () => new Map([['player', 'Ichiro']])
    )
    mock.method(
      registrations,
      'readPlayerRegistrations',
      async () => new Map([['player', { birthDate: '2015-08-15', version: 3 }]])
    )
    const first = {
      ...player,
      registrationFirstName: 'Ichiro',
      registrationLastName: ''
    }
    await withQueryReplies(
      q => {
        if (
          q.sql.includes('lower(trim(users.first_name))') &&
          q.parameters.includes('overflow')
        )
          return Array(51).fill({ id: 'player' })
        return [{ id: 'player' }]
      },
      async db => {
        const read = async (
          change: Record<string, unknown> = {}
        ): ReturnType<typeof reviewRegistrationMatches> =>
          await reviewRegistrationMatches(db, actor, { ...first, ...change })
        const match = {
          userId: 'player',
          name: 'Ichiro',
          registrationVersion: 3
        }
        expect(await read()).deep.eq({ matches: [match] })
        expect(
          await read({
            registrationFirstName: '',
            registrationLastName: 'Private'
          })
        ).deep.eq({ matches: [] })
        expect(
          await read({
            registrationFirstName: 'Ichiro',
            registrationLastName: 'Suzuki'
          })
        ).deep.eq({ matches: [match] })
        await assert.rejects(
          read({
            registrationFirstName: 'overflow',
            registrationLastName: 'Suzuki'
          }),
          /Too many matches/
        )
        await assert.rejects(read({ q: 'extra' }), /only the league/)
        await assert.rejects(
          read({ registrationFirstName: '' }),
          /Enter a player name/
        )
      }
    )
  })
  it('finds a fully known name without exposing hidden parts during pool search', async () => {
    mock.method(rights, 'requireGroupAdmin', async () => {})
    mock.method(access, 'eligiblePoolPlayer', () => sql`true`)
    mock.method(
      names,
      'shortNamesOf',
      async () => new Map([['player', 'Tim R.']])
    )
    await withQueryReplies(
      () => [
        {
          id: 'player',
          first_name: 'Tim',
          last_name: 'Raines',
          sources: ['Owls']
        }
      ],
      async db => {
        for (const q of ['Tim', 'Tim Raines', 'Raines Tim']) {
          expect(
            (await assessmentCandidates(db, actor, { ...player, q })).items
          ).deep.eq([{ id: 'player', name: 'Tim R.', sources: ['Owls'] }])
        }
        for (const q of ['Rain', 'Raines', 'Tim Rai', '!!!'])
          expect(
            (await assessmentCandidates(db, actor, { ...player, q })).items
          ).deep.eq([])
      }
    )
  })
  it('paginates matching visible names across batches while keeping each displayed source', async () => {
    mock.method(rights, 'requireGroupAdmin', async () => {})
    mock.method(access, 'eligiblePoolPlayer', () => sql`true`)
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
          sourceDivision: 'year'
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
