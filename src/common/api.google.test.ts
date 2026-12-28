import { expect } from 'chai'
import { describe, it } from 'mocha'

import { asAccountSettings } from './accountSettings'
import { asHealth, TeamStationClient } from './api'
import { userIdOfGumbo } from './userId'

const id = userIdOfGumbo(1)
const session = {
  token: 'session-token',
  expiresAt: '2027-01-01T00:00:00.000Z',
  next: '/teams',
  user: { id, displayName: 'Ichiro Suzuki', isAdmin: false }
}
const settings = {
  user: { id, displayName: 'Ichiro Suzuki', isAdmin: false, avatarUrl: null },
  hasPassword: false,
  emails: []
}

/** A client whose server gives these answers in turn, and what it was sent. */
function client(...answers: unknown[]): {
  api: TeamStationClient
  calls: unknown[]
} {
  const calls: unknown[] = []
  const api = new TeamStationClient({
    baseUrl: '/api/v1',
    deviceModel: 'iPhone',
    fetch: (async (url: unknown, init?: { method?: string; body?: string }) => {
      calls.push([
        init?.method,
        String(url).replace('/api/v1', ''),
        ...(init?.body == null ? [] : [JSON.parse(init.body)])
      ])
      return new Response(JSON.stringify(answers.shift()), { status: 200 })
    }) as unknown as typeof fetch
  })
  return { api, calls }
}

describe('Google sign-in in the client', () => {
  it('starts, trades an Android token, and is signed in by finishing', async () => {
    const start = {
      requestId: 'gsi_1',
      clientSecret: 'secret',
      nonce: 'nonce',
      url: 'https://issuer.example.test/authorize',
      expiresAt: 1
    }
    const { api, calls } = client(
      start,
      { code: 'code' },
      { status: 'signedIn', session }
    )
    const asked = { platform: 'android', scheme: 'teamstation' } as const
    expect(await api.startGoogleSignIn(asked)).deep.equals(start)
    expect(await api.sendGoogleToken(start, 'id-token')).deep.equals({
      code: 'code'
    })
    const held = { requestId: 'gsi_1', clientSecret: 'secret' }
    const done = await api.finishGoogleSignIn({
      ...held,
      code: 'code',
      deviceUnder13: false
    })
    expect(done.status).equals('signedIn')
    expect(api.token).equals('session-token')
    expect(calls).deep.equals([
      ['POST', '/auth/google/start', asked],
      ['POST', '/auth/google/token', { ...held, idToken: 'id-token' }],
      [
        'POST',
        '/auth/google/finish',
        { ...held, code: 'code', deviceUnder13: false, deviceModel: 'iPhone' }
      ]
    ])
  })

  it('stays signed out while asked about an account, until it is linked', async () => {
    const confirm = {
      status: 'confirm',
      account: {
        userId: id,
        displayName: 'Ichiro Suzuki',
        email: 'ichiro.suzuki@example.test'
      }
    }
    const { api, calls } = client(confirm, { status: 'signedIn', session })
    const returned = {
      requestId: 'gsi_1',
      clientSecret: 'secret',
      code: 'code'
    }
    expect(await api.finishGoogleSignIn(returned)).deep.equals(confirm)
    expect(api.token).equals(undefined)
    await api.linkGoogleSignIn(returned, id)
    expect(api.token).equals('session-token')
    expect(calls[1]).deep.equals([
      'POST',
      '/auth/google/link',
      { ...returned, userId: id, deviceModel: 'iPhone' }
    ])
  })

  it('unlinks an account', async () => {
    const { api, calls } = client({ ...settings, googleLinks: [] })
    expect((await api.unlinkGoogle('glk/1')).googleLinks).deep.equals([])
    expect(calls).deep.equals([['DELETE', '/me/account/google/glk%2F1']])
  })

  it('reads an older server as offering it nowhere and linking nothing', () => {
    const health = {
      status: 'ok',
      version: '1',
      database: 'ok',
      migrations: 1
    }
    expect(asHealth(health).googleSignIn).deep.include({
      web: false,
      ios: false,
      android: false
    })
    expect(
      asHealth({
        ...health,
        googleSignIn: { web: true, android: true, androidClientId: 'client' }
      }).googleSignIn
    ).deep.equals({
      web: true,
      ios: false,
      android: true,
      androidClientId: 'client'
    })
    expect(asAccountSettings(settings).googleLinks).deep.equals([])
  })
})
