import assert from 'node:assert/strict'
import { mock } from 'node:test'

import { expect } from 'chai'
import type { Request, Response, Router } from 'express'
import { afterEach, describe, it } from 'mocha'

import { withQueryReplies } from '../../test/queryReplies'
import * as clear from '../autoScheduler/clear'
import * as publication from '../autoScheduler/publish'
import * as sends from '../autoScheduler/send'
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
  it('requires a client with Send before publishing', async () => {
    const service = mock.method(publication, 'publishPreview', async () => ({
      scheduled: 1
    }))
    await withQueryReplies([], async db => {
      const router = schedulePreviewRoutes(db, { clock })
      const path = '/schedule-previews/preview/publications'
      for (const body of [
        { option: 0 },
        { option: 0, supportsScheduleSend: false }
      ])
        await assert.rejects(post(router, path, body), {
          code: 'gone',
          message: /Send notifications/
        })
      expect(service.mock.callCount()).equals(0)
      expect(
        await post(router, path, { option: 0, supportsScheduleSend: true })
      ).deep.equals({ scheduled: 1 })
      expect(service.mock.calls[0].arguments.slice(1)).deep.equals([
        actor,
        'preview',
        0,
        clock
      ])
    })
  })
  it('sends the listed divisions under the signed-in actor and rejects invalid selections', async () => {
    const result = { teams: 4, released: 1 }
    const service = mock.method(sends, 'sendSchedules', async () => result)
    await withQueryReplies([], async db => {
      const router = schedulePreviewRoutes(db, { clock })
      const path = '/leagues/league/schedule-sends'
      await assert.rejects(
        post(router, path, { divisionIds: ['regular'] }, {}, false),
        { code: 'unauthorized' }
      )
      for (const body of [
        null,
        {},
        { divisionIds: [] },
        { divisionIds: [''] },
        { divisionIds: [4] },
        { divisionIds: Array(401).fill('regular') }
      ]) {
        await assert.rejects(post(router, path, body), { code: 'badRequest' })
      }
      expect(
        await post(router, path, { divisionIds: ['regular', 'playoffs'] })
      ).deep.equals(result)
      expect(service.mock.callCount()).equals(1)
      expect(service.mock.calls[0].arguments.slice(1)).deep.equals([
        actor,
        'league',
        ['regular', 'playoffs'],
        clock
      ])
    })
  })
  it('validates a clearing and only previews it for dryRun=1', async () => {
    const counts = { games: { cleared: 3, kept: 1 }, practices: { deleted: 4 } }
    const selection = {
      divisionIds: ['one'],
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
        { divisionIds: [] },
        { divisionIds: [4] },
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
