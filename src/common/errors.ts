import { asObject, asOptional, asString, asUnknown, uncleaner } from 'cleaners'

import { asLiteral } from './asLiteral'

/**
 * Every failure this API returns uses one shape, so a client never has to
 * guess. The `code` is what callers branch on; the `message` is for people,
 * and is safe to show. `details` carries field-level problems when a cleaner
 * rejects a request body, and is absent otherwise.
 */
export const asErrorCode = asLiteral(
  /**
   * The request never left the device. Not a server answer at all — no server
   * can send this — but it travels as one so a caller has a single shape to
   * branch on rather than a status number and a bare TypeError.
   */
  'offline',
  'badRequest',
  'unauthorized',
  'forbidden',
  'notFound',
  'conflict',
  /**
   * What was asked for existed and has been ended for good: a camera whose
   * stream somebody ended. Asking again will not bring it back.
   */
  'gone',
  'tooLarge',
  'unsupportedMedia',
  'rateLimited',
  /**
   * The caller is signed in and a member of no team in this answer: the part
   * asked for is for members. A 403 rather than a 404, because the
   * non-member view of the team and the game already showed they are there.
   */
  'membersOnly',
  'internal',
  /** A service the answer depends on is away for now; ask again later. */
  'unavailable',
  'invalidLocation',
  /**
   * An `Idempotency-Key` already sent with a different request: not a
   * refusal of the change, which may well have landed under that key.
   */
  'idempotencyKeyReused',
  /**
   * A read asked of the device's stored copy alone, which has none: the
   * server is asked behind it. Like `offline`, no server sends this.
   */
  'notStored'
)
export type ErrorCode = ReturnType<typeof asErrorCode>

export const asApiError = asObject({
  code: asErrorCode,
  message: asString,
  details: asOptional(asUnknown)
})

/**
 * Written out rather than taken from `ReturnType<typeof asApiError>`, which is
 * the usual idiom here. `asOptional` leaves `details` a required key whose
 * value may be undefined, so that derived type cannot describe the body we
 * actually send — one where the key is absent, because `JSON.stringify` drops
 * an undefined value anyway. The cleaner still validates anything incoming.
 */
export interface ApiError {
  code: ErrorCode
  message: string
  details?: unknown
}

export const wasApiError = uncleaner(asApiError)

/** The HTTP status each code answers with. */
export const errorStatus: Record<ErrorCode, number> = {
  // 0, the way a browser reports a request that never got a response.
  offline: 0,
  badRequest: 400,
  unauthorized: 401,
  forbidden: 403,
  notFound: 404,
  conflict: 409,
  gone: 410,
  tooLarge: 413,
  unsupportedMedia: 415,
  rateLimited: 429,
  membersOnly: 403,
  internal: 500,
  unavailable: 503,
  invalidLocation: 422,
  idempotencyKeyReused: 409,
  notStored: 503
}

/**
 * Thrown anywhere in the server; the error middleware turns it into the shape
 * above. Anything else that escapes becomes `internal` with its message
 * withheld, because an unplanned error's text is not fit to show a user.
 */
export class HttpError extends Error {
  readonly code: ErrorCode
  readonly details: unknown

  constructor(code: ErrorCode, message: string, details?: unknown) {
    super(message)
    this.name = 'HttpError'
    this.code = code
    this.details = details
  }

  get status(): number {
    return errorStatus[this.code]
  }

  toApiError(): ApiError {
    return this.details === undefined
      ? { code: this.code, message: this.message }
      : { code: this.code, message: this.message, details: this.details }
  }
}

export const badRequest = (message: string, details?: unknown): HttpError =>
  new HttpError('badRequest', message, details)

export const unauthorized = (message = 'Sign in to continue'): HttpError =>
  new HttpError('unauthorized', message)

/**
 * Used for anything the signed-in user may not see. It is deliberately the
 * same message as `notFound` at the route level for private resources, so a
 * stranger cannot learn that a team or a video exists by probing.
 */
export const forbidden = (
  message = 'Not found',
  details?: unknown
): HttpError => new HttpError('forbidden', message, details)

/**
 * This build of the app is older than the server reads: an `unavailable`
 * whose details name the reason. A build that predates the reason reads a
 * 503 as a save to try again, so it keeps what it has not saved and shows
 * the message, where a refusal it took as final would throw that away.
 */
