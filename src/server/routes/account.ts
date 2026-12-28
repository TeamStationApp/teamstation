import { asString } from 'cleaners'
import { type Request, Router } from 'express'
import { type Kysely, sql } from 'kysely'

import {
  type AccountSettings,
  asAccountEmailConfirmation,
  asAccountEmailRequest,
  asAccountNameBody,
  asAccountPasswordBody,
  asAccountPrimaryBody
} from '../../common/accountSettings'
import {
  ageBandOf,
  type AgeView,
  asMyAgeBody,
  outsideAppleRange
} from '../../common/age'
import {
  badRequest,
  conflict,
  forbidden,
  notFound,
  unauthorized,
  unavailable
} from '../../common/errors'
import { asUserId } from '../../common/userId'
import { deleteAccount } from '../account/deleteAccount'
import {
  confirmAccountEmail,
  requestAccountEmail,
  selectPrimaryEmail
} from '../account/emails'
import {
  confirmPasswordReset,
  requestPasswordReset
} from '../account/passwordReset'
import { requireSignedInNodeAdmin } from '../admin/nodeAdministration'
import { onePerson } from '../admin/people'
import {
  createPasswordRecord,
  matchingClientHash,
  passwordCandidates,
  passwordSalt,
  readPasswordRecord,
  sameCredential
} from '../auth/passwords'
import { checkLimits, type LimitRule, recordAttempts } from '../auth/rateLimit'
import { isApiToken, isMachine } from '../auth/sessions'
import { recheckDmsOf } from '../chat/dms'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { applyWaitingInvitations } from '../invites/personRequests'
import { cleanBody } from '../jsonBody'
import { imageUrl, PROFILE_SIZE } from '../media/imageUrls'
import {
  releasePictures,
  releaseReplacedPicture
} from '../media/republishImages'
import { spaceConfigured } from '../media/spacesHls'
import { deleteSpacePrefix } from '../media/spacesVideo'
import { setAudit } from '../middleware/withAudit'
import { requireActor } from '../middleware/withAuth'
import { withAsync } from '../middleware/withErrors'
import { notifyLiveGamesRenamed } from '../socket/gameChanges'
import {
  asPictureBody,
  type PictureStore,
  storePlayerAvatar
} from '../teams/storeTeamPictures'
import { gumboIdOf } from '../users/insertUser'
import { clearSessionCookie, secureCookieFor } from './auth'

export interface AccountOptions extends PictureStore {
  sendCode: (email: string, code: string) => Promise<void>
  /** The site's public address; over plain http:// a cleared cookie drops `Secure`. */
  publicUrl: string
}

export async function readAccount(
  db: Kysely<Database>,
  userId: string,
  options: PictureStore,
  /** What a closed account is: the session's own ended, or a 404. */
  closed: () => Error = unauthorized
): Promise<AccountSettings> {
  const user = await db
    .selectFrom('users')
    .selectAll()
    .where('id', '=', userId)
    .where('merged_into', 'is', null)
    .where('login_enabled', '=', true)
    .executeTakeFirst()
  if (user == null) throw closed()
  const emails = await db
    .selectFrom('user_emails')
    .select([
      'id',
      'email',
      'is_primary as isPrimary',
      sql<boolean>`verified_at is not null`.as('isVerified')
    ])
    .where('user_id', '=', userId)
    .orderBy('is_primary', 'desc')
    .orderBy('created_at')
    .orderBy('id')
    .execute()
  // A merge leaves a link on the row that made it, and it still signs in.
  const { userIds } = await onePerson(db, userId)
  const links = await db
    .selectFrom('google_links')
    .select(['id', 'email', 'created_at'])
    .where('user_id', 'in', userIds)
    .orderBy('created_at')
    .orderBy('id')
    .execute()
  return {
    user: {
      id: user.id,
      gumboId: await gumboIdOf(db, user.id),
      displayName: user.display_name,
      isAdmin: user.is_admin,
      email: emails[0]?.email,
      avatarUrl: imageUrl(options.space, user.avatar_path, PROFILE_SIZE)
    },
    hasPassword: user.password_hash != null && user.password_hash !== '',
    passwordNeedsUpgrade:
      user.password_hash != null &&
      user.password_hash !== '' &&
      readPasswordRecord(user.password_hash) == null,
    passwordParameters: (() => {
      const record = readPasswordRecord(user.password_hash)
      return record == null
        ? null
        : { client: record.client, server: record.server }
    })(),
    newPasswordSalt: passwordSalt(),
    emails,
    googleLinks: links.map(link => ({
      id: link.id,
      email: link.email,
      linkedAt: link.created_at.toISOString()
    }))
  }
}

