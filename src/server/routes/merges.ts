import { asObject, asString } from 'cleaners'
import { type Request, Router } from 'express'
import type { Kysely } from 'kysely'

import { asAccountEmail } from '../../common/accountSettings'
import { forbidden, unauthorized } from '../../common/errors'
import {
  asMergeProof,
  mergeAccount,
  mergeCodeFor,
  provenAccount,
  unproven
} from '../account/mergeAccounts'
import { checkLimits, type LimitRule, recordAttempts } from '../auth/rateLimit'
import { isApiToken } from '../auth/sessions'
import type { Database } from '../db/database'
import type { MergedAccount } from '../email/sendMail'
import { addressOf } from '../invites/grants'
import { cleanBody } from '../jsonBody'
import { auditInTransaction } from '../middleware/withAudit'
import { requireActor } from '../middleware/withAuth'
import { withAsync } from '../middleware/withErrors'
import { mergeMembers } from '../people/memberMerges'

export interface MergeRouteOptions {
  /** Mails a merge code to the address of the account it would close. */
  sendMergeCode: (email: string, code: string) => Promise<void>
  /** Tells the owner of either account of a merge, at its address. */
  sendMerged: (email: string, account: MergedAccount) => Promise<void>
}

const asCodeRequest = asObject({ email: asAccountEmail })
const asMemberMerge = asObject({ keepUserId: asString, closeUserId: asString })

/** Codes asked for, by whoever asks and for each address. */
const codeRules = (caller: string, email: string): LimitRule[] => [
  { scope: 'mergeCode.caller', key: caller, limit: 10, windowSec: 900 },
  { scope: 'mergeCode.address', key: email, limit: 5, windowSec: 900 }
]

/**
 * Proofs that opened nothing. By address as well, across its codes: a code
 * dies after five wrong guesses, and another could be asked for.
 */
const proofRules = (caller: string, email?: string): LimitRule[] => [
  { scope: 'merge.caller', key: caller, limit: 10, windowSec: 900 },
  ...(email == null
    ? []
    : [{ scope: 'merge.address', key: email, limit: 10, windowSec: 900 }])
]

/**
 * Merging people. The person merges another account of theirs into the one
 * they are signed in to, showing that both are theirs with a full-access API
 * key of the other or a code mailed to its address. They do it signed in, with
 * a key holding `merge:write` or by confirming what Tess proposed, never
 * through a machine token. The owner of each account is told by mail, when the
 * node sends account mail.
 *
 * Two player records, which nobody signs in to, are merged by somebody who
 * speaks for both.
 */
export function mergeRoutes(
  db: Kysely<Database>,
  options: MergeRouteOptions
): Router {
  const router = Router()

  router.post(
    '/me/merges/codes',
    requireActor,
    withAsync(async (req, res) => {
      const caller = personOf(req)
      const { email } = cleanBody(asCodeRequest, req.body)
      const rules = codeRules(caller, email)
      await checkLimits(db, rules)
      await recordAttempts(db, rules)
      // Answered before the account is looked for, so neither the answer nor
      // how long it took says whether there is one.
      res.status(204).end()
      try {
        const code = await mergeCodeFor(db, email)
        if (code != null) await options.sendMergeCode(email, code)
      } catch (error) {
        console.error('a merge code was not sent', error)
      }
    })
  )

  router.post(
    '/me/merges',
    requireActor,
    withAsync(async (req, res) => {
      const caller = personOf(req)
      const proof = cleanBody(asMergeProof, req.body)
      const rules = proofRules(
        caller,
        'email' in proof ? proof.email : undefined
      )
      await checkLimits(db, rules)
      const proven = await provenAccount(db, proof)
      if (proven == null) {
        await recordAttempts(db, rules)
        throw unproven()
      }
      const by = 'apiKey' in proof ? 'apiKey' : 'emailCode'
      // Before the merge, which gives the caller the other's address as well.
      const owners: Array<[MergedAccount, string | undefined]> = [
        ['closed', await addressOf(db, proven.userId)],
        ['kept', await addressOf(db, caller)]
      ]
      await mergeAccount(db, proven, caller, async trx => {
        await auditInTransaction(trx, req, res.locals, {
          entityType: 'user',
          entityId: caller,
          after: { mergedFrom: proven.userId, by }
        })
        await auditInTransaction(trx, req, res.locals, {
          entityType: 'user',
          entityId: proven.userId,
          after: { mergedInto: caller, by }
        })
      })
      res.json({ userId: caller, mergedUserId: proven.userId })
      // The merge stands whether or not its notices go, and each goes whether
      // or not the other does.
      for (const [account, address] of owners)
        try {
          if (address != null) await options.sendMerged(address, account)
        } catch (error) {
          console.error('a merge notice was not sent', error)
        }
    })
  )

  router.post(
    '/member-merges',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      const { keepUserId, closeUserId } = cleanBody(asMemberMerge, req.body)
      await mergeMembers(db, actor, { keepUserId, closeUserId }, async trx => {
        await auditInTransaction(trx, req, res.locals, {
          entityType: 'user',
          entityId: keepUserId,
          after: { mergedFrom: closeUserId }
        })
        await auditInTransaction(trx, req, res.locals, {
          entityType: 'user',
          entityId: closeUserId,
          after: { mergedInto: keepUserId }
        })
      })
      res.json({ userId: keepUserId, mergedUserId: closeUserId })
    })
  )

  return router
}

/** The account that survives: the person's own, by session or by key. */
function personOf(req: Request): string {
  if (req.actor == null) throw unauthorized()
  if (isApiToken(req.actor)) throw forbidden('Sign in to merge your accounts')
  return req.actor.userId
}
