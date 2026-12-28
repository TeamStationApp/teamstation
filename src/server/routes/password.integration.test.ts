import { expect } from 'chai'
import type { KyselyPlugin } from 'kysely'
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
import {
  type AccountHarness,
  accountHarness,
  HarnessHasher,
  hasherDefaults
} from '../../test/accountHarness'
import { traceHttp, traceNote } from '../../test/httpTrace'
import {
  signInTestAccount,
  testPasswordCosts,
  testPasswordKdf,
  testPasswordParameters
} from '../../test/passwordFixtures'
import { withNormalizedMark } from '../../test/passwordRecords'
import { createEmailCode } from '../auth/emailCodes'
import {
  clientHashDigest,
  createPasswordRecord,
  credentialKey,
  hashPassword,
  nativeArgon,
  readPasswordRecord,
  unknownHashDigest
} from '../auth/passwords'
import { clientNetwork, recordAttempts } from '../auth/rateLimit'
import { hashToken, makeToken } from '../auth/tokens'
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
  /** The hasher of the routes at /worker-2, as another worker has its own. */
  const secondWorker = new HarnessHasher()
  before(async () => {
    h = await accountHarness(undefined, (app, { db, sendCode }) => {
      // The app trusts its loopback proxy's X-Forwarded-For for the client,
      // as production's does (src/server/index.ts).
      app.set('trust proxy', 'loopback')
      app.use('/worker-2', authRoutes(db, { sendCode, hasher: secondWorker }))
    })
  })
  after(async () => {
    await h?.close()
  })
  beforeEach(async () => {
    await h.resetLimits()
    await h.db
      .deleteFrom('audit_log')
      .where('path', 'like', '%/auth/password')
      .execute()
    h.controls.failMail = false
    Object.assign(h.hasher.controls, hasherDefaults)
    Object.assign(secondWorker.controls, hasherDefaults)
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
  // Fixed vectors, with their client hashes under VECTOR_PARAMETERS: a record
  // made with those parameters is what a client signs in against, since it
  // derives with the record's own saved parameters.
  const vector = (id: string): PasswordVector =>
    PASSWORD_VECTORS.find(v => v.id === id)!
  /** The canonical hash of either form of the accented password. */
  const canonicalHash = vector('accent-nfc').canonicalHash
  /** The hash of its decomposed form, which an older record can hold. */
  const legacyHash = vector('accent-nfd').legacyHash
  /** Gives Alex a record of `hash`, unmarked unless asked. */
  const withRecordOf = async (
    hash: string,
    marked = false
  ): Promise<string> => {
    const unmarked = await createPasswordRecord(hash, VECTOR_PARAMETERS)
    const record = marked ? withNormalizedMark(unmarked) : unmarked
    await h.db
      .updateTable('users')
      .set({ password_hash: record })
      .where('id', '=', userIdOfGumbo(101))
      .execute()
    return record
  }
  /** The attempts charged against a sign-in rule's key: by default Alex's address. */
  const charged = async (
    key = 'alex@example.com',
    scope = 'password.address'
  ): Promise<number> =>
    (
      await h.db
        .selectFrom('rate_events')
        .select('id')
        .where('scope', '=', scope)
        .where('key', '=', key)
        .execute()
    ).length
  /** Empties every window, then leaves `count` attempts in this one. */
  const seedAttempts = async (
    count: number,
    key = 'alex@example.com',
    scope = 'password.address'
  ): Promise<void> => {
    await h.resetLimits()
    await recordAttempts(
      h.db,
      [{ scope, key, limit: count, windowSec: 3600 }],
      count
    )
  }
  /**
   * A password sign-in's answer, for Alex unless `body` names somebody else,
   * from a client at `address` when one is given, in the proving log.
   */
  const signIn = async (
    body: Record<string, unknown>,
    address?: string,
    base = '/api/v1'
  ): Promise<Response> => {
    const sent = { email: 'alex@example.com', ...body }
    const response = await fetch(`${h.origin}${base}/auth/password`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(address == null ? {} : { 'x-forwarded-for': address })
      },
      body: JSON.stringify(sent)
    })
    if (address != null) traceNote(`from the client at ${address}`)
    await traceHttp('POST', '/auth/password', sent, response)
    return response
  }
  /** What the audit log says sign-ins did to Alex's stored password. */
  const audited = async (): Promise<unknown[]> =>
    (
      await h.db
        .selectFrom('audit_log')
        .select('after')
        .where('entity_type', '=', 'user')
        .where('entity_id', '=', userIdOfGumbo(101))
        .where('path', 'in', [
          '/api/v1/auth/password',
          '/worker-2/auth/password'
        ])
        .orderBy('at')
        .execute()
    ).map(row => (row.after as { password?: unknown } | null)?.password)
  /** A client signed in as Alex, which prepares a new password at once. */
  const signedInClient = (): TeamStationClient =>
    new TeamStationClient({
      baseUrl: h.origin + '/api/v1',
      token: h.tokens.get(101),
      passwordKdf: testPasswordKdf,
      passwordCosts: testPasswordCosts,
      passwordTargetMs: 1
    })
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
    const client = signedInClient()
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
    const signInOn = async (deviceModel: unknown): Promise<Response> =>
      await fetch(h.origin + '/api/v1/auth/password', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email: 'alex@example.com',
          clientHash,
          deviceModel
        })
      })
    expect((await signInOn('x'.repeat(81))).status).equals(400)
    expect((await signInOn('Google Pixel 8')).status).equals(200)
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
    const client = signedInClient()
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
    // account) is not held up. The slot is held from here, in the routes' own
    // hasher, by a check that ends when this test lets it, under the same key
    // the sign-in route uses; taking the slot is synchronous, so "busy" does
    // not depend on two requests racing.
    await h.resetLimits()
    await h.db
      .updateTable('users')
      .set({ password_hash: invalid, merged_into: null })
      .where('id', '=', userIdOfGumbo(101))
      .execute()
    const wrong = async (email: string): Promise<number> =>
      (await signIn({ email, clientHash: 'cd'.repeat(32) })).status
    const slow = readPasswordRecord(invalid)!
    const holding = async (
      check: () => Promise<unknown>,
      during: () => Promise<number[]>
    ): Promise<number[]> => {
      let released = false
      let release!: () => void
      h.hasher.controls.digest = async () => {
        await new Promise<void>(resolve => {
          release = resolve
        })
        return 'ff'.repeat(32)
      }
      const held = check().finally(() => {
        released = true
      })
      h.hasher.controls.digest = nativeArgon
      try {
        const statuses = await during()
        expect(released, 'the held slot outlasted the requests').equals(false)
        return statuses
      } finally {
        release()
        await held
      }
    }
    const pair = async (busy: string, free: string): Promise<number[]> => [
      await wrong(busy),
      await wrong(free)
    ]
    const forAlex = await holding(
      async () =>
        await clientHashDigest(proof, slow, userIdOfGumbo(101), h.hasher),
      async () => await pair('alex@example.com', 'missing@example.com')
    )
    const forUnknown = await holding(
      async () =>
        await unknownHashDigest(proof, slow, 'missing@example.com', h.hasher),
      async () => await pair('missing@example.com', 'alex@example.com')
    )
    expect(forAlex).deep.equals([503, 401])
    expect(forUnknown).deep.equals(forAlex)
    // Free again, both are answered alike.
    expect(await pair('alex@example.com', 'missing@example.com')).deep.equals([
      401, 401
    ])
  })

  describe('passwords with more than one Unicode form', () => {
    const ascii = vector('ascii')
    const composed = vector('accent-nfc').password
    const decomposed = vector('accent-nfd').password
    const post = signIn
    const client = (): TeamStationClient =>
      new TeamStationClient({
        baseUrl: h.origin + '/api/v1',
        passwordKdf: testPasswordKdf
      })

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
      // A marked record is matched by no legacy hash: the right one beside a
      // wrong canonical hash signs nobody in and stores nothing.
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

    it('charges every candidate it checks, and upgrades nothing it refuses', async () => {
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

    it('marks an unmarked record the canonical hash matches, without changing its credential', async () => {
      // An unmarked record that already holds the canonical hash (set by an
      // earlier client from a composed password).
      const unmarked = await withRecordOf(canonicalHash)
      const canonical = { clientHash: canonicalHash, normalized: true }
      expect((await post(canonical)).status).equals(200)
      expect(await stored()).equals(withNormalizedMark(unmarked))
      expect(credentialKey(await stored())).equals(credentialKey(unmarked))
      expect(await audited()).deep.equals(['marked canonical'])
      expect((await post(canonical)).status).equals(200)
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

    it('charges each candidate against both the address and the client limits', async () => {
      await withRecordOf(legacyHash)
      const wrong = {
        clientHash: 'ab'.repeat(32),
        legacyClientHashes: ['cd'.repeat(32), 'ef'.repeat(32)]
      }
      expect((await post(wrong, '203.0.113.21')).status).equals(401)
      expect(await charged()).equals(3)
      expect(await charged('203.0.113.21', 'password.ip')).equals(3)
    })

    it('looks nothing up for a sign-in already over its limit', async () => {
      let lookups = 0
      const counting: KyselyPlugin = {
        transformQuery: ({ node }) => {
          if (JSON.stringify(node).includes('"user_emails"')) lookups++
          return node
        },
        transformResult: async ({ result }) => result
      }
      const probe = await accountHarness(undefined, (app, { db, sendCode }) => {
        app.use(
          '/probe',
          authRoutes(db.withPlugin(counting), {
            sendCode,
            hasher: new HarnessHasher({
              ...hasherDefaults,
              digest: async () => 'ff'.repeat(32)
            })
          })
        )
      })
      try {
        for (const email of ['alex@example.com', 'nobody@example.com']) {
          lookups = 0
          const attempt = async (): Promise<number> =>
            (
              await fetch(probe.origin + '/probe/auth/password', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ email, clientHash: 'ab'.repeat(32) })
              })
            ).status
          // Ten an address: the eleventh is refused, having looked nothing up.
          for (let i = 0; i < 10; i++)
            expect(await attempt(), email).equals(401)
          const looked = lookups
          expect(looked, email).at.least(10)
          expect(await attempt(), email).equals(429)
          expect(lookups, email).equals(looked)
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
      const signedIn = signedInClient()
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

    it("accepts the current password's legacy hash when changing it, each hash a guess", async () => {
      await withRecordOf(legacyHash)
      const signedIn = signedInClient()
      await signedIn.setAccountPassword(
        'new lowercase passphrase',
        composed,
        undefined,
        Promise.resolve(testPasswordCosts)
      )
      // The canonical and the legacy hash: two guesses.
      expect(await charged(userIdOfGumbo(101), 'account.passwordGuess')).equals(
        2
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

  describe('public sign-in', () => {
    beforeEach(function () {
      traceNote(this.currentTest?.title ?? '')
    })
    const composed = vector('accent-nfc').password
    /** Hashes of no password here. */
    const wrong = 'ab'.repeat(32)
    const others = ['cd'.repeat(32), 'ef'.repeat(32)]
    const unknown = 'missing@example.com'
    const noteAttempts = async (
      email = 'alex@example.com'
    ): Promise<number> => {
      const used = await charged(email)
      traceNote(`${email} has used ${used} attempts`)
      return used
    }

    it('answers the same seven parameters for a marked account, an unmarked one, a disabled one, one with an unreadable password and an unknown address', async () => {
      const seven = [
        'algorithm',
        'version',
        'memoryKiB',
        'iterations',
        'parallelism',
        'hashLength',
        'salt'
      ]
      const answer = async (email: string): Promise<Record<string, unknown>> =>
        (await (await handshake(email)).json()) as Record<string, unknown>
      const setAlex = async (patch: {
        password_hash?: string
        login_enabled?: boolean
      }): Promise<void> => {
        await h.db
          .updateTable('users')
          .set(patch)
          .where('id', '=', userIdOfGumbo(101))
          .execute()
      }
      for (const marked of [true, false]) {
        await withRecordOf(canonicalHash, marked)
        traceNote(`alex@example.com has a record, marked: ${marked}`)
        const answered = await answer('alex@example.com')
        expect(Object.keys(answered)).deep.equals(seven)
        expect(answered).deep.equals({ ...VECTOR_PARAMETERS })
      }
      const made: Array<Record<string, unknown>> = []
      traceNote('alex@example.com has sign-in switched off')
      await setAlex({ login_enabled: false })
      made.push(await answer('alex@example.com'))
      traceNote('alex@example.com has a password that cannot be read')
      await setAlex({ login_enabled: true, password_hash: legacy })
      made.push(await answer('alex@example.com'))
      traceNote(`${unknown} has no account`)
      made.push(await answer(unknown), await answer(unknown))
      for (const answered of made) {
        expect(Object.keys(answered)).deep.equals(seven)
        expect(answered.iterations).within(160, 250)
      }
      // Made up from the address: the same each time, whatever became of it.
      expect(made[0]).deep.equals(made[1])
      expect(made[2]).deep.equals(made[3])
      expect(made[0].salt).not.equals(made[2].salt)
    })

    it('signs in an account hashPassword seeded, through the client the rigs use, for one attempt', async () => {
      const password = 'invented seed password'
      await h.db
        .updateTable('users')
        .set({ password_hash: await hashPassword(password) })
        .where('id', '=', userIdOfGumbo(101))
        .execute()
      expect(
        await signInTestAccount(h.origin + '/api/v1', {
          email: 'alex@example.com',
          password
        })
      ).to.be.a('string')
      expect(await noteAttempts()).equals(1)
    })

    it('says too many attempts, not a wrong password, when a hash could not be checked, for an account and an unknown address alike', async () => {
      const older = await withRecordOf(legacyHash)
      const answers: unknown[] = []
      for (const email of ['alex@example.com', unknown]) {
        await seedAttempts(9, email)
        await noteAttempts(email)
        const response = await signIn({
          email,
          clientHash: wrong,
          legacyClientHashes: [legacyHash],
          normalized: true
        })
        expect(response.status, email).equals(429)
        const { code, message } = (await response.json()) as {
          code: string
          message: string
        }
        expect(message, email).matches(
          /^Too many attempts\. Try again in \d+ (second|minute)s?\.$/
        )
        answers.push(code)
        expect(await noteAttempts(email)).equals(10)
      }
      expect(answers).deep.equals(['rateLimited', 'rateLimited'])
      expect(await stored()).equals(older)
      // With room for both, the older hash signs in.
      await seedAttempts(8)
      expect(
        (await signIn({ clientHash: wrong, legacyClientHashes: [legacyHash] }))
          .status
      ).equals(200)
      expect(await noteAttempts()).equals(10)
    })

    it('uses one attempt for a right canonical hash with two older ones beside it', async () => {
      for (const marked of [true, false]) {
        await h.resetLimits()
        await withRecordOf(canonicalHash, marked)
        expect(
          (
            await signIn({
              clientHash: canonicalHash,
              legacyClientHashes: others,
              normalized: true
            })
          ).status
        ).equals(200)
        expect(await noteAttempts()).equals(1)
      }
    })

    it('uses three attempts for a wrong password with two older hashes, on a marked record, an unmarked one and an unknown address', async () => {
      const answers: unknown[] = []
      const wrongPassword = async (email: string): Promise<void> => {
        await h.resetLimits()
        const response = await signIn({
          email,
          clientHash: wrong,
          legacyClientHashes: others,
          normalized: true
        })
        answers.push([
          response.status,
          await response.json(),
          await noteAttempts(email)
        ])
      }
      for (const marked of [true, false]) {
        await withRecordOf(canonicalHash, marked)
        traceNote(`alex@example.com has a record, marked: ${marked}`)
        await wrongPassword('alex@example.com')
      }
      await wrongPassword(unknown)
      expect(answers[0]).to.include.members([401, 3])
      expect(answers[1]).deep.equals(answers[0])
      expect(answers[2]).deep.equals(answers[0])
    })

    it("uses three attempts for a new app's two requests to a record in an older form, and upgrades it once", async () => {
      await withRecordOf(legacyHash)
      const canonical = { clientHash: canonicalHash, normalized: true }
      expect((await signIn(canonical)).status).equals(401)
      expect(await noteAttempts()).equals(1)
      expect(
        (await signIn({ ...canonical, legacyClientHashes: [legacyHash] }))
          .status
      ).equals(200)
      expect(await noteAttempts()).equals(3)
      expect(await audited()).deep.equals(['rehashed canonical'])
      // The canonical hash alone from then on.
      expect((await signIn(canonical)).status).equals(200)
      expect(await noteAttempts()).equals(4)
    })

    it('signs in the bodies older and newer apps send, and upgrades only for one that hashes the NFC form', async () => {
      const both = {
        clientHash: canonicalHash,
        legacyClientHashes: [legacyHash],
        normalized: true
      }
      const cases: Array<{
        app: string
        body: Record<string, unknown>
        held: string
        attempts: number
        marks: boolean
      }> = [
        {
          app: 'before the NFC change, typed composed, on a canonical record',
          body: { clientHash: canonicalHash },
          held: canonicalHash,
          attempts: 1,
          marks: false
        },
        {
          app: 'before the NFC change, typed decomposed, on a record saved so',
          body: { clientHash: legacyHash },
          held: legacyHash,
          attempts: 1,
          marks: false
        },
        {
          app: 'from the NFC change on, on a canonical record',
          body: both,
          held: canonicalHash,
          attempts: 1,
          marks: true
        },
        {
          app: 'from the NFC change on, on a record in an older form',
          body: both,
          held: legacyHash,
          attempts: 2,
          marks: true
        },
        {
          app: 'new, on a canonical record',
          body: { clientHash: canonicalHash, normalized: true },
          held: canonicalHash,
          attempts: 1,
          marks: true
        }
      ]
      for (const { app, body, held, attempts, marks } of cases) {
        traceNote(`an app ${app}`)
        await h.resetLimits()
        const before = await withRecordOf(held)
        expect((await signIn(body)).status, app).equals(200)
        expect(await noteAttempts(), app).equals(attempts)
        const after = await stored()
        expect(
          readPasswordRecord(after)!.client.normalized === true,
          app
        ).equals(marks)
        if (!marks) expect(after, app).equals(before)
      }
    })

    it('signs in both of two devices that upgrade one record at once, and records one upgrade', async () => {
      await withRecordOf(legacyHash)
      // Each worker's second check (the matching one) waits for the other's,
      // so both requests have matched the unmarked record before either
      // stores anything.
      let matched = 0
      let release!: () => void
      const both = new Promise<void>(resolve => {
        release = resolve
      })
      for (const { controls } of [h.hasher, secondWorker]) {
        let checks = 0
        controls.digest = async (input, parameters) => {
          const digest = await nativeArgon(input, parameters)
          if (++checks === 2) {
            if (++matched === 2) release()
            await both
          }
          return digest
        }
      }
      const body = {
        clientHash: canonicalHash,
        legacyClientHashes: [legacyHash],
        normalized: true
      }
      const answers = await Promise.all([
        signIn(body),
        signIn(body, undefined, '/worker-2')
      ])
      expect(answers.map(r => r.status)).deep.equals([200, 200])
      const rows = await audited()
      traceNote(`audit rows for the upgrade: ${JSON.stringify(rows)}`)
      expect(rows).deep.equals(['rehashed canonical'])
      expect(readPasswordRecord(await stored())!.client.normalized).equals(true)
    })

    it('signs in a client that sends one hash as both, for one attempt, and leaves the record as it was', async () => {
      const older = await withRecordOf(legacyHash)
      expect(
        (
          await signIn({
            clientHash: legacyHash,
            legacyClientHashes: [legacyHash],
            normalized: true
          })
        ).status
      ).equals(200)
      expect(await noteAttempts()).equals(1)
      expect(await stored()).equals(older)
      expect(await audited()).deep.equals([])
    })

    it('keeps a reset code asked for before an upgrade', async () => {
      const older = await withRecordOf(legacyHash)
      const pending = await reset()
      await new TeamStationClient({
        baseUrl: h.origin + '/api/v1',
        passwordKdf: testPasswordKdf
      }).signInWithPassword('alex@example.com', composed)
      const upgraded = await stored()
      expect(readPasswordRecord(upgraded)!.hash).not.equals(
        readPasswordRecord(older)!.hash
      )
      expect(credentialKey(upgraded)).equals(credentialKey(older))
      expect((await update(pending)).status).equals(200)
    })

    it('signs an account in while twenty unknown addresses are tried at once, one of them hashed at a time', async () => {
      await withRecordOf(canonicalHash, true)
      const right = { clientHash: canonicalHash, normalized: true }
      // The first hash that ends gives the hasher how long one takes.
      expect((await signIn(right)).status).equals(200)
      const hashes: Array<() => void> = []
      const waits: Array<() => void> = []
      let hashing = 0
      let mostHashing = 0
      h.hasher.controls.digest = async (input, parameters) => {
        mostHashing = Math.max(mostHashing, ++hashing)
        try {
          await new Promise<void>(resolve => hashes.push(resolve))
          return await nativeArgon(input, parameters)
        } finally {
          hashing--
        }
      }
      h.hasher.controls.sleep = async () => {
        await new Promise<void>(resolve => waits.push(resolve))
      }
      const reached = async (what: () => boolean): Promise<void> => {
        for (let i = 0; i < 500 && !what(); i++)
          await new Promise(resolve => setTimeout(resolve, 10))
        expect(what(), 'the requests reached the hasher').equals(true)
      }
      const spray = Array.from(
        { length: 20 },
        async (_, i) =>
          (await signIn({ email: `spray-${i}@example.com`, clientHash: proof }))
            .status
      )
      await reached(() => hashes.length === 1 && waits.length === 19)
      expect(mostHashing).equals(1)
      traceNote('one unknown address is hashed and 19 wait')
      const account = signIn(right)
      await reached(() => hashes.length === 2)
      // Both slots taken: one more is told to come back.
      expect(
        (await signIn({ email: 'spray-x@example.com', clientHash: proof }))
          .status
      ).equals(503)
      hashes[1]()
      expect((await account).status).equals(200)
      traceNote('alex@example.com signed in while they were held')
      hashes[0]()
      waits.forEach(end => {
        end()
      })
      expect(await Promise.all(spray)).deep.equals(Array(20).fill(401))
      expect(hashes).length(2)
    })

    it('caps one client across unknown addresses, and not another client', async () => {
      const attempt = async (address: string, email: string): Promise<number> =>
        (await signIn({ email, clientHash: proof }, address)).status
      await seedAttempts(49, '203.0.113.9', 'password.ip')
      traceNote('203.0.113.9 has used 49 attempts')
      expect(await attempt('203.0.113.9', 'spray-1@example.com')).equals(401)
      expect(await attempt('203.0.113.9', 'spray-2@example.com')).equals(429)
      expect(await charged('203.0.113.9', 'password.ip')).equals(50)
      expect(await attempt('203.0.113.10', 'spray-2@example.com')).equals(401)
    })

    it("counts an IPv6 client's /64 as one for both password routes, and each address alone for an email code", async () => {
      const [one, two, next] = [
        '2001:db8:0:1::1',
        '2001:db8:0:1::2',
        '2001:db8:0:2::1'
      ]
      const network = clientNetwork(one)
      const from = async (
        address: string,
        route: string,
        sent: Record<string, unknown>
      ): Promise<number> => {
        const response = await fetch(`${h.origin}/api/v1${route}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-forwarded-for': address
          },
          body: JSON.stringify(sent)
        })
        traceNote(`from the client at ${address}`)
        await traceHttp('POST', route, sent, response)
        return response.status
      }
      for (const [route, scope, sent, answered] of [
        ['/auth/password', 'password.ip', { clientHash: proof }, 401],
        ['/auth/password/parameters', 'passwordParameters.client', {}, 200]
      ] as const) {
        await seedAttempts(48, network, scope)
        traceNote(`${network} has used 48 attempts of ${route}`)
        const ask = async (address: string, email: string): Promise<number> =>
          await from(address, route, { email, ...sent })
        expect(await ask(one, 'n1@example.com'), route).equals(answered)
        expect(await ask(two, 'n2@example.com'), route).equals(answered)
        expect(await ask(one, 'n3@example.com'), route).equals(429)
        expect(await ask(two, 'n4@example.com'), route).equals(429)
        expect(await ask(next, 'n5@example.com'), route).equals(answered)
      }
      await h.resetLimits()
      for (const address of [one, two])
        expect(
          await from(address, '/auth/email-code', {
            email: `${address.at(-1)}@example.com`
          })
        ).equals(202)
      for (const address of [one, two])
        expect(await charged(address, 'emailCode.ip')).equals(1)
    })

    it('refuses a sign-in over 4 KB before it is charged or hashed', async () => {
      let hashes = 0
      h.hasher.controls.digest = async () => {
        hashes++
        return 'ff'.repeat(32)
      }
      const sent = { clientHash: proof, unread: 'x'.repeat(4 * 1024) }
      const size = JSON.stringify({ email: 'alex@example.com', ...sent }).length
      const response = await h.request(
        'POST',
        '/auth/password',
        { email: 'alex@example.com', ...sent },
        null
      )
      traceNote(`that body was ${size} bytes`)
      expect(response.status).equals(413)
      expect(await noteAttempts()).equals(0)
      expect(hashes).equals(0)
    })
  })

  describe('sign-in audit', () => {
    beforeEach(function () {
      traceNote(this.currentTest?.title ?? '')
    })
    /** A machine token of the other person's, by its row's id. */
    const machineToken = async (): Promise<{ id: string; token: string }> => {
      const token = makeToken()
      const id = makeId('apiToken')
      await h.db
        .insertInto('api_tokens')
        .values({
          id,
          user_id: userIdOfGumbo(102),
          token_hash: hashToken(token),
          label: 'fixture',
          scopes: []
        })
        .execute()
      return { id, token }
    }
    /**
     * Every row a sign-in's path has, whatever it names, once the middleware,
     * which writes after the answer, has had time to add one.
     */
    const rows = async (): Promise<unknown[]> => {
      await new Promise(resolve => setTimeout(resolve, 100))
      const written = await h.db
        .selectFrom('audit_log')
        .select([
          'actor_user_id',
          'api_token_id',
          'user_api_key_id',
          'entity_id'
        ])
        .where('path', '=', '/api/v1/auth/password')
        .execute()
      traceNote(`audit rows: ${JSON.stringify(written)}`)
      return written
    }
    const alex = userIdOfGumbo(101)
    const body = {
      email: 'alex@example.com',
      clientHash: canonicalHash,
      legacyClientHashes: [legacyHash],
      normalized: true
    }

    it("names the account signed in to for an upgrade, with no token or key, though another person's session or machine token sent it", async () => {
      const machine = await machineToken()
      for (const [sender, token] of [
        ['session', h.tokens.get(102)!],
        [`machine token ${machine.id}`, machine.token]
      ]) {
        traceNote(
          `${alex} signs in, sent with ${userIdOfGumbo(102)}'s ${sender}`
        )
        await h.db
          .deleteFrom('audit_log')
          .where('path', '=', '/api/v1/auth/password')
          .execute()
        await withRecordOf(legacyHash)
        expect(
          (await h.request('POST', '/auth/password', body, token)).status
        ).equals(200)
        expect(await rows(), sender).deep.equals([
          {
            actor_user_id: alex,
            api_token_id: null,
            user_api_key_id: null,
            entity_id: alex
          }
        ])
      }
    })

    it('leaves a sign-in that upgrades nothing to the middleware, which names the token that sent it and its person', async () => {
      const machine = await machineToken()
      await withRecordOf(canonicalHash, true)
      expect(
        (await h.request('POST', '/auth/password', body, machine.token)).status
      ).equals(200)
      expect(await rows()).deep.equals([
        {
          actor_user_id: userIdOfGumbo(102),
          api_token_id: machine.id,
          user_api_key_id: null,
          entity_id: null
        }
      ])
    })

    it('refuses an email of 255 characters on both password routes, and takes one of 254', async () => {
      const email = (length: number): string =>
        'a'.repeat(length - '@example.com'.length) + '@example.com'
      for (const [route, sent, answered] of [
        ['/auth/password', { clientHash: proof }, 401],
        ['/auth/password/parameters', {}, 200]
      ] as const)
        for (const [length, status] of [
          [255, 400],
          [254, answered]
        ]) {
          traceNote(`${route} with an email of ${length} characters`)
          const response = await h.request(
            'POST',
            route,
            { ...sent, email: email(length) },
            null
          )
          expect(response.status, `${route} ${length}`).equals(status)
        }
    })
  })
})
