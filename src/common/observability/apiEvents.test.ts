import { expect } from 'chai'

import { TeamStationClient } from '../api'
import { HttpError } from '../errors'
import { type AnalyticsSink, observeApi } from './apiEvents'
import type { EventName, Property } from './contract'

describe('Private API analytics', () => {
  it('records the explicit discovery and membership catalog without user input', async () => {
    const rows: Array<{
      event: EventName
      properties: Record<string, Property>
    }> = []
    const sink: AnalyticsSink = (event, properties) => {
      rows.push({ event, properties })
    }
    const call = async (
      method: string,
      path: string,
      value?: unknown
    ): Promise<void> => {
      expect(
        await observeApi(
          method,
          path,
          async () => value,
          () => sink
        )
      ).equals(value)
    }
    await call('GET', '/teams?view=public&query=secret-canary', [
      { name: 'private-name' }
    ])
    await call('GET', '/teams/tem_example')
    await call('GET', '/divisions/sea_example')
    await call('GET', '/leagues/lea_example')
    await call('PUT', '/me/follows/team/tem_example')
    await call('DELETE', '/me/follows/team/tem_example')
    await call('POST', '/teams', { id: 'tem_example', name: 'private-name' })
    await call('POST', '/divisions', { id: 'private-name' })
    await call('POST', '/join/secret-canary/email-code')
    await call('POST', '/join/secret-canary/redeem')
    await call('POST', '/events', { id: 'gam_example' })
    await call('POST', '/game-requests', {
      status: 'accepted',
      gameId: 'gam_example'
    })
    await call('POST', '/game-requests', {
      status: 'pending',
      gameId: null,
      proposedGameId: 'gam_pending'
    })
    await call('POST', '/game-requests', { status: 'accepted', gameId: null })
    await call('GET', '/chat/secret-canary')
    expect(rows.map(row => row.event)).deep.equals([
      'search_submitted',
      'group_viewed',
      'group_viewed',
      'group_viewed',
      'follow_changed',
      'follow_changed',
      'group_created',
      'group_created',
      'join_requested',
      'join_requested',
      'invite_accepted',
      'event_created',
      'event_created'
    ])
    expect(rows[0].properties).deep.equals({ n: 1 })
    expect(rows[5].properties.ok).equals(false)
    expect(JSON.stringify(rows)).not.matches(/canary|private-name/)
  })

  it('records a season as a season', async () => {
    const rows: Array<{
      event: EventName
      properties: Record<string, Property>
    }> = []
    const sink: AnalyticsSink = (event, properties) => {
      rows.push({ event, properties })
    }
    await observeApi(
      'GET',
      '/seasons/szn_example',
      async () => ({}),
      () => sink
    )
    await observeApi(
      'POST',
      '/seasons',
      async () => ({ id: 'szn_example', name: 'private-name' }),
      () => sink
    )
    // A league's list names no season.
    await observeApi(
      'GET',
      '/seasons?league=lea_example',
      async () => ({}),
      () => sink
    )
    expect(rows).deep.equals([
      {
        event: 'group_viewed',
        properties: { id: 'szn_example', ty: 'season' }
      },
      {
        event: 'group_created',
        properties: { ty: 'season', id: 'szn_example', ok: true }
      }
    ])
  })

  it('preserves failures and results even when observers fail, excluding chat entirely', async () => {
    const events: string[] = []
    const capture = (): AnalyticsSink => event => {
      events.push(event)
    }
    for (const error of [
      new HttpError('offline', 'canary'),
      new HttpError('rateLimited', 'canary'),
      new HttpError('forbidden', 'canary'),
      new Error('canary')
    ]) {
      try {
        await observeApi(
          'GET',
          '/videos/vid_example/playback',
          async () => {
            throw error
          },
          capture
        )
        expect.fail()
      } catch (caught) {
        expect(caught).equals(error)
      }
    }
    const failed = new Error('private-chat')
    try {
      await observeApi(
        'POST',
        '/chat',
        async () => {
          throw failed
        },
        capture
      )
      expect.fail()
    } catch (caught) {
      expect(caught).equals(failed)
    }
    expect(events).deep.equals([
      'api_failed',
      'api_failed',
      'api_failed',
      'api_failed'
    ])
    expect(
      await observeApi(
        'POST',
        '/teams',
        async () => 1,
        () => {
          throw failed
        }
      )
    ).equals(1)
    expect(
      await observeApi(
        'POST',
        '/teams',
        async () => 2,
        () => () => {
          throw failed
        }
      )
    ).equals(2)
    expect(await observeApi('GET', '/health', async () => 3)).equals(3)
  })

  it('uses the real client request boundary without changing the request or result', async () => {
    const client = new TeamStationClient({
      baseUrl: 'https://api.example.test',
      fetch: (async (url: string, options: RequestInit) => {
        expect(url).equals('https://api.example.test/events')
        expect(options.method).equals('POST')
        return new Response(JSON.stringify({ id: 'gam_example' }))
      }) as typeof fetch
    })
    const events: string[] = []
    client.captureAnalytics = () => event => {
      events.push(event)
    }
    expect(
      await client.createTeamEvent({
        teamId: 'tem_example',
        title: 'Practice',
        startAt: '2030-01-01T00:00:00Z',
        timezone: 'UTC',
        venue: null,
        status: 'scheduled',
        idempotencyKey: 'synthetic'
      })
    ).deep.equals({
      id: 'gam_example'
    })
    expect(events).deep.equals(['event_created'])
  })
})