/** Protect each short authorization/write phase; never hold this lock during hashing. */
async function lockAccount(
  db: Kysely<Database>,
  userId: string,
  closed: () => Error = unauthorized
): Promise<string | null> {
  const user = await db
    .selectFrom('users')
    .select('password_hash')
    .where('id', '=', userId)
    .where('merged_into', 'is', null)
    .where('login_enabled', '=', true)
    .forUpdate()
    .executeTakeFirst()
  if (user == null) throw closed()
  return user.password_hash
}

/**
 * The caller's own account, as they are answered it. Tess can never change a
 * password, so she is told whether there is one and nothing of how it is
 * kept.
 */
async function readOwnAccount(
  db: Kysely<Database>,
  req: Request,
  options: PictureStore
): Promise<
  Omit<AccountSettings, 'newPasswordSalt' | 'passwordParameters'> &
    Partial<AccountSettings>
> {
  const account = await readAccount(db, accountId(req), options)
  if (req.actor?.viaTess !== true) return account
  const { passwordParameters: _kept, newPasswordSalt: _new, ...told } = account
  return told
}

/** A person's age as they hold it (`GET /me/account/age`). */
async function readAge(
  db: Kysely<Database>,
  userId: string,
  now: Date
): Promise<AgeView> {
  const row = await db
    .selectFrom('users')
    .select([
      'birth_year',
      'birth_month',
      'is_adult',
      'age_source',
      'age_set_at'
    ])
    .where('id', '=', userId)
    .executeTakeFirstOrThrow()
  return {
    band: ageBandOf(
      {
        birthYear: row.birth_year,
        birthMonth: row.birth_month,
        isAdult: row.is_adult
      },
      now
    ),
    birthYear: row.birth_year,
    birthMonth: row.birth_month,
    isAdult: row.is_adult,
    ageSource: row.age_source,
    ageSetAt: row.age_set_at?.toISOString() ?? null
  }
}

/** The account its person manages, or Tess for them once they confirm. */
function accountId(req: Request): string {
  if (req.actor == null) throw unauthorized()
  if (isApiToken(req.actor)) throw forbidden('Sign in to manage your account')
  return req.actor.userId
}

/**
 * The account, for what its person does only themselves: their password,
 * their own age and deleting the account.
 */
function personId(req: Request): string {
  if (req.actor == null) throw unauthorized()
  if (isMachine(req.actor)) throw forbidden('Sign in to manage your account')
  return req.actor.userId
}

/**
 * The account a node administrator is changing from User Management: open,
 * not merged away and not deleted. Only an administrator signed in
 * themselves may, never a machine, Tess or an API key.
 */
export async function administeredId(
  db: Kysely<Database>,
  req: Request
): Promise<string> {
  if (req.actor == null) throw unauthorized()
  await requireSignedInNodeAdmin(
    db,
    req.actor,
    'Only a node administrator, signed in, can change another account'
  )
  const userId = cleanBody(asUserId, req.params.userId)
  const user = await db
    .selectFrom('users')
    .select('id')
    .where('id', '=', userId)
    .where('merged_into', 'is', null)
    .where('login_enabled', '=', true)
    .where('deleted_at', 'is', null)
    .executeTakeFirst()
  if (user == null) throw notFound()
  return userId
}

