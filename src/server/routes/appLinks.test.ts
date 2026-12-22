import { request } from 'node:http'
import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import express from 'express'
import { after, afterEach, before, beforeEach, describe, it } from 'mocha'

import { asAppLinksConfig } from '../appLinks/config'
import { errorHandler, notFoundHandler } from '../middleware/withErrors'
import { appLinkRoutes } from './appLinks'

const FINGERPRINT = Array(32).fill('AB').join(':')
const TOKEN = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJ0123456'
const PUBLIC_URL = 'https://gs.example.test'
const SEAT = 'https://seat.example.test'

const appLinks = asAppLinksConfig({
  knownServers: [SEAT],
  apps: [
    {
      origin: 'https://app.teamstation.app',
      apple: { appIds: ['TEAM000000.test.example.companion'] }
    },
    {
      origin: 'https://app1.example.test',
      tvLogin: true,
      apple: { appIds: ['TEAM000000.test.example.app1'] },
      android: {
        packageName: 'test.example.app1',
        sha256CertFingerprints: [FINGERPRINT]
      }
    },
    {
      origin: 'https://ios-only.example.test',
      apple: { appIds: ['TEAM000000.test.example.ios'] }
    },
    {
      origin: 'https://android-only.example.test',
      android: {
        packageName: 'test.example.android',
        sha256CertFingerprints: [FINGERPRINT]
      }
    }
  ]
})

interface Answer {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: string
}

