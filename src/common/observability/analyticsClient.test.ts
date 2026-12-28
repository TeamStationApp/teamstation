import { expect } from 'chai'

import { AnalyticsClient } from './analyticsClient'
import type { EventRecord } from './contract'
import { WatchClock } from './watch'

const uuid = (n: number): string =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
describe('Explicit analytics delivery', () => {
  it('keeps anonymous events credential-free, partitions identities and rejects unsafe properties', async () => {
    const storage = new Map<string, string>()
    const sent: Array<{ rows: EventRecord[]; options: RequestInit }> = []
    let n = 0
    let time = 1000
    const analytics = new AnalyticsClient({
      endpoint: 'https://example.com/api/analytics/events',
      app: 'TS',
      version: '1',
      id: () => uuid(++n),
      monotonic: () => time,
      storage: {
        getItem: async key => storage.get(key) ?? null,
        setItem: async (key, value) => {
          storage.set(key, value)
        }
      },
      request: (async (_url, options: RequestInit) => {
        sent.push({ rows: JSON.parse(options.body as string), options })
        return { status: 202 }
      }) as typeof fetch
    })
    await analytics.emit('login_started', { mt: 'email_code' })
    analytics.navigate('account')
    await analytics.emit('login_failed', { mt: 'email_code', ec: 'invalid' })
    await analytics.emit('app_error')
    await analytics.emit('account_created')
    await analytics.emit('signup_started', { text: 'private-canary' })
    await analytics.flush()
    expect(sent[0].options.credentials).equals('omit')
    expect(sent[0].rows.map(r => r.E)).deep.equals([
      'session_started',
      'login_started',
      'login_failed'
    ])
    analytics.identify('user-one', 'synthetic-one')
    await analytics.emit('login_succeeded', { mt: 'email_code' })
    await analytics.flush()
    expect(sent[1].options.credentials).equals('include')
    expect(sent[1].options.headers).includes({
      authorization: 'Bearer synthetic-one'
    })
    analytics.identify('user-one', 'synthetic-one')
    await analytics.emit('upload_started', { vi: 'vid_example' })
    const oldRequest = analytics.capture()
    analytics.identify('user-two', 'synthetic-two')
    oldRequest('event_created', { id: 'gam_stale' })
    analytics.capture()('event_created', { id: 'gam_current' })
    analytics.identify('user-one', 'synthetic-one')
    await analytics.emit('login_succeeded', { mt: 'password' })
    analytics.navigate('home')
    analytics.navigate('home')
    time += 1000
    analytics.navigate('private-route-canary')
    analytics.navigate('chat')
    analytics.foreground(false)
    analytics.foreground(false)
    analytics.foreground(true)
    await analytics.flush()
    expect(JSON.stringify(sent)).not.contains('upload_started')
    expect(JSON.stringify(sent)).not.contains('gam_stale')
    expect(JSON.stringify(sent)).not.contains('canary')
    expect(
      sent
        .flatMap(x => x.rows)
        .filter(r => r.E === 'page_viewed')
        .map(r => r.P.pg)
    ).deep.equals(['home', 'other'])
    analytics.identify()
    await analytics.emit('login_failed', { ec: 'offline' })
    await analytics.close()
    await analytics.close()
    analytics.identify('ignored')
    analytics.foreground(false)
    await analytics.emit('login_started')
    expect(sent.at(-1)!.options.credentials).equals('omit')
    expect(
      [...storage.entries()]
        .filter(([key]) => key.endsWith('user-one'))
        .every(([, value]) => value === '[]')
    ).equals(true)
  })
})

describe('A season in analytics', () => {
  it('queues its page and its views, rather than dropping them', async () => {
    const sent: EventRecord[] = []
    let n = 0
    const analytics = new AnalyticsClient({
      endpoint: 'https://example.com/api/analytics/events',
      app: 'TS',
      version: '1',
      id: () => uuid(++n),
      monotonic: () => 1000,
      storage: {
        getItem: async () => null,
        setItem: async () => undefined
      },
      request: (async (_url, options: RequestInit) => {
        sent.push(...(JSON.parse(options.body as string) as EventRecord[]))
        return { status: 202 }
      }) as typeof fetch
    })
    analytics.identify('user-one', 'synthetic-one')
    analytics.navigate('season')
    await analytics.emit('group_viewed', { id: 'szn_example', ty: 'season' })
    await analytics.flush()
    expect(
      sent.filter(row => row.E === 'page_viewed').map(row => row.P.pg)
    ).deep.equals(['season'])
    expect(
      sent.filter(row => row.E === 'group_viewed').map(row => row.P)
    ).deep.equals([{ id: 'szn_example', ty: 'season' }])
  })
})

