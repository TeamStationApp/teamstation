import { asBoolean, asObject, asOptional, asString } from 'cleaners'
import { type Request, type Response, Router } from 'express'
import type { Kysely } from 'kysely'

import {
  asGoogleAppScheme,
  asGooglePlatform,
  asSession,
  type GooglePlatform
} from '../../common/api'
import {
  badRequest,
  forbidden,
  notFound,
  unauthorized,
  unavailable
} from '../../common/errors'
import { safeNext } from '../../common/signInReturn'
import { asUserId } from '../../common/userId'
import { primaryEmail } from '../auth/emails'
import {
  attemptOfClient,
  attemptOfState,
  keepAccount,
  returnedAttempt,
  startAttempt,
  takeAnswer,
  type WaitingAttempt
} from '../auth/google/attempts'
import {
  type GoogleProvider,
  googleProvider,
  GoogleSignInError
} from '../auth/google/provider'
import type { GoogleSignInSettings } from '../auth/google/settings'
import { GOOGLE_EXPIRED, settleGoogle } from '../auth/google/settleGoogle'
import { checkLimits, clientIp, recordAttempts } from '../auth/rateLimit'
import type { NewSession } from '../auth/sessions'
import { onboardingFor } from '../auth/settleAccount'
import type { Database } from '../db/database'
import { applyWaitingInvitations } from '../invites/personRequests'
import { cleanBody } from '../jsonBody'
import type { SpaceSettings } from '../media/spacesHls'
import { withAsync } from '../middleware/withErrors'
import { recordOutcome } from '../observability/outcomes'
import { gumboIdOf } from '../users/insertUser'
import {
  asDeviceModel,
  pictureFor,
  secureCookieFor,
  sessionOptionsFor,
  setSessionCookie
} from './auth'

export interface GoogleSignInOptions {
  /** Absent on a server without credentials, which answers 404 here. */
  settings?: GoogleSignInSettings
  publicUrl: string
  /** Signs the picture in the header. Absent until a Space is configured. */
  space?: SpaceSettings
}

/** Per client: a person needs one of each, and a club shares an address. */
const LIMITS = {
  start: { scope: 'google.start', limit: 50, windowSec: 3600 },
  return: { scope: 'google.return', limit: 50, windowSec: 3600 },
  finish: { scope: 'google.finish', limit: 100, windowSec: 3600 }
}

const asStartBody = asObject({
  platform: asGooglePlatform,
  /** The scheme only the asking build answers. Every app sends it. */
  scheme: asOptional(asGoogleAppScheme),
  next: asOptional(asString)
})

const asTokenBody = asObject({
  requestId: asString,
  clientSecret: asString,
  idToken: asString
})

const finishShape = {
  requestId: asString,
  clientSecret: asString,
  code: asString,
  /** The device's own age range says under 13. */
  deviceUnder13: asOptional(asBoolean, false),
  /** Set by a device signing itself in, and it is what it will be called. */
  deviceName: asOptional(asString),
  deviceModel: asOptional(asDeviceModel)
}
const asFinishBody = asObject(finishShape)
const asLinkBody = asObject({ ...finishShape, userId: asUserId })

/** Why a return carries no code. The address says this word and no more. */
type ReturnError = 'cancelled' | 'expired' | 'unverified' | 'failed'

/**
 * Signing in with Google.
 *
 * A client starts an attempt and keeps its secret; the person chooses an
 * account on Google's page, which comes back to `callback`; the server asks
 * Google who that is and sends the browser on with a one-time code; and the
 * client finishes with both. A sign-in somebody else started, or one that
 * came back to another browser, therefore ends nowhere. Android's own account
 * picker gives the app an ID token instead, which `token` trades for the same
 * code.
 */
