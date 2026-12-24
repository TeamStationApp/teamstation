import { type Kysely, sql } from 'kysely'

import { makeId } from '../../common/ids'
import type { Database } from '../db/database'
import { hashEmailCode, makeEmailCode, makeToken, tokensMatch } from './tokens'

/** How long a code lasts, unless its caller says otherwise. */
const CODE_MINUTES = 10
const MAX_ATTEMPTS = 5

/** `merge` closes the account the address signs in to into another. */
export type CodePurpose = 'login' | 'verify' | 'reset' | 'merge'

/**
 * Issues a code and returns it to the caller to deliver. Any earlier unused
 * code for the same address and purpose is consumed first, so only the newest
 * one works and a stream of requests cannot widen the guessing window.
 *
 * A name typed at sign-up stays on a code only while it is pending: the same
 * update forgets it on the codes it spends, and on every expired code that
 * still holds one, whoever asked for it.
 */
export interface SignInRequest {
  /** Names the row, and is what the client that asked waits on. */
  id: string
  code: string
  /** The link's secret. Hashed in the database; shown once, in the e-mail. */
  token: string
  /** Held by the client that asked, so it can finish a sign-in done elsewhere. */
  clientSecret: string
  expiresAt: Date
}

export type SignInOrigin = 'web' | 'ios' | 'android'

/** One of the three places a sign-in can start. */
export function asSignInOrigin(raw: unknown): SignInOrigin {
  if (raw === 'ios' || raw === 'android' || raw === 'web') return raw
  throw new TypeError('Expected web, ios or android')
}

export async function createEmailCode(
  db: Kysely<Database>,
  email: string,
  purpose: CodePurpose,
  options: {
    /** How many minutes the code lasts: 10 unless given. */
    minutes?: number
    origin?: SignInOrigin
    next?: string | null
    /**
     * The link host of the app that asked, which the e-mail's link names so
     * the app opens it. Checked against the server's configured apps first.
     */
    appOrigin?: string | null
    /**
     * An invite this sign-in carries, which is what lets it make an account.
     * Whichever door the person comes back through finds it on the row.
     */
    inviteId?: string | null
    /** What an account made by that invite will be called. */
    displayName?: string | null
  } = {}
): Promise<SignInRequest> {
  const normalised = email.trim().toLowerCase()
  const now = new Date()

  // One update: this address's pending codes (by `email_codes_email`) are
  // spent, and expired ones still holding a name (by
  // `email_codes_named_expiry`) only forget it.
  const thisAddress = sql<boolean>`lower(email) = ${normalised} and purpose = ${purpose}`
  await db
    .updateTable('email_codes')
    .set({
      consumed_at: sql<Date | null>`case when ${thisAddress} then coalesce(consumed_at, ${now}::timestamptz) else consumed_at end`,
      display_name: null
    })
    .where(eb =>
      eb.or([
        eb.and([thisAddress, eb('consumed_at', 'is', null)]),
        eb.and([
          eb('expires_at', '<=', now),
          eb('display_name', 'is not', null)
        ])
      ])
    )
    .execute()

  const id = makeId('emailCode')
  const code = makeEmailCode()
  // The link and the code are the same sign-in: both live on this row, and
  // whichever arrives first consumes it.
  const token = makeToken()
  const clientSecret = makeToken()
  const minutes = options.minutes ?? CODE_MINUTES
  const expiresAt = new Date(now.getTime() + minutes * 60 * 1000)
  await db
    .insertInto('email_codes')
    .values({
      id,
      email: normalised,
      code_hash: hashEmailCode(code),
      token_hash: hashEmailCode(token),
      client_secret_hash: hashEmailCode(clientSecret),
      origin: options.origin ?? 'web',
      next_path: options.next ?? null,
      app_origin: options.appOrigin ?? null,
      invite_id: options.inviteId ?? null,
      display_name: options.displayName ?? null,
      purpose,
      expires_at: expiresAt
    })
    .execute()

  return { id, code, token, clientSecret, expiresAt }
}

/**
 * The address in the e-mail.
 *
 * Always an ordinary `https://` link on our own domain, never a scheme of our
 * own: mail clients hide or strip what they do not know, and a link that
 * cannot open on a laptop is a dead end. With the app installed the operating
 * system hands this same address to it; without, it opens the browser, which
 * is the right answer in both cases.
 *
 * A sign-in asked for in an app goes to that app's own link host, which its
 * operating system has verified, with the issuing server named in `server`:
 * the app spends the token against its own server, and the link host sends a
 * browser that has no app to `server`'s web sign-in.
 */
export function signInLink(
  publicUrl: string | undefined,
  token: string,
  appOrigin: string | null = null,
  browserOnly = false
): string {
  const base = (publicUrl ?? '').replace(/\/$/, '')
  if (appOrigin == null)
    return `${base}/${browserOnly ? 'signin-browser' : 'signin'}/${token}`
  return `${appOrigin}/signin/${token}?server=${encodeURIComponent(base)}`
}

export interface LinkClaim {
  /** The code's row, whose typed name the sign-in forgets once settled. */
  codeId: string
  email: string
  next: string | null
  origin: SignInOrigin
  /** Set when this sign-in was asked for from an invite. */
  inviteId: string | null
  displayName: string | null
}

/**
 * Spend the link, and the code with it.
 *
 * A `GET` never reaches this: the address in the e-mail loads the app, which
 * asks for this once it is running. That is what keeps a mail
 * scanner — which follows links and runs no scripts — from burning a sign-in
 * before it is read.
 */
