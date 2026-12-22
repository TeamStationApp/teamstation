import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import express from 'express'
import { after, before, describe, it } from 'mocha'

import { SCORING_FEATURES } from '../../common/scoring/actions'
import { SCORING_FEATURE_HEADER } from '../../common/scoring/teamRecord'
import { withCors } from './withCors'

describe('withCors', function () {
  const ORIGIN = 'http://app.example.test:8080'
  let server: ReturnType<express.Express['listen']>
  let base = ''

  before(async () => {
    const app = express()
    app.use(withCors([ORIGIN]))
    app.get('/teams', (req, res) => {
      res.json([])
    })
    server = app.listen(0, '127.0.0.1')
    await new Promise<void>(resolve => server.once('listening', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })

  after(async () => {
    await new Promise<void>(resolve =>
      server.close(() => {
        resolve()
      })
    )
  })

  it('lets a preflight send idempotency-key (CORS)', async function () {
    const response = await fetch(`${base}/teams`, {
      method: 'OPTIONS',
      headers: {
        origin: ORIGIN,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'idempotency-key'
      }
    })
    expect(response.status).equals(204)
    expect(
      response.headers.get('access-control-allow-headers')?.split(',')
    ).includes('idempotency-key')
    expect(response.headers.get('access-control-allow-origin')).equals(ORIGIN)
  })

  it('exposes the retry delay to a cross-origin GET (CORS)', async function () {
    const response = await fetch(`${base}/teams`, {
      headers: { origin: ORIGIN }
    })
    expect(response.status).equals(200)
    expect(response.headers.get('access-control-allow-origin')).equals(ORIGIN)
    expect(response.headers.get('access-control-expose-headers')).equals(
      'Retry-After'
    )
    expect(response.headers.get('x-teamstation-revision')).equals(null)
  })

  it('admits the app classifier with authenticated browser API requests', async () => {
    const response = await fetch(`${base}/teams`, {
      method: 'OPTIONS',
      headers: {
        origin: ORIGIN,
        'access-control-request-method': 'GET',
        'access-control-request-headers': `authorization,x-teamstation-app,${SCORING_FEATURE_HEADER}`
      }
    })
    expect(response.status).equals(204)
    const allowed = response.headers
      .get('access-control-allow-headers')
      ?.split(',')
    expect(allowed).includes('authorization')
    expect(allowed).includes('x-teamstation-app')
    expect(allowed).includes('x-teamstation-protocol')
    expect(allowed).includes(SCORING_FEATURE_HEADER)
    const result = await fetch(`${base}/teams`, {
      headers: {
        origin: ORIGIN,
        'x-teamstation-app': 'TS web',
        [SCORING_FEATURE_HEADER]: SCORING_FEATURES
      }
    })
    expect(result.status).equals(200)
    expect(result.headers.get('access-control-allow-origin')).equals(ORIGIN)
  })

  it('refuses a preflight from an origin it does not list', async function () {
    const response = await fetch(`${base}/teams`, {
      method: 'OPTIONS',
      headers: {
        origin: 'http://elsewhere.example.test',
        'access-control-request-method': 'POST',
        'access-control-request-headers': SCORING_FEATURE_HEADER
      }
    })
    expect(response.status).equals(403)
    expect(response.headers.get('access-control-allow-headers')).equals(null)
    expect(response.headers.get('access-control-allow-origin')).equals(null)
    expect(response.headers.get('access-control-expose-headers')).equals(null)
  })
})
