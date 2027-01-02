import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  type AnalyticsRow,
  eventsQuery,
  hasEventBy,
  leakedValues,
  missingEvents,
  otherViewers,
  PHONE_APP,
  PHONE_FUNNEL_EVENTS,
  PHONE_VIDEO_EVENTS,
  playerSessions,
  rowsOf,
  sessionsStarted,
  signedOutBetween,
  watchedMs,
  WEB_APP,
  WEB_FUNNEL_EVENTS,
  WEB_VIDEO_EVENTS
} from './analyticsRows'

const row = (
  event: string,
  user: string | null,
  session: string | null,
  properties: Record<string, unknown> = {}
): AnalyticsRow => ({
  event_name: event,
  user_id: user,
  session_id: session,
  properties
})

describe('analytics rows', function () {
  it('asks for one app since a time, and for one video when given', function () {
    expect(eventsQuery({ since: 'T', app: WEB_APP })).deep.equals({
      sql: 'SELECT event_id, event_name, properties, user_id, session_id, occurred_at FROM analytics.events WHERE occurred_at >= $1 AND app = $2 ORDER BY occurred_at',
      parameters: ['T', 'TS web']
    })
    const video = eventsQuery({ since: 'T', app: PHONE_APP, videoId: 'v1' })
    expect(video.sql).contains("AND properties->>'vi' = $3 ORDER BY")
    expect(video.parameters).deep.equals(['T', 'TS', 'v1'])
  })

  it('finds the events a signed-out app began sessions with, by ids it made', function () {
    const uuid = '00000000-0000-4000-8000-000000000001'
    const started = (
      id: string | undefined,
      session: string | null,
      user: string | null = null
    ): AnalyticsRow => ({
      ...row('session_started', user, session),
      event_id: id
    })
    const made = started(uuid, uuid)
    expect(
      sessionsStarted([
        made,
        started(uuid, uuid, 'u1'),
        started(undefined, uuid),
        started('mabc123', uuid),
        started(uuid, null),
        started(uuid, 'mabc123'),
        { ...row('page_viewed', null, uuid), event_id: uuid }
      ])
    ).deep.equals([made])
  })

  it('keeps the people’s rows and their sessions’, and nobody else’s', function () {
    const rows = [
      row('signup_started', null, 's1'),
      row('account_created', 'u1', 's1'),
      row('login_succeeded', 'u2', 's2'),
      row('page_viewed', null, 's3'),
      row('page_viewed', 'u9', 's9'),
      row('page_viewed', null, null)
    ]
    expect(rowsOf(rows, ['u1', 'u2']).map(r => r.event_name)).deep.equals([
      'signup_started',
      'account_created',
      'login_succeeded'
    ])
    expect(rowsOf(rows, [])).deep.equals([])
  })

  it('keeps the signed-out signup rows of a window, and no others', function () {
    const at = (time: string, r: AnalyticsRow): AnalyticsRow => ({
      ...r,
      occurred_at: time
    })
    const rows = [
      at('2026-12-01T00:00:00Z', row('signup_started', null, 'a')),
      at('2026-12-01T00:00:10Z', row('signup_started', null, 'b')),
      at('2026-12-01T00:00:11Z', row('signup_step_completed', null, 'b')),
      at('2026-12-01T00:00:12Z', row('signup_step_completed', 'u1', 'c')),
      at('2026-12-01T00:00:13Z', row('page_viewed', null, 'b')),
      at('2026-12-01T00:01:00Z', row('signup_started', null, 'd')),
      row('signup_started', null, 'e')
    ]
    expect(
      signedOutBetween(
        rows,
        ['signup_started', 'signup_step_completed'],
        '2026-12-01T00:00:05Z',
        '2026-12-01T00:00:30Z'
      ).map(r => r.session_id)
    ).deep.equals(['b', 'b'])
  })

  it('names the events missing, and who did what', function () {
    const rows = [row('logout', 'u1', 's'), row('login_succeeded', 'u2', 's')]
    expect(missingEvents(rows, ['logout', 'search_submitted'])).deep.equals([
      'search_submitted'
    ])
    expect(hasEventBy(rows, 'login_succeeded', 'u2')).equals(true)
    expect(hasEventBy(rows, 'login_succeeded', 'u1')).equals(false)
    expect(otherViewers(rows, 'u1')).deep.equals(['u2'])
    expect(otherViewers([...rows, row('logout', null, 's')], 'u2')).deep.equals(
      ['u1', null]
    )
  })

  it('finds a private value anywhere in the rows, never an empty one', function () {
    const rows = [row('page_viewed', 'u1', 's', { pg: '/teams/x' })]
    expect(leakedValues(rows, ['secret', '/teams/x', ''])).deep.equals([
      '/teams/x'
    ])
  })

  it('adds the watched time and counts the player sessions', function () {
    const rows = [
      row('video_started', 'u1', 's', { ps: 'p1' }),
      row('watch_progress', 'u1', 's', { ps: 'p1', ms: 20000 }),
      row('watch_progress', 'u1', 's', { ps: 'p1', ms: '5000' }),
      row('watch_progress', 'u1', 's', { ps: 'p1', ms: 'junk' }),
      row('video_paused', 'u1', 's', { ps: 'p1', ms: 99 })
    ]
    expect(watchedMs(rows)).equals(25000)
    expect(playerSessions(rows)).equals(1)
    expect(
      playerSessions([...rows, row('video_left', 'u1', 's', { ps: 'p2' })])
    ).equals(2)
  })

  it('counts no player session for rows that name none', function () {
    const bare = [
      row('video_started', 'u1', 's'),
      row('watch_progress', 'u1', 's', { ms: 20000 }),
      row('video_left', 'u1', 's', { ps: '' }),
      row('video_paused', 'u1', 's', { ps: null })
    ]
    expect(playerSessions(bare)).equals(0)
    expect(
      playerSessions([...bare, row('video_resumed', 'u1', 's', { ps: 'p1' })])
    ).equals(1)
  })

  it('lists each surface’s events', function () {
    expect(WEB_FUNNEL_EVENTS).includes('invite_accepted')
    expect(PHONE_FUNNEL_EVENTS).not.includes('invite_accepted')
    expect(WEB_VIDEO_EVENTS).includes('video_left')
    expect(PHONE_VIDEO_EVENTS).includes('video_completed')
  })
})