describe('Active video watch time', () => {
  it('counts selected foreground playback using monotonic time, excludes pauses, buffers and seeks', () => {
    let time = 0
    const rows: Array<{ event: string; ms?: number }> = []
    const clock = new WatchClock(
      'vid_example',
      uuid(1),
      (event, p) => {
        rows.push({ event, ms: p.ms as number | undefined })
      },
      () => time
    )
    clock.update({ playing: true })
    time = 20000
    clock.update({ playing: false })
    time += 5000
    clock.seek(500)
    clock.update({ playing: true })
    time += 1000
    clock.update({ buffering: true })
    time += 5000
    clock.update({ buffering: false })
    time += 1000
    clock.update({ foreground: false })
    time += 5000
    clock.update({ foreground: true, rate: -1 })
    time += 1000
    clock.update({ selected: false })
    time += 5000
    clock.close(true)
    clock.close()
    clock.update({ playing: true })
    clock.seek(1)
    clock.flush()
    expect(
      rows
        .filter(r => r.event === 'watch_progress')
        .reduce((sum, r) => sum + r.ms!, 0)
    ).equals(23000)
    expect(rows.filter(r => r.ms != null).every(r => r.ms! <= 15000)).equals(
      true
    )
    expect(rows.filter(r => r.event === 'video_started')).length(1)
    expect(rows.at(-1)!.event).equals('video_completed')
  })
  it('ignores hidden previews and isolates observer failures', () => {
    let time = 0
    const events: string[] = []
    const clock = new WatchClock(
      'vid_example',
      uuid(2),
      e => {
        events.push(e)
        throw new Error('observer failure')
      },
      () => time
    )
    clock.update({ selected: false, playing: true })
    time += 5000
    clock.close()
    expect(events).deep.equals([])
    const visible = new WatchClock(
      'vid_example',
      uuid(3),
      () => {
        throw new Error('observer failure')
      },
      () => time
    )
    visible.update({ playing: true })
    time += 1000
    visible.close()
  })
})

describe('A page going away with a follow under way', () => {
  const change = { id: 'tem_example', ty: 'team', ok: true }

  /** A signed-in client, what it stored, and what each flush sent. */
  async function signedIn(): Promise<{
    analytics: AnalyticsClient
    stored: (user: string) => EventRecord[]
    sent: EventRecord[][]
  }> {
    const storage = new Map<string, string>()
    const sent: EventRecord[][] = []
    let n = 0
    const analytics = new AnalyticsClient({
      endpoint: 'https://example.com/api/analytics/events',
      app: 'TS web',
      version: '1',
      id: () => uuid(++n),
      monotonic: () => 1000,
      storage: {
        getItem: async key => storage.get(key) ?? null,
        setItem: async (key, value) => {
          storage.set(key, value)
        }
      },
      request: (async (_url, options: RequestInit) => {
        sent.push(JSON.parse(options.body as string))
        return { status: 202 }
      }) as typeof fetch
    })
    analytics.identify('user-one', 'synthetic-one')
    await analytics.flush()
    sent.length = 0
    return {
      analytics,
      stored: user => {
        const key = [...storage.keys()].find(key => key.endsWith(user))
        return key == null ? [] : JSON.parse(storage.get(key)!)
      },
      sent
    }
  }

  /** Puts a follow under way, as `observeApi` does; answers its take-back. */
  function follow(analytics: AnalyticsClient): () => void {
    const sink = analytics.capture()
    let made = false
    return sink.onLeaving!(() => {
      if (!made) sink('follow_changed', change)
      made = true
    })
  }

  it('stores the follow, then flushes it, once however often the page leaves', async () => {
    const { analytics, sent } = await signedIn()
    follow(analytics)
    analytics.leaving()
    await analytics.flush()
    expect(sent.map(rows => rows.map(row => [row.E, row.P]))).deep.equals([
      [['follow_changed', change]]
    ])
    analytics.leaving()
    await analytics.flush()
    expect(sent).length(1)
    await analytics.close()
  })

  it('does not run a record that was taken back', async () => {
    const { analytics, sent } = await signedIn()
    follow(analytics)()
    analytics.leaving()
    await analytics.flush()
    expect(sent).deep.equals([])
    await analytics.close()
  })

  it('records nothing for either account once the account has changed', async () => {
    const { analytics, sent, stored } = await signedIn()
    follow(analytics)
    analytics.identify('user-two', 'synthetic-two')
    analytics.leaving()
    await analytics.flush()
    expect(sent.flat().map(row => row.E)).deep.equals(['session_started'])
    expect(stored('user-one')).deep.equals([])
    expect(stored('user-two')).deep.equals([])
    await analytics.close()
  })

  it('records nothing once closed', async () => {
    const { analytics, sent } = await signedIn()
    follow(analytics)
    await analytics.close()
    analytics.leaving()
    await analytics.flush()
    expect(sent.flat().map(row => row.E)).not.includes('follow_changed')
  })
})