/**
 * Another person's account as their administrator reads it: everything the
 * person would see of their name, photo and addresses, and nothing of their
 * password.
 */
async function readAdministeredAccount(
  db: Kysely<Database>,
  userId: string,
  options: PictureStore
): Promise<AccountSettings> {
  // Closed since it was looked up: a 404, never the administrator's 401.
  const account = await readAccount(db, userId, options, notFound)
  return {
    user: account.user,
    hasPassword: false,
    passwordNeedsUpgrade: false,
    passwordParameters: null,
    newPasswordSalt: undefined,
    emails: account.emails,
    // How somebody else signs in is theirs to see and change.
    googleLinks: []
  }
}

async function limit(
  db: Kysely<Database>,
  userId: string,
  action: string,
  maximum: number,
  email?: string,
  windowSec = 900,
  cost = 1
): Promise<void> {
  const rules: LimitRule[] = [
    {
      scope: `account.${action}`,
      key: String(userId),
      limit: maximum,
      windowSec
    }
  ]
  if (email != null)
    rules.push({
      scope: 'account.emailAddress',
      key: email,
      limit: 5,
      windowSec: 900
    })
  await checkLimits(db, rules, cost)
  await recordAttempts(db, rules, cost)
}

/**
 * A signed-in person's own account, and never a machine token's. Tess may
 * read and change it for them, once they confirm (`accountId`), but not their
 * password or their own age, nor delete it (`personId`). A node
 * administrator's changes to somebody else's are for a person alone.
 */