describe('app link hosts', function () {
  let server: ReturnType<express.Express['listen']> | undefined
  let port = 0

  /** Serves the routes for a server at `publicUrl`, which a test then asks. */
  async function serve(publicUrl: string, config = appLinks): Promise<void> {
    const app = express()
    app.use(appLinkRoutes({ appLinks: config, publicUrl }))
    app.use(notFoundHandler)
    app.use(errorHandler)
    server = app.listen(0, '127.0.0.1')
    await new Promise<void>(resolve => server?.once('listening', resolve))
    port = (server.address() as AddressInfo).port
  }

  before(async function () {
    await serve('https://gs.EXAMPLE.test:443/')
  })

  after(function () {
    server?.close()
  })

  /** A GET with an explicit `Host`, as the reverse proxy passes it on. */
  async function get(host: string, path: string): Promise<Answer> {
    return await new Promise((resolve, reject) => {
      const req = request(
        { host: '127.0.0.1', port, path, method: 'GET', headers: { host } },
        res => {
          let body = ''
          res.setEncoding('utf8')
          res.on('data', chunk => {
            body += chunk
          })
          res.on('end', () => {
            resolve({ status: res.statusCode ?? 0, headers: res.headers, body })
          })
        }
      )
      req.on('error', reject)
      req.end()
    })
  }

  it('redirects legacy TV links to browser approval with private response headers', async () => {
    const answer = await get(
      'app.teamstation.app',
      '/tv-login?token=' + 'a'.repeat(43)
    )
    expect(answer.status).equals(302)
    expect(answer.headers.location).equals(
      `${PUBLIC_URL}/account/tv?token=${'a'.repeat(43)}`
    )
    expect(answer.headers['cache-control']).equals('no-store')
    expect(answer.headers['referrer-policy']).equals('no-referrer')
  })

  it('sends TV browser approval to the known issuer without spending its token', async () => {
    const query = `/tv-login?token=${TOKEN}&server=${encodeURIComponent(SEAT)}`
    const answer = await get('app1.example.test', query)
    expect(answer.status).equals(302)
    expect(answer.headers.location).equals(`${SEAT}/account/tv?token=${TOKEN}`)
    expect(answer.headers['cache-control']).equals('no-store')
    expect(answer.headers['referrer-policy']).equals('no-referrer')
    expect((await get('seat.example.test', query)).headers.location).equals(
      `${SEAT}/account/tv?token=${TOKEN}`
    )
    expect((await get('unknown.example.test', query)).status).equals(400)
    for (const suffix of [
      '&server=https://evil.example.test',
      `&server=${encodeURIComponent(SEAT)}&server=${encodeURIComponent(SEAT)}`,
      `&server=${encodeURIComponent(SEAT + '/path')}`
    ])
      expect(
        (await get('app1.example.test', `/tv-login?token=${TOKEN}${suffix}`))
          .status
      ).equals(400)
    expect(
      (
        await get(
          'app1.example.test',
          `/tv-login?token=x&server=${encodeURIComponent(SEAT)}`
        )
      ).status
    ).equals(400)
  })

  describe('apple-app-site-association', function () {
    it('associates production TV links only with the companion app host', async () => {
      const companion = JSON.parse(
        (
          await get(
            'app.teamstation.app',
            '/.well-known/apple-app-site-association'
          )
        ).body
      )
      expect(companion.applinks.details[0].components).deep.includes({
        '/': '/tv-login'
      })
      // Its web sign-in is on the public site's host, which says so itself.
      expect(companion.webcredentials).equals(undefined)
      const other = JSON.parse(
        (
          await get(
            'ios-only.example.test',
            '/.well-known/apple-app-site-association'
          )
        ).body
      )
      expect(other.applinks.details[0].components).deep.equals([
        { '/': '/signin/*' }
      ])
    })
    it('names the host’s iOS app and its sign-in path', async function () {
      const answer = await get(
        'app1.example.test',
        '/.well-known/apple-app-site-association'
      )
      expect(answer.status).equals(200)
      expect(answer.headers['content-type']).match(/^application\/json/)
      expect(answer.headers['cache-control']).equals('public, max-age=3600')
      expect(JSON.parse(answer.body)).deep.equals({
        applinks: {
          details: [
            {
              appIDs: ['TEAM000000.test.example.app1'],
              components: [{ '/': '/signin/*' }, { '/': '/tv-login' }]
            }
          ]
        }
      })
    })
    it('is not found for a host with no iOS app, or no app', async function () {
      for (const host of ['android-only.example.test', 'other.example.test']) {
        const answer = await get(
          host,
          '/.well-known/apple-app-site-association'
        )
        expect(answer.status).equals(404)
      }
    })
  })

  describe('shared sign-in credentials', function () {
    const granted = {
      relation: ['delegate_permission/common.get_login_creds'],
      target: {
        namespace: 'android_app',
        package_name: 'test.example.app1',
        sha256_cert_fingerprints: [FINGERPRINT]
      }
    }
    const claimed = (site: string): object => ({
      relation: ['delegate_permission/common.get_login_creds'],
      target: { namespace: 'web', site }
    })
    const files = async (host: string): Promise<[any, any]> => [
      JSON.parse(
        (await get(host, '/.well-known/apple-app-site-association')).body
      ),
      JSON.parse((await get(host, '/.well-known/assetlinks.json')).body)
    ]

    it('are the public site’s to grant, to the TeamStation app only and with no links', async function () {
      const [apple, android] = await files('gs.example.test')
      expect(apple).deep.equals({
        webcredentials: {
          apps: [
            'TEAM000000.test.example.companion',
            'TEAM000000.test.example.app1'
          ]
        }
      })
      expect(android).deep.equals([granted, claimed(PUBLIC_URL)])
    })

    describe('on a server that is its app’s link host too', function () {
      let site: typeof server
      let sitePort = 0
      before(async function () {
        ;[site, sitePort] = [server, port]
        await serve('https://app1.example.test')
      })
      after(function () {
        server?.close()
        ;[server, port] = [site, sitePort]
      })

      it('are granted beside the links, in the same files', async function () {
        const [apple, android] = await files('app1.example.test')
        expect(apple.applinks.details[0].appIDs).deep.equals([
          'TEAM000000.test.example.app1'
        ])
        expect(apple.webcredentials.apps).deep.equals([
          'TEAM000000.test.example.app1'
        ])
        expect(android).deep.equals([
          {
            ...granted,
            relation: ['delegate_permission/common.handle_all_urls']
          },
          granted,
          claimed('https://app1.example.test')
        ])
      })
    })

    describe('for each deployment’s registered apps', function () {
      /** A TeamStation app's entry, as `appLinksBlock` writes it. */
      const entry = (origin: string, id: string): object => ({
        origin,
        tvLogin: true,
        apple: { appIds: [`TEAM000000.${id}`] },
        android: { packageName: id, sha256CertFingerprints: [FINGERPRINT] }
      })
      const stable = entry('https://app.teamstation.app', 'app.teamstation.app')
      const develop = (origin: string): object =>
        entry(origin, 'app.teamstation.develop')
      const director = {
        origin: 'https://director.teamstation.app',
        apple: { appIds: ['TEAM000000.app.teamstation.director'] }
      }
      const DEVELOP = 'https://develop.teamstation.app'
      const SEAT_3 = 'https://develop3.teamstation.app'

      let site: typeof server
      let sitePort = 0
      beforeEach(function () {
        ;[site, sitePort] = [server, port]
      })
      afterEach(function () {
        if (server !== site) server?.close()
        ;[server, port] = [site, sitePort]
      })

      for (const { name, publicUrl, apps, granted } of [
        {
          name: 'production, whose site is no app’s link host, grants the stable app',
          publicUrl: 'https://web.teamstation.app',
          apps: [stable, director],
          granted: ['app.teamstation.app']
        },
        {
          name: 'the develop server grants the develop app and not the stable one',
          publicUrl: DEVELOP,
          apps: [stable, develop(DEVELOP), director],
          granted: ['app.teamstation.develop']
        },
        {
          name: 'a seat registered as a link host grants the develop app, once',
          publicUrl: SEAT_3,
          apps: [stable, develop(DEVELOP), director, develop(SEAT_3)],
          granted: ['app.teamstation.develop']
        },
        {
          name: 'a seat with no entry of its own grants every TeamStation app',
          publicUrl: SEAT_3,
          apps: [stable, develop(DEVELOP), director],
          granted: ['app.teamstation.app', 'app.teamstation.develop']
        }
      ])
        it(name, async function () {
          await serve(publicUrl, asAppLinksConfig({ apps }))
          const [apple, android] = await files(new URL(publicUrl).host)
          expect(apple.webcredentials.apps).deep.equals(
            granted.map(id => `TEAM000000.${id}`)
          )
          const credentials = android.filter((statement: any) =>
            statement.relation.includes(
              'delegate_permission/common.get_login_creds'
            )
          )
          expect(
            credentials.map(
              ({ target }: any) => target.package_name ?? target.site
            )
          ).deep.equals([...granted, publicUrl])
        })
    })
  })

  describe('assetlinks.json', function () {
    const links = (packageName: string): object => ({
      relation: ['delegate_permission/common.handle_all_urls'],
      target: {
        namespace: 'android_app',
        package_name: packageName,
        sha256_cert_fingerprints: [FINGERPRINT]
      }
    })
    it('names the host’s Android package and its signing keys', async function () {
      for (const [host, packageName] of [
        ['android-only.example.test', 'test.example.android'],
        // Its web sign-in is on the public site's host, which says so itself.
        ['app1.example.test', 'test.example.app1']
      ]) {
        const answer = await get(host, '/.well-known/assetlinks.json')
        expect(answer.status).equals(200)
        expect(answer.headers['content-type']).match(/^application\/json/)
        expect(JSON.parse(answer.body)).deep.equals([links(packageName)])
      }
    })
    it('is not found for a host with no Android app, or no app', async function () {
      for (const host of ['ios-only.example.test', 'other.example.test']) {
        const answer = await get(host, '/.well-known/assetlinks.json')
        expect(answer.status).equals(404)
      }
    })
  })

  describe('/signin/<token>', function () {
    it('sends a browser to this server’s sign-in when no server is named', async function () {
      const answer = await get('app1.example.test', `/signin/${TOKEN}`)
      expect(answer.status).equals(302)
      expect(answer.headers.location).equals(`${PUBLIC_URL}/signin/${TOKEN}`)
      expect(answer.headers['cache-control']).equals('no-store')
      expect(answer.headers['referrer-policy']).equals('no-referrer')
    })
    it('sends it to a server it knows, or to itself by name', async function () {
      for (const server of [SEAT, PUBLIC_URL]) {
        const answer = await get(
          'app1.example.test',
          `/signin/${TOKEN}?server=${encodeURIComponent(server)}`
        )
        expect(answer.status).equals(302)
        expect(answer.headers.location).equals(`${server}/signin/${TOKEN}`)
      }
    })
    it('refuses any other server, a path, or two of them', async function () {
      for (const query of [
        `server=${encodeURIComponent('https://evil.example.test')}`,
        `server=${encodeURIComponent(`${SEAT}/x`)}`,
        `server=${encodeURIComponent(`${SEAT}/`)}`,
        `server=${encodeURIComponent(SEAT)}&server=${encodeURIComponent(SEAT)}`
      ]) {
        const answer = await get(
          'app1.example.test',
          `/signin/${TOKEN}?${query}`
        )
        expect(answer.status).equals(400)
        expect(answer.headers.location).equals(undefined)
        expect(answer.headers['cache-control']).equals('no-store')
      }
    })
    it('refuses something that is not a token', async function () {
      for (const token of [
        'short',
        'has.dots.in.it.0123456789',
        'x'.repeat(200)
      ]) {
        const answer = await get('app1.example.test', `/signin/${token}`)
        expect(answer.status).equals(400)
      }
    })
    it('is not found on a host that is no app’s', async function () {
      const answer = await get('other.example.test', `/signin/${TOKEN}`)
      expect(answer.status).equals(404)
    })
    it('reads the host without regard to case', async function () {
      const answer = await get('APP1.example.test', `/signin/${TOKEN}`)
      expect(answer.status).equals(302)
    })
  })
})
