import { expect } from 'chai'
import { after, before, beforeEach, describe, it } from 'mocha'

import {
  asGoogleStart,
  asSession,
  type GoogleStart,
  type Session,
  TeamStationClient
} from '../../common/api'
import { makeId } from '../../common/ids'
import { userIdOfGumbo } from '../../common/userId'
import { type AccountHarness, accountHarness } from '../../test/accountHarness'
import {
  type GoogleIssuer,
  googleIssuer,
  ISSUER_CLIENT_ID
} from '../../test/googleIssuer'
import { closeInto } from '../admin/people'
import type { GoogleSignInSettings } from '../auth/google/settings'
import { createSession } from '../auth/sessions'
import { createRelationshipRequest } from '../groups/requests'
import { googleSignInRoutes } from './googleSignIn'

const SITE = 'https://site.example.test'

describe('signing in with Google, over HTTP', function () {
  this.timeout(60000)
  let h: AccountHarness
  let issuer: GoogleIssuer
  let settings: GoogleSignInSettings
  let people = 0

  before(async () => {
    issuer = await googleIssuer()
    settings = {
      clientId: ISSUER_CLIENT_ID,
      clientSecret: 'client-secret',
      issuer: issuer.url,
      web: true,
      ios: true,
      android: true
    }
    h = await accountHarness(undefined, undefined, undefined, (app, { db }) => {
      app.set('trust proxy', 'loopback')
      app.use('/api/v1', googleSignInRoutes(db, { settings, publicUrl: SITE }))
    })
  })
  after(async () => {
    await h?.close()
    await issuer?.close()
  })
  beforeEach(async () => {
    await h.resetLimits()
    Object.assign(settings, { web: true, ios: true, android: true })
  })

  interface Person {
    sub: string
    email: string
    name?: string
  }
  const somebody = (): Person => {
    people += 1
    return {
      sub: `10000000000000000${1000 + people}`,
      email: `google.${people}@example.test`,
      name: 'Ichiro Suzuki'
    }
  }
  const post = async (
    path: string,
    body: unknown,
    headers: Record<string, string> = {}
  ): Promise<Response> =>
    await fetch(`${h.origin}/api/v1/auth/google/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body)
    })
  const start = async (
    body: Record<string, unknown> = { platform: 'web' }
  ): Promise<GoogleStart> => {
    const response = await post('start', body)
    expect(response.status, await response.clone().text()).equals(200)
    expect(response.headers.get('cache-control')).equals('no-store')
    return asGoogleStart(await response.json())
  }
  const stateOf = (started: GoogleStart): string =>
    new URL(started.url).searchParams.get('state') ?? ''
  /** Where the server sends the browser when it comes back with `query`. */
  const callback = async (query: Record<string, string>): Promise<URL> => {
    const response = await fetch(
      `${h.origin}/api/v1/auth/google/callback?${new URLSearchParams(query).toString()}`,
      { redirect: 'manual' }
    )
    expect(response.status).equals(302)
    return new URL(response.headers.get('location') ?? '')
  }
  /** Google's page, where the person picks this account. */
  const choose = async (
    started: GoogleStart,
    person: Person,
    claims: Record<string, unknown> = {}
  ): Promise<URL> => {
    issuer.tokenReply = {
      id_token: await issuer.idToken({
        nonce: started.nonce,
        ...person,
        ...claims
      })
    }
    return await callback({ state: stateOf(started), code: 'google-code' })
  }
  const finishing = (
    started: GoogleStart,
    back: URL
  ): Record<string, unknown> => ({
    requestId: started.requestId,
    clientSecret: started.clientSecret,
    code: back.searchParams.get('code')
  })
  /** The whole of a sign-in, linking the account it is asked about. */
  const signIn = async (person: Person): Promise<{ session: Session }> => {
    const started = await start()
    const body = finishing(started, await choose(started, person))
    let answer = await (await post('finish', body)).json()
    if (answer.status === 'confirm')
      answer = await (
        await post('link', { ...body, userId: answer.account.userId })
      ).json()
    return { session: asSession(answer.session) }
  }

  it('makes an account, asking Google for no more than it uses, and signs it in', async () => {
    const person = somebody()
    const started = await start({ platform: 'web', next: '/teams' })
    const asked = new URL(started.url).searchParams
    expect(asked.get('scope')).equals('openid email profile')
    expect(asked.get('redirect_uri')).equals(
      `${SITE}/api/v1/auth/google/callback`
    )
    const back = await choose(started, person)
    expect(`${back.origin}${back.pathname}`).equals(`${SITE}/google-sign-in`)
    expect([...back.searchParams.keys()]).deep.equals(['request', 'code'])
    const response = await post('finish', finishing(started, back))
    expect(response.headers.get('set-cookie')).match(/^ts_session=.*; Secure$/)
    const { status, session } = await response.json()
    expect(status).equals('signedIn')
    expect(session.next).equals('/teams')
    expect(session.user).deep.include({
      displayName: 'Ichiro Suzuki',
      email: person.email
    })
    expect(session.user.onboarding.step).equals('name')
    const me = await h.request('GET', '/auth/me', undefined, session.token)
    expect((await me.json()).id).equals(session.user.id)
  })

  it('links an account by one tap, lists it, and signs straight in after', async () => {
    const person = { ...somebody(), email: 'alex@example.com' }
    const client = new TeamStationClient({ baseUrl: `${h.origin}/api/v1` })
    const started = await client.startGoogleSignIn({ platform: 'web' })
    const back = await choose(started, person)
    const returned = {
      requestId: started.requestId,
      clientSecret: started.clientSecret,
      code: back.searchParams.get('code')!
    }
    const asked = await client.finishGoogleSignIn(returned)
    if (asked.status !== 'confirm') throw new Error('Nobody was asked')
    expect(asked.account).deep.equals({
      userId: userIdOfGumbo(101),
      displayName: 'Babe Ruth',
      email: person.email
    })
    const linked = await client.linkGoogleSignIn(returned, asked.account.userId)
    expect(linked.status).equals('signedIn')
    const { googleLinks } = await client.accountSettings()
    expect(googleLinks.map(link => link.email)).deep.equals([person.email])
    expect((await signIn(person)).session.user.id).equals(userIdOfGumbo(101))
    // A verified address remains, so the link can go.
    expect(
      (await client.unlinkGoogle(googleLinks[0].id)).googleLinks
    ).deep.equals([])
  })

  it('refuses another browser, a stranger, a second finish, and two at once', async () => {
    const person = somebody()
    const mine = await start()
    const theirs = await start()
    const body = finishing(mine, await choose(mine, person))
    for (const wrong of [
      { clientSecret: theirs.clientSecret },
      { requestId: theirs.requestId },
      { code: 'another-code' },
      { requestId: 'gsi_unknown' }
    ])
      expect((await post('finish', { ...body, ...wrong })).status).equals(401)
    const both = await Promise.all([post('finish', body), post('finish', body)])
    expect(both.map(one => one.status).sort((a, b) => a - b)).deep.equals([
      200, 401
    ])
    expect((await post('finish', body)).status).equals(401)
  })

  it('uses a state once, and says no more than one word of a failure', async () => {
    const errorOf = (back: URL): string => back.search
    const started = await start()
    const state = stateOf(started)
    expect(errorOf(await callback({ state, error: 'access_denied' }))).equals(
      '?error=cancelled'
    )
    expect(errorOf(await choose(started, somebody()))).equals('?error=expired')
    expect(errorOf(await callback({ state: 'unknown', code: 'c' }))).equals(
      '?error=expired'
    )
    const late = await start()
    await h.db
      .updateTable('google_sign_ins')
      .set({ expires_at: new Date(Date.now() - 1000) })
      .where('id', '=', late.requestId)
      .execute()
    expect(errorOf(await choose(late, somebody()))).equals('?error=expired')
    // The next start clears it away.
    await start()
    expect(
      await h.db
        .selectFrom('google_sign_ins')
        .select('id')
        .where('id', '=', late.requestId)
        .execute()
    ).deep.equals([])

    const logged: string[] = []
    const { error } = console
    console.error = (...args: unknown[]) =>
      logged.push(args.map(String).join(' '))
    try {
      const person = somebody()
      expect(
        errorOf(await choose(await start(), person, { email_verified: false }))
      ).equals('?error=unverified')
      const wrong = await start()
      expect(
        errorOf(await choose(wrong, person, { aud: 'another-client' }))
      ).equals('?error=failed')
      issuer.faults.exchange = { status: 500 }
      expect(errorOf(await choose(await start(), person))).equals(
        '?error=failed'
      )
      expect(logged).lengthOf(3)
      for (const secret of [
        person.email,
        person.sub,
        wrong.nonce,
        'google-code'
      ])
        expect(logged.join('\n')).not.includes(secret)
    } finally {
      console.error = error
      issuer.faults = {}
    }
  })

  it('returns to the build that asked, and to no address a request names', async () => {
    for (const scheme of ['teamstation', 'teamstation-develop'])
      for (const platform of ['ios', 'android']) {
        const back = await choose(await start({ platform, scheme }), somebody())
        expect(back.protocol).equals(`${scheme}:`)
        expect(back.href).match(/:\/\/google-sign-in\?request=/)
      }
    for (const scheme of [undefined, 'https', 'elsewhere'])
      expect((await post('start', { platform: 'ios', scheme })).status).equals(
        400
      )
    const outside = await start({
      platform: 'web',
      next: '//elsewhere.example.test'
    })
    const body = finishing(outside, await choose(outside, somebody()))
    expect((await (await post('finish', body)).json()).session).not.property(
      'next'
    )
  })

  it("signs in with an Android picker's token, made for this attempt alone", async () => {
    const person = somebody()
    const started = await start({ platform: 'android', scheme: 'teamstation' })
    const held = {
      requestId: started.requestId,
      clientSecret: started.clientSecret
    }
    const idToken = await issuer.idToken({ nonce: started.nonce, ...person })
    expect(
      (await post('token', { ...held, clientSecret: 'other', idToken })).status
    ).equals(401)
    const traded = await post('token', { ...held, idToken })
    const { code } = await traded.json()
    expect((await post('token', { ...held, idToken })).status).equals(401)
    const done = await post('finish', { ...held, code, deviceModel: 'Pixel' })
    expect((await done.json()).session.user.email).equals(person.email)
    // Another attempt's token carries another nonce.
    const next = await start({ platform: 'android', scheme: 'teamstation' })
    expect(
      (
        await post('token', {
          requestId: next.requestId,
          clientSecret: next.clientSecret,
          idToken
        })
      ).status
    ).equals(401)
  })

  it('is not there for a platform that is off, while links still list and go', async () => {
    const person = somebody()
    const { session } = await signIn(person)
    const started = await start()
    const body = finishing(started, await choose(started, person))
    const waiting = await start()
    settings.web = false
    expect((await post('start', { platform: 'web' })).status).equals(404)
    expect((await post('finish', body)).status).equals(404)
    expect(
      (await post('link', { ...body, userId: session.user.id })).status
    ).equals(404)
    settings.ios = settings.android = false
    expect((await post('token', { ...body, idToken: 'token' })).status).equals(
      404
    )
    const gone = await fetch(
      `${h.origin}/api/v1/auth/google/callback?state=${stateOf(waiting)}&code=c`,
      { redirect: 'manual' }
    )
    expect(gone.status).equals(404)

    const account = await (
      await h.request('GET', '/me/account', undefined, session.token)
    ).json()
    expect(account.googleLinks).lengthOf(1)
    const unlinked = await h.request(
      'DELETE',
      `/me/account/google/${String(account.googleLinks[0].id)}`,
      undefined,
      session.token
    )
    expect((await unlinked.json()).googleLinks).deep.equals([])
  })

  it('applies an invitation that waited for the address', async () => {
    const person = somebody()
    await h.db
      .insertInto('scope_roles')
      .values({
        id: makeId('scopeRole'),
        user_id: userIdOfGumbo(101),
        scope_type: 'team',
        scope_id: 'tem_account',
        role: 'admin'
      })
      .execute()
    await createRelationshipRequest(
      h.db,
      { userId: userIdOfGumbo(101), isAdmin: false, scopes: [] },
      {
        sender: { kind: 'team', id: 'tem_account' },
        terms: {
          kind: 'person',
          scope: { kind: 'team', id: 'tem_account' },
          recipientEmail: person.email,
          recipientUserId: null,
          admin: false,
          flags: ['coach']
        },
        idempotencyKey: 'google-invitation'
      }
    )
    const { session } = await signIn(person)
    expect(
      await h.db
        .selectFrom('group_requests')
        .select('status')
        .where('kind', '=', 'person')
        .execute()
    ).deep.equals([{ status: 'accepted' }])
    expect(session.user.email).equals(person.email)
  })

  it('unlinks only its own, and never the last way in, over every row of a person', async () => {
    const { session } = await signIn(somebody())
    const { session: other } = await signIn(somebody())
    const { id } = session.user
    const links = async (token: string): Promise<Array<{ id: string }>> =>
      (await (await h.request('GET', '/me/account', undefined, token)).json())
        .googleLinks
    const unlink = async (linkId: string): Promise<number> =>
      (
        await h.request(
          'DELETE',
          `/me/account/google/${linkId}`,
          undefined,
          session.token
        )
      ).status
    const [mine] = await links(session.token)
    const [theirs] = await links(other.token)
    expect(await unlink(theirs.id)).equals(404)
    const verify = async (verified: boolean, of: string): Promise<void> => {
      await h.db
        .updateTable('user_emails')
        .set({ verified_at: verified ? new Date() : null })
        .where('user_id', '=', of)
        .execute()
    }
    await verify(false, id)
    expect(await unlink(mine.id)).equals(409)

    // The other account is merged in: its link is this person's now, and its
    // verified address is a way in.
    await closeInto(h.db, other.user.id, id)
    expect(await links(session.token)).lengthOf(2)
    expect(await unlink(theirs.id)).equals(200)
    await verify(false, other.user.id)
    expect(await unlink(mine.id)).equals(409)
    await h.db
      .updateTable('users')
      .set({ password_hash: 'a password' })
      .where('id', '=', id)
      .execute()
    expect(await unlink(mine.id)).equals(200)
  })

  it('leaves no link and no attempt of a deleted account or its merged rows', async () => {
    const [first, second] = [somebody(), somebody()]
    const kept = (await signIn(first)).session.user.id
    const closed = (await signIn(second)).session.user.id
    await closeInto(h.db, closed, kept)
    const unfinished = await start()
    const body = finishing(unfinished, await choose(unfinished, second))
    const { token } = await createSession(h.db, kept, 'google-test')
    expect(
      (await h.request('DELETE', '/me/account', undefined, token)).status
    ).equals(204)
    expect(
      await h.db
        .selectFrom('google_links')
        .select('id')
        .where('user_id', 'in', [kept, closed])
        .execute()
    ).deep.equals([])
    expect((await post('finish', body)).status).equals(401)
    expect(
      await h.db
        .selectFrom('google_sign_ins')
        .select('id')
        .where('subject', 'in', [first.sub, second.sub])
        .execute()
    ).deep.equals([])
  })

  it('limits each step by client', async () => {
    const from = { 'x-forwarded-for': '192.0.2.44' }
    for (const [path, limit] of [
      ['start', 50],
      ['token', 50],
      ['finish', 100]
    ] as const) {
      const scope = path === 'token' ? 'google.return' : `google.${path}`
      await h.db
        .insertInto('rate_events')
        .values(
          Array.from({ length: limit - 1 }, () => ({
            id: makeId('rateEvent'),
            scope,
            key: '192.0.2.44'
          }))
        )
        .execute()
      const body = {
        platform: 'web',
        requestId: 'r',
        clientSecret: 's',
        code: 'c',
        idToken: 't'
      }
      expect((await post(path, body, from)).status, path).not.equals(429)
      expect((await post(path, body, from)).status, path).equals(429)
    }
  })
})
