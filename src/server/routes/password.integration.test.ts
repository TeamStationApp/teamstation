import { expect } from 'chai'
import { sql } from 'kysely'
import { after, before, beforeEach, describe, it } from 'mocha'

import { TeamStationClient } from '../../common/api'
import {
  asArgonParameters,
  legacyPasswordForms
} from '../../common/passwordProtocol'
import { userIdOfGumbo } from '../../common/userId'
import { type AccountHarness, accountHarness } from '../../test/accountHarness'
import {
  signInTestAccount,
  testPasswordCosts,
  testPasswordKdf,
  testPasswordParameters
} from '../../test/passwordFixtures'
import { createEmailCode } from '../auth/emailCodes'
import {
  createPasswordRecord,
  forgetMarkedFraction,
  nativeArgon,
  readPasswordRecord
} from '../auth/passwords'

const legacy = '$2b$11$legacy-fixture-not-a-live-password'
const proof = 'ab'.repeat(32)
const body = (): {
  clientHash: string
  clientParameters: typeof testPasswordParameters
} => ({
  clientHash: proof,
  clientParameters: testPasswordParameters
})
describe('password hashing and email-reset HTTP protocol', function () {
  this.timeout(60000)
  let h: AccountHarness
  before(async () => {
    h = await accountHarness()
  })
  after(async () => {
    await h?.close()
  })
  beforeEach(async () => {
    await h.resetLimits()
    h.controls.failMail = false
    await h.db
      .updateTable('users')
      .set({ password_hash: legacy, login_enabled: true, merged_into: null })
      .where('id', '=', userIdOfGumbo(101))
      .execute()
  })
  const reset = async (): Promise<{
    requestId: string
    email: string
    code: string
  }> => {
    const response = await h.request('POST', '/me/account/password/reset', {})
    expect(response.status).equals(202)
    return {
      ...((await response.json()) as { requestId: string; email: string }),
      code: h.mail.get('alex@example.com')!
    }
  }
  const stored = async (): Promise<string | null> =>
    (
      await h.db
        .selectFrom('users')
        .select('password_hash')
        .where('id', '=', userIdOfGumbo(101))
        .executeTakeFirstOrThrow()
    ).password_hash
  const update = async (reset?: {
    requestId: string
    code: string
  }): Promise<Response> =>
    await h.request('PUT', '/me/account/password', { ...body(), reset })
  const waitForPasswordAttempt = async (): Promise<void> => {
    for (let attempt = 0; attempt < 200; attempt++) {
      const charged = await h.db
        .selectFrom('rate_events')
        .select('at')
        .where('scope', 'in', ['account.password', 'account.passwordGuess'])
        .where('key', '=', userIdOfGumbo(101))
        .executeTakeFirst()
      if (charged != null) return
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    throw new Error('Password authorization did not start')
  }
  it('releases database locks during password hashing and rejects a superseded credential', async () => {
    await h.db
      .updateTable('users')
      .set({ password_hash: null })
      .where('id', '=', userIdOfGumbo(101))
      .execute()
    let finished = false
    const pending = h
      .request('PUT', '/me/account/password', {
        ...body(),
        clientParameters: { ...testPasswordParameters, iterations: 128 }
      })
      .then(response => {
        finished = true
        return response
      })
    try {
      await waitForPasswordAttempt()
      const others = await Promise.all([
        ...Array.from(
          { length: 9 },
          async () =>
            await h.request('PUT', '/me/account/name', { displayName: 'Demo' })
        ),
        h.request('GET', '/me/account', undefined, 102)
      ])
      expect(others.map(r => r.status)).deep.equals(Array(10).fill(200))
      expect(
        finished,
        'unrelated requests must finish before the expensive hash'
      ).equals(false)
      await h.db
        .updateTable('users')
        .set({ password_hash: legacy })
        .where('id', '=', userIdOfGumbo(101))
        .execute()
      expect((await pending).status).equals(400)
      expect(await stored()).equals(legacy)
    } finally {
      await pending
    }
  })
  it('revalidates reset expiry after hashing without consuming an invalid authorization', async () => {
    const resetAuth = await reset()
    const pending = h.request('PUT', '/me/account/password', {
      ...body(),
      reset: resetAuth,
      clientParameters: { ...testPasswordParameters, iterations: 128 }
    })
    try {
      await waitForPasswordAttempt()
      await h.db
        .updateTable('email_codes')
        .set({ expires_at: new Date(0) })
        .where('id', '=', resetAuth.requestId)
        .execute()
      expect((await pending).status).equals(400)
      expect(await stored()).equals(legacy)
      const code = await h.db
        .selectFrom('email_codes')
        .select('consumed_at')
        .where('id', '=', resetAuth.requestId)
        .executeTakeFirstOrThrow()
      expect(code.consumed_at).equals(null)
    } finally {
      await pending
    }
  })
  it('authenticates old saved costs and requires the new floor only when replacing them', async () => {
    const old = {
      ...testPasswordParameters,
      memoryKiB: 65536,
      iterations: 16,
      parallelism: 1
    }
    const server = { ...old, iterations: 64, salt: 'ff'.repeat(16) }
    const oldSecret = 'old lowercase password'
    const clientHash = await testPasswordKdf(oldSecret, old)
    const storedOld = JSON.stringify({
      schema: 1,
      client: old,
      server,
      hash: await nativeArgon(Buffer.from(clientHash, 'hex'), server)
    })
    await h.db
      .updateTable('users')
      .set({ password_hash: storedOld })
      .where('id', '=', userIdOfGumbo(101))
      .execute()
    const client = new TeamStationClient({
      baseUrl: h.origin + '/api/v1',
      token: h.tokens.get(101),
      passwordKdf: testPasswordKdf,
      passwordTargetMs: 1
    })
    expect(
      (await client.signInWithPassword('alex@example.com', oldSecret)).user.id
    ).equals(userIdOfGumbo(101))
    const afterSignIn = await stored()
    expect(readPasswordRecord(afterSignIn)!.client).deep.equals({
      ...old,
      normalized: true
    })
    for (const patch of [
      { memoryKiB: 19456 },
      { iterations: 5 },
      { parallelism: 1 },
      { iterations: 1025 }
    ]) {
      const response = await h.request('PUT', '/me/account/password', {
        clientHash: proof,
        currentClientHash: clientHash,
        clientParameters: { ...testPasswordParameters, ...patch }
      })
      expect(response.status).equals(400)
      expect(await stored()).equals(afterSignIn)
    }
    await client.setAccountPassword(
      'new lowercase passphrase',
      oldSecret,
      undefined,
      Promise.resolve(testPasswordCosts)
    )
    expect(readPasswordRecord(await stored())!.client).includes(
      testPasswordCosts
    )
    expect(
      (
        await client.signInWithPassword(
          'alex@example.com',
          'new lowercase passphrase'
        )
      ).user.id
    ).equals(userIdOfGumbo(101))
  })
  it('names the device a password sign-in is on, for a browser’s month', async () => {
    const costs = {
      ...testPasswordParameters,
      memoryKiB: 65536,
      iterations: 16,
      parallelism: 1
    }
    const server = { ...costs, iterations: 64, salt: 'ee'.repeat(16) }
    const clientHash = await testPasswordKdf('model password', costs)
    await h.db
      .updateTable('users')
      .set({
        password_hash: JSON.stringify({
          schema: 1,
          client: costs,
          server,
          hash: await nativeArgon(Buffer.from(clientHash, 'hex'), server)
        })
      })
      .where('id', '=', userIdOfGumbo(101))
      .execute()
    const signIn = async (deviceModel: unknown): Promise<Response> =>
      await fetch(h.origin + '/api/v1/auth/password', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'alex@example.com',
          clientHash,
          deviceModel
        })
      })
    expect((await signIn('x'.repeat(81))).status).equals(400)
    expect((await signIn('Google Pixel 8')).status).equals(200)
    const session = await h.db
      .selectFrom('auth_sessions')
      .select(['device_name', 'created_at', 'expires_at'])
      .where('user_id', '=', userIdOfGumbo(101))
      .orderBy('created_at', 'desc')
      .executeTakeFirstOrThrow()
    expect(session.device_name).equals('Google Pixel 8')
    expect(
      Math.round(
        (new Date(session.expires_at).getTime() -
          new Date(session.created_at).getTime()) /
          86400000
      )
    ).equals(30)
  })

  it('requires a fresh email code for legacy upgrade, stores parameters and refuses plaintext', async () => {
    expect((await update()).status).equals(400)
    expect(
      (
        await h.request(
          'POST',
          '/auth/password',
          { email: 'alex@example.com', password: 'raw' },
          null
        )
      ).status
    ).equals(400)
    const pending = await reset()
    expect((await update({ ...pending, code: 'incorrect' })).status).equals(400)
    expect(await stored()).equals(legacy)
    expect((await update(pending)).status).equals(200)
    const record = readPasswordRecord(await stored())!
    expect(record.client).deep.equals(testPasswordParameters)
    expect(record.server.iterations).equals(24)
    expect(await stored()).not.includes(proof)
    expect((await update(pending)).status).equals(400)
    const response = await h.request(
      'POST',
      '/auth/password/parameters',
      { email: ' ALEX@example.com ' },
      null
    )
    expect(asArgonParameters(await response.json())).deep.equals(
      testPasswordParameters
    )
    expect(
      (
        await h.request(
          'POST',
          '/auth/password',
          { email: 'alex@example.com', clientHash: proof },
          null
        )
      ).status
    ).equals(200)
    const row = await h.db
      .selectFrom('email_codes')
      .select('approved_at')
      .where('id', '=', pending.requestId)
      .executeTakeFirstOrThrow()
    expect(row.approved_at).equals(null)
  })
  it('rejects exhausted, expired, wrong-owner, purpose and superseded reset codes', async () => {
    let pending = await reset()
    for (let i = 0; i < 5; i++)
      expect((await update({ ...pending, code: 'wrong' })).status).equals(400)
    expect((await update(pending)).status).equals(400)
    await h.resetLimits()
    pending = await reset()
    expect(
      (
        await h.request(
          'PUT',
          '/me/account/password',
          { ...body(), reset: pending },
          102
        )
      ).status
    ).equals(400)
    await h.db
      .updateTable('email_codes')
      .set({ expires_at: new Date(0) })
      .where('id', '=', pending.requestId)
      .execute()
    expect((await update(pending)).status).equals(400)
    pending = await reset()
    const newer = await reset()
    expect((await update(pending)).status).equals(400)
    const login = await createEmailCode(h.db, 'alex@example.com', 'login')
    expect(
      (await update({ requestId: login.id, code: login.code })).status
    ).equals(400)
    expect((await update(newer)).status).equals(200)
  })
  it('invalidates reset authorization when credentials or email ownership change', async () => {
    let pending = await reset()
    await h.db
      .updateTable('users')
      .set({ password_hash: legacy + 'changed' })
      .where('id', '=', userIdOfGumbo(101))
      .execute()
    expect((await update(pending)).status).equals(400)
    pending = await reset()
    await h.db
      .updateTable('user_emails')
      .set({ email: 'changed@example.com' })
      .where('user_id', '=', userIdOfGumbo(101))
      .execute()
    expect((await update(pending)).status).equals(400)
    await h.db
      .updateTable('user_emails')
      .set({ email: 'alex@example.com' })
      .where('user_id', '=', userIdOfGumbo(101))
      .execute()
    for (const context of ['invalid JSON', 'null', '{}']) {
      pending = await reset()
      await h.db
        .updateTable('email_codes')
        .set({ next_path: context })
        .where('id', '=', pending.requestId)
        .execute()
      expect((await update(pending)).status).equals(400)
    }
  })
  it('consumes a reset only once across simultaneous submissions and handles mail failure', async () => {
    const pending = await reset()
    const responses = await Promise.all([update(pending), update(pending)])
    expect(responses.filter(r => r.status === 200)).length(1)
    expect(responses.filter(r => [400, 503].includes(r.status))).length(1)
    // A competing hash may be rejected busy; after completion the code is spent.
    expect((await update(pending)).status).equals(400)
    h.controls.failMail = true
    expect(
      (await h.request('POST', '/me/account/password/reset', {})).status
    ).equals(503)
    const codes = await h.db
      .selectFrom('email_codes')
      .select('consumed_at')
      .where('purpose', '=', 'reset')
      .where('consumed_at', 'is', null)
      .execute()
    expect(codes).length(0)
  })
  it('resets an Argon2 password and keeps saved costs despite different client defaults', async () => {
    await h.db
      .updateTable('users')
      .set({ password_hash: null })
      .where('id', '=', userIdOfGumbo(101))
      .execute()
    const client = new TeamStationClient({
      baseUrl: h.origin + '/api/v1',
      token: h.tokens.get(101),
      passwordKdf: testPasswordKdf,
      passwordCosts: testPasswordCosts,
      passwordTargetMs: 1
    })
    await client.setAccountPassword('original invented password')
    const pending = await client.requestPasswordReset()
    await client.setAccountPassword('reset invented password', undefined, {
      requestId: pending.requestId,
      code: h.mail.get('alex@example.com')!
    })
    expect(
      await signInTestAccount(h.origin + '/api/v1', {
        email: 'alex@example.com',
        password: 'reset invented password'
      })
    ).to.be.a('string')
    const other = new TeamStationClient({
      baseUrl: h.origin + '/api/v1',
      passwordKdf: testPasswordKdf,
      passwordCosts: { ...testPasswordCosts, iterations: 3 }
    })
    expect(
      (
        await other.signInWithPassword(
          'alex@example.com',
          'reset invented password'
        )
      ).user.id
    ).equals(userIdOfGumbo(101))
  })
  it('accepts reset codes sent to a mixed-case stored address', async () => {
    await h.db
      .updateTable('user_emails')
      .set({ email: 'Alex@Example.com' })
      .where('user_id', '=', userIdOfGumbo(101))
      .execute()
    try {
      const response = await h.request('POST', '/me/account/password/reset', {})
      expect(response.status).equals(202)
      const pending = (await response.json()) as { requestId: string }
      expect(
        (
          await update({
            requestId: pending.requestId,
            code: h.mail.get('Alex@Example.com')!
          })
        ).status
      ).equals(200)
    } finally {
      await h.db
        .updateTable('user_emails')
        .set({ email: 'alex@example.com' })
        .where('user_id', '=', userIdOfGumbo(101))
        .execute()
    }
  })
  it('treats an empty credential as passwordless and explains a missing reset email', async () => {
    await h.db
      .updateTable('users')
      .set({ password_hash: '' })
      .where('id', '=', userIdOfGumbo(101))
      .execute()
    const account = (await (await h.request('GET', '/me/account')).json()) as {
      hasPassword: boolean
      passwordNeedsUpgrade: boolean
    }
    expect(account.hasPassword).equals(false)
    expect(account.passwordNeedsUpgrade).equals(false)
    await h.db
      .deleteFrom('user_emails')
      .where('user_id', '=', userIdOfGumbo(101))
      .execute()
    try {
      const response = await h.request('POST', '/me/account/password/reset', {})
      expect(response.status).equals(400)
      expect(JSON.stringify(await response.json())).includes(
        'Add and verify an email'
      )
    } finally {
      await h.db
        .insertInto('user_emails')
        .values({
          id: 'restored-email',
          user_id: userIdOfGumbo(101),
          email: 'alex@example.com',
          is_primary: true
        })
        .execute()
    }
  })
  it('returns stable decoys for unknown and legacy users and bounds concurrent public attempts', async () => {
    const metadata = async (email: string): Promise<Response> =>
      await h.request('POST', '/auth/password/parameters', { email }, null)
    expect(await (await metadata('missing@example.com')).json()).deep.equals(
      await (await metadata('missing@example.com')).json()
    )
    expect(
      Object.keys(
        asArgonParameters(await (await metadata('alex@example.com')).json())
      )
    ).deep.equals(
      Object.keys(
        asArgonParameters(await (await metadata('missing@example.com')).json())
      )
    )
    expect((await metadata('x'.repeat(255))).status).equals(400)
    const invalid = await createPasswordRecord(proof, testPasswordParameters)
    // An account closed into another cannot sign in, whatever its password.
    await h.db
      .updateTable('users')
      .set({ password_hash: invalid, merged_into: userIdOfGumbo(102) })
      .where('id', '=', userIdOfGumbo(101))
      .execute()
    expect(
      (
        await h.request(
          'POST',
          '/auth/password',
          { email: 'alex@example.com', clientHash: proof },
          null
        )
      ).status
    ).equals(401)
    await h.resetLimits()
    const replies = await Promise.all(
      Array.from(
        { length: 12 },
        async () =>
          await h.request(
            'POST',
            '/auth/password',
            { email: 'missing@example.com', clientHash: proof },
            null
          )
      )
    )
    // Every attempt is charged before it is checked: two are over the
    // address's limit. The rest are verified like a real account's attempts,
    // one at a time for the address, so concurrent ones may be told to retry.
    expect(replies.filter(r => r.status === 429)).length(2)
    expect(replies.filter(r => r.status === 401 || r.status === 503)).length(10)
    expect(replies.filter(r => r.status === 401).length).at.least(1)
  })

  it('caps one client spraying unknown addresses, each of which costs a verify', async function () {
    // Every unknown address now costs an Argon2 verify (a decoy), so the cap
    // on a client's attempts across every address is what bounds the work.
    // The app trusts its loopback proxy's X-Forwarded-For for the client, as
    // production's does (src/server/index.ts).
    this.timeout(240000)
    const proxied = await accountHarness(undefined, app => {
      app.set('trust proxy', 'loopback')
    })
    try {
      const attempt = async (client: string, email: string): Promise<number> =>
        (
          await fetch(proxied.origin + '/api/v1/auth/password', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-forwarded-for': client
            },
            body: JSON.stringify({ email, clientHash: proof })
          })
        ).status
      let refusedAt = -1
      for (let i = 0; i < 80 && refusedAt < 0; i++) {
        const status = await attempt('203.0.113.9', `spray-${i}@example.com`)
        if (status === 429) refusedAt = i
        else expect(status, `address ${i}`).equals(401)
      }
      // Refused within the client's cap (50 an hour), though each address
      // was tried once, far under its own limit.
      expect(refusedAt).within(1, 50)
      const byClient = await proxied.db
        .selectFrom('rate_events')
        .select('id')
        .where('scope', '=', 'password.ip')
        .where('key', '=', '203.0.113.9')
        .execute()
      expect(byClient).length(refusedAt)
      // Another client is not held up by it.
      expect(await attempt('203.0.113.10', 'spray-x@example.com')).equals(401)
    } finally {
      await proxied.close()
    }
  })

  describe('passwords with more than one Unicode form', () => {
    const composed = 'Accent parity 9 \u00e9'
    const decomposed = 'Accent parity 9 e\u0301'
    const withRecordOf = async (hash: string): Promise<string> => {
      const record = await createPasswordRecord(hash, testPasswordParameters)
      await h.db
        .updateTable('users')
        .set({ password_hash: record })
        .where('id', '=', userIdOfGumbo(101))
        .execute()
      return record
    }
    const legacyHashOf = async (password: string): Promise<string> =>
      await testPasswordKdf(password, testPasswordParameters, { asGiven: true })
    const canonicalHashOf = async (password: string): Promise<string> =>
      await testPasswordKdf(password, testPasswordParameters)
    const post = async (body: Record<string, unknown>): Promise<Response> =>
      await fetch(h.origin + '/api/v1/auth/password', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'alex@example.com', ...body })
      })
    const client = (): TeamStationClient =>
      new TeamStationClient({
        baseUrl: h.origin + '/api/v1',
        passwordKdf: testPasswordKdf
      })
    const charged = async (): Promise<number> =>
      (
        await h.db
          .selectFrom('rate_events')
          .select('id')
          .where('scope', '=', 'password.address')
          .where('key', '=', 'alex@example.com')
          .execute()
      ).length

    it('signs in a decomposed record from either form, then holds the canonical one', async () => {
      expect(legacyPasswordForms(composed)).deep.equals([decomposed])
      // Saved by a client that hashed the code points as typed (NFD).
      const legacy = await withRecordOf(await legacyHashOf(decomposed))
      expect(
        (await client().signInWithPassword('alex@example.com', composed)).user
          .id
      ).equals(userIdOfGumbo(101))
      const upgraded = await stored()
      expect(upgraded).not.equals(legacy)
      // Same costs and salt, now marked canonical.
      expect(readPasswordRecord(upgraded)!.client).deep.equals({
        ...readPasswordRecord(legacy)!.client,
        normalized: true
      })
      // Canonical now: the canonical hash alone signs in, the legacy one no longer.
      const canonical = await canonicalHashOf(composed)
      expect((await post({ clientHash: canonical })).status).equals(200)
      expect(
        (await post({ clientHash: await legacyHashOf(decomposed) })).status
      ).equals(401)
      // Typed decomposed later, it is the same password.
      expect(
        (await client().signInWithPassword('alex@example.com', decomposed)).user
          .id
      ).equals(userIdOfGumbo(101))
      expect(await stored()).equals(upgraded)
    })

    it('charges every candidate before checking, and upgrades nothing it refuses', async () => {
      const legacy = await withRecordOf(await legacyHashOf(decomposed))
      const wrong = await post({
        clientHash: 'ab'.repeat(32),
        legacyClientHashes: ['cd'.repeat(32), 'ef'.repeat(32)]
      })
      expect(wrong.status).equals(401)
      expect(await charged()).equals(3)
      expect(
        (
          await post({
            clientHash: 'ab'.repeat(32),
            legacyClientHashes: ['cd'.repeat(32), 'cd'.repeat(32)]
          })
        ).status
      ).equals(400)
      // A disabled account: the matching legacy hash is refused, the record kept.
      await h.db
        .updateTable('users')
        .set({ login_enabled: false })
        .where('id', '=', userIdOfGumbo(101))
        .execute()
      const matching = {
        clientHash: await canonicalHashOf(composed),
        legacyClientHashes: [await legacyHashOf(decomposed)]
      }
      expect((await post(matching)).status).equals(401)
      expect(await stored()).equals(legacy)
      await h.db
        .updateTable('users')
        .set({ login_enabled: true })
        .where('id', '=', userIdOfGumbo(101))
        .execute()
      // Rate-limited (the window filled one attempt at a time): refused
      // before any check, the record kept.
      let limited: Response | undefined
      for (let i = 0; i < 40 && limited == null; i++) {
        const response = await post({ clientHash: 'ab'.repeat(32) })
        if (response.status === 429) limited = response
      }
      expect(limited?.status).equals(429)
      expect((await post(matching)).status).equals(429)
      expect(await stored()).equals(legacy)
    })

    it('costs one attempt per sign-in once the record is marked, and marks one the canonical hash matches', async () => {
      // An unmarked record that already holds the canonical hash (set by an
      // earlier client from a composed password): the client offers legacy
      // hashes, the canonical one matches, and the record is marked.
      await withRecordOf(await canonicalHashOf(composed))
      expect(readPasswordRecord(await stored())!.client.normalized).equals(
        undefined
      )
      await client().signInWithPassword('alex@example.com', composed)
      expect(await charged()).equals(2)
      expect(readPasswordRecord(await stored())!.client.normalized).equals(true)
      // Marked: no legacy hash offered, one attempt.
      await client().signInWithPassword('alex@example.com', composed)
      expect(await charged()).equals(3)
      await client().signInWithPassword('alex@example.com', decomposed)
      expect(await charged()).equals(4)
    })

    it('marks a password an updated client sets, and not one an older client sets', async () => {
      await withRecordOf(await legacyHashOf(decomposed))
      const signedIn = new TeamStationClient({
        baseUrl: h.origin + '/api/v1',
        token: h.tokens.get(101),
        passwordKdf: testPasswordKdf,
        passwordTargetMs: 1
      })
      await signedIn.setAccountPassword(
        'new lowercase passphrase',
        composed,
        undefined,
        Promise.resolve(testPasswordCosts)
      )
      const marked = readPasswordRecord(await stored())!
      expect(marked.client.normalized).equals(true)
      // An older app changes it again: its parameters carry no mark, so the
      // record it writes is unmarked, and a sign-in offers legacy hashes again.
      const older = { ...marked.client, salt: 'ab'.repeat(16) }
      delete (older as { normalized?: true }).normalized
      const response = await h.request('PUT', '/me/account/password', {
        clientHash: await testPasswordKdf(composed, older, { asGiven: true }),
        clientParameters: older,
        currentClientHash: await testPasswordKdf(
          'new lowercase passphrase',
          marked.client
        )
      })
      expect(response.status).equals(200)
      expect(readPasswordRecord(await stored())!.client.normalized).equals(
        undefined
      )
    })

    it("marks an unmarked record on an updated client's sign-in, ASCII included, and not on an older one's", async () => {
      const ascii = 'abcdefghijklmnopq'
      await withRecordOf(await canonicalHashOf(ascii))
      const older = await post({ clientHash: await canonicalHashOf(ascii) })
      expect(older.status).equals(200)
      expect(readPasswordRecord(await stored())!.client.normalized).equals(
        undefined
      )
      await client().signInWithPassword('alex@example.com', ascii)
      expect(readPasswordRecord(await stored())!.client.normalized).equals(true)
    })

    it('answers an unknown address like a never-touched account, however many records are marked', async () => {
      // Alex: a record no updated client has signed in with (ASCII, unmarked).
      await withRecordOf(await canonicalHashOf('abcdefghijklmnopq'))
      const handshake = async (email: string): Promise<string[]> =>
        Object.keys(
          asArgonParameters(
            await (
              await h.request(
                'POST',
                '/auth/password/parameters',
                { email },
                null
              )
            ).json()
          )
        ).sort()
      const markAll = async (normalized: boolean): Promise<void> => {
        await sql`update users set password_hash = (case when ${normalized} then jsonb_set(password_hash::jsonb, '{client,normalized}', 'true') else password_hash::jsonb #- '{client,normalized}' end)::text where password_hash like '{%'`.execute(
          h.db
        )
        forgetMarkedFraction()
      }
      // Today: no record marked yet, as after the release.
      await markAll(false)
      expect(await handshake('nobody@example.com')).deep.equals(
        await handshake('alex@example.com')
      )
      expect(await handshake('nobody@example.com')).not.includes('normalized')
      // Every record marked: an unknown address is marked too.
      await markAll(true)
      expect(await handshake('nobody@example.com')).deep.equals(
        await handshake('alex@example.com')
      )
      expect(await handshake('nobody@example.com')).includes('normalized')
      await markAll(false)
    })

    it("accepts the current password's legacy hash when changing it", async () => {
      await withRecordOf(await legacyHashOf(decomposed))
      const signedIn = new TeamStationClient({
        baseUrl: h.origin + '/api/v1',
        token: h.tokens.get(101),
        passwordKdf: testPasswordKdf,
        passwordTargetMs: 1
      })
      await signedIn.setAccountPassword(
        'new lowercase passphrase',
        composed,
        undefined,
        Promise.resolve(testPasswordCosts)
      )
      expect(
        (
          await client().signInWithPassword(
            'alex@example.com',
            'new lowercase passphrase'
          )
        ).user.id
      ).equals(userIdOfGumbo(101))
    })
  })
})
