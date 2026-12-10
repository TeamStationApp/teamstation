import assert from 'node:assert/strict'
import { mock } from 'node:test'

import { expect } from 'chai'
import type { Request, Response, Router } from 'express'
import { afterEach, describe, it } from 'mocha'

import { withQueryReplies } from '../../test/queryReplies'
import * as clear from '../autoScheduler/clear'
import { schedulePreviewRoutes } from './schedulePreviews'

const actor = { userId: 'staff', scopes: [], isAdmin: false }
const clock = { now: () => new Date('2027-01-01T12:00:00Z') }
async function post(
  router: Router,
  route: string,
  body: unknown,
  query: Record<string, string> = {},
  signedIn = true
): Promise<unknown> {
  return await new Promise((resolve, reject) =>
    router(
      {
        method: 'POST',
        url: route,
        query,
        body,
        actor: signedIn ? actor : null
      } as unknown as Request,
      { json: resolve } as unknown as Response,
      e => {
        reject(e ?? new Error('Route did not answer'))
      }
    )
  )
}
describe('league schedule administration routes', () => {
  afterEach(() => {
    mock.restoreAll()
  })
  it('validates a clearing and only previews it for dryRun=1', async () => {
    const counts = { games: { cleared: 3, kept: 1 }, practices: { deleted: 4 } }
    const selection = {
      seasonIds: ['one'],
      from: '2027-03-01',
      until: '2027-04-30',
      games: true,
      practices: true
    }
    const clearSchedule = mock.method(
      clear,
      'clearSchedule',
      async () => counts
    )
    await withQueryReplies([], async db => {
      const route = schedulePreviewRoutes(db, { clock })
      const path = '/leagues/league/schedule-clearings'
      for (const preview of [true, false]) {
        expect(
          await post(
            route,
            path,
            preview ? selection : { ...selection, reviewToken: 'review' },
            preview ? { dryRun: '1' } : {}
          )
        ).deep.equals(counts)
        expect(clearSchedule.mock.calls.at(-1)?.arguments.slice(1)).deep.equals(
          [actor, 'league', selection, preview ? undefined : 'review', clock]
        )
      }
      await assert.rejects(post(route, path, selection), { code: 'badRequest' })
      await assert.rejects(post(route, path, selection, {}, false), {
        code: 'unauthorized'
      })
      await assert.rejects(post(route, path, selection, { dryRun: 'wrong' }), {
        code: 'badRequest'
      })
      for (const change of [
        { seasonIds: [] },
        { seasonIds: [4] },
        { from: '2027-05-01' },
        { until: '2027-02-31' },
        { games: false, practices: false }
      ]) {
        await assert.rejects(post(route, path, { ...selection, ...change }), {
          code: 'badRequest'
        })
      }
      expect(clearSchedule.mock.callCount()).equals(2)
    })
  })
})
