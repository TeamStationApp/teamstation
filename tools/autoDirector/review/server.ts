import { existsSync, readFileSync } from 'node:fs'
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse
} from 'node:http'
import { join, normalize, sep } from 'node:path'

import {
  decide,
  firstUndecided,
  type Gold,
  loadGold,
  type Review,
  reviewItems,
  type Subset,
  saveGold
} from './gold'

/**
 * The gold review page, on 127.0.0.1 unless the caller names another address
 * (Milk's LAN address, for review over the VPN).
 *
 * It serves the page, the items with the subagents' suggestions and Paul's
 * decisions so far, the batch pictures, and one POST that records a decision.
 * A picture is served only when its path, resolved, is still inside the
 * batches folder, so no request can read anything else on the Mac.
 */

const PAGE = join(__dirname, 'page.html')
const TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.png': 'image/png'
}

export interface ReviewOptions {
  batches: string
  labels: string
  gold: string
  /** A subset file from `review subset`; without one, every test item is reviewed. */
  subset?: string
}

/** The file a picture request names, or null when it would leave the folder. */
export function picturePath(
  batchesDir: string,
  requested: string
): string | null {
  const relative = decodeURIComponent(requested)
  const resolved = normalize(join(batchesDir, relative))
  if (!resolved.startsWith(normalize(batchesDir) + sep)) return null
  const extension = resolved.slice(resolved.lastIndexOf('.'))
  return extension in TYPES ? resolved : null
}

function send(
  response: ServerResponse,
  status: number,
  type: string,
  body: string | Buffer
): void {
  response.writeHead(status, {
    'content-type': type,
    'cache-control': 'no-store'
  })
  response.end(body)
}

async function body(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}

export function reviewHandler(
  options: ReviewOptions
): (request: IncomingMessage, response: ServerResponse) => Promise<void> {
  const items: Review[] = reviewItems(
    options.batches,
    options.labels,
    options.subset == null
      ? undefined
      : (JSON.parse(readFileSync(options.subset, 'utf8')) as Subset)
  )
  const gold: Gold = loadGold(options.gold)
  return async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    try {
      if (request.method === 'GET' && url.pathname === '/') {
        send(response, 200, 'text/html; charset=utf-8', readFileSync(PAGE))
      } else if (request.method === 'GET' && url.pathname === '/api/items') {
        send(
          response,
          200,
          'application/json',
          JSON.stringify({ items, gold, start: firstUndecided(items, gold) })
        )
      } else if (
        request.method === 'GET' &&
        url.pathname.startsWith('/pictures/')
      ) {
        const path = picturePath(
          options.batches,
          url.pathname.slice('/pictures/'.length)
        )
        if (path == null || !existsSync(path))
          send(response, 404, 'text/plain', 'not found')
        else
          send(
            response,
            200,
            TYPES[path.slice(path.lastIndexOf('.'))],
            readFileSync(path)
          )
      } else if (request.method === 'POST' && url.pathname === '/api/decide') {
        const { id, value } = JSON.parse(await body(request)) as {
          id: string
          value: unknown
        }
        decide(items, gold, id, value)
        saveGold(options.gold, gold)
        send(
          response,
          200,
          'application/json',
          JSON.stringify({ saved: id, next: firstUndecided(items, gold) })
        )
      } else {
        send(response, 404, 'text/plain', 'not found')
      }
    } catch (error) {
      send(
        response,
        400,
        'application/json',
        JSON.stringify({ error: (error as Error).message })
      )
    }
  }
}

export function startReview(
  options: ReviewOptions,
  port = 0,
  host = '127.0.0.1'
): Promise<Server> {
  // One handler for the life of the server, so every decision lands in one gold copy.
  const handle = reviewHandler(options)
  const server = createServer((request, response) => {
    void handle(request, response)
  })
  return new Promise(resolve => {
    server.listen(port, host, () => resolve(server))
  })
}
