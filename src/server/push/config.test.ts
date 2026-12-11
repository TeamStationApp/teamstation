import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { after, describe, it } from 'mocha'
import { generateVAPIDKeys } from 'web-push'

import { asServerConfig } from '../serverConfigSchema'
import { pushSettings, pushTransports, webPushKey } from './config'

describe('the push settings', function () {
  const p8Key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    .privateKey.export({ format: 'pem', type: 'pkcs8' })
    .toString()
  const rsaKey = generateKeyPairSync('rsa', { modulusLength: 2048 })
    .privateKey.export({ format: 'pem', type: 'pkcs8' })
    .toString()
  const apns = {
    keyId: 'KEY1234567',
    teamId: 'TEAM123456',
    p8Key,
    topic: 'app.example.test'
  }
  const fcm = {
    projectId: 'demo-project',
    clientEmail: 'push@demo-project.iam.example.test',
    privateKey: rsaKey
  }
  const webPush = {
    ...generateVAPIDKeys(),
    subject: 'mailto:push@example.test'
  }
  const dir = mkdtempSync(join(tmpdir(), 'ts-push-config-'))
  after(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('is all off when the config says nothing', function () {
    expect(pushSettings(asServerConfig({}))).deep.equals({
      apns: null,
      fcm: null,
      webPush: null,
      iosFiltering: false,
      logFile: null,
      logOnly: false,
      chatHoldSeconds: 15
    })
    expect(pushSettings(asServerConfig({ push: {} }))).deep.equals({
      apns: null,
      fcm: null,
      webPush: null,
      iosFiltering: false,
      logFile: null,
      logOnly: false,
      chatHoldSeconds: 15
    })
    expect(pushTransports(pushSettings(asServerConfig({})))).deep.equals({})
  })

  it('turns on each service that has every one of its keys', function () {
    const settings = pushSettings(
      asServerConfig({
        push: {
          apns,
          fcm,
          webPush,
          iosFiltering: true,
          logFile: '/var/app/push.jsonl',
          chatHoldSeconds: 1
        }
      })
    )
    expect(settings).deep.equals({
      apns,
      fcm,
      webPush,
      iosFiltering: true,
      logFile: '/var/app/push.jsonl',
      logOnly: false,
      chatHoldSeconds: 1
    })
    // A hold below nothing is none.
    expect(
      pushSettings(asServerConfig({ push: { chatHoldSeconds: -5 } }))
        .chatHoldSeconds
    ).equals(0)
    const off = pushSettings(
      asServerConfig({
        push: {
          apns: { ...apns, p8Key: '' },
          fcm: { ...fcm, clientEmail: '  ' },
          webPush: { ...webPush, privateKey: '' }
        }
      })
    )
    expect(off).deep.equals({
      apns: null,
      fcm: null,
      webPush: null,
      iosFiltering: false,
      logFile: null,
      logOnly: false,
      chatHoldSeconds: 15
    })
  })

  it('refuses a push section that leaves out a key', function () {
    expect(() =>
      asServerConfig({ push: { apns: { keyId: 'KEY1234567' } } })
    ).to.throw()
  })

  it('makes a transport for each service that is on', function () {
    const all = pushTransports(
      pushSettings(asServerConfig({ push: { apns, fcm, webPush } }))
    )
    expect(Object.keys(all).sort()).deep.equals(['android', 'ios', 'web'])
    const webOnly = pushTransports(
      pushSettings(asServerConfig({ push: { webPush } }))
    )
    expect(Object.keys(webOnly)).deep.equals(['web'])
  })

  it('leaves off only the service whose key cannot be read, and says so', function () {
    const said: string[] = []
    const transports = pushTransports(
      pushSettings(
        asServerConfig({
          push: {
            apns: { ...apns, p8Key: p8Key.slice(0, 60) },
            fcm: { ...fcm, privateKey: 'not a key' },
            webPush
          }
        })
      ),
      {},
      line => said.push(line)
    )
    expect(Object.keys(transports)).deep.equals(['web'])
    expect(said).length(2)
    expect(said[0]).match(/^push: APNs is off, its key cannot be read: /)
    expect(said[1]).match(/^push: FCM is off, its key cannot be read: /)
    const fcmOnly = pushTransports(
      pushSettings(
        asServerConfig({
          push: { apns: { ...apns, p8Key: 'garbage' }, fcm }
        })
      ),
      {},
      () => undefined
    )
    expect(Object.keys(fcmOnly)).deep.equals(['android'])
  })

  it('leaves Web Push off when its pair or subject cannot sign, says so once, and hands out no key', function () {
    const unusable = [
      // Truncated, and mis-escaped as plain base64.
      { ...webPush, privateKey: webPush.privateKey.slice(0, 20) },
      { ...webPush, publicKey: webPush.publicKey.replaceAll('-', '+') + '=' },
      // Two halves of different pairs.
      { ...webPush, publicKey: generateVAPIDKeys().publicKey },
      // Neither `mailto:` nor `https:`.
      { ...webPush, subject: 'push@example.test' },
      { ...webPush, subject: 'http://push.example.test' }
    ]
    for (const section of unusable) {
      const said: string[] = []
      const settings = pushSettings(
        asServerConfig({ push: { fcm, webPush: section } })
      )
      const transports = pushTransports(settings, {}, line => said.push(line))
      expect(Object.keys(transports), JSON.stringify(section)).deep.equals([
        'android'
      ])
      expect(said).length(1)
      expect(said[0]).match(/^push: Web Push is off, its key cannot be read: /)
      expect(webPushKey(settings), JSON.stringify(section)).equals(null)
    }
    expect(
      webPushKey(pushSettings(asServerConfig({ push: { webPush } })))
    ).equals(webPush.publicKey)
    expect(webPushKey(pushSettings(asServerConfig({})))).equals(null)
  })

  it('writes every platform to the log file when there is one', async function () {
    const file = join(dir, 'push.jsonl')
    const transports = pushTransports(
      pushSettings(asServerConfig({ push: { logFile: file } }))
    )
    expect(Object.keys(transports).sort()).deep.equals([
      'android',
      'ios',
      'web'
    ])
    expect(
      await transports.android!.send(
        {
          id: 'psh_one',
          userId: 'usr_one',
          platform: 'android',
          address: 'debug-00000000-0000-4000-8000-000000000001',
          environment: 'production'
        },
        { platform: 'android', priority: 'high', data: { payload: '{}' } }
      )
    ).deep.equals({ status: 'sent' })
    const record = JSON.parse(readFileSync(file, 'utf8'))
    expect(record.registrationId).equals('psh_one')
    expect(record.message.data).deep.equals({ payload: '{}' })
  })

  it('with logOnly, writes every message to the log and sends none on, yet hands out the Web Push key', async function () {
    const file = join(dir, 'push-log-only.jsonl')
    const settings = pushSettings(
      asServerConfig({ push: { webPush, logFile: file, logOnly: true } })
    )
    expect(settings.logOnly).equals(true)
    expect(webPushKey(settings)).equals(webPush.publicKey)
    let fetched = 0
    const transports = pushTransports(settings, {
      webPush: {
        fetch: async () => {
          fetched++
          return new Response(null, { status: 410 })
        }
      }
    })
    const subscription = {
      endpoint: 'https://push.example.test/send/one',
      keys: { p256dh: 'p256dh', auth: 'auth' }
    }
    expect(
      await transports.web!.send(
        {
          id: 'psh_web',
          userId: 'usr_one',
          platform: 'web',
          address: JSON.stringify(subscription),
          environment: 'production'
        },
        { platform: 'web', payload: '{}' }
      )
    ).deep.equals({ status: 'sent' })
    expect(fetched).equals(0)
    expect(JSON.parse(readFileSync(file, 'utf8')).registrationId).equals(
      'psh_web'
    )
    // With nowhere to write, logOnly sends nothing at all.
    expect(
      pushTransports(
        pushSettings(asServerConfig({ push: { webPush, logOnly: true } }))
      )
    ).deep.equals({})
  })

  it('with logOnly, still says when the Web Push key cannot be read, since browsers then never subscribe', function () {
    const said: string[] = []
    const file = join(dir, 'push-log-only-bad-key.jsonl')
    const settings = pushSettings(
      asServerConfig({
        push: {
          webPush: { ...webPush, privateKey: webPush.privateKey.slice(0, 20) },
          logFile: file,
          logOnly: true
        }
      })
    )
    pushTransports(settings, {}, line => said.push(line))
    expect(webPushKey(settings)).equals(null)
    expect(said).length(2)
    expect(said[0]).match(/^push: Web Push is off, its key cannot be read: /)
    expect(said[1]).equals(
      `push: logOnly: every message is written to ${file} and none is sent on`
    )
  })

  it('with logOnly, says so once, builds no service, and warns when there is nowhere to write', function () {
    const unreadable = { ...apns, p8Key: 'not a key' }
    const lines: string[] = []
    const file = join(dir, 'push-log-only-said.jsonl')
    pushTransports(
      pushSettings(
        asServerConfig({
          push: { apns: unreadable, webPush, logFile: file, logOnly: true }
        })
      ),
      {},
      line => lines.push(line)
    )
    // No service is built, so the unreadable key is never read or reported.
    expect(lines).deep.equals([
      `push: logOnly: every message is written to ${file} and none is sent on`
    ])

    lines.length = 0
    pushTransports(
      pushSettings(
        asServerConfig({ push: { apns: unreadable, logOnly: true } })
      ),
      {},
      line => lines.push(line)
    )
    expect(lines).deep.equals([
      'push: logOnly with no logFile: every message is dropped'
    ])

    // Without logOnly nothing is said beyond what the services report.
    lines.length = 0
    pushTransports(
      pushSettings(asServerConfig({ push: { webPush } })),
      {},
      line => lines.push(line)
    )
    expect(lines).deep.equals([])
  })
})
