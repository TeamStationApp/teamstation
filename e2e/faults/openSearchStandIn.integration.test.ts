import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'

import { startCollector } from '../../src/logServer/main'
import { OpenSearch, searchTransport } from '../../src/logServer/openSearch'
import {
  bulkItems,
  type OpenSearchStandIn,
  readStandInConfig,
  searchHits,
  SearchStore,
  standInConfigFile,
  startOpenSearchStandIn
} from './openSearchStandIn'
import { collectorLink } from './server'

const PASSWORD = 'p'.repeat(32)

/** A call to the stand-in over TLS, trusting its certificate: its status and JSON. */
async function call(
  standIn: OpenSearchStandIn,
  ca: string,
  method: string,
  path: string,
  body?: string,
  auth: string | null = `e2e:${PASSWORD}`
): Promise<{ status: number; body: any; headers: Record<string, unknown> }> {
  return await new Promise((resolve, reject) => {
    const req = request(
      new URL(path, standIn.url),
      { method, ca, ...(auth == null ? {} : { auth }) },
      res => {
        let text = ''
        res.on('data', (chunk: Buffer) => (text += String(chunk)))
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            body: JSON.parse(text),
            headers: res.headers
          })
        })
      }
    )
    req.on('error', reject)
    req.end(body)
  })
}

