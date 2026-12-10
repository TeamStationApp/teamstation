import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import { forbidden } from '../../common/errors'
import { withQueryReplies } from '../../test/queryReplies'
import * as rights from '../groups/rights'
import {
  leagueFieldWindowsOf,
  saveLeagueFieldWindows
} from './leagueFieldWindows'

const actor = { userId: 'owner', isAdmin: false, scopes: [] }
const clock = { now: () => new Date('2027-01-03T10:00:00Z') }
const hours = [{ weekday: 2, start: '16:00', end: '18:00' }]
const windows = [{ from: '2027-03-01', until: '2027-03-12', hours }]
const span = { date: '2027-03-02', start: '17:00', end: '18:00' }
const edits = { windows, blackouts: ['2027-03-09'], timedBlackouts: [span] }

describe('league field hours storage', () => {
  afterEach(() => {
    mock.restoreAll()
  })

  it('reads only the requested league and fields, preserving null versus closed windows', async () => {
    await withQueryReplies(
      [
        [
          'from "league_field_windows"',
          [
            {
              field_id: 'first',
              windows,
              blackouts: [new Date(2027, 2, 9)],
              timed_blackouts: [span]
            },
            {
              field_id: 'second',
              windows: null,
              blackouts: [],
              timed_blackouts: []
            },
            {
              field_id: 'third',
              windows: [],
              blackouts: [],
              timed_blackouts: []
            }
          ],
          query => {
            expect(query.sql).includes('"league_id" = $1')
            expect(query.parameters).deep.equals([
              'league',
              'first',
              'second',
              'third'
            ])
          }
        ]
      ],
      async db => {
        expect((await leagueFieldWindowsOf(db, 'league', [])).size).equals(0)
        const read = await leagueFieldWindowsOf(db, 'league', [
          'first',
          'second',
          'third'
        ])
        expect(read.get('first')).deep.equals({ fieldId: 'first', ...edits })
        expect(read.get('second')?.windows).equals(null)
        expect(read.get('third')?.windows).deep.equals([])
      }
    )
  })

  it('validates before storage, rejects an absent field and respects league administration', async () => {
    const permission = mock.method(rights, 'requireGroupAdmin', async () => {
      throw forbidden()
    })
    await withQueryReplies([], async db => {
      const refused = await saveLeagueFieldWindows(
        db,
        actor,
        'league',
        'field',
        {}
      ).catch((error: unknown) => error)
      expect(refused).property('code', 'forbidden')
      expect(permission.mock.calls[0].arguments.slice(1)).deep.equals([
        actor,
        { kind: 'league', id: 'league' }
      ])
    })
    permission.mock.mockImplementation(async () => undefined)
    await withQueryReplies([], async db => {
      const refused = await saveLeagueFieldWindows(
        db,
        actor,
        'league',
        'field',
        { windows: 1 }
      ).catch((error: unknown) => error)
      expect(refused).property('code', 'badRequest')
    })
    await withQueryReplies(
      [
        ['pg_advisory_xact_lock', []],
        ['from "venue_fields"', []]
      ],
      async db => {
        const refused = await saveLeagueFieldWindows(
          db,
          actor,
          'league',
          'missing',
          {}
        ).catch((error: unknown) => error)
        expect(refused).property('code', 'notFound')
      }
    )
  })

  it('upserts scoped values, refreshes affected warnings in the transaction, and clears overrides', async () => {
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    for (const value of [
      edits,
      { windows: null, blackouts: [], timedBlackouts: [] }
    ]) {
      let refreshed = false
      await withQueryReplies(
        [
          [
            'pg_advisory_xact_lock',
            [],
            q => {
              expect(q.parameters[0]).deep.equals([
                'schedule-league:league',
                'schedule-setup:league'
              ])
            }
          ],
          [
            'from "venue_fields"',
            [{ id: 'field' }],
            q => {
              expect(q.sql).includes('"deleted_at" is null')
            }
          ],
          [
            'insert into "league_field_windows"',
            [],
            q => {
              expect(q.sql).includes(
                'on conflict ("league_id", "field_id") do update'
              )
              expect(q.parameters.slice(0, 5)).deep.equals([
                'league',
                'field',
                value.windows == null ? null : JSON.stringify(value.windows),
                value.blackouts,
                JSON.stringify(value.timedBlackouts)
              ])
            }
          ]
        ],
        async db => {
          const result = await saveLeagueFieldWindows(
            db,
            actor,
            'league',
            'field',
            value,
            clock,
            async (trx, ids) => {
              expect(trx.isTransaction).equals(true)
              expect(ids).deep.equals(['field'])
              refreshed = true
            }
          )
          expect(result).deep.equals({ fieldId: 'field', ...value })
          expect(refreshed).equals(true)
        }
      )
    }
  })
})
