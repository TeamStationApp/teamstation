import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import { forbidden } from '../../common/errors'
import { withQueryReplies } from '../../test/queryReplies'
import { venueClaimsStore } from '../../test/venueClaimsStore'
import * as rights from '../groups/rights'
import {
  leagueFieldWindowsOf,
  leagueRowsOf,
  rowKey,
  saveLeagueFieldWindows
} from './leagueFieldWindows'
import type { ClaimRow } from './ownership'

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

  it('reads several leagues’ rows on the fields in one read, each under its league and field', async () => {
    const row = {
      windows,
      blackouts: [],
      timed_blackouts: []
    }
    await withQueryReplies(
      [
        [
          'league_id = any($1::text[]) and "field_id" in ($2, $3)',
          [
            { ...row, league_id: 'west', field_id: 'first' },
            { ...row, league_id: 'east', field_id: 'first', windows: null }
          ],
          query => {
            expect(query.parameters).deep.equals([
              ['west', 'east', 'north'],
              'first',
              'second'
            ])
          }
        ]
      ],
      async db => {
        const read = await leagueFieldWindowsOf(
          db,
          ['west', 'east', 'north'],
          ['first', 'second']
        )
        expect([...read.keys()]).deep.equals([
          rowKey('west', 'first'),
          rowKey('east', 'first')
        ])
        expect(read.get(rowKey('west', 'first'))?.windows).deep.equals(windows)
        expect(read.get(rowKey('east', 'first'))?.windows).equals(null)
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
        [
          'select "venue_id" from "venue_fields"',
          [],
          q => {
            // The venue is read before any lock, with no row lock.
            expect(q.sql).not.includes('for share')
          }
        ]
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
          ['select "venue_id" from "venue_fields"', [{ venue_id: 'venue' }]],
          [
            'pg_advisory_xact_lock',
            [],
            q => {
              // The venue's key first, as endClaim takes it before the
              // league's setup key.
              expect(q.parameters[0]).deep.equals(['venue:venue'])
            }
          ],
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
              expect(q.sql).includes('for share')
            }
          ],
          // Nothing matured to settle: no claim is read beyond that.
          ['from "venue_claims"', []],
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

  it('refuses a save opened before the league’s role changed, storing nothing, and saves one that matches or says nothing', async () => {
    mock.method(rights, 'requireGroupAdmin', async () => undefined)
    const now = clock.now()
    const owner: ClaimRow = {
      id: 'vcl_league',
      venue_id: 'venue',
      league_id: 'league',
      kind: 'claim',
      requested_by: 'usr',
      status: 'approved',
      requested_at: new Date('2026-12-01'),
      approves_at: new Date('2026-12-08'),
      decided_by: null,
      decided_at: null
    }
    for (const [claims, usesFieldTimes, saved] of [
      // Its claim ended: it no longer keeps the field's times.
      [[], true, false],
      [[owner], false, false],
      [[owner], true, true],
      [[], false, true],
      [[], undefined, true]
    ] as Array<[ClaimRow[], boolean | undefined, boolean]>) {
      const store = venueClaimsStore(now, claims)
      let refreshed = false
      await withQueryReplies(store.reply, async db => {
        const save = saveLeagueFieldWindows(
          db,
          actor,
          'league',
          'field',
          { ...edits, ...(usesFieldTimes != null && { usesFieldTimes }) },
          clock,
          async () => {
            refreshed = true
          }
        )
        if (saved)
          expect(await save).deep.equals({ fieldId: 'field', ...edits })
        else
          expect(await save.catch((error: unknown) => error)).property(
            'code',
            'conflict'
          )
      })
      expect(store.rows.has('league')).equals(saved)
      expect(refreshed).equals(saved)
      // The role is read only to check what the save says.
      expect(store.log.includes('claims read')).equals(usesFieldTimes != null)
    }
    await withQueryReplies([], async db => {
      const refused = await saveLeagueFieldWindows(
        db,
        actor,
        'league',
        'field',
        {
          ...edits,
          usesFieldTimes: 'yes'
        }
      ).catch((error: unknown) => error)
      expect(refused).property('code', 'badRequest')
    })
  })

  it('reads each league’s row on each field asked for in one read, by the pairs', async () => {
    await withQueryReplies(
      [
        [
          '("league_id", "field_id") in (($1, $2), ($3, $4))',
          [
            {
              league_id: 'a',
              field_id: 'first',
              windows,
              blackouts: [],
              timed_blackouts: []
            }
          ],
          query => {
            expect(query.parameters).deep.equals(['a', 'first', 'b', 'first'])
          }
        ]
      ],
      async db => {
        expect((await leagueRowsOf(db, [])).size).equals(0)
        const rows = await leagueRowsOf(db, [
          { leagueId: 'a', fieldId: 'first' },
          { leagueId: 'b', fieldId: 'first' },
          { leagueId: 'a', fieldId: 'first' }
        ])
        expect(rows.get(rowKey('a', 'first'))?.windows).deep.equals(windows)
        expect(rows.has(rowKey('b', 'first'))).equals(false)
      }
    )
  })
})
