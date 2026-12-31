import { expect } from 'chai'
import type { Request, Response } from 'express'
import { describe, it } from 'mocha'

import { HttpError } from '../../../common/errors'
import { localBudgets } from '../../valkey/apiBudgets'
import { type ImportLimit, importLimit } from './importLimit'
import { IMPORT_LEASE_MS, IMPORT_RATE } from './limits'

/** An answer's headers, as a route sets them. */
function answer(): { res: Response; headers: Record<string, string> } {
  const headers: Record<string, string> = {}
  const res = {
    set: (name: string, value: string) => {
      headers[name] = value
    }
  } as unknown as Response
  return { res, headers }
}

const refusal = (error: unknown): HttpError => {
  if (!(error instanceof HttpError)) throw error
  return error
}

/** Asks as `userId`: its status, and how long a refused request is to wait. */
async function ask(
  limit: ImportLimit,
  userId: string | undefined
): Promise<{ status: number; retry?: string }> {
  const { res, headers } = answer()
  return await new Promise(resolve => {
    limit.admit(
      {
        actor: userId == null ? undefined : { userId }
      } as unknown as Request,
      res,
      (error?: unknown) => {
        resolve(
          error == null
            ? { status: 200 }
            : { status: refusal(error).status, retry: headers['Retry-After'] }
        )
      }
    )
  })
}

describe('import v1 limits', function () {
  it('counts every request of an account, whichever key it carries, and says when the next may come', async function () {
    let now = 0
    const limit = importLimit(localBudgets(() => now))
    const [interval, burst] = IMPORT_RATE
    for (let i = 0; i < burst; i++)
      expect(await ask(limit, 'one')).deep.equals({ status: 200 })
    expect(await ask(limit, 'one')).deep.equals({
      status: 429,
      retry: String(interval / 1000)
    })
    // Another account, and nobody signed in, whom the route answers 401.
    expect((await ask(limit, 'two')).status).equals(200)
    expect((await ask(limit, undefined)).status).equals(200)
    now += interval
    expect((await ask(limit, 'one')).status).equals(200)
    expect((await ask(limit, 'one')).status).equals(429)
  })

  it('runs one replay of an account at a time, and the next once it ends, however it ends', async function () {
    let now = 0
    const records: string[] = []
    const limit = importLimit(
      localBudgets(() => now),
      {
        missedUpgradeIdentity: () => undefined,
        record: (buckets, tier, transport, result) => {
          records.push(`${tier} ${transport} ${result.retryAfterSec > 0}`)
        }
      }
    )
    const { res, headers } = answer()
    let end = (): void => undefined
    const first = limit.run(
      res,
      'one',
      async () =>
        await new Promise<string>(resolve => {
          end = () => {
            resolve('done')
          }
        })
    )
    await new Promise(resolve => setImmediate(resolve))
    let ran = false
    const busy = await limit
      .run(res, 'one', async () => {
        ran = true
      })
      .then(() => undefined, refusal)
    expect(busy?.status).equals(429)
    expect(headers['Retry-After']).equals('2')
    expect(ran).equals(false)
    expect(await limit.run(res, 'two', async () => 'other')).equals('other')
    end()
    expect(await first).equals('done')

    const failed = await limit
      .run(res, 'one', async () => {
        throw new Error('The replay failed')
      })
      .catch((error: unknown) => (error as Error).message)
    expect(failed).equals('The replay failed')
    expect(await limit.run(res, 'one', async () => 'next')).equals('next')
    expect(records).deep.equals([
      'import http false',
      'import http true',
      'import http false',
      'import http false',
      'import http false'
    ])

    // One whose worker stopped before it could end gives its place up in time.
    limit
      .run(res, 'three', async () => await new Promise(() => undefined))
      .catch(() => undefined)
    await new Promise(resolve => setImmediate(resolve))
    now += IMPORT_LEASE_MS
    expect(await limit.run(res, 'three', async () => 'later')).equals('later')
  })

  it('limits an account when the server gives it no shared counts', async function () {
    const limit = importLimit()
    const statuses = []
    for (let i = 0; i <= IMPORT_RATE[1]; i++)
      statuses.push((await ask(limit, 'one')).status)
    expect(statuses.pop()).equals(429)
    expect(new Set(statuses)).deep.equals(new Set([200]))
  })
})