export async function claimSignInLink(
  db: Kysely<Database>,
  token: string,
  { asker }: { asker?: string } = {}
): Promise<LinkClaim | null> {
  // One statement, so whichever claim updates the row spent the link: two
  // racing — two tabs, or a link and its code — cannot both find it unspent.
  // It also finishes the sign-in the asking client is polling for, unless the
  // spender is that client: `asker` is the request it is waiting on, and when
  // that is this link's, it already has its session from this claim, and its
  // poll must not get a second one.
  const now = new Date()
  const approvedAt =
    asker == null
      ? now
      : sql<Date | null>`case when id = ${asker} then null else ${now}::timestamptz end`
  const row = await db
    .updateTable('email_codes')
    .set({ consumed_at: now, approved_at: approvedAt })
    .where('token_hash', '=', hashEmailCode(token.trim()))
    .where('purpose', '=', 'login')
    .where('consumed_at', 'is', null)
    .where('expires_at', '>', now)
    .returning([
      'id',
      'email',
      'next_path',
      'origin',
      'invite_id',
      'display_name'
    ])
    .executeTakeFirst()
  if (row == null) return null

  return {
    codeId: row.id,
    email: row.email,
    next: row.next_path,
    origin: row.origin,
    inviteId: row.invite_id,
    displayName: row.display_name
  }
}

/**
 * What the client that asked for the sign-in is waiting on.
 *
 * It polls with a secret only it holds, so a link opened on a laptop finishes
 * the sign-in the phone is still waiting for — and nobody else can ask on its
 * behalf.
 */
export async function claimApprovedRequest(
  db: Kysely<Database>,
  id: string,
  clientSecret: string
): Promise<{
  codeId: string
  email: string
  next: string | null
  inviteId: string | null
  displayName: string | null
} | null> {
  const row = await db
    .selectFrom('email_codes')
    .select([
      'id',
      'email',
      'approved_at',
      'client_secret_hash',
      'next_path',
      'invite_id',
      'display_name'
    ])
    .where('id', '=', id)
    .where('expires_at', '>', new Date())
    .executeTakeFirst()
  if (row?.approved_at == null) return null
  if (row.client_secret_hash == null) return null
  if (!tokensMatch(row.client_secret_hash, hashEmailCode(clientSecret))) {
    return null
  }
  return {
    codeId: row.id,
    email: row.email,
    next: row.next_path,
    inviteId: row.invite_id,
    displayName: row.display_name
  }
}

/** What a spent code carried, beyond the fact that it was right. */
export interface CodeClaim {
  /** The code's row, whose typed name the sign-in forgets once settled. */
  codeId: string
  inviteId: string | null
  displayName: string | null
}

/**
 * Checks a code and consumes it on success: `checkEmailCode`, then
 * `spendEmailCode`. Returns null for expired, consumed, exhausted and wrong
 * alike, and on success whatever the sign-in was asked for with.
 */
export async function verifyEmailCode(
  db: Kysely<Database>,
  email: string,
  purpose: CodePurpose,
  code: string
): Promise<CodeClaim | null> {
  const claim = await checkEmailCode(db, email, purpose, code)
  // The link spends this same row, so the code is only good if this is the
  // write that spent it.
  if (claim == null || !(await spendEmailCode(db, claim.codeId))) return null
  return claim
}

/**
 * Whether a code is right, without consuming it. A wrong guess counts against
 * the code, and the code dies after five, so a six-digit secret cannot be
 * walked through.
 */
export async function checkEmailCode(
  db: Kysely<Database>,
  email: string,
  purpose: CodePurpose,
  code: string
): Promise<CodeClaim | null> {
  const normalised = email.trim().toLowerCase()
  const now = new Date()

  const row = await db
    .selectFrom('email_codes')
    .select([
      'id',
      'code_hash',
      'attempts',
      'expires_at',
      'invite_id',
      'display_name'
    ])
    .where(sql<string>`lower(email)`, '=', normalised)
    .where('purpose', '=', purpose)
    .where('consumed_at', 'is', null)
    .orderBy('created_at', 'desc')
    .executeTakeFirst()

  if (row == null) return null
  if (new Date(row.expires_at).getTime() <= now.getTime()) return null
  if (row.attempts >= MAX_ATTEMPTS) return null

  if (row.code_hash !== hashEmailCode(code.trim())) {
    // Counted in the database, so wrong guesses sent together each count.
    await db
      .updateTable('email_codes')
      .set(eb => ({ attempts: eb('attempts', '+', 1) }))
      .where('id', '=', row.id)
      .execute()
    return null
  }

  return {
    codeId: row.id,
    inviteId: row.invite_id,
    displayName: row.display_name
  }
}

/**
 * Consumes a code `checkEmailCode` found right. False when something else
 * consumed it first, or it expired or ran out of guesses meanwhile.
 */
export async function spendEmailCode(
  db: Kysely<Database>,
  codeId: string
): Promise<boolean> {
  const now = new Date()
  const spent = await db
    .updateTable('email_codes')
    .set({ consumed_at: now, approved_at: now })
    .where('id', '=', codeId)
    .where('consumed_at', 'is', null)
    .where('expires_at', '>', now)
    .where('attempts', '<', MAX_ATTEMPTS)
    .executeTakeFirst()
  return spent.numUpdatedRows > BigInt(0)
}

/**
 * Forget the name typed at sign-up once the account it names is settled: it
 * lives on `users` from then on, and a spent code keeps nothing of it.
 */
export async function forgetTypedName(
  db: Kysely<Database>,
  codeId: string
): Promise<void> {
  await db
    .updateTable('email_codes')
    .set({ display_name: null })
    .where('id', '=', codeId)
    .where('display_name', 'is not', null)
    .execute()
}
