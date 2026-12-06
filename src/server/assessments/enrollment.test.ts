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
import { commitEnrollment, previewEnrollment } from './enrollment'
import * as service from './service'

const actor = { userId: 'league-admin', isAdmin: false, scopes: [] }
const first = { rowKey: '1', firstName: 'Tim', lastName: 'Raines', number: 0 }
const next = { rowKey: '2', firstName: 'Rod', lastName: 'Carew', number: 10 }
describe('assessment registration review and decision rules', () => {
  let namesShown: Map<string, string>
  let committed: Array<{ id: string; number: number | null }>
  beforeEach(() => {
    committed = []
    namesShown = new Map([['runner', 'Tim R']])
    mock.method(people, 'lockPlayerEdits', async () => {})
    mock.method(rights, 'requireGroupAdmin', async () => {})
    mock.method(access, 'eligiblePoolPlayer', async () => sql`true`)
    mock.method(access, 'lockedAssessment', async () => ({ version: 10 }))
    mock.method(locks, 'lockKeys', async () => {})
    mock.method(locks, 'lockKeysShared', async () => {})
    mock.method(names, 'shortNamesOf', async () => namesShown)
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
})