/** A page's sink: what it was sent, and what runs when the page goes away. */
class Page {
  readonly rows: Array<{
    event: EventName
    properties: Record<string, Property>
  }> = []

  readonly underWay = new Set<() => void>()
  registered = 0

  readonly capture = (): AnalyticsSink => {
    const sink: AnalyticsSink = (event, properties) => {
      this.rows.push({ event, properties })
    }
    sink.onLeaving = record => {
      this.registered++
      this.underWay.add(record)
      return () => {
        this.underWay.delete(record)
      }
    }
    return sink
  }

  leave(): void {
    for (const record of this.underWay) record()
  }
}

/** A request the test answers or refuses when it likes. */
function held(): {
  work: () => Promise<string>
  answer: () => void
  refuse: (error: unknown) => void
} {
  let answer = (): void => {}
  let refuse = (_error: unknown): void => {}
  const settled = new Promise<string>((resolve, reject) => {
    answer = () => {
      resolve('answered')
    }
    refuse = reject
  })
  return { work: async () => await settled, answer, refuse }
}

async function refusal(work: Promise<unknown>): Promise<unknown> {
  try {
    await work
  } catch (error) {
    return error
  }
  throw new Error('nothing was refused')
}

describe('A follow in flight when the page goes away', () => {
  for (const [method, ok] of [
    ['PUT', true],
    ['DELETE', false]
  ] as const)
    for (const [ty, id] of [
      ['team', 'tem_example'],
      ['division', 'sea_example'],
      ['league', 'lea_example']
    ])
      it(`records a ${ty}'s ${method} once on leaving; an answer that reaches a page already left (restored from the back/forward cache) adds no second row`, async () => {
        const page = new Page()
        const request = held()
        const result = observeApi(
          method,
          `/me/follows/${ty}/${id}`,
          request.work,
          page.capture
        )
        expect(page.rows).deep.equals([])
        page.leave()
        const once = [{ event: 'follow_changed', properties: { id, ty, ok } }]
        expect(page.rows).deep.equals(once)
        page.leave()
        expect(page.rows).deep.equals(once)
        request.answer()
        expect(await result).equals('answered')
        page.leave()
        expect(page.rows).deep.equals(once)
      })

  it('records a follow answered while the page is up once, and nothing on leaving', async () => {
    const page = new Page()
    await observeApi(
      'PUT',
      '/me/follows/team/tem_example',
      async () => {},
      page.capture
    )
    expect(page.registered).equals(1)
    expect(page.underWay.size).equals(0)
    page.leave()
    expect(page.rows).deep.equals([
      {
        event: 'follow_changed',
        properties: { id: 'tem_example', ty: 'team', ok: true }
      }
    ])
  })

  it('a follow refused while the page is up sends api_failed and no follow_changed, then or on leaving', async () => {
    const page = new Page()
    const error = new HttpError('forbidden', 'canary')
    expect(
      await refusal(
        observeApi(
          'PUT',
          '/me/follows/team/tem_example',
          async () => {
            throw error
          },
          page.capture
        )
      )
    ).equals(error)
    page.leave()
    expect(page.rows).deep.equals([
      {
        event: 'api_failed',
        properties: { op: 'follow', ec: 'invalid', status: 403 }
      }
    ])
  })

  it('a follow refused after the page was left keeps its one follow_changed, and api_failed follows', async () => {
    const page = new Page()
    const request = held()
    const result = observeApi(
      'PUT',
      '/me/follows/team/tem_example',
      request.work,
      page.capture
    )
    page.leave()
    const error = new HttpError('offline', 'canary')
    request.refuse(error)
    expect(await refusal(result)).equals(error)
    expect(page.rows.map(row => row.event)).deep.equals([
      'follow_changed',
      'api_failed'
    ])
  })

  it('changes neither the result nor the error when asking or taking back throws', async () => {
    const broken = new Error('observer failure')
    const error = new Error('refused')
    const events: string[] = []
    for (const onLeaving of [
      () => {
        throw broken
      },
      () => () => {
        throw broken
      }
    ]) {
      const capture = (): AnalyticsSink => {
        const sink: AnalyticsSink = event => {
          events.push(event)
        }
        sink.onLeaving = onLeaving
        return sink
      }
      const path = '/me/follows/team/tem_example'
      expect(await observeApi('PUT', path, async () => 1, capture)).equals(1)
      expect(
        await refusal(
          observeApi(
            'PUT',
            path,
            async () => {
              throw error
            },
            capture
          )
        )
      ).equals(error)
    }
    expect(events).deep.equals([
      'follow_changed',
      'api_failed',
      'follow_changed',
      'api_failed'
    ])
  })

  it('asks for nothing on leaving but for a follow or an unfollow', async () => {
    const page = new Page()
    for (const [method, path] of [
      ['GET', '/teams?query=example'],
      ['POST', '/join/example/redeem'],
      ['POST', '/teams'],
      ['GET', '/me/follows/team/tem_example'],
      ['PUT', '/me/follows/team/not-a-team']
    ])
      await observeApi(method, path, async () => ({}), page.capture)
    expect(page.registered).equals(0)
  })
})