export const updateRequired = (message: string): HttpError =>
  new HttpError('unavailable', message, { reason: 'updateRequired' })

/**
 * A replay of a game's stored actions refused to a build whose fold is older
 * than the game needs: an `unavailable` whose reason is not `updateRequired`,
 * so an older build that reads a game in the background (its offline set)
 * fails that one read and keeps the rest of the app, with no update notice.
 * Its saves still get `updateRequired`.
 */
export const replayOutdated = (message: string): HttpError =>
  new HttpError('unavailable', message, { reason: 'replayOutdated' })

/** A chat refusal for somebody who has given no age (`ageRequired`). */
export function isAgeRequired(error: unknown): boolean {
  if (!(error instanceof HttpError) || error.code !== 'forbidden') return false
  const details = error.details
  return (
    details != null &&
    typeof details === 'object' &&
    (details as { reason?: unknown }).reason === 'ageRequired'
  )
}

/** A first answer refused because the account already has an age (`ageSet`). */
export function isAgeSet(error: unknown): boolean {
  if (!(error instanceof HttpError) || error.code !== 'conflict') return false
  const details = error.details
  return (
    details != null &&
    typeof details === 'object' &&
    (details as { reason?: unknown }).reason === 'ageSet'
  )
}

/** A refusal `updateRequired` made. */
export function isUpdateRequired(error: unknown): boolean {
  if (!(error instanceof HttpError)) return false
  const details = error.details
  return (
    details != null &&
    typeof details === 'object' &&
    (details as { reason?: unknown }).reason === 'updateRequired'
  )
}

/** The codes a request may get now and not on its next try. */
const TRANSIENT_CODES: ReadonlySet<ErrorCode> = new Set([
  'offline',
  'rateLimited',
  'internal',
  'unavailable'
])

/**
 * A failure that asking again may mend: no signal, a busy server, too many
 * requests, or an answer that was not the API's. A refusal that names its
 * `reason` (`updateRequired`, `replayOutdated`) is not one: the same build
 * would get the same answer.
 */
export function isTransient(error: unknown): boolean {
  if (!(error instanceof HttpError) || !TRANSIENT_CODES.has(error.code))
    return false
  const details = error.details
  return (
    details == null ||
    typeof details !== 'object' ||
    (details as { reason?: unknown }).reason == null
  )
}

/**
 * The server understood the request and said no (400 to 499), which it would
 * say again. Too many requests is not a no: it is asked again later.
 */
export function isRefusal(error: unknown): boolean {
  return (
    error instanceof HttpError &&
    error.code !== 'rateLimited' &&
    error.status >= 400 &&
    error.status < 500
  )
}

export const notFound = (message = 'Not found'): HttpError =>
  new HttpError('notFound', message)

export const conflict = (message: string, details?: unknown): HttpError =>
  new HttpError('conflict', message, details)

/** Ended for good: asking again will not bring it back. */
export const gone = (message: string): HttpError =>
  new HttpError('gone', message)

/**
 * Too many attempts. `retryAfterSec` is carried in `details` so a client can
 * say how long rather than asking the person to guess.
 */
export const rateLimited = (
  message: string,
  retryAfterSec: number
): HttpError => new HttpError('rateLimited', message, { retryAfterSec })

/**
 * What somebody signed in who is not a member is told for the parts of a
 * team kept for members: figures, the box score and the video itself.
 */
export const membersOnly = (): HttpError =>
  new HttpError(
    'membersOnly',
    'You need to be a member of one of the teams to see this.'
  )

/** A body, or a part of one, heavier than this route takes. */
export const tooLarge = (message: string): HttpError =>
  new HttpError('tooLarge', message)

/** A body of a kind this route cannot read. */
export const unsupportedMedia = (message: string): HttpError =>
  new HttpError('unsupportedMedia', message)

/** Something the answer needs is away for now, and will be back. */
export const unavailable = (message: string): HttpError =>
  new HttpError('unavailable', message)
export const invalidLocation = (message: string): HttpError =>
  new HttpError('invalidLocation', message)

/** Turns anything at all into the one shape, without leaking internals. */
export function toApiError(error: unknown): ApiError {
  if (error instanceof HttpError) return error.toApiError()
  return { code: 'internal', message: 'Something went wrong' }
}