describe('the OpenSearch stand-in', function () {
  this.timeout(30_000)
  let dir: string
  let ca: string
  let standIn: OpenSearchStandIn

  before(async function () {
    dir = mkdtempSync(join(tmpdir(), 'e2e-opensearch-'))
    // The deploy's own command: the collector verifies the store's certificate.
    execFileSync(
      'openssl',
      [
        ...['req', '-x509', '-newkey', 'ec'],
        ...['-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'],
        ...['-days', '30', '-subj', '/CN=127.0.0.1'],
        ...['-addext', 'subjectAltName=IP:127.0.0.1'],
        ...['-keyout', join(dir, 'search.key'), '-out', join(dir, 'search.crt')]
      ],
      { stdio: 'ignore' }
    )
    ca = readFileSync(join(dir, 'search.crt'), 'utf8')
    writeFileSync(
      join(dir, 'search.json'),
      JSON.stringify({
        listen: '127.0.0.1:0',
        cert: join(dir, 'search.crt'),
        key: join(dir, 'search.key'),
        username: 'e2e',
        password: PASSWORD,
        dir: join(dir, 'search')
      })
    )
    standIn = await startOpenSearchStandIn(
      readStandInConfig(join(dir, 'search.json'))
    )
  })

  after(async function () {
    await standIn?.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('refuses a request with wrong or no Basic credentials', async function () {
    for (const auth of [`e2e:${'q'.repeat(32)}`, 'other:x', null]) {
      const reply = await call(standIn, ca, 'GET', '/', undefined, auth)
      expect(reply.status, String(auth)).equals(401)
      expect(reply.headers['www-authenticate']).matches(/^Basic /)
    }
    expect((await call(standIn, ca, 'GET', '/')).status).equals(200)
  })

  it('answers each call the collector makes, over TLS', async function () {
    const policy = '/_plugins/_ism/policies/logs-v1-retention'
    expect((await call(standIn, ca, 'GET', policy)).status).equals(404)
    const put = await call(
      standIn,
      ca,
      'PUT',
      policy,
      JSON.stringify({ policy: { description: 'thirty days' } })
    )
    expect(put.status).equals(201)
    const got = await call(standIn, ca, 'GET', policy)
    expect(got.status).equals(200)
    expect(got.body.policy).deep.equals({ description: 'thirty days' })
    expect(
      (
        await call(
          standIn,
          ca,
          'PUT',
          '/_index_template/logs-v1',
          JSON.stringify({ index_patterns: ['logs-v1-*'] })
        )
      ).body
    ).deep.equals({ acknowledged: true })
    expect(standIn.store.templates.get('logs-v1')).deep.equals({
      index_patterns: ['logs-v1-*']
    })
    expect(
      (
        await call(
          standIn,
          ca,
          'PUT',
          '/logs-v1-*/_mapping?allow_no_indices=true&ignore_unavailable=true',
          JSON.stringify({ properties: {} })
        )
      ).body
    ).deep.equals({ acknowledged: true })

    const row = (id: string, D: string, E: string): string =>
      `${JSON.stringify({ index: { _index: 'logs-v1-development-2026.12.08', _id: id } })}\n${JSON.stringify({ D, A: 'TS', I: id, N: 'development', E, L: 'error', P: { ec: E } })}\n`
    const bulk = await call(
      standIn,
      ca,
      'POST',
      '/_bulk',
      row('a', '2026-12-08T10:00:00.000Z', 'app_error') +
        row('b', '2026-12-08T11:00:00.000Z', 'app_error') +
        row('c', '2026-12-08T12:00:00.000Z', 'sign_in') +
        row('a', '2026-12-08T10:00:00.000Z', 'app_error')
    )
    expect(
      bulk.body.items.map(
        (item: { index: { status: number } }) => item.index.status
      )
    ).deep.equals([201, 201, 201, 200])
    expect(bulk.body.errors).equals(false)

    const search = await call(
      standIn,
      ca,
      'POST',
      '/logs-v1-development-*/_search',
      JSON.stringify({
        query: {
          bool: {
            filter: [
              {
                range: {
                  D: {
                    gte: '2026-12-08T00:00:00.000Z',
                    lte: '2026-12-08T23:59:59.000Z'
                  }
                }
              },
              { term: { E: 'app_error' } }
            ]
          }
        },
        size: 10,
        sort: [{ D: 'desc' }],
        timeout: '2s',
        track_total_hits: 10000,
        aggs: { groups: { terms: { field: 'P.ec', size: 100 } } }
      })
    )
    expect(search.status).equals(200)
    expect(search.body.hits.total).deep.equals({ value: 2, relation: 'eq' })
    expect(
      search.body.hits.hits.map((hit: { _id: string }) => hit._id)
    ).deep.equals(['b', 'a'])
    expect(Object.keys(search.body.hits.hits[0]._source)[0]).equals('D')
    expect(search.body.aggregations.groups.buckets).deep.equals([
      { key: 'app_error', doc_count: 2 }
    ])
    // Another environment's indexes hold none of them.
    const other = await call(
      standIn,
      ca,
      'POST',
      '/logs-v1-production-*/_search',
      '{}'
    )
    expect(other.body.hits.hits).deep.equals([])

    // Documents and the policy are kept on disk, and read back.
    const again = new SearchStore(join(dir, 'search'))
    expect(again.documents('logs-v1-*').map(doc => doc.id)).deep.equals([
      'a',
      'b',
      'c'
    ])
    expect(again.policies.has('logs-v1-retention')).equals(true)
  })

  it('answers what it does not stand in for readably', async function () {
    expect((await call(standIn, ca, 'DELETE', '/logs-v1-x')).status).equals(404)
    const bad = await call(
      standIn,
      ca,
      'POST',
      '/logs-v1-*/_search',
      JSON.stringify({ query: { wildcard: { E: 'a*' } } })
    )
    expect(bad.status).equals(400)
    expect(bad.body.error.type).equals('parsing_exception')
    expect(
      (await call(standIn, ca, 'POST', '/logs-v1-*/_search', 'not json')).body
        .error.type
    ).equals('bad_request')
  })

  it('searches with every filter and sort the bounded query may use', function () {
    const store = new SearchStore()
    for (const [id, D, R] of [
      ['x', '2026-12-01T00:00:00Z', 3],
      ['y', '2026-12-02T00:00:00Z', 1],
      ['z', '2026-12-03T00:00:00Z', 2]
    ] as const) {
      store.write({
        kind: 'doc',
        index: id === 'z' ? 'other' : 'logs-v1-n-1',
        id,
        source: { D, R, A: 'TS', ...(id === 'y' ? {} : { U: 'u' }) }
      })
    }
    const ids = (pattern: string, body: unknown): string[] =>
      (searchHits(store, pattern, body) as any).hits.hits.map(
        (hit: { _id: string }) => hit._id
      )
    expect(
      ids('logs-v1-*,other', { sort: [{ R: { order: 'asc' } }] })
    ).deep.equals(['y', 'z', 'x'])
    expect(ids('logs-v1-*', { query: { match_all: {} } })).deep.equals([
      'x',
      'y'
    ])
    expect(
      ids('*', {
        query: {
          range: {
            D: { gt: '2026-12-01T00:00:00Z', lt: '2026-12-03T00:00:00Z' }
          }
        }
      })
    ).deep.equals(['y'])
    expect(
      ids('*', { query: { term: { A: { value: 'TS' } } }, size: 1 })
    ).deep.equals(['x'])
    expect(ids('*', { query: { range: { U: { gte: 'u' } } } })).deep.equals([
      'x',
      'z'
    ])
    expect(
      ids('*', {
        query: { bool: { must: [{ term: { U: 'u' } }] } },
        sort: [{ A: 'desc' }, { R: 'desc' }]
      })
    ).deep.equals(['x', 'z'])
    expect(
      (
        searchHits(store, '*', {
          aggs: { u: { terms: { field: 'U' } } }
        }) as any
      ).aggregations.u.buckets
    ).deep.equals([{ key: 'u', doc_count: 2 }])
    expect(() =>
      searchHits(store, '*', { query: { bool: { should: [] } } })
    ).throws('bool takes filter and must, not should')
    expect(() => searchHits(store, '*', { query: {} })).throws(
      'exactly one kind'
    )
    expect(() =>
      searchHits(store, '*', { aggs: { g: { avg: { field: 'R' } } } })
    ).throws('not a terms aggregation')
  })

  it('answers a bulk line that is not a document as that item’s 400', function () {
    const store = new SearchStore()
    const answer = bulkItems(
      store,
      `${JSON.stringify({ create: { _index: 'i' } })}\n[1]\n`
    ) as any
    expect(answer.errors).equals(true)
    expect(answer.items[0].create.status).equals(400)
    expect(typeof answer.items[0].create._id).equals('string')
    const missing = bulkItems(
      store,
      `${JSON.stringify({ index: { _index: 'i', _id: 'm' } })}\n`
    ) as any
    expect(missing.items[0].index.status).equals(400)
    expect(() =>
      bulkItems(store, `${JSON.stringify({ delete: { _index: 'i' } })}\n{}\n`)
    ).throws('bulk takes index and create actions')
  })

  it('reads its config and its command line, refusing what is wrong', function () {
    const files: Record<string, string> = {
      '/c.json': JSON.stringify({
        listen: '127.0.0.1:9701',
        cert: '/crt',
        key: '/key',
        username: 'e2e',
        password: 'p',
        dir: '/d'
      }),
      '/crt': 'CERT',
      '/key': 'KEY'
    }
    expect(readStandInConfig('/c.json', path => files[path])).deep.equals({
      listen: { host: '127.0.0.1', port: 9701 },
      cert: 'CERT',
      key: 'KEY',
      username: 'e2e',
      password: 'p',
      dir: '/d'
    })
    expect(() =>
      readStandInConfig('/c.json', () => JSON.stringify({ listen: 'x' }))
    ).throws('cert is a non-empty string')
    expect(() =>
      readStandInConfig('/c.json', path =>
        path === '/c.json'
          ? files[path].replace('127.0.0.1:9701', '9701')
          : files[path]
      )
    ).throws('listen is host:port, not 9701')
    expect(standInConfigFile(['--config', '/c.json'])).equals('/c.json')
    for (const argv of [[], ['--config'], ['--other', 'x']]) {
      expect(() => standInConfigFile(argv)).throws('usage:')
    }
  })

  it('stores and finds what the real collector takes in, through it', async function () {
    // The collector's own setup over TLS, trusting the stand-in's certificate.
    const transport = searchTransport({
      url: standIn.url,
      username: 'e2e',
      password: PASSWORD,
      ca
    })
    await new OpenSearch(transport).setup()
    const config = {
      host: '127.0.0.1',
      port: 0,
      spool: join(dir, 'spool', 'rows.json'),
      origins: ['http://localhost:8080'],
      projects: {
        '101': { app: 'TS web' as const, environment: 'development' }
      },
      readToken: 'r'.repeat(48),
      search: { url: standIn.url, username: 'e2e', password: PASSWORD, ca }
    }
    const collector = await startCollector(config)
    try {
      const port = (collector.server.address() as { port: number }).port
      const event = {
        event_id: randomUUID().replaceAll('-', ''),
        timestamp: new Date().toISOString(),
        level: 'error',
        release: 'e2e-1.0.0',
        exception: { values: [{ type: 'Error', value: 'private-canary' }] }
      }
      const sent = await fetch(`http://127.0.0.1:${port}/api/101/envelope`, {
        method: 'POST',
        headers: {
          origin: 'http://localhost:8080',
          'content-type': 'application/x-sentry-envelope'
        },
        body: `${[{}, { type: 'event' }, event].map(part => JSON.stringify(part)).join('\n')}\n`
      })
      expect(sent.status).equals(200)
      expect(sent.headers.get('access-control-allow-origin')).equals(
        'http://localhost:8080'
      )
      const refused = await fetch(`http://127.0.0.1:${port}/api/101/envelope`, {
        method: 'OPTIONS',
        headers: {
          origin: 'https://elsewhere.example',
          'access-control-request-method': 'POST'
        }
      })
      expect(refused.status).equals(403)
      expect(refused.headers.get('access-control-allow-origin')).equals(null)

      // The fault server's search route, reading the collector's config.
      writeFileSync(
        join(dir, 'config.json'),
        JSON.stringify({ ...config, port })
      )
      const link = collectorLink(dir)
      const found = link.config()!
      expect(found.origin).equals('http://localhost:8080')
      const query = {
        environment: 'development',
        from: new Date(Date.now() - 60_000).toISOString(),
        to: new Date(Date.now() + 60_000).toISOString(),
        app: 'TS web',
        event: 'app_error',
        level: 'error'
      }
      let rows: any[] = []
      for (let tries = 0; tries < 40 && rows.length === 0; tries++) {
        await new Promise(resolve => setTimeout(resolve, 250))
        rows = await link.search(found, query)
      }
      expect(rows).length(1)
      expect(Object.keys(rows[0])[0]).equals('D')
      expect(rows[0]).include({
        A: 'TS web',
        N: 'development',
        E: 'app_error',
        L: 'error'
      })
      expect(JSON.stringify(rows[0])).not.includes('private-canary')
      // A query the collector refuses is the route's error, never rows.
      let refusal: unknown
      await link.search(found, { environment: 'Nope' }).catch((e: unknown) => {
        refusal = e
      })
      expect(String(refusal)).includes('answered its search with 400')
    } finally {
      await collector.stop()
    }
  })
})
