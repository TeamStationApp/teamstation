import { createHash } from 'node:crypto'
import { type IncomingHttpHeaders, request as httpRequest } from 'node:http'

import { sessionToken } from '../../src/server/auth/tokens'

/** How long a person the API named is remembered for a credential. */
export const PERSON_CACHE_MS = 60_000
const LOOKUP_TIMEOUT_MS = 10_000

export interface PersonLookupOptions {
  /** The API, as the proxy's target. */
  target: string
  now?: () => number
}

/**
 * Who a request is: the user of the session it carries, its bearer token
 * else its `ts_session` cookie, as the API reads them. The API is asked
 * `GET /api/v1/auth/me` with the request's own `authorization` and
 * `cookie`, and a user it names is remembered for a minute by a SHA-256 of
 * the credential. A request with no session, or one the API refuses or
 * cannot answer, has no person.
 */
export class PersonLookup {
  private readonly target: URL
  private readonly now: () => number
  private readonly cache = new Map<string, { person: string; at: number }>()

  constructor(options: PersonLookupOptions) {
    this.target = new URL(options.target)
    this.now = options.now ?? Date.now
  }

  async person(headers: IncomingHttpHeaders): Promise<string | null> {
    const authorization = headers.authorization
    const cookie = headers.cookie
    const credential = sessionToken(authorization, cookie)
    if (credential == null) return null
    const key = createHash('sha256').update(credential).digest('hex')
    const cached = this.cache.get(key)
    if (cached != null && this.now() - cached.at < PERSON_CACHE_MS)
      return cached.person
    const person = await this.ask(authorization, cookie)
    if (person == null) this.cache.delete(key)
    else this.cache.set(key, { person, at: this.now() })
    return person
  }

  private async ask(
    authorization: string | undefined,
    cookie: string | undefined
  ): Promise<string | null> {
    return await new Promise(resolve => {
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
          reply.on('error', () => {
            resolve(null)
          })
          reply.on('end', () => {
            if (reply.statusCode !== 200) {
              resolve(null)
              return
            }
            try {
              const id = (
                JSON.parse(Buffer.concat(chunks).toString()) as {
                  id?: unknown
                }
              ).id
              resolve(typeof id === 'string' && id !== '' ? id : null)
            } catch {
              resolve(null)
            }
          })
        }
      )
      asked.on('timeout', () => {
        asked.destroy()
      })
      asked.on('error', () => {
        resolve(null)
      })
      asked.end()
    })
  }
}
