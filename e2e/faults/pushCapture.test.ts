import { appendFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'

import type { ChatWake, EventReminder } from '../../src/common/push'
import { logTransport } from '../../src/server/push/log'
import type { PushAddress, PushMessage } from '../../src/server/push/send'
import { capturedPush, PushCapture } from './pushCapture'

const device = (platform: PushAddress['platform']): PushAddress => ({
  id: `reg-${platform}`,
  userId: 'user-1',
  platform,
  address:
    platform === 'web'
      ? JSON.stringify({ endpoint: 'https://push.example.test/x', keys: {} })
      : `token-${platform}`,
  environment: 'development'
})

const reminder: EventReminder = {
  t: 'event',
  u: 'user-1',
  title: 'Hawks vs Owls',
  body: 'Starts at 5:30 PM',
  url: 'teamstation://games/ev1',
  tag: 'event:ev1'
}

const wake: ChatWake = {
  t: 'chat',
  u: 'user-1',
  c: 'conv-1',
  seq: 3,
  dm: false,
  from: 'Ichiro',
  title: 'Hawks',
  url: 'teamstation://chat/conv-1'
}

/**
 * A reminder in each platform's shape, as `reminderMessage` in
 * `src/server/push/rsvpReminders.ts` makes it (which loads the chat crypto
 * addon, so is not imported here).
 */
function reminderFor(platform: PushAddress['platform']): PushMessage {
  const text = JSON.stringify(reminder)
  if (platform === 'ios') {
    return {
      platform,
      pushType: 'alert',
      priority: 10,
      payload: {
        aps: {
          alert: { title: reminder.title, body: reminder.body },
          'thread-id': reminder.tag
        },
        ...reminder
      }
    }
  }
  if (platform === 'android') {
    return { platform, priority: 'high', data: { payload: text } }
  }
  return { platform, payload: text, urgency: 'high' }
}

/** A group wake, as `wakeMessage` in `chatWakes.ts` makes it: a background push on an iPhone, with no thread. */
function wakeFor(platform: 'ios' | 'android'): PushMessage {
  return platform === 'ios'
    ? {
        platform,
        pushType: 'background',
        priority: 5,
        payload: { aps: { 'content-available': 1 }, ...wake }
      }
    : { platform, priority: 'normal', data: { payload: JSON.stringify(wake) } }
}

describe('the push capture', function () {
  let dir: string
  let file: string
  let capture: PushCapture
  const start = Date.parse('2026-12-01T10:00:00.000Z')

  before(async function () {
    dir = mkdtempSync(join(tmpdir(), 'e2e-push-capture-'))
    file = join(dir, 'log', 'push.log')
    capture = new PushCapture(file, { pollMs: 0 })
    // The server's own log transport writes them, one a second.
    let tick = 0
    const log = logTransport(file, () => new Date(start + 1000 * tick++))
    for (const platform of ['ios', 'android', 'web'] as const) {
      expect(
        await log.send(device(platform), reminderFor(platform))
      ).deep.equals({ status: 'sent' })
    }
    await log.send(device('ios'), wakeFor('ios'))
    await log.send(device('android'), wakeFor('android'))
  })

  after(function () {
    capture.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('holds none before the server makes its file', function () {
    const early = new PushCapture(join(dir, 'never.log'), { pollMs: 0 })
    expect(early.since(0)).deep.equals([])
    early.close()
  })

  it('answers each push the server sent, as pushRun reads it: when, how, to whom, its tag and payload', function () {
    const pushes = capture.since(0)
    expect(
      pushes.map(({ at, via, to, tag }) => ({ at: at - start, via, to, tag }))
    ).deep.equals([
      { at: 0, via: 'apns', to: 'token-ios', tag: 'event:ev1' },
      { at: 1000, via: 'fcm', to: 'token-android', tag: 'event:ev1' },
      {
        at: 2000,
        via: 'web',
        to: device('web').address,
        tag: 'event:ev1'
      },
      { at: 3000, via: 'apns', to: 'token-ios', tag: 'chat:conv-1' },
      { at: 4000, via: 'fcm', to: 'token-android', tag: 'chat:conv-1' }
    ])
    // What the app reads: the APNs body, and the JSON in an FCM's or a web push's.
    expect(pushes[0].payload).deep.include(reminder)
    expect(pushes[1].payload).deep.equals(reminder)
    expect(pushes[2].payload).deep.equals(reminder)
    expect(pushes[4].payload).deep.equals(wake)
    expect(pushes[0]).deep.include({
      registrationId: 'reg-ios',
      userId: 'user-1',
      environment: 'development'
    })
    expect(pushes[1].message.platform).equals('android')
  })

  it('answers only those sent at or after `since`, and reads what the file gains', function () {
    expect(capture.since(start + 3000).map(push => push.via)).deep.equals([
      'apns',
      'fcm'
    ])
    appendFileSync(
      file,
      `${JSON.stringify({
        at: new Date(start + 9000).toISOString(),
        registrationId: 'reg-web',
        userId: 'user-1',
        platform: 'web',
        environment: 'production',
        address: 'sub',
        message: { platform: 'web', payload: 'not json' }
      })}\nnot a record\n`
    )
    const late = capture.since(start + 9000)
    expect(late).has.length(1)
    expect(late[0]).deep.include({ via: 'web', to: 'sub', payload: 'not json' })
    expect(late[0].tag).equals(undefined)
  })

  it('reads no push from a line that is not one', function () {
    expect(capturedPush('')).equals(null)
    expect(capturedPush('{"at":"never"}')).equals(null)
    expect(
      capturedPush(
        JSON.stringify({
          at: new Date(start).toISOString(),
          platform: 'pager',
          message: {}
        })
      )
    ).equals(null)
  })
})