export function accountRoutes(
  db: Kysely<Database>,
  options: AccountOptions
): Router {
  const router = Router()
  router.use('/me/account', requireActor)
  router.get(
    '/me/account',
    withAsync(async (req, res) => {
      res.json(await readOwnAccount(db, req, options))
    })
  )
  router.get(
    '/users/:userId/account',
    requireActor,
    withAsync(async (req, res) => {
      res.json(
        await readAdministeredAccount(
          db,
          await administeredId(db, req),
          options
        )
      )
    })
  )
  router.delete(
    '/me/account',
    withAsync(async (req, res) => {
      const userId = personId(req)
      // Read in the delete's own transaction, before the rows are emptied:
      // a public picture's name does not say whose it is.
      let pictures: string[] = []
      const emptied = await deleteAccount(db, userId, undefined, found => {
        pictures = found
      })
      setAudit(res.locals, { entityType: 'user', entityId: userId })
      clearSessionCookie(res, secureCookieFor(options.publicUrl))
      res.status(204).end()
      // Their own uploads only: a shared catalog picture lives elsewhere.
      // After the answer, which does not wait on storage: the account is gone
      // whatever storage says, and a slow Space must not make it look kept.
      if (spaceConfigured(options.space))
        removePictures(db, options.space, emptied, pictures).catch(
          () => undefined
        )
    })
  )
  // A person's own name and photo, and the same for a node administrator
  // changing somebody else's from User Management.
  const profiles: Array<
    [
      string,
      (req: Request) => Promise<string>,
      (userId: string, req: Request) => Promise<Partial<AccountSettings>>,
      // An account closed under the request: the person's own session
      // ended, or for an administrator, a person no longer there.
      () => Error
    ]
  > = [
    [
      '/me/account',
      async req => accountId(req),
      async (_userId, req) => await readOwnAccount(db, req, options),
      unauthorized
    ],
    [
      '/users/:userId/account',
      async req => await administeredId(db, req),
      async userId => await readAdministeredAccount(db, userId, options),
      notFound
    ]
  ]
  for (const [prefix, who, read, closed] of profiles) {
    router.put(
      `${prefix}/name`,
      requireActor,
      withAsync(async (req, res) => {
        const userId = await who(req)
        const { displayName } = cleanBody(asAccountNameBody, req.body)
        const [first, ...rest] = displayName.split(' ')
        await db.transaction().execute(async tx => {
          await lockAccount(tx, userId, closed)
          await tx
            .updateTable('users')
            .set({
              display_name: displayName,
              first_name: first,
              last_name: rest.length === 0 ? null : rest.join(' '),
              updated_at: new Date()
            })
            .where('id', '=', userId)
            .execute()
          // The games they are playing in are named again for their viewers.
          await notifyLiveGamesRenamed(tx, { users: [userId] })
        })
        setAudit(res.locals, { entityType: 'user', entityId: userId })
        res.json(await read(userId, req))
      })
    )
    router.put(
      `${prefix}/photo`,
      requireActor,
      withAsync(async (req, res) => {
        const userId = await who(req)
        const picture = asPictureBody({
          image: req.body?.image,
          source: 'upload'
        })
        await atomic(db, async tx => {
          await lockAccount(tx, userId, closed)
          // The person, or a node administrator for them, may replace it.
          await storePlayerAvatar(tx, options, userId, picture, true)
          await tx
            .updateTable('users')
            .set({ picture_catalog_id: null })
            .where('id', '=', userId)
            .execute()
        })
        setAudit(res.locals, { entityType: 'user', entityId: userId })
        res.json(await read(userId, req))
      })
    )
    router.delete(
      `${prefix}/photo`,
      requireActor,
      withAsync(async (req, res) => {
        const userId = await who(req)
        await atomic(db, async tx => {
          await lockAccount(tx, userId, closed)
          const before = await tx
            .selectFrom('users')
            .select('avatar_path')
            .where('id', '=', userId)
            .executeTakeFirst()
          await tx
            .updateTable('users')
            .set({
              picture_catalog_id: null,
              avatar_path: null,
              avatar_sha256: null,
              avatar_source: null,
              avatar_updated_at: new Date(),
              updated_at: new Date()
            })
            .where('id', '=', userId)
            .execute()
          await releaseReplacedPicture(tx, options.space, before?.avatar_path)
        })
        setAudit(res.locals, { entityType: 'user', entityId: userId })
        res.json(await read(userId, req))
      })
    )
  }
  router.get(
    '/me/account/age',
    withAsync(async (req, res) => {
      res.json(await readAge(db, personId(req), new Date()))
    })
  )
  /**
   * The person's first answer, and only that: once the account has an age of
   * any kind (a birth month, whoever set it, 18 or older, or an earlier
   * answer), it is 409 `ageSet`, and only a guardian or a site administrator
   * changes it (`PUT /people/:userId/age`). An answer under 13 stands.
   */
  router.put(
    '/me/account/age',
    withAsync(async (req, res) => {
      const userId = personId(req)
      const now = new Date()
      const body = cleanBody(raw => asMyAgeBody(raw, now), req.body)
      if (outsideAppleRange(body, now)) {
        throw badRequest('That age is outside the range Apple shared', {
          reason: 'outsideAppleRange'
        })
      }
      await db.transaction().execute(async tx => {
        const user = await tx
          .selectFrom('users')
          .select(['birth_year', 'birth_month', 'is_adult', 'age_set_at'])
          .where('id', '=', userId)
          .forUpdate()
          .executeTakeFirstOrThrow()
        if (
          user.birth_year != null ||
          user.birth_month != null ||
          user.is_adult ||
          user.age_set_at != null
        ) {
          throw conflict('Your age is already set', { reason: 'ageSet' })
        }
        await tx
          .updateTable('users')
          .set({
            ...(body.kind === 'month'
              ? { birth_year: body.year, birth_month: body.month }
              : { is_adult: true }),
            age_source: body.apple == null ? 'self' : 'apple',
            age_set_at: now,
            updated_at: now
          })
          .where('id', '=', userId)
          .execute()
        // In the same transaction, so the age and its effect land together:
        // a DM this age breaks closes, and what was said in it before is
        // hidden from the minor, before any session can read with the age.
        await recheckDmsOf(tx, userId, now)
      })
      const age = await readAge(db, userId, now)
      setAudit(res.locals, {
        entityType: 'age',
        entityId: userId,
        before: { band: 'unknown' },
        after: { band: age.band }
      })
      res.json(age)
    })
  )
  router.put(
    '/me/account/password',
    withAsync(async (req, res) => {
      const userId = personId(req)
      const body = cleanBody(asAccountPasswordBody, req.body)
      const invalidAuthorization = (): Error =>
        badRequest(
          body.reset == null
            ? 'Your current password is incorrect. You can reset it with an email code'
            : 'That code is incorrect or expired. Request a new code'
        )
      const authorization = await db.transaction().execute(async tx => {
        const held = await lockAccount(tx, userId)
        const record = readPasswordRecord(held)
        // The current password's canonical hash and, for a record not yet
        // marked canonical, the legacy hashes it may hold: each is a guess,
        // since a client could send hashes of different passwords.
        const candidates =
          body.currentClientHash == null
            ? []
            : passwordCandidates(
                body.currentClientHash,
                body.currentLegacyClientHashes,
                record?.client.normalized === true
              )
        // A guess at the current password is the one thing to hold down hard. An
        // email code has its own attempt count, and whoever forgot should get in.
        if (body.reset == null) {
          await limit(
            tx,
            userId,
            'passwordGuess',
            3,
            undefined,
            3600,
            Math.max(1, candidates.length)
          )
        } else await limit(tx, userId, 'password', 10)
        const allowed =
          body.reset == null ||
          (await confirmPasswordReset(tx, userId, held, body.reset, false))
        return { held, record, candidates, allowed }
      })
      if (!authorization.allowed) throw invalidAuthorization()
      const { held, record, candidates } = authorization
      if (
        body.reset == null &&
        held != null &&
        held !== '' &&
        (record == null ||
          body.currentClientHash == null ||
          (await matchingClientHash(candidates, held, userId)).found < 0)
      )
        throw invalidAuthorization()
      // Native work owns no database connection or row lock. The final phase
      // compares the exact credential and rechecks/consumes reset authorization.
      const replacement = await createPasswordRecord(
        body.clientHash,
        body.clientParameters,
        { accountId: userId }
      )
      const changed = await db.transaction().execute(async tx => {
        if (!sameCredential(await lockAccount(tx, userId), held))
          throw badRequest('Your password changed. Please try again')
        if (
          body.reset != null &&
          !(await confirmPasswordReset(tx, userId, held, body.reset))
        )
          return false
        await tx
          .updateTable('users')
          .set({
            password_hash: replacement,
            updated_at: new Date()
          })
          .where('id', '=', userId)
          .execute()
        return true
      })
      if (!changed) throw invalidAuthorization()
      setAudit(res.locals, { entityType: 'user', entityId: userId })
      res.json(await readAccount(db, userId, options))
    })
  )
  router.post(
    '/me/account/password/reset',
    withAsync(async (req, res) => {
      const userId = personId(req)
      const pending = await db.transaction().execute(async tx => {
        const held = await lockAccount(tx, userId)
        await limit(tx, userId, 'passwordReset', 5)
        return await requestPasswordReset(tx, userId, held)
      })
      try {
        await options.sendCode(pending.email, pending.code)
      } catch {
        await db
          .updateTable('email_codes')
          .set({ consumed_at: new Date() })
          .where('id', '=', pending.id)
          .execute()
        throw unavailable('The email could not be sent. Please try again')
      }
      res.status(202).json({ requestId: pending.id, email: pending.email })
    })
  )
  router.post(
    '/me/account/emails/request',
    withAsync(async (req, res) => {
      const userId = accountId(req)
      const body = cleanBody(asAccountEmailRequest, req.body)
      const pending = await db.transaction().execute(async tx => {
        await lockAccount(tx, userId)
        await limit(tx, userId, 'emailRequest', 10, body.email)
        return await requestAccountEmail(
          tx,
          userId,
          body.email,
          body.replaceEmailId
        )
      })
      try {
        await options.sendCode(body.email, pending.code)
      } catch {
        await db
          .updateTable('email_codes')
          .set({ consumed_at: new Date() })
          .where('id', '=', pending.id)
          .execute()
        throw unavailable('The email could not be sent. Please try again')
      }
      res.status(202).json({ requestId: pending.id })
    })
  )
  router.post(
    '/me/account/emails/confirm',
    withAsync(async (req, res) => {
      const userId = accountId(req)
      const body = cleanBody(asAccountEmailConfirmation, req.body)
      let accepted: boolean
      try {
        accepted = await db.transaction().execute(async tx => {
          await lockAccount(tx, userId)
          await limit(tx, userId, 'emailConfirm', 20)
          return await confirmAccountEmail(
            tx,
            userId,
            body.requestId,
            body.code
          )
        })
      } catch (error) {
        if ((error as { code?: string }).code === '23505')
          throw conflict('That email address belongs to another account')
        throw error
      }
      if (!accepted)
        throw badRequest(
          'That code is incorrect or expired. Request a new code'
        )
      // Whatever the new address was added to while nobody held it applies.
      await applyWaitingInvitations(db, userId)
      setAudit(res.locals, { entityType: 'user', entityId: userId })
      res.json(await readOwnAccount(db, req, options))
    })
  )
  router.put(
    '/me/account/emails/primary',
    withAsync(async (req, res) => {
      const userId = accountId(req)
      const body = cleanBody(asAccountPrimaryBody, req.body)
      await db.transaction().execute(async tx => {
        await lockAccount(tx, userId)
        await selectPrimaryEmail(tx, userId, body.emailId)
      })
      setAudit(res.locals, { entityType: 'user', entityId: userId })
      res.json(await readOwnAccount(db, req, options))
    })
  )
  // Whatever the server's Google settings are: one that no longer offers
  // Google keeps no link its owner cannot remove.
  router.delete(
    '/me/account/google/:linkId',
    withAsync(async (req, res) => {
      const userId = accountId(req)
      const linkId = cleanBody(asString, req.params.linkId)
      await db.transaction().execute(async tx => {
        const password = await lockAccount(tx, userId)
        await unlinkGoogle(tx, userId, linkId, password)
      })
      setAudit(res.locals, { entityType: 'user', entityId: userId })
      res.json(await readOwnAccount(db, req, options))
    })
  )
  return router
}

