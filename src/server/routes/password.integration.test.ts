import { expect } from 'chai'
import { sql } from 'kysely'
import { after, before, beforeEach, describe, it } from 'mocha'

import { TeamStationClient } from '../../common/api'
import { makeId } from '../../common/ids'
import {
  asArgonParameters,
  legacyPasswordForms
} from '../../common/passwordProtocol'
import {
  PASSWORD_VECTORS,
  type PasswordVector,
  VECTOR_PARAMETERS
} from '../../common/passwordVectors'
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
  clientHashDigest,
  countMarkedShare,
  createPasswordRecord,
  credentialKey,
  databaseShareStore,
  MarkedShare,
  nativeArgon,
  readPasswordRecord,
  withNormalizedMark
} from '../auth/passwords'
import { serverConfig } from '../serverConfig'
import { authRoutes } from './auth'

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
    await h.db
      .deleteFrom('system_settings')
      .where('key', '=', 'password.markedShare')
      .execute()
    await h.markedShare.forget()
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
  /** The public parameter handshake for an address. */
  const handshake = async (email: string): Promise<Response> =>
    await h.request('POST', '/auth/password/parameters', { email }, null)
  /** The names of the parameters the handshake answers an address with. */
  const handshakeKeys = async (email: string): Promise<string[]> =>
    Object.keys(asArgonParameters(await (await handshake(email)).json()))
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
  it('authenticates old saved costs, marks them on an updated sign-in, and requires the new floor only when replacing them', async () => {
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
    // An updated client's sign-in marks the record canonical and keeps its
    // old costs, salts and digest.
    const markedOld = withNormalizedMark(storedOld)
    const storedAfterSignIn = await stored()
    expect(storedAfterSignIn).equals(markedOld)
    expect(readPasswordRecord(storedAfterSignIn)?.client.normalized).equals(
      true
    )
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
      expect(await stored()).equals(storedAfterSignIn)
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
    // Every way a password is set gives the record a fresh server salt,
    // which is what identifies the credential: setting the first one,
    // changing it with the current one, and resetting it with a code.
    const serverSalt = async (): Promise<string> =>
      readPasswordRecord(await stored())!.server.salt
    await client.setAccountPassword('original invented password')
    const first = await stored()
    await client.setAccountPassword(
      'changed invented password',
      'original invented password'
    )
    const changed = await stored()
    expect(await serverSalt()).not.equals(
      readPasswordRecord(first)!.server.salt
    )
    expect(credentialKey(changed)).not.equals(credentialKey(first))
    // The same password set again is a new credential too.
    await client.setAccountPassword(
      'changed invented password',
      'changed invented password'
    )
    expect(credentialKey(await stored())).not.equals(credentialKey(changed))
    const beforeReset = await stored()
    const pending = await client.requestPasswordReset()
    await client.setAccountPassword('reset invented password', undefined, {
      requestId: pending.requestId,
      code: h.mail.get('alex@example.com')!
    })
    expect(credentialKey(await stored())).not.equals(credentialKey(beforeReset))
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
    expect(await (await handshake('missing@example.com')).json()).deep.equals(
      await (await handshake('missing@example.com')).json()
    )
    expect(await handshakeKeys('alex@example.com')).deep.equals(
      await handshakeKeys('missing@example.com')
    )
    expect((await handshake('x'.repeat(255))).status).equals(400)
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

    // An unknown address does a decoy's Argon2 work in a hasher slot of its
    // own, exactly as a real account does in its account's slot: while that
    // slot is held, the address is told to retry, and another address (or
    // account) is not held up. The slot is held from this process (the app
    // runs in it and shares the hasher) by a deliberately slow verification
    // under the same key the sign-in route uses; taking the slot is
    // synchronous, so "busy" does not depend on two requests racing.
    await h.resetLimits()
    await h.db
      .updateTable('users')
      .set({ password_hash: invalid, merged_into: null })
      .where('id', '=', userIdOfGumbo(101))
      .execute()
    const signIn = async (email: string): Promise<number> =>
      (
        await h.request(
          'POST',
          '/auth/password',
          { email, clientHash: 'cd'.repeat(32) },
          null
        )
      ).status
    const slow = readPasswordRecord(invalid)!
    const holding = async (
      accountKey: string,
      during: () => Promise<number[]>
    ): Promise<number[]> => {
      let released = false
      const held = clientHashDigest(
        proof,
        { ...slow, server: { ...slow.server, iterations: 400 } },
        accountKey
      ).finally(() => {
        released = true
      })
      try {
        const statuses = await during()
        expect(released, 'the held slot outlasted the requests').equals(false)
        return statuses
      } finally {
        await held
      }
    }
    const pair = async (busy: string, free: string): Promise<number[]> => [
      await signIn(busy),
      await signIn(free)
    ]
    const forAlex = await holding(
      userIdOfGumbo(101),
      async () => await pair('alex@example.com', 'missing@example.com')
    )
    const forUnknown = await holding(
      'unknown:missing@example.com',
      async () => await pair('missing@example.com', 'alex@example.com')
    )
    expect(forAlex).deep.equals([503, 401])
    expect(forUnknown).deep.equals(forAlex)
    // Free again, both are answered alike.
    expect(await pair('alex@example.com', 'missing@example.com')).deep.equals([
      401, 401
    ])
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
    // Fixed vectors, with their client hashes under VECTOR_PARAMETERS: a
    // record made with those parameters is what a client signs in against,
    // since it derives with the record's own saved parameters.
    const vector = (id: string): PasswordVector =>
      PASSWORD_VECTORS.find(v => v.id === id)!
    const ascii = vector('ascii')
    const nfc = vector('accent-nfc')
    const nfd = vector('accent-nfd')
    const composed = nfc.password
    const decomposed = nfd.password
    /** The canonical hash of either form, and the decomposed form's legacy one. */
    const canonicalHash = nfc.canonicalHash
    const legacyHash = nfd.legacyHash
    const withRecordOf = async (hash: string): Promise<string> => {
      const record = await createPasswordRecord(hash, VECTOR_PARAMETERS)
      await h.db
        .updateTable('users')
        .set({ password_hash: record })
        .where('id', '=', userIdOfGumbo(101))
        .execute()
      return record
    }
    const post = async (body: Record<string, unknown>): Promise<Response> =>
      await h.request(
        'POST',
        '/auth/password',
        { email: 'alex@example.com', ...body },
        null
      )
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

    // Each test reads the audit rows of its own sign-ins.
    beforeEach(async () => {
      await h.db
        .deleteFrom('audit_log')
        .where('path', '=', '/api/v1/auth/password')
        .execute()
    })
    /** What the audit log says sign-ins did to Alex's stored password. */
    const audited = async (): Promise<unknown[]> =>
      (
        await h.db
          .selectFrom('audit_log')
          .select('after')
          .where('entity_type', '=', 'user')
          .where('entity_id', '=', userIdOfGumbo(101))
          .where('path', '=', '/api/v1/auth/password')
          .orderBy('at')
          .execute()
      ).map(row => (row.after as { password?: unknown } | null)?.password)

    it('signs in a decomposed record from either form, then holds the canonical one', async () => {
      expect(legacyPasswordForms(composed)).deep.equals([decomposed])
      // Saved by a client that hashed the code points as typed (NFD).
      const legacy = await withRecordOf(legacyHash)
      expect(
        (await client().signInWithPassword('alex@example.com', composed)).user
          .id
      ).equals(userIdOfGumbo(101))
      const upgraded = await stored()
      expect(upgraded).not.equals(legacy)
      // Same costs and salt, now marked canonical, with the same server
      // parameters: no Argon2 ran to make it.
      expect(readPasswordRecord(upgraded)!.client).deep.equals({
        ...readPasswordRecord(legacy)!.client,
        normalized: true
      })
      expect(readPasswordRecord(upgraded)!.server).deep.equals(
        readPasswordRecord(legacy)!.server
      )
      expect(await audited()).deep.equals(['rehashed canonical'])
      // Canonical now: the canonical hash alone signs in, the legacy one no longer.
      const canonical = canonicalHash
      expect((await post({ clientHash: canonical })).status).equals(200)
      expect((await post({ clientHash: legacyHash })).status).equals(401)
      // A marked record takes no legacy hash: the right one beside a wrong
      // canonical hash signs nobody in and stores nothing.
      expect(
        (
          await post({
            clientHash: 'ab'.repeat(32),
            legacyClientHashes: [canonical]
          })
        ).status
      ).equals(401)
      expect(await stored()).equals(upgraded)
      // Typed decomposed later, it is the same password.
      expect(
        (await client().signInWithPassword('alex@example.com', decomposed)).user
          .id
      ).equals(userIdOfGumbo(101))
      expect(await stored()).equals(upgraded)
    })

    it('charges every candidate before checking, and upgrades nothing it refuses', async () => {
      const legacy = await withRecordOf(legacyHash)
      const wrong = await post({
        clientHash: 'ab'.repeat(32),
        legacyClientHashes: ['cd'.repeat(32), 'ef'.repeat(32)]
      })
      expect(wrong.status).equals(401)
      // Three hashes the server cannot tell come from one password: three
      // guesses.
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
        clientHash: canonicalHash,
        legacyClientHashes: [legacyHash]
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

    it('costs one attempt per candidate, one once the record is marked, and marks an unmarked record the canonical hash matches without changing its credential', async () => {
      // An unmarked record that already holds the canonical hash (set by an
      // earlier client from a composed password): the client offers legacy
      // hashes, the canonical one matches, and the record is marked.
      const unmarked = await withRecordOf(canonicalHash)
      expect(readPasswordRecord(unmarked)!.client.normalized).equals(undefined)
      await client().signInWithPassword('alex@example.com', composed)
      expect(await charged()).equals(2)
      expect(await stored()).equals(withNormalizedMark(unmarked))
      expect(credentialKey(await stored())).equals(credentialKey(unmarked))
      expect(await audited()).deep.equals(['marked canonical'])
      // Marked: no legacy hash offered, one attempt.
      await client().signInWithPassword('alex@example.com', composed)
      expect(await charged()).equals(3)
      await client().signInWithPassword('alex@example.com', decomposed)
      expect(await charged()).equals(4)
      expect(await audited()).deep.equals(['marked canonical'])
    })

    it('upgrades a record only for a client that says it hashed the NFC form', async () => {
      const legacy = await withRecordOf(legacyHash)
      const matching = {
        clientHash: canonicalHash,
        legacyClientHashes: [legacyHash]
      }
      expect((await post(matching)).status).equals(200)
      expect(await stored()).equals(legacy)
      // A client whose canonical hash is also among its legacy ones hashed
      // as typed, whatever it says: it upgrades nothing.
      const asTyped = legacyHash
      expect(
        (
          await post({
            clientHash: asTyped,
            legacyClientHashes: [asTyped],
            normalized: true
          })
        ).status
      ).equals(200)
      expect(await stored()).equals(legacy)
      expect((await post({ ...matching, normalized: true })).status).equals(200)
      expect(readPasswordRecord(await stored())!.client.normalized).equals(true)
    })

    it('charges each candidate against both the address and the client limits', async function () {
      this.timeout(120000)
      const proxied = await accountHarness(undefined, app => {
        app.set('trust proxy', 'loopback')
      })
      try {
        await proxied.db
          .updateTable('users')
          .set({
            password_hash: await createPasswordRecord(
              legacyHash,
              VECTOR_PARAMETERS
            )
          })
          .where('id', '=', userIdOfGumbo(101))
          .execute()
        const response = await fetch(proxied.origin + '/api/v1/auth/password', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-forwarded-for': '203.0.113.21'
          },
          body: JSON.stringify({
            email: 'alex@example.com',
            clientHash: 'ab'.repeat(32),
            legacyClientHashes: ['cd'.repeat(32), 'ef'.repeat(32)]
          })
        })
        expect(response.status).equals(401)
        const events = async (scope: string, key: string): Promise<number> =>
          (
            await proxied.db
              .selectFrom('rate_events')
              .select('id')
              .where('scope', '=', scope)
              .where('key', '=', key)
              .execute()
          ).length
        expect(await events('password.address', 'alex@example.com')).equals(3)
        expect(await events('password.ip', '203.0.113.21')).equals(3)
      } finally {
        await proxied.close()
      }
    })

    it('keeps a reset code asked for before a legacy record was upgraded', async () => {
      const legacy = await withRecordOf(legacyHash)
      const pending = await reset()
      await client().signInWithPassword('alex@example.com', composed)
      const upgraded = await stored()
      expect(upgraded).not.equals(legacy)
      expect(readPasswordRecord(upgraded)!.hash).not.equals(
        readPasswordRecord(legacy)!.hash
      )
      expect(credentialKey(upgraded)).equals(credentialKey(legacy))
      expect((await update(pending)).status).equals(200)
    })

    it('verifies only the candidates its limit has room for, canonical first, and never refuses after the first charge', async () => {
      const legacy = await withRecordOf(legacyHash)
      const used = async (count: number): Promise<void> => {
        await h.resetLimits()
        await h.db
          .insertInto('rate_events')
          .values(
            Array.from({ length: count }, () => ({
              id: makeId('rateEvent'),
              scope: 'password.address',
              key: 'alex@example.com'
            }))
          )
          .execute()
      }
      const guess = {
        clientHash: 'ab'.repeat(32),
        legacyClientHashes: [legacyHash]
      }
      // Room for both: the legacy hash is charged, verified and signs in.
      await used(8)
      expect((await post(guess)).status).equals(200)
      expect(await charged()).equals(10)
      // Room for one: only the canonical hash is charged and verified, so
      // the legacy one, though right, is not tried: the usual refusal, and
      // no charge left behind by a second step that could not be paid.
      await used(9)
      expect((await post(guess)).status).equals(401)
      expect(await charged()).equals(10)
      expect(await stored()).equals(legacy)
      // The window is full now: refused before anything is looked up.
      expect((await post(guess)).status).equals(429)
      expect(await charged()).equals(10)
      // With every limit scaled down to two attempts, three candidates on
      // an empty window verify the first two.
      const saved = serverConfig.testSettings
      serverConfig.testSettings = true
      await h.db
        .insertInto('system_settings')
        .values({ key: 'test.rateLimitScale', value: JSON.stringify(0.2) })
        .execute()
      try {
        await h.resetLimits()
        expect(
          (
            await post({
              clientHash: 'ab'.repeat(32),
              legacyClientHashes: [legacyHash, 'cd'.repeat(32)]
            })
          ).status
        ).equals(200)
        expect(await charged()).equals(2)
      } finally {
        serverConfig.testSettings = saved
        await h.db
          .deleteFrom('system_settings')
          .where('key', '=', 'test.rateLimitScale')
          .execute()
      }
    })

    it('looks nothing up for a sign-in already over its limit', async function () {
      this.timeout(120000)
      // The share is read once for every lookup, known address or not.
      let reads = 0
      const probe = await accountHarness(undefined, (app, { db, sendCode }) => {
        const store = databaseShareStore(db)
        app.use(
          '/probe',
          authRoutes(db, {
            sendCode,
            markedShare: new MarkedShare({
              ...store,
              read: async () => {
                reads++
                return await store.read()
              }
            })
          })
        )
      })
      try {
        for (const email of ['alex@example.com', 'nobody@example.com']) {
          reads = 0
          const attempt = async (): Promise<number> =>
            (
              await fetch(probe.origin + '/probe/auth/password', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ email, clientHash: 'ab'.repeat(32) })
              })
            ).status
          let refused = -1
          for (let i = 0; i < 20 && refused < 0; i++)
            if ((await attempt()) === 429) refused = i
          // Ten an address: the eleventh is refused, having looked nothing up.
          expect(refused, email).equals(10)
          expect(reads, email).equals(10)
          expect(await attempt(), email).equals(429)
          expect(reads, email).equals(10)
        }
      } finally {
        await probe.close()
      }
    })

    it('keeps a reset code asked for before the record was marked', async () => {
      const unmarked = await withRecordOf(canonicalHash)
      const pending = await reset()
      await client().signInWithPassword('alex@example.com', composed)
      expect(await stored()).equals(withNormalizedMark(unmarked))
      expect((await update(pending)).status).equals(200)
    })

    it('marks a password an updated client sets, and not one an older client sets', async () => {
      await withRecordOf(legacyHash)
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
      await withRecordOf(ascii.canonicalHash)
      const older = await post({ clientHash: ascii.canonicalHash })
      expect(older.status).equals(200)
      expect(readPasswordRecord(await stored())!.client.normalized).equals(
        undefined
      )
      await client().signInWithPassword('alex@example.com', ascii.password)
      expect(readPasswordRecord(await stored())!.client.normalized).equals(true)
    })

    it('answers an unknown address like a never-touched account, however many records are marked', async () => {
      // Alex: a record no updated client has signed in with (ASCII, unmarked).
      await withRecordOf(ascii.canonicalHash)
      const markAll = async (normalized: boolean): Promise<void> => {
        await sql`update users set password_hash = (case when ${normalized} then jsonb_set(password_hash::jsonb, '{client,normalized}', 'true') else password_hash::jsonb #- '{client,normalized}' end)::text where password_hash like '{%'`.execute(
          h.db
        )
        // Counted afresh from nothing kept: one handshake starts the count,
        // and the next one answers with it.
        await h.db
          .deleteFrom('system_settings')
          .where('key', '=', 'password.markedShare')
          .execute()
        await h.markedShare.forget()
        await handshake('nobody@example.com')
        await h.markedShare.counted()
      }
      // Today: no record marked yet, as after the release.
      await markAll(false)
      expect(await handshakeKeys('nobody@example.com')).deep.equals(
        await handshakeKeys('alex@example.com')
      )
      expect(await handshakeKeys('nobody@example.com')).not.includes(
        'normalized'
      )
      // Every record marked: an unknown address is marked too.
      await markAll(true)
      expect(await handshakeKeys('nobody@example.com')).deep.equals(
        await handshakeKeys('alex@example.com')
      )
      expect(await handshakeKeys('nobody@example.com')).includes('normalized')
      await markAll(false)
    })

    it('counts the marked share over the records a sign-in can reach', async () => {
      await h.db
        .updateTable('users')
        .set({
          password_hash: withNormalizedMark(await withRecordOf(canonicalHash))
        })
        .where('id', '=', userIdOfGumbo(101))
        .execute()
      await sql`update users set password_hash = (password_hash::jsonb #- '{client,normalized}')::text where password_hash like '{%' and id <> ${userIdOfGumbo(101)}`.execute(
        h.db
      )
      expect(await countMarkedShare(h.db)).greaterThan(0)
      // Disabled, Alex's marked record no longer counts.
      await h.db
        .updateTable('users')
        .set({ login_enabled: false })
        .where('id', '=', userIdOfGumbo(101))
        .execute()
      expect(await countMarkedShare(h.db)).equals(0)
    })

    it('keeps the marked share for every worker, so a fresh one never answers below it', async () => {
      const markAll = async (normalized: boolean): Promise<void> => {
        await sql`update users set password_hash = (case when ${normalized} then jsonb_set(password_hash::jsonb, '{client,normalized}', 'true') else password_hash::jsonb #- '{client,normalized}' end)::text where password_hash like '{%'`.execute(
          h.db
        )
      }
      const store = databaseShareStore(h.db)
      // The one account with a readable record, so there is a share to count.
      await withRecordOf(canonicalHash)
      try {
        await markAll(true)
        const first = new MarkedShare(store)
        // The first answer starts the count without waiting on it.
        await first.current()
        await first.counted()
        expect(await first.current()).equals(1)
        expect(await store.read()).equals(1)
        // Fewer marked now (as in a restored copy): a worker started later
        // still answers the kept share, and its own count does not lower it.
        await markAll(false)
        const second = new MarkedShare(store)
        expect(await second.current()).equals(1)
        await second.counted()
        expect(await second.current()).equals(1)
        await store.raise(0.5)
        expect(await store.read()).equals(1)
      } finally {
        await markAll(false)
      }
    })

    it("accepts the current password's legacy hash when changing it, each hash a guess", async () => {
      await withRecordOf(legacyHash)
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
      // The canonical and the legacy hash: two guesses.
      expect(
        (
          await h.db
            .selectFrom('rate_events')
            .select('id')
            .where('scope', '=', 'account.passwordGuess')
            .where('key', '=', userIdOfGumbo(101))
            .execute()
        ).length
      ).equals(2)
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
