import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import express from 'express'
import { describe, it } from 'mocha'

import { makeId } from '../../common/ids'
import { SCHEDULE_GAMES_MAX } from '../../common/scheduleGames'
import type { SchedulePreview } from '../../common/schedulePreviews'
import { deviceSchedulerResponse } from '../../test/deviceSchedulerClient'
import { scratchDatabase } from '../../test/scoreboardKit'
import { createSession } from '../auth/sessions'
import { type FixtureManifest, makeNonce } from '../dev/fixtures/accounts'
import { NODE_SETTINGS } from '../dev/fixtures/nodeSettings'
import { runPackedLeague } from '../dev/fixtures/packedLeague'
import { jsonBody } from '../jsonBody'
import { apiRateLimits } from '../middleware/apiRateLimits'
import { withActor } from '../middleware/withAuth'
import { errorHandler } from '../middleware/withErrors'
import { schedulePreviewRoutes } from '../routes/schedulePreviews'
import { localBudgets } from '../valkey/apiBudgets'

/**
 * The Auto-Scheduler behind the server's rate limits: a whole league's
 * schedule is one request to publish, however many games it has.
 */
describe('publishing whole schedules within the rate limits', function () {
  this.timeout(600_000)

  it('saves two packed leagues, 338 games each, one after the other, and leaves the account every game it may make by the batch', async function () {
    const { db, drop } = await scratchDatabase('publish_limits')
    const app = express()
    // The clock stands still: no allowance refills between the two.
    const limits = apiRateLimits(
      localBudgets(() => 0),
      'enforce'
    )
    app.use(withActor(db))
    app.use('/api/v1', limits.afterAuth)
    app.use(jsonBody)
    app.post('/api/v1/teams/:teamId/games', limits.scheduleBatch, (_, res) => {
      res.json({})
    })
    app.use(
      '/api/v1',
      schedulePreviewRoutes(db, {
        clock: { now: () => new Date('2026-11-16T08:00:00Z') }
      })
    )
    app.use(errorHandler)
    const server = app.listen(0, '127.0.0.1')
    try {
      await new Promise(resolve => server.once('listening', resolve))
      for (const [key, value] of Object.entries(NODE_SETTINGS))
        await db
          .insertInto('system_settings')
          .values({ key, value: value as never })
          .onConflict(oc =>
            oc.column('key').doUpdateSet({ value: value as never })
          )
          .execute()
      const league = async (): Promise<FixtureManifest> =>
        await runPackedLeague({
          db,
          mailbox: 'testmailbox@example.test',
          nonce: makeNonce()
        })
      const [one, two] = [await league(), await league()]
      // One account runs both.
      const { userId } = one.accounts.admin
      await db
        .insertInto('scope_roles')
        .values({
          id: makeId('scopeRole'),
          user_id: userId,
          scope_type: 'league',
          scope_id: two.ids.league,
          role: 'admin'
        })
        .execute()
      const { token } = await createSession(db, userId, undefined)
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`
      const request = async (
        method: string,
        path: string,
        body?: unknown
      ): Promise<Response> =>
        await fetch(origin + path, {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json'
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) })
        })
      const save = async (leagueId: string): Promise<void> => {
        const built = await deviceSchedulerResponse(
          request,
          'POST',
          `/leagues/${leagueId}/schedule-previews/preparations`,
          { mode: 'full' }
        )
        const preview = (await built.json()) as SchedulePreview
        expect(built.status, JSON.stringify(preview).slice(0, 300)).equals(201)
        const published = await request(
          'POST',
          `/schedule-previews/${preview.id}/publications`,
          { option: 0, supportsScheduleSend: true }
        )
        const answer = (await published.json()) as { scheduled?: number }
        expect(published.status, JSON.stringify(answer).slice(0, 300)).equals(
          200
        )
        expect(answer.scheduled).equals(338)
      }
      await save(one.ids.league)
      await save(two.ids.league)
      const rows = async (count: number): Promise<number> =>
        (
          await request('POST', '/teams/tm_demo/games', {
            games: Array.from({ length: count }, () => ({}))
          })
        ).status
      expect(await rows(SCHEDULE_GAMES_MAX)).equals(200)
      expect(await rows(1)).equals(429)
    } finally {
      server.closeAllConnections()
      server.close()
      await drop()
    }
  })
})
