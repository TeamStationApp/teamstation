import type { Request, RequestHandler } from 'express'
import type { Insertable, Kysely } from 'kysely'

import { makeId } from '../../common/ids'
import type { AuditLogTable, Database } from '../db/database'

/**
 * What a route says it changed. A route sets this on `res.locals` so the
 * middleware can record the entity without parsing the path.
 */
export interface AuditSubject {
  entityType?: string
  /** User ids arrive as numbers. The `entity_id` column is text. */
  entityId?: string | number
  before?: unknown
  after?: unknown
  /**
   * Who made the change, when that is not whoever the request came from: a
   * sign-in is made by the person signing in, whatever session or token was
   * sent along. The row then names no token and no API key.
   */
  actorUserId?: string
}

export function setAudit(
  locals: Record<string, unknown>,
  subject: AuditSubject
): void {
  locals.audit = subject
}

/**
 * Marks a write that changes nothing anyone would audit, such as a client's
 * log lines, so it does not add a row per post to the audit trail.
 */
export function skipAudit(locals: Record<string, unknown>): void {
  locals.skipAudit = true
}

const READ_ONLY = new Set(['GET', 'HEAD', 'OPTIONS'])

/** The audit row for a request and what it says it changed. */
function auditRow(
  req: Request,
  subject: AuditSubject
): Insertable<AuditLogTable> {
  const actor =
    subject.actorUserId == null
      ? {
          actor_user_id: req.actor?.userId ?? null,
          api_token_id: req.actor?.apiTokenId ?? null,
          user_api_key_id: req.actor?.apiKey?.id ?? null
        }
      : {
          actor_user_id: subject.actorUserId,
          api_token_id: null,
          user_api_key_id: null
        }
  return {
    id: makeId('audit'),
    ...actor,
    method: req.method,
    path: req.originalUrl.split('?')[0],
    entity_type: subject.entityType ?? null,
    entity_id: subject.entityId == null ? null : String(subject.entityId),
    before: subject.before ?? null,
    after: subject.after ?? null
  }
}

/**
 * Writes the request's audit row in the caller's transaction, for a change
 * that must be recorded whether or not the response is ever sent, and marks
 * the request so the middleware writes no second row.
 */
export async function auditInTransaction(
  tx: Kysely<Database>,
  req: Request,
  locals: Record<string, unknown>,
  subject: AuditSubject
): Promise<void> {
  await tx.insertInto('audit_log').values(auditRow(req, subject)).execute()
  locals.audited = true
}

/**
 * Writes one row for every write that succeeded. "Update anything through the
 * API" needs "see who changed it", and that is only true if the logging is not
 * left to each route to remember.
 *
 * It runs after the response, so a slow insert never delays the caller, and a
 * failed insert is logged rather than turned into a failed request — losing an
 * audit row is bad, but failing a write the user already saw succeed is worse.
 */
export function withAudit(db: Kysely<Database>): RequestHandler {
  return (req, res, next) => {
    if (READ_ONLY.has(req.method)) {
      next()
      return
    }

    res.on('finish', () => {
      if (
        res.statusCode >= 400 ||
        res.locals.skipAudit === true ||
        res.locals.audited === true
      )
        return
      const subject = (res.locals.audit ?? {}) as AuditSubject
      db.insertInto('audit_log')
        .values(auditRow(req, subject))
        .execute()
        .catch((error: unknown) => {
          console.error('audit log write failed', error)
        })
    })

    next()
  }
}
