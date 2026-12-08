import { createHash } from 'node:crypto'
import { type IncomingHttpHeaders, request as httpRequest } from 'node:http'

import { sessionToken } from '../../src/server/auth/tokens'

/** How long a person the API named is remembered for a credential. */
export const PERSON_CACHE_MS = 60_000
const LOOKUP_TIMEOUT_MS = 10_000

/** A credential the API did not name a person for: its status, or why it never answered. */
export interface PersonLookupFailure {
  /** The API's status, or null when it never answered. */
  status: number | null
  /** `status <n>`, `no user id`, `timeout`, or the connection error's code. */
  reason: string
}

/** The request a lookup was asked for: the first one, when several share it. */
export interface PersonLookupAsker {
  class: string
  method: string
  /** Without its query. */
  path: string
  conversation: string | null
}

export interface PersonLookupOptions {
  /** The API, as the proxy's target. */
  target: string
  now?: () => number
  /**
   * Told of each lookup that named no person, once per question asked, with
   * the request that asked it (the first, when several share the question).
   */
  onFailure?: (failure: PersonLookupFailure, asker?: PersonLookupAsker) => void
}

/**
 * Who a request is: the user of the session it carries, its bearer token
 * else its `ts_session` cookie, as the API reads them. The API is asked
 * `GET /api/v1/auth/me` with the request's own `authorization` and
 * `cookie`, and a user it names is remembered for a minute by a SHA-256 of
 * the credential. Requests with the same credential that arrive while it is
 * being asked share that one question. A request with no session, or one the
 * API refuses or cannot answer, has no person, and `onFailure` is told why.
 */
export class PersonLookup {
  private readonly target: URL
  private readonly now: () => number
  private readonly cache = new Map<string, { person: string; at: number }>()
  private readonly asking = new Map<string, Promise<string | null>>()
  private readonly onFailure: PersonLookupOptions['onFailure']

  constructor(options: PersonLookupOptions) {
    this.target = new URL(options.target)
    this.now = options.now ?? Date.now
    this.onFailure = options.onFailure
  }

  async person(
    headers: IncomingHttpHeaders,
    asker?: PersonLookupAsker
  ): Promise<string | null> {
    const authorization = headers.authorization
    const cookie = headers.cookie
    const credential = sessionToken(authorization, cookie)
    if (credential == null) return null
    const key = createHash('sha256').update(credential).digest('hex')
    const cached = this.cache.get(key)
    if (cached != null && this.now() - cached.at < PERSON_CACHE_MS)
      return cached.person
    const pending = this.asking.get(key)
    if (pending != null) return await pending
    const asked = this.ask(authorization, cookie).then(answer => {
      this.asking.delete(key)
      if (answer.person == null) {
        this.cache.delete(key)
        this.onFailure?.(answer.failure, asker)
      } else this.cache.set(key, { person: answer.person, at: this.now() })
      return answer.person
    })
    this.asking.set(key, asked)
    return await asked
  }

  private async ask(
    authorization: string | undefined,
    cookie: string | undefined
  ): Promise<
    | { person: string; failure?: never }
    | { person: null; failure: PersonLookupFailure }
  > {
    return await new Promise(resolve => {
      let timedOut = false
      const fail = (status: number | null, reason: string): void => {
        resolve({ person: null, failure: { status, reason } })
      }
      const asked = httpRequest(
        {
          host: this.target.hostname,
          port: this.target.port,
          method: 'GET',
          path: '/api/v1/auth/me',
          headers: {
            host: this.target.host,
            accept: 'application/json',
            ...(authorization == null ? {} : { authorization }),
            ...(cookie == null ? {} : { cookie })
          },
          agent: false,
          timeout: LOOKUP_TIMEOUT_MS
        },
        reply => {
          const chunks: Buffer[] = []
          reply.on('data', (chunk: Buffer) => chunks.push(chunk))
          reply.on('error', (error: NodeJS.ErrnoException) => {
            fail(reply.statusCode ?? null, error.code ?? 'reply error')
          })
          reply.on('end', () => {
            if (reply.statusCode !== 200) {
              fail(reply.statusCode ?? null, `status ${reply.statusCode}`)
              return
            }
            try {
              const id = (
                JSON.parse(Buffer.concat(chunks).toString()) as {
                  id?: unknown
                }
              ).id
              if (typeof id === 'string' && id !== '') resolve({ person: id })
              else fail(200, 'no user id')
            } catch {
              fail(200, 'no user id')
            }
          })
        }
      )
      asked.on('timeout', () => {
        timedOut = true
        asked.destroy()
      })
      asked.on('error', (error: NodeJS.ErrnoException) => {
        fail(null, timedOut ? 'timeout' : (error.code ?? error.message))
      })
      asked.end()
    })
  }
}
