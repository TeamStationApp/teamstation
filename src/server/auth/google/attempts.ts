import type { Kysely } from 'kysely'

import type { GoogleAppScheme, GooglePlatform } from '../../../common/api'
import { makeId } from '../../../common/ids'
import type { Database } from '../../db/database'
import { hashToken, makeToken, tokensMatch } from '../tokens'
import type { GoogleAccount } from './provider'

/** How long somebody has from asking for Google to being signed in. */
export const GOOGLE_SIGN_IN_LIFETIME_MS = 10 * 60 * 1000

/** What a new attempt gives the browser or app that asked for it. */
export interface StartedAttempt {
  requestId: string
  /** Held by whoever asked, and nobody else: finishing needs it. */
  clientSecret: string
  nonce: string
  /** Google's page. */
  url: string
  /** Unix milliseconds. */
  expiresAt: number
}

/** An attempt Google has not answered yet. */
export interface WaitingAttempt {
  id: string
  platform: GooglePlatform
  scheme: string | null
  codeVerifier: string
  nonce: string
}

/** An attempt Google has answered, and nobody has signed in with yet. */
export interface ReturnedAttempt {
  id: string
  platform: GooglePlatform
  next: string | null
  account: GoogleAccount
}

/**
 * Makes an attempt, and drops the expired ones. `authorize` gives Google's
 * page for it, before anything is stored: one that cannot be had leaves no
 * attempt behind.
 */
export async function startAttempt(
  db: Kysely<Database>,
  asked: {
    platform: GooglePlatform
    scheme?: GoogleAppScheme
    next?: string
  },
  authorize: (attempt: {
    state: string
    nonce: string
    codeVerifier: string
  }) => Promise<string>
): Promise<StartedAttempt> {
  const state = makeToken()
  const nonce = makeToken()
  const codeVerifier = makeToken()
  const clientSecret = makeToken()
  const url = await authorize({ state, nonce, codeVerifier })
  const now = Date.now()
  // Rows another start or a deleted account holds are passed over, so no two
  // of them ever wait for each other's.
  await db
    .deleteFrom('google_sign_ins')
    .where('id', 'in', eb =>
      eb
        .selectFrom('google_sign_ins')
        .select('id')
        .where('expires_at', '<=', new Date(now))
        .forUpdate()
        .skipLocked()
    )
    .execute()
  const requestId = makeId('googleSignIn')
  const expiresAt = now + GOOGLE_SIGN_IN_LIFETIME_MS
  await db
    .insertInto('google_sign_ins')
    .values({
      id: requestId,
      state_hash: hashToken(state),
      client_secret_hash: hashToken(clientSecret),
      code_verifier: codeVerifier,
      nonce,
      platform: asked.platform,
      return_scheme: asked.scheme ?? null,
      next_path: asked.next ?? null,
      return_code_hash: null,
      subject: null,
      email: null,
      name: null,
      returned_at: null,
      consumed_at: null,
      expires_at: new Date(expiresAt)
    })
    .execute()
  return { requestId, clientSecret, nonce, url, expiresAt }
}

const WAITING = [
  'id',
  'platform',
  'return_scheme as scheme',
  'code_verifier as codeVerifier',
  'nonce'
] as const

/** The attempt a `state` was made for, however old or used it is. */
export async function attemptOfState(
  db: Kysely<Database>,
  state: string
): Promise<WaitingAttempt | undefined> {
  return await db
    .selectFrom('google_sign_ins')
    .select(WAITING)
    .where('state_hash', '=', hashToken(state))
    .executeTakeFirst()
}

/** The attempt of a client that proves it started it, however old it is. */
export async function attemptOfClient(
  db: Kysely<Database>,
  requestId: string,
  clientSecret: string
): Promise<WaitingAttempt | undefined> {
  const row = await db
    .selectFrom('google_sign_ins')
    .select([...WAITING, 'client_secret_hash as secretHash'])
    .where('id', '=', requestId)
    .executeTakeFirst()
  if (row == null || !tokensMatch(row.secretHash, hashToken(clientSecret)))
    return undefined
  const { secretHash: _checked, ...attempt } = row
  return attempt
}

/**
 * Takes Google's one answer to an attempt. False when it has had one, or its
 * ten minutes are over: of two answers at once, one is taken.
 */
export async function takeAnswer(
  db: Kysely<Database>,
  id: string
): Promise<boolean> {
  const now = new Date()
  const row = await db
    .updateTable('google_sign_ins')
    .set({ returned_at: now })
    .where('id', '=', id)
    .where('returned_at', 'is', null)
    .where('expires_at', '>', now)
    .returning('id')
    .executeTakeFirst()
  return row != null
}

/**
 * Keeps what Google said on the attempt, and gives the code that whoever
 * came back from Google finishes with. Undefined when the attempt has gone.
 */
export async function keepAccount(
  db: Kysely<Database>,
  id: string,
  account: GoogleAccount
): Promise<string | undefined> {
  const code = makeToken()
  const row = await db
    .updateTable('google_sign_ins')
    .set({
      return_code_hash: hashToken(code),
      subject: account.subject,
      email: account.email,
      name: account.name ?? null
    })
    .where('id', '=', id)
    .returning('id')
    .executeTakeFirst()
  return row == null ? undefined : code
}

/**
 * The answered attempt that both secrets open: the client's, which only
 * whoever started it holds, and the return code, which only the browser that
 * came back from Google holds. Undefined for anything else, a spent or
 * expired attempt included.
 */
export async function returnedAttempt(
  db: Kysely<Database>,
  requestId: string,
  clientSecret: string,
  code: string
): Promise<ReturnedAttempt | undefined> {
  const row = await db
    .selectFrom('google_sign_ins')
    .select([
      'id',
      'platform',
      'client_secret_hash',
      'return_code_hash',
      'next_path',
      'subject',
      'email',
      'name'
    ])
    .where('id', '=', requestId)
    .where('consumed_at', 'is', null)
    .where('expires_at', '>', new Date())
    .executeTakeFirst()
  if (
    row?.return_code_hash == null ||
    row.subject == null ||
    row.email == null ||
    !tokensMatch(row.client_secret_hash, hashToken(clientSecret)) ||
    !tokensMatch(row.return_code_hash, hashToken(code))
  )
    return undefined
  return {
    id: row.id,
    platform: row.platform,
    next: row.next_path,
    account: {
      subject: row.subject,
      email: row.email,
      ...(row.name == null ? {} : { name: row.name })
    }
  }
}

/**
 * Spends an attempt in the transaction that signs somebody in with it. False
 * when it is spent, expired or deleted, and the sign-in must be undone.
 */
export async function spendAttempt(
  trx: Kysely<Database>,
  id: string
): Promise<boolean> {
  const now = new Date()
  const row = await trx
    .updateTable('google_sign_ins')
    .set({ consumed_at: now })
    .where('id', '=', id)
    .where('consumed_at', 'is', null)
    .where('expires_at', '>', now)
    .returning('id')
    .executeTakeFirst()
  return row != null
}
