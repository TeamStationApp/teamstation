import { passwordBytes } from '../../../src/common/passwordProtocol'
import { nativeArgon } from '../../../src/server/auth/passwords'
import { eventually } from '../../core/readback'
import { BlockedError } from '../../core/result'
import type { AnalyticsQuery, AnalyticsRow } from './analyticsRows'

/**
 * Sends the admin analytics query to the stack's API as the administrator's
 * session would, and hands the rows over (`analyticsRows.ts` makes the query
 * and reads them). It signs the administrator in through the password API
 * itself, without the app's client: what the Device Farm specs reach must
 * name no step a cloud phone lacks, and the client's module does.
 */

/** The API's address under the stack's origin. */
export function apiOf(origin: string): string {
  return `${origin.replace(/\/+$/, '')}/api/v1`
}

async function post(
  url: string,
  body: unknown,
  token?: string
): Promise<Response> {
  return await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token == null ? {} : { authorization: `Bearer ${token}` })
    },
    body: JSON.stringify(body)
  })
}

async function answer(response: Response, what: string): Promise<any> {
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error(
      `${what} answered ${response.status}${text === '' ? '' : `: ${text.slice(0, 200)}`}`
    )
  }
  return await response.json()
}

/** A session token for `account`, through the password sign-in the apps use. */
export async function sessionToken(
  origin: string,
  account: { email: string; password: string }
): Promise<string> {
  const api = apiOf(origin)
  const parameters = await answer(
    await post(`${api}/auth/password/parameters`, { email: account.email }),
    'the password parameters'
  )
  const clientHash = await nativeArgon(passwordBytes(account.password), {
    ...parameters
  })
  const session = await answer(
    await post(`${api}/auth/password`, {
      email: account.email,
      clientHash,
      deviceModel: 'e2e'
    }),
    'the password sign-in'
  )
  const token: unknown = session.token
  if (typeof token !== 'string' || token === '') {
    throw new Error('the password sign-in answered no token')
  }
  return token
}

/** The rows the admin query answers, once. */
export async function queryAnalytics(
  origin: string,
  token: string,
  query: AnalyticsQuery
): Promise<AnalyticsRow[]> {
  const response = await post(
    `${apiOf(origin)}/admin/analytics/query`,
    query,
    token
  )
  if (response.status === 503) {
    const text = await response.text().catch(() => '')
    if (/reader is not configured/i.test(text)) {
      throw new BlockedError(
        'the stack has no analytics reader (analyticsReaderUrl)'
      )
    }
    throw new Error(`the analytics query answered 503: ${text.slice(0, 200)}`)
  }
  const body = await answer(response, 'the analytics query')
  return (body as { rows: AnalyticsRow[] }).rows
}

/**
 * The administrator's session token, once the stack has shown it can answer
 * the analytics query at all: a stack without the reader is blocked here,
 * before the scenario spends a device's minutes on a run nobody can judge.
 */
export async function readerToken(
  origin: string,
  account: { email: string; password: string }
): Promise<string> {
  const token = await sessionToken(origin, account)
  await queryAnalytics(origin, token, {
    sql: 'SELECT event_name FROM analytics.events WHERE occurred_at >= $1 LIMIT 1',
    parameters: [new Date().toISOString()]
  })
  return token
}

/**
 * Asks the query again until `check` passes on its rows (the apps send
 * their events in batches, seconds apart), and answers the rows it passed on.
 */
export async function analyticsRowsWhen(
  origin: string,
  token: string,
  query: AnalyticsQuery,
  check: (rows: AnalyticsRow[]) => void,
  timeoutMs = 60_000
): Promise<AnalyticsRow[]> {
  let rows: AnalyticsRow[] = []
  // A stack with no reader will not grow one: that ends the wait at once.
  let blocked: BlockedError | undefined
  await eventually(
    async () => {
      try {
        rows = await queryAnalytics(origin, token, query)
      } catch (error) {
        if (!(error instanceof BlockedError)) throw error
        blocked = error
        return
      }
      check(rows)
    },
    timeoutMs,
    1500
  )
  if (blocked != null) throw blocked
  return rows
}
