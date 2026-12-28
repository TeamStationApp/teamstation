import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { join } from 'node:path'

import type { GoogleStandIn } from '../faults/googleStandIn'
import { JEV_PATH, type JevStub } from './jevStub'
import { ROOT } from './manifest'

/** Fixed Google answers, the same file a seat's budget proxy serves in fake mode. */
export const PLACES_ANSWERS = join(
  ROOT,
  'e2e',
  'fixtures',
  'placesAnswers.json'
)

export function placesAnswer(
  answers: Record<string, unknown>,
  method: string,
  path: string
): unknown {
  const pathname = new URL(path, 'http://places').pathname
  if (pathname === '/maps/api/timezone/json') return answers.timezone
  if (pathname === '/v1/places:autocomplete') return answers.autocomplete
  if (pathname === '/v1/places:searchText') return answers.searchText
  if (method === 'GET' && pathname.startsWith('/v1/places/')) {
    return answers.placeDetails
  }
  return undefined
}

/**
 * A test's own answer to a Places request, from its method, path and JSON
 * body, or undefined for the answer from the file.
 */
export type PlacesOverride = (
  method: string,
  path: string,
  body: unknown
) => unknown

/**
 * Google's Places answers from `file`, and, with `jev`, the Jev stand-in's
 * `POST /v1/systemone` on the same listener, which the stack's
 * `jev.baseUrl` names. With `override`, a request it answers gets its
 * answer instead (the fault server's scripted places, `standIns.ts`), and
 * with `google` everything under `/google/` is the Google sign-in stand-in's
 * (`googleStandIn.ts`).
 */
export async function startPlacesStub(
  host: string,
  file = PLACES_ANSWERS,
  port = 0,
  jev?: JevStub,
  override?: PlacesOverride,
  google?: GoogleStandIn
): Promise<{ server: Server; url: string }> {
  const answers = JSON.parse(readFileSync(file, 'utf8')) as Record<
    string,
    unknown
  >
  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url ?? '/', 'http://places')
    if (jev != null && pathname === JEV_PATH) {
      jev.handle(req, res)
      return
    }
    if (google?.owns(pathname) === true) {
      google.handle(req, res)
      return
    }
    const reply = (body: unknown): void => {
      const method = req.method ?? 'GET'
      const path = req.url ?? '/'
      const answer =
        override?.(method, path, body) ?? placesAnswer(answers, method, path)
      res.writeHead(answer == null ? 404 : 200, {
        'content-type': 'application/json'
      })
      res.end(JSON.stringify(answer ?? { error: 'not found' }))
    }
    if (override == null) {
      reply(undefined)
      return
    }
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      let body: unknown
      try {
        const text = Buffer.concat(chunks).toString()
        body = text === '' ? undefined : JSON.parse(text)
      } catch {
        body = undefined
      }
      reply(body)
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, resolve)
  })
  const address = server.address() as { port: number }
  return { server, url: `http://${host}:${address.port}` }
}
