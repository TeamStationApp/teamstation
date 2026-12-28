import { createECDH, X509Certificate } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  checkWebPush,
  type WebPushSettings
} from '../../src/server/push/webPush'
import { asServerConfig } from '../../src/server/serverConfigSchema'
import { MAIL_PORT } from './mailCapture'
import {
  captureOf,
  fixedLength,
  GOOGLE_CLIENT_ID,
  GOOGLE_DOWN_URL,
  googleClientOf,
  MAIL_CAPTURE_DIR,
  MAIL_FROM,
  makeMailCert,
  mapSettings,
  readLivePlacesProfile,
  rewriteConfigFile,
  standInConfig,
  vapidPair,
  WEB_PUSH_SUBJECT
} from './stackConfig'

const PLACES = '127.0.0.1:9300'

describe('a stack’s server config, pointed at the captures', function () {
  const written = {
    smtp: { host: 'smtp.example.com', port: 587, user: 'u', password: 'p' },
    push: {
      apns: { keyId: 'k', teamId: 't', p8Key: 'pem', topic: 'app' },
      fcm: { projectId: 'p', clientEmail: 'e', privateKey: 'pem' },
      webPush: { publicKey: 'pub', privateKey: 'priv', subject: 'mailto:x' },
      chatHoldSeconds: 1
    }
  }

  it('reports only the live provider mode and the allowed runtime location fields', () => {
    const dir = mkdtempSync(join(tmpdir(), 'places-profile-'))
    const file = join(dir, 'serverConfig.json')
    const fixture = {
      address: 'Demo Park',
      query: 'Demo field',
      bounds: { south: 10, north: 20, west: 30, east: 40 }
    }
    function profile(
      googlePlaces: unknown,
      e2eLivePlaces?: unknown
    ): ReturnType<typeof readLivePlacesProfile> {
      writeFileSync(file, JSON.stringify({ googlePlaces }))
      const fixtureFile = join(dir, 'e2eLivePlaces.json')
      if (e2eLivePlaces === undefined) rmSync(fixtureFile, { force: true })
      else writeFileSync(fixtureFile, JSON.stringify(e2eLivePlaces))
      return readLivePlacesProfile(file)
    }
    try {
      for (const places of [
        undefined,
        { apiKey: 'stub' },
        { apiKey: 'private-key', baseUrl: 'https://stand-in.example.test' }
      ]) {
        expect(profile(places, fixture)).deep.equals({
          live: false,
          fixture: null
        })
      }
      const live = { apiKey: 'private-key' }
      expect(profile(live)).deep.equals({ live: true, fixture: null })
      expect(
        profile(live, { ...fixture, bounds: { ...fixture.bounds, west: 90 } })
      ).deep.equals({ live: true, fixture: null })
      expect(
        profile(live, {
          ...fixture,
          ignored: 'private',
          bounds: { ...fixture.bounds, ignored: 'private' }
        })
      ).deep.equals({ live: true, fixture })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('restores only the provider settings suspended by a keyless or unconfigured run', () => {
    const dir = mkdtempSync(join(tmpdir(), 'map-settings-'))
    const file = join(dir, 'serverConfig.json')
    const config = {
      googleMaps: { webApiKey: 'web' },
      googlePlaces: { apiKey: 'stub', baseUrl: `http://${PLACES}` },
      other: 1
    }
    try {
      const set = mapSettings(file, PLACES)
      for (const profile of ['keyless', 'unconfigured'] as const) {
        writeFileSync(file, JSON.stringify(config), { mode: 0o600 })
        expect(set(profile)).equals(true)
        const stored = JSON.parse(readFileSync(file, 'utf8'))
        expect(stored.googleMaps).equals(undefined)
        expect(stored.googlePlaces).deep.equals(
          profile === 'keyless' ? config.googlePlaces : undefined
        )
        expect(set(profile)).equals(false)
        writeFileSync(file, JSON.stringify({ ...stored, other: 2 }))
        expect(set('restore')).equals(true)
        expect(JSON.parse(readFileSync(file, 'utf8'))).deep.equals({
          ...config,
          other: 2
        })
        expect(set('restore')).equals(false)
      }
      writeFileSync(
        file,
        JSON.stringify({ ...config, googlePlaces: { apiKey: 'configured' } })
      )
      expect(() => set('unconfigured')).throws('stand-in')
      expect(() => set('google-down')).throws('stand-in')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('takes Google sign-in off, whatever Places is, and puts it back', () => {
    const dir = mkdtempSync(join(tmpdir(), 'google-settings-'))
    const file = join(dir, 'serverConfig.json')
    const config = {
      googlePlaces: { apiKey: 'configured' },
      googleSignIn: { clientId: 'c', clientSecret: 's', web: true }
    }
    const read = (): unknown => JSON.parse(readFileSync(file, 'utf8'))
    try {
      writeFileSync(file, JSON.stringify(config), { mode: 0o600 })
      const set = mapSettings(file, PLACES)
      expect(set('no-google-sign-in')).equals(true)
      expect(read()).deep.equals({ googlePlaces: config.googlePlaces })
      expect(set('no-google-sign-in')).equals(false)
      expect(set('restore')).equals(true)
      expect(read()).deep.equals(config)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('points Google sign-in at the issuer beside Places, on every platform', () => {
    const made = standInConfig(
      { ...written, primaryUrlOverride: 'https://stack.example.test/' },
      PLACES
    )
    expect(asServerConfig(made).googleSignIn).deep.equals({
      clientId: GOOGLE_CLIENT_ID,
      clientSecret: 'stub',
      issuer: `http://${PLACES}/google`,
      web: true,
      ios: true,
      android: true
    })
    expect(googleClientOf(made, PLACES)).deep.equals({
      clientId: GOOGLE_CLIENT_ID,
      clientSecret: 'stub',
      issuer: `http://${PLACES}/google`,
      publicUrl: 'https://stack.example.test'
    })
  })

  it('makes no client of a config that is not the stand-in’s', () => {
    const made = standInConfig(
      { ...written, primaryUrlOverride: 'stack.example.test' },
      PLACES
    )
    const google = made.googleSignIn as Record<string, unknown>
    for (const [why, config] of [
      ['nothing', undefined],
      ['no section', { ...made, googleSignIn: undefined }],
      ['no address', { ...made, primaryUrlOverride: '' }],
      ['no id', { ...made, googleSignIn: { ...google, clientId: undefined } }],
      ['no secret', { ...made, googleSignIn: { ...google, clientSecret: 1 } }],
      [
        'Google’s own issuer',
        {
          ...made,
          googleSignIn: { ...google, issuer: 'https://accounts.google.com' }
        }
      ]
    ] as const)
      expect(googleClientOf(config, PLACES), why).equals(undefined)
    expect(googleClientOf(made, '127.0.0.1:1')).equals(undefined)
  })

  it('takes Google Places down at a refused port and restores the stand-in', () => {
    const dir = mkdtempSync(join(tmpdir(), 'map-settings-'))
    const file = join(dir, 'serverConfig.json')
    const config = {
      googleMaps: { webApiKey: 'web' },
      googlePlaces: { apiKey: 'stub', baseUrl: `http://${PLACES}` },
      other: 1
    }
    try {
      const set = mapSettings(file, PLACES)
      writeFileSync(file, JSON.stringify(config), { mode: 0o600 })
      expect(set('google-down')).equals(true)
      expect(JSON.parse(readFileSync(file, 'utf8'))).deep.equals({
        ...config,
        googlePlaces: { apiKey: 'stub', baseUrl: GOOGLE_DOWN_URL }
      })
      expect(set('google-down')).equals(false)
      // Both profiles at once restore both keys.
      expect(set('keyless')).equals(true)
      expect(set('restore')).equals(true)
      expect(JSON.parse(readFileSync(file, 'utf8'))).deep.equals(config)
      expect(set('google-down')).equals(true)
      writeFileSync(
        file,
        JSON.stringify({ ...config, googlePlaces: { apiKey: 'changed' } })
      )
      expect(() => set('restore')).throws('changed during the scenario')
      writeFileSync(file, JSON.stringify({ other: 1 }))
      const fresh = mapSettings(file, PLACES)
      expect(fresh('google-down')).equals(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('sends mail to the capture and pushes to the log, with no APNs or FCM keys', function () {
    const config = standInConfig(written, PLACES, {
      caFile: '/srv/e2e/app/.e2eMailCapture/cert.pem',
      pushLog: '/srv/e2e/log/push.log'
    })
    expect(config.smtp).deep.equals({
      host: '127.0.0.1',
      port: MAIL_PORT,
      secure: false,
      user: '',
      password: '',
      fromAddress: MAIL_FROM,
      fromName: 'TeamStation',
      caFile: '/srv/e2e/app/.e2eMailCapture/cert.pem'
    })
    expect(config.push).deep.equals({
      webPush: written.push.webPush,
      chatHoldSeconds: 1,
      logFile: '/srv/e2e/log/push.log',
      logOnly: true
    })
    // The ref's own schema takes it.
    const parsed = asServerConfig(config)
    expect(parsed.smtp.caFile).equals('/srv/e2e/app/.e2eMailCapture/cert.pem')
    expect(parsed.push?.logFile).equals('/srv/e2e/log/push.log')
    expect(parsed.push?.logOnly).equals(true)
  })

  it('gives a stack without a complete webPush a VAPID pair the server signs with', function () {
    const made = standInConfig(
      { push: { webPush: { publicKey: 'pub' } } },
      PLACES,
      {
        pushLog: '/l'
      }
    )
    const webPush = (made.push as { webPush: WebPushSettings }).webPush
    expect(webPush.subject).equals(WEB_PUSH_SUBJECT)
    expect(WEB_PUSH_SUBJECT).equals(`mailto:${MAIL_FROM}`)
    checkWebPush(webPush)
    // A fresh pair for each stack, and the server's schema takes it.
    const other = standInConfig({}, PLACES, { pushLog: '/l' })
    expect(
      (other.push as { webPush: WebPushSettings }).webPush.publicKey
    ).not.equals(webPush.publicKey)
    expect(asServerConfig(made).push?.webPush?.publicKey).equals(
      webPush.publicKey
    )
    // The pair maker is the one given.
    const given = standInConfig({}, PLACES, { pushLog: '/l' }, () => ({
      publicKey: 'p',
      privateKey: 'k'
    }))
    expect((given.push as { webPush: unknown }).webPush).deep.equals({
      publicKey: 'p',
      privateKey: 'k',
      subject: WEB_PUSH_SUBJECT
    })
    expect(vapidPair().publicKey).length(87)
    expect(Buffer.from(vapidPair().privateKey, 'base64url')).length(32)
  })

  it('pads a private key whose leading byte is zero to the 32 bytes Web Push takes', function () {
    // A P-256 key whose top byte is zero: getPrivateKey answers 31 bytes.
    const ecdh = createECDH('prime256v1')
    ecdh.setPrivateKey(Buffer.concat([Buffer.alloc(1), Buffer.alloc(31, 1)]))
    const short = ecdh.getPrivateKey()
    expect(short).length(31)
    const settings = (privateKey: Buffer): WebPushSettings => ({
      publicKey: ecdh.getPublicKey('base64url'),
      privateKey: privateKey.toString('base64url'),
      subject: WEB_PUSH_SUBJECT
    })
    expect(() => {
      checkWebPush(settings(short))
    }).to.throw('32 bytes')
    const padded = fixedLength(short, 32)
    expect(padded).length(32)
    expect(padded.subarray(1).equals(short)).equals(true)
    checkWebPush(settings(padded))
    // A key already 32 bytes long is the same bytes.
    const whole = Buffer.alloc(32, 2)
    expect(fixedLength(whole, 32)).equals(whole)
  })

  it('leaves mail and pushes as they were without a capture', function () {
    const config = standInConfig(written, PLACES)
    expect(config.smtp).deep.equals(written.smtp)
    expect(config.push).deep.equals(written.push)
    expect(standInConfig({}, PLACES, { pushLog: '/l' }).smtp).equals(undefined)
  })

  it('finds the captures it wired, and none it did not', function () {
    const all = (): boolean => true
    const wired = standInConfig({}, PLACES, {
      caFile: '/srv/e2e/app/.e2eMailCapture/cert.pem',
      pushLog: '/srv/e2e/log/push.log'
    })
    expect(captureOf(wired, '/srv/e2e/app', all)).deep.equals({
      mail: {
        port: MAIL_PORT,
        cert: '/srv/e2e/app/.e2eMailCapture/cert.pem',
        key: '/srv/e2e/app/.e2eMailCapture/key.pem'
      },
      pushLog: '/srv/e2e/log/push.log'
    })
    // No certificate on disk, or mail sent elsewhere: no mail capture.
    expect(captureOf(wired, '/srv/e2e/app', () => false).mail).equals(undefined)
    expect(
      captureOf(
        { ...wired, smtp: { ...(wired.smtp as object), port: 587 } },
        '/srv/e2e/app',
        all
      ).mail
    ).equals(undefined)
    // A push log beside real APNs or FCM keys is no capture: they would send too.
    expect(
      captureOf(
        { push: { logFile: 'log/push.log', fcm: written.push.fcm } },
        '/srv/e2e/app',
        all
      )
    ).deep.equals({})
    expect(
      captureOf(
        { push: { logFile: 'log/push.log', fcm: { projectId: '' } } },
        '/srv/e2e/app',
        all
      ).pushLog
    ).equals('/srv/e2e/app/log/push.log')
    expect(captureOf(undefined, '/srv/e2e/app', all)).deep.equals({})
    expect(captureOf({ push: { logFile: '' } }, '/x', all)).deep.equals({})
  })

  it('makes a certificate for 127.0.0.1 and its key', function () {
    const dir = mkdtempSync(join(tmpdir(), 'e2e-mail-cert-'))
    try {
      const cert = makeMailCert(join(dir, MAIL_CAPTURE_DIR))
      expect(cert).equals(join(dir, MAIL_CAPTURE_DIR, 'cert.pem'))
      expect(existsSync(join(dir, MAIL_CAPTURE_DIR, 'key.pem'))).equals(true)
      const x509 = new X509Certificate(readFileSync(cert))
      expect(x509.checkIP('127.0.0.1')).equals('127.0.0.1')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rewrites the file with the captures beside it, and without mail when no certificate is made', function () {
    const root = mkdtempSync(join(tmpdir(), 'e2e-stack-config-'))
    try {
      const app = join(root, 'app')
      mkdirSync(app)
      const file = join(app, 'serverConfig.json')
      writeFileSync(file, JSON.stringify({ listenPort: 9100 }))
      const made: string[] = []
      rewriteConfigFile(file, PLACES, dir => {
        made.push(dir)
        return join(dir, 'cert.pem')
      })
      const config = JSON.parse(readFileSync(file, 'utf8'))
      expect(made).deep.equals([join(app, MAIL_CAPTURE_DIR)])
      expect(config.listenPort).equals(9100)
      expect(config.googlePlaces.baseUrl).equals(`http://${PLACES}`)
      expect(config.smtp.caFile).equals(join(app, MAIL_CAPTURE_DIR, 'cert.pem'))
      expect(config.push.logFile).equals(join(root, 'log', 'push.log'))
      // No webPush in the written config: the stack makes a pair of its own.
      checkWebPush(config.push.webPush)

      writeFileSync(file, JSON.stringify({ listenPort: 9100 }))
      const said: unknown[] = []
      const error = console.error
      console.error = (...args: unknown[]) => said.push(args.join(' '))
      try {
        rewriteConfigFile(file, PLACES, () => {
          throw new Error('EACCES')
        })
      } finally {
        console.error = error
      }
      const without = JSON.parse(readFileSync(file, 'utf8'))
      expect(without.smtp).equals(undefined)
      expect(without.push.logFile).equals(join(root, 'log', 'push.log'))
      expect(String(said[0])).contains('no mail capture')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