export function googleSignInRoutes(
  db: Kysely<Database>,
  { settings, publicUrl, space }: GoogleSignInOptions
): Router {
  const router = Router()
  const provider =
    settings == null ? undefined : googleProvider({ settings, publicUrl })
  const secureCookie = secureCookieFor(publicUrl)

  /** Google's side, or a 404 on a server that offers it nowhere. */
  const offered = (): GoogleProvider => {
    if (
      settings == null ||
      provider == null ||
      !(settings.web || settings.ios || settings.android)
    )
      throw notFound()
    return provider
  }
  const requirePlatform = (platform: GooglePlatform): void => {
    if (settings?.[platform] !== true) throw notFound()
  }

  /** Charges the client one attempt, or refuses it. */
  const charge = async (
    req: Request,
    rule: (typeof LIMITS)[keyof typeof LIMITS]
  ): Promise<void> => {
    const ip = clientIp(req)
    if (ip == null) return
    const rules = [{ ...rule, key: ip }]
    await checkLimits(db, rules)
    await recordAttempts(db, rules)
  }

  router.use('/auth/google', (_req, res, next) => {
    res.set('cache-control', 'no-store')
    next()
  })

  router.post(
    '/auth/google/start',
    withAsync(async (req, res) => {
      const google = offered()
      const body = cleanBody(asStartBody, req.body)
      requirePlatform(body.platform)
      const isApp = body.platform !== 'web'
      if (isApp && body.scheme == null)
        throw badRequest('An app says which scheme it answers')
      await charge(req, LIMITS.start)
      try {
        res.json(
          await startAttempt(
            db,
            {
              platform: body.platform,
              scheme: isApp ? body.scheme : undefined,
              next: safeNext(body.next)
            },
            google.authorizationUrl
          )
        )
      } catch (error) {
        throw answerOf(error)
      }
    })
  )

  router.get(
    '/auth/google/callback',
    withAsync(async (req, res) => {
      const google = offered()
      await charge(req, LIMITS.return)
      const state = queryText(req, 'state')
      const attempt =
        state == null ? undefined : await attemptOfState(db, state)
      if (attempt != null) requirePlatform(attempt.platform)

      const answer = async (): Promise<Record<string, string>> => {
        const refused = (error: ReturnError): Record<string, string> => ({
          error
        })
        // Whatever Google said, its answer to this attempt is now used.
        if (attempt == null || !(await takeAnswer(db, attempt.id)))
          return refused('expired')
        if (queryText(req, 'error') === 'access_denied')
          return refused('cancelled')
        const googleCode = queryText(req, 'code')
        if (googleCode == null) return refused('failed')
        try {
          const account = await google.verifyIdToken(
            await google.exchangeCode(googleCode, attempt.codeVerifier),
            attempt.nonce
          )
          const code = await keepAccount(db, attempt.id, account)
          return code == null
            ? refused('expired')
            : { request: attempt.id, code }
        } catch (error) {
          if (!(error instanceof GoogleSignInError)) throw error
          // Which step failed: never a token, a code or an address.
          console.error(error.message)
          return refused(
            error.failure === 'unverified' ? 'unverified' : 'failed'
          )
        }
      }
      const query = new URLSearchParams(await answer()).toString()
      res.set('referrer-policy', 'no-referrer')
      res.redirect(302, `${returnAddress(publicUrl, attempt)}?${query}`)
    })
  )

  router.post(
    '/auth/google/token',
    withAsync(async (req, res) => {
      const google = offered()
      requirePlatform('android')
      const body = cleanBody(asTokenBody, req.body)
      await charge(req, LIMITS.return)
      const attempt = await attemptOfClient(
        db,
        body.requestId,
        body.clientSecret
      )
      if (
        attempt?.platform !== 'android' ||
        !(await takeAnswer(db, attempt.id))
      )
        throw unauthorized(GOOGLE_EXPIRED)
      try {
        const code = await keepAccount(
          db,
          attempt.id,
          await google.verifyIdToken(body.idToken, attempt.nonce)
        )
        if (code == null) throw unauthorized(GOOGLE_EXPIRED)
        res.json({ code })
      } catch (error) {
        throw answerOf(error)
      }
    })
  )

  /** Signs in with an answered attempt, or asks about the account it found. */
  const finish = async (
    req: Request,
    res: Response,
    body: ReturnType<typeof asFinishBody>,
    linkTo?: string
  ): Promise<void> => {
    await charge(req, LIMITS.finish)
    const attempt = await returnedAttempt(
      db,
      body.requestId,
      body.clientSecret,
      body.code
    )
    if (attempt == null) throw unauthorized(GOOGLE_EXPIRED)
    requirePlatform(attempt.platform)
    const settled = await settleGoogle(db, attempt, {
      linkTo,
      deviceUnder13: body.deviceUnder13,
      userAgent: req.header('user-agent'),
      session: sessionOptionsFor(body.deviceName, body.deviceModel)
    })
    if (settled.status === 'confirm') {
      res.json(settled)
      return
    }
    const { userId, session } = settled
    if (settled.createdAccount)
      await recordOutcome(
        db,
        req.header('x-teamstation-app'),
        { userId, isAdmin: false },
        'account_created'
      )
    // The address is proved now: whatever it was added to while nobody held
    // it applies at once.
    await applyWaitingInvitations(db, userId)
    const answer = await sessionAnswer(userId, session, attempt.next)
    setSessionCookie(res, session.token, session.expiresAt, secureCookie)
    res.json({ status: 'signedIn', session: answer })
  }

  /** What every other way of signing in answers. */
  const sessionAnswer = async (
    userId: string,
    session: NewSession,
    next: string | null
  ): Promise<ReturnType<typeof asSession>> => {
    const user = await db
      .selectFrom('users')
      .select(['id', 'display_name', 'is_admin'])
      .where('id', '=', userId)
      .executeTakeFirstOrThrow()
    return asSession({
      next: safeNext(next),
      token: session.token,
      expiresAt: session.expiresAt.toISOString(),
      user: {
        id: user.id,
        gumboId: await gumboIdOf(db, user.id),
        displayName: user.display_name,
        email: await primaryEmail(db, user.id),
        isAdmin: user.is_admin,
        avatarUrl: await pictureFor(db, space, user.id),
        onboarding: await onboardingFor(db, user.id)
      }
    })
  }

  router.post(
    '/auth/google/finish',
    withAsync(async (req, res) => {
      offered()
      await finish(req, res, cleanBody(asFinishBody, req.body))
    })
  )
  router.post(
    '/auth/google/link',
    withAsync(async (req, res) => {
      offered()
      const { userId, ...body } = cleanBody(asLinkBody, req.body)
      await finish(req, res, body, userId)
    })
  )

  return router
}

/**
 * Where a browser goes when Google is done: the page that asked, or the app
 * build that did. Only the attempt says which, never the request.
 */
function returnAddress(
  publicUrl: string,
  attempt: WaitingAttempt | undefined
): string {
  return attempt?.scheme == null
    ? `${publicUrl}/google-sign-in`
    : `${attempt.scheme}://google-sign-in`
}

/** One text value of the query; a repeated or nested one is none. */
function queryText(req: Request, name: string): string | undefined {
  const value = req.query[name]
  return typeof value === 'string' && value !== '' ? value : undefined
}

/** What a client is told of Google's failure; any other error is itself. */
function answerOf(error: unknown): unknown {
  if (!(error instanceof GoogleSignInError)) return error
  console.error(error.message)
  switch (error.failure) {
    case 'unavailable':
      return unavailable('Google could not be reached. Please try again')
    case 'unverified':
      return forbidden(
        "Google hasn't verified that account's email address. Use a sign-in code instead"
      )
    case 'invalid':
      return unauthorized('Google could not sign you in. Please try again')
  }
}
