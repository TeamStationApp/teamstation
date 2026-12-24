import assert from 'node:assert/strict'
import { mock } from 'node:test'

import { expect } from 'chai'
import { sql } from 'kysely'
import { afterEach, beforeEach, describe, it } from 'mocha'

import type { EnrollmentReview } from '../../common/assessmentEnrollment'
import { withQueryReplies } from '../../test/queryReplies'
import * as people from '../admin/people'
import * as locks from '../db/advisoryLocks'
import * as retries from '../db/syncIdempotency'
import * as rights from '../groups/rights'
import * as identity from '../teams/addPlayers'
import * as names from '../users/nameBook'
import * as peopleIds from '../users/survivors'
import * as access from './access'
import * as candidates from './candidates'
import { commitEnrollment, previewEnrollment } from './enrollment'
import * as registrations from './playerRegistrations'
import * as service from './service'

const actor = { userId: 'league-admin', isAdmin: false, scopes: [] }
const first = { rowKey: '1', firstName: 'Tim', lastName: 'Raines', number: 0 }
const next = { rowKey: '2', firstName: 'Rod', lastName: 'Carew', number: 10 }
describe('assessment registration review and decision rules', () => {
  let namesShown: Map<string, string>
  // One mock per test: a second `mock.method` on it would leave this one in
  // place after `restoreAll`, leaking into every later test file.
  let shortNames: ReturnType<typeof mock.method>
  let committed: Array<{ id: string; number: number | null }>
  beforeEach(() => {
    committed = []
    namesShown = new Map([['runner', 'Tim R']])
    mock.method(people, 'lockPlayerEdits', async () => {})
    mock.method(rights, 'requireGroupAdmin', async () => {})
    mock.method(access, 'eligiblePoolPlayer', () => sql`true`)
    mock.method(access, 'lockedAssessment', async () => ({ version: 10 }))
    mock.method(locks, 'lockKeys', async () => {})
    mock.method(locks, 'lockKeysShared', async () => {})
    shortNames = mock.method(names, 'shortNamesOf', async () => namesShown)
    mock.method(
      peopleIds,
      'survivorsOf',
      async (_db: unknown, ids: string[]) => new Map(ids.map(id => [id, id]))
    )
    mock.method(identity, 'createPlayerIdentity', async () => 'new')
    mock.method(
      service,
      'savePoolPlayer',
      async (_trx: unknown, _a: string, id: string, number: number | null) => {
        committed.push({ id, number })
      }
    )
    mock.method(
      retries,
      'answerOnce',
      async (
        _db: unknown,
        _call: unknown,
        steps: Parameters<typeof retries.answerOnce>[2]
      ) => await steps.write(undefined)
    )
  })
  afterEach(() => {
    mock.restoreAll()
  })
  it('builds a per-row review, lets intervening unrelated changes stand and records exactly the chosen outcomes', async () => {
    let present = false
    const enrolled: unknown[] = []
    await withQueryReplies(
      q => {
        if (q.sql.includes('from "users"'))
          return q.parameters.includes('Tim') ? [{ id: 'runner' }] : []
        if (q.sql.includes('from "assessment_players"'))
          return present
            ? [
                { user_id: 'runner', number: 0 },
                { user_id: 'other', number: 15 }
              ]
            : [{ user_id: 'runner', number: 0 }]
        if (q.sql.includes('update "league_assessments"')) return []
        if (q.sql.includes('insert into season_players')) {
          enrolled.push(q.parameters[0])
          return []
        }
        throw new Error(q.sql)
      },
      async db => {
        const skip = { ...next, rowKey: '3' }
        const result = await previewEnrollment(db, actor, 'league', 'day', [
          first,
          next,
          skip
        ])
        expect(
          result.rows.map(r => [r.duplicateNumber, r.duplicateName])
        ).deep.eq([
          [false, false],
          [true, true],
          [true, true]
        ])
        expect(result.rows[0].matches).deep.eq([
          { userId: 'runner', name: 'Tim R', enrolled: true, number: 0 }
        ])
        present = true
        const [a, b, c] = result.rows
        const reply = await commitEnrollment(db, actor, 'league', 'day', {
          key: 'key',
          rows: [
            { ...a, action: 'match', userId: 'runner' },
            { ...b, action: 'create' },
            { ...c, action: 'skip' }
          ]
        })
        expect(reply).deep.eq({
          version: 11,
          rows: [
            { rowKey: '1', userId: 'runner', outcome: 'already' },
            { rowKey: '2', userId: 'new', outcome: 'created' },
            { rowKey: '3', userId: null, outcome: 'skipped' }
          ]
        })
        expect(committed).deep.eq([{ id: 'new', number: 10 }])
        // Only whoever this file added joins the season.
        expect(enrolled).deep.eq([['new']])
        await assert.rejects(
          commitEnrollment(db, { ...actor, viaTess: true }, 'league', 'day', {
            key: 'one',
            rows: [
              { ...a, action: 'skip' },
              { ...c, action: 'skip' }
            ]
          }),
          /one player/
        )
        await assert.rejects(
          commitEnrollment(db, actor, 'league', 'day', { rows: [] }),
          /retry key/
        )
      }
    )
  })
  it('caps partial-name scans on a public initial and counts ambiguity only for shown matches', async () => {
    const surname = { ...first, firstName: '' }
    let count = 51
    namesShown.clear()
    await withQueryReplies(
      q => {
        if (!q.sql.includes('from "users"')) return []
        expect(q.sql).includes('lower(left(trim("users"."last_name"), 1))')
        return Array.from({ length: count }, (_, i) => {
          const id = String(i)
          return {
            id,
            firstName: 'Tim',
            lastName: 'Raines',
            displayName: 'Tim Raines'
          }
        })
      },
      async db => {
        const preview = async (): Promise<EnrollmentReview> =>
          (await previewEnrollment(db, actor, 'league', 'day', [surname]))
            .rows[0]
        for (let i = 0; i < count; i++) namesShown.set(String(i), 'Tim R')
        expect((await preview()).matches).deep.eq([])
        for (let i = 0; i < count; i++) namesShown.set(String(i), 'Tim Raines')
        await assert.rejects(preview(), /Too many matches/)
        count = 501
        await assert.rejects(preview(), /Enter both names/)
      }
    )
  })
  it('rejects stale identities, mismatched number owners, repeated selections and unbounded ambiguous rows', async () => {
    let matches = [{ id: 'runner' }]
    let assigned: Array<{ user_id: string; number: number }> = []
    await withQueryReplies(
      q =>
        q.sql.includes('from "users"')
          ? matches
          : q.sql.includes('from "assessment_players"')
            ? assigned
            : [],
      async db => {
        const row = { ...first, candidateId: 'runner' }
        const preview = async (): Promise<EnrollmentReview> =>
          (await previewEnrollment(db, actor, 'league', 'day', [row])).rows[0]
        const send = async (
          r: EnrollmentReview,
          userId = 'runner'
        ): Promise<unknown> =>
          await commitEnrollment(db, actor, 'league', 'day', {
            key: 'pick',
            rows: [{ ...r, action: 'match', userId }]
          })
        const original = await preview()
        expect(await send(original)).deep.include({ version: 11 })
        expect(committed).deep.eq([{ id: 'runner', number: 0 }])
        await assert.rejects(send(original, 'wrong'), /reviewed identity/)
        assigned = [{ user_id: 'other', number: 0 }]
        await assert.rejects(send(original), /changed/)
        await assert.rejects(send(await preview()), /in use/)
        assigned = [{ user_id: 'runner', number: 4 }]
        await assert.rejects(send(await preview()), /different tryout number/)
        await assert.rejects(
          commitEnrollment(db, actor, 'league', 'day', {
            key: 'a',
            rows: [{ ...(await preview()), action: 'create' }]
          }),
          /Choose|Create by name/
        )
        matches = []
        await assert.rejects(preview(), /eligible candidate/)
        matches = Array.from({ length: 51 }, (_, i) => ({ id: String(i) }))
        await assert.rejects(
          previewEnrollment(db, actor, 'league', 'day', [first]),
          /Too many matches/
        )
      }
    )
  })
  it('reads every candidate row in one eligible query and every name in one read, keeping row order, duplicates and errors', async () => {
    const userQueries: Array<{ sql: string; parameters: readonly unknown[] }> =
      []
    const nameCalls: string[][] = []
    shortNames.mock.mockImplementation(
      async (_db: unknown, wanted: Iterable<string>) => {
        const ids = [...wanted]
        nameCalls.push(ids)
        return new Map(
          ids.map(id => [
            id,
            id === 'b' ? 'Rod C' : id.startsWith('p') ? 'Tim Raines' : 'Tim R'
          ])
        )
      }
    )
    const eligible = ['a', 'b']
    await withQueryReplies(
      q => {
        // Only the review's own reads of people, not the match histories.
        if (!q.sql.includes('from "users"') || q.sql.includes('as "sources"'))
          return []
        userQueries.push({ sql: q.sql, parameters: q.parameters })
        if (q.sql.includes('"users"."id" in'))
          return eligible
            .filter(id => q.parameters.includes(id))
            .map(id => ({
              id,
              firstName: 'Tim',
              lastName: 'Raines',
              displayName: 'Tim Raines'
            }))
        if (q.parameters.includes('Rod')) return [{ id: 'b' }, { id: 'c' }]
        // A partial surname scan: 51 people, each shown with the surname.
        return Array.from({ length: 51 }, (_, i) => ({
          id: 'p' + String(i),
          firstName: 'Tim',
          lastName: 'Raines',
          displayName: 'Tim Raines'
        }))
      },
      async db => {
        const rows = [
          { ...first, candidateId: 'a' },
          { ...next, rowKey: '2', number: null, candidateId: 'b' },
          { ...next, rowKey: '3', number: null },
          { ...first, rowKey: '4', number: 5, candidateId: 'a' }
        ]
        const { rows: reviewed } = await previewEnrollment(
          db,
          actor,
          'league',
          'day',
          rows
        )
        // One read for both candidates, the repeat asked once, and one for
        // the name search.
        expect(userQueries).length(2)
        expect(userQueries[0].sql).includes('"users"."id" in ($')
        expect(
          userQueries[0].parameters.filter(p => p === 'a' || p === 'b')
        ).deep.eq(['a', 'b'])
        expect(nameCalls).deep.eq([['a', 'b', 'b', 'c', 'a']])
        const shown = reviewed.map(r => [
          r.rowKey,
          ...r.matches.map(m => m.userId + m.name)
        ])
        expect(shown).deep.eq([
          ['1', 'aTim R'],
          ['2', 'bRod C'],
          ['3', 'bRod C', 'cTim R'],
          ['4', 'aTim R']
        ])
        expect(
          reviewed.flatMap(r => r.matches.map(m => [m.enrolled, m.number]))
        ).deep.eq(Array.from({ length: 5 }, () => [false, null]))
        // An ineligible candidate is refused on its own row, after one read.
        userQueries.length = 0
        nameCalls.length = 0
        await assert.rejects(
          previewEnrollment(db, actor, 'league', 'day', [
            { ...first, candidateId: 'a' },
            { ...next, candidateId: 'z' }
          ]),
          /eligible candidate on row 2/
        )
        expect(userQueries).length(1)
        // An earlier row's own failure still wins over a later bad candidate.
        await assert.rejects(
          previewEnrollment(db, actor, 'league', 'day', [
            { ...first, firstName: '' },
            { ...next, candidateId: 'z' }
          ]),
          /Too many matches on row 1/
        )
      }
    )
  })
  it('reads histories and registrations once per review and saves registrations once per commit, not per row', async () => {
    const historyCalls: string[][] = []
    const registrationCalls: string[][] = []
    const saved: unknown[] = []
    mock.method(
      candidates,
      'matchHistories',
      async (_db: unknown, _league: string, ids: string[]) => {
        historyCalls.push(ids)
        return new Map([
          ['a', ['Demo Hawks']],
          ['c', ['Demo Eagles']]
        ])
      }
    )
    mock.method(
      registrations,
      'readPlayerRegistrations',
      async (_db: unknown, _league: string, ids: readonly string[]) => {
        registrationCalls.push([...ids])
        return new Map(
          ids.map((id): [string, { birthDate: null; version: number }] => [
            id,
            { birthDate: null, version: 1 }
          ])
        )
      }
    )
    mock.method(
      registrations,
      'savePlayerRegistrations',
      async (_trx: unknown, _league: string, entries: unknown[]) => {
        saved.push(entries)
      }
    )
    await withQueryReplies(
      q => {
        if (q.sql.includes('from "users"'))
          return q.parameters.includes('Tim')
            ? [{ id: 'a' }, { id: 'b' }]
            : [{ id: 'b' }, { id: 'c' }]
        return []
      },
      async db => {
        const dated = [
          { ...first, birthDate: '2015-08-14' },
          { ...next, birthDate: null }
        ]
        const { rows } = await previewEnrollment(
          db,
          actor,
          'league',
          'day',
          dated
        )
        expect(historyCalls).deep.eq([['a', 'b', 'c']])
        expect(registrationCalls).deep.eq([['a', 'b', 'c']])
        expect(rows[0].matches.map(m => [m.userId, m.sources])).deep.eq([
          ['a', ['Demo Hawks']],
          ['b', undefined]
        ])
        expect(rows[1].matches.map(m => [m.userId, m.sources])).deep.eq([
          ['b', undefined],
          ['c', ['Demo Eagles']]
        ])
        const reply = await commitEnrollment(db, actor, 'league', 'day', {
          key: 'dated',
          rows: [
            { ...rows[0], action: 'match', userId: 'a' },
            { ...rows[1], action: 'create' }
          ]
        })
        expect(reply).deep.include({ version: 11 })
        expect(historyCalls).length(2)
        expect(registrationCalls).length(2)
        expect(saved).deep.eq([
          [
            { userId: 'a', birthDate: '2015-08-14' },
            { userId: 'new', birthDate: null }
          ]
        ])
      }
    )
  })
})
