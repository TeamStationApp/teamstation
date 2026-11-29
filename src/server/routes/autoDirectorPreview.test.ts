import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import express, { type RequestHandler } from 'express'
import { after, before, describe, it } from 'mocha'

import type { SpaceSettings } from '../media/spacesHls'
import { errorHandler, notFoundHandler } from '../middleware/withErrors'
import { autoDirectorPreviewRoutes, timelineKey } from './autoDirectorPreview'

const SPACE: SpaceSettings = {
  endpoint: 'https://sfo3.digitaloceanspaces.com',
  region: 'sfo3',
  bucket: 'dev-bucket',
  accessKeyId: 'AK',
  secretAccessKey: 'SK',
  pathStyle: false,
  mediaBaseUrl: ''
}

const TIMELINE =
  '{"type":"timeline","v":1}\n{"type":"cut","at":"2026-05-19T23:43:46.250Z","videoId":"vid_1"}\n'

describe('the auto-director preview route', function () {
  let server: ReturnType<express.Express['listen']> | undefined
  let base = ''
  const asked: Array<{ url: string; range: string | null }> = []

  const signedIn: RequestHandler = (req, _res, next) => {
    if (req.header('x-test-user') != null) {
      // Just the fields the route reads; the rest of a session's actor is not its concern.
      req.actor = {
        userId: String(req.header('x-test-user')),
        isAdmin: false
      } as unknown as NonNullable<typeof req.actor>
    }
    next()
  }

  before(async function () {
    const fetcher = (async (url: string, init: RequestInit = {}) => {
      const range =
        (init.headers as Record<string, string> | undefined)?.range ?? null
      asked.push({ url: String(url), range })
      if (String(url).includes('/autoDirector/timelines/gam_none.jsonl')) {
        return new Response('<Error/>', { status: 404 })
      }
      if (String(url).includes('/autoDirector/timelines/gam_broken.jsonl')) {
        return new Response('', { status: 500 })
      }
      if (range != null) {
        const from = Number(/bytes=(\d+)-/.exec(range)?.[1])
        return new Response(TIMELINE.slice(from), {
          status: 206,
          headers: {
            'content-range': `bytes ${from}-${TIMELINE.length - 1}/${TIMELINE.length}`
          }
        })
      }
      return new Response(TIMELINE, { status: 200 })
    }) as typeof fetch
    const app = express()
    app.use(
      '/api/v1',
      autoDirectorPreviewRoutes({
        space: SPACE,
        fetcher,
        auth: signedIn,
        access: async (_actor, gameId) =>
          gameId === 'gam_hidden'
            ? 'hidden'
            : gameId === 'gam_gone'
              ? 'missing'
              : 'visible'
      })
    )
    app.use(notFoundHandler)
    app.use(errorHandler)
    server = app.listen(0, '127.0.0.1')
    await new Promise(resolve => server?.once('listening', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`
  })

  after(function () {
    server?.close()
  })

  const get = async (
    gameId: string,
    headers: Record<string, string> = { 'x-test-user': 'usr_1' }
  ): Promise<Response> =>
    await fetch(`${base}/games/${gameId}/director.jsonl`, { headers })

  it('answers the whole timeline as JSON Lines from the Space', async function () {
    const answer = await get('gam_ok')
    expect(answer.status).equals(200)
    expect(answer.headers.get('content-type')).equals(
      'application/x-ndjson; charset=utf-8'
    )
    expect(await answer.text()).equals(TIMELINE)
    expect(asked.at(-1)?.url).contains('dev-bucket')
    expect(asked.at(-1)?.url).contains('/autoDirector/timelines/gam_ok.jsonl')
  })

  it('passes a Range through and answers only the bytes after it', async function () {
    const from = TIMELINE.indexOf('\n') + 1
    const answer = await get('gam_ok', {
      'x-test-user': 'usr_1',
      range: `bytes=${from}-`
    })
    expect(answer.status).equals(206)
    expect(answer.headers.get('content-range')).equals(
      `bytes ${from}-${TIMELINE.length - 1}/${TIMELINE.length}`
    )
    expect(await answer.text()).equals(TIMELINE.slice(from))
    expect(asked.at(-1)?.range).equals(`bytes=${from}-`)
  })

  it('refuses the signed out, a hidden game, a missing game or timeline, and a broken Space', async function () {
    expect((await get('gam_ok', {})).status).equals(401)
    expect((await get('gam_hidden')).status).equals(403)
    expect((await get('gam_gone')).status).equals(404)
    expect((await get('gam_none')).status).equals(404)
    expect((await get('gam_broken')).status).equals(500)
  })

  it('refuses a game id that could leave the timelines folder', function () {
    expect(timelineKey('gam_ok-1')).equals(
      'autoDirector/timelines/gam_ok-1.jsonl'
    )
    expect(() => timelineKey('../x')).throws()
  })
})