/**
 * Removes one of the person's Google links, whichever of their rows holds it,
 * while they have another way in: a password on the open account, whose row
 * the caller has locked, or a verified address on any row, since a merged
 * row's address still signs in and its password does not.
 */
async function unlinkGoogle(
  tx: Kysely<Database>,
  userId: string,
  linkId: string,
  password: string | null
): Promise<void> {
  const { userIds } = await onePerson(tx, userId)
  const link = await tx
    .selectFrom('google_links')
    .select('id')
    .where('id', '=', linkId)
    .where('user_id', 'in', userIds)
    .executeTakeFirst()
  if (link == null) throw notFound()
  if (password == null || password === '') {
    const verified = await tx
      .selectFrom('user_emails')
      .select('id')
      .where('user_id', 'in', userIds)
      .where('verified_at', 'is not', null)
      .limit(1)
      .executeTakeFirst()
    if (verified == null)
      throw conflict(
        'Set a password or verify an email address before unlinking Google'
      )
  }
  await tx.deleteFrom('google_links').where('id', '=', link.id).execute()
}

/**
 * Each account's own uploads, one at a time, saying which could not go: the
 * picture each row held, unless another row still names it, and everything
 * under the account's own prefix, where pictures were stored before names
 * were random.
 */
async function removePictures(
  db: Kysely<Database>,
  space: AccountOptions['space'],
  userIds: readonly string[],
  prefixes: readonly string[]
): Promise<void> {
  await releasePictures(db, space, prefixes, message => {
    console.error(`deleting picture: ${message}`)
  })
  for (const id of userIds)
    await deleteSpacePrefix(space, `images/user/${id}/`).catch(
      (error: unknown) => {
        console.error(`deleting pictures of ${id}: ${String(error)}`)
      }
    )
}
