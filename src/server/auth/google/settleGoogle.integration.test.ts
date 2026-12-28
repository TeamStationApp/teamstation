import { expect } from 'chai'
import { sql } from 'kysely'
import { after, before, beforeEach, describe, it } from 'mocha'

import { HttpError } from '../../../common/errors'
import { makeId } from '../../../common/ids'
import { userIdOfGumbo } from '../../../common/userId'
import {
  type AccountHarness,
  accountHarness
} from '../../../test/accountHarness'
import { insertFixtureUsers } from '../../../test/insertFixtureUsers'
import { deleteAccount } from '../../account/deleteAccount'
import { closeInto } from '../../admin/people'
import { atomic } from '../../db/atomic'
import { keepAccount, startAttempt, takeAnswer } from './attempts'
import type { GoogleAccount } from './provider'
import {
  GOOGLE_EXPIRED,
  GOOGLE_NOT_AVAILABLE,
  type GoogleSettled,
  type GoogleSettleOptions,
  settleGoogle
} from './settleGoogle'

describe('who a Google account signs in, against Postgres', function () {
  this.timeout(60000)
  let h: AccountHarness
  let nextId = 8000

  before(async () => {
    h = await accountHarness()
  })
  after(async () => {
    await h?.close()
  })
  beforeEach(async () => {
    await h.db.deleteFrom('google_sign_ins').execute()
  })

  /** A Google account nobody has used, on an address of its own. */
  const google = (over: Partial<GoogleAccount> = {}): GoogleAccount => {
    nextId += 1
    return {
      subject: `subject-${nextId}`,
      email: `person.${nextId}@example.test`,
      name: 'Ichiro Suzuki',
      ...over
    }
  }
  /** An account holding `email`, or none. */
  const person = async (
    email?: string,
    over: { birth_year?: number; birth_month?: number } & {
      login_enabled?: boolean
    } = {}
  ): Promise<string> => {
    nextId += 1
    const id = userIdOfGumbo(nextId)
    await insertFixtureUsers(h.db, {
      id: nextId,
      display_name: 'Ichiro Suzuki',
      login_enabled: true
    })
    if (Object.keys(over).length > 0)
      await h.db.updateTable('users').set(over).where('id', '=', id).execute()
    if (email != null)
      await h.db
        .insertInto('user_emails')
        .values({
          id: makeId('userEmail'),
          user_id: id,
          email,
          is_primary: true
        })
        .execute()
    return id
  }
  /** An attempt Google has answered with this account. */
  const answered = async (
    account: GoogleAccount
  ): Promise<{ id: string; account: GoogleAccount }> => {
    const { requestId } = await startAttempt(
      h.db,
      { platform: 'web' },
      async () => 'https://issuer.example.test/authorize'
    )
    await takeAnswer(h.db, requestId)
    await keepAccount(h.db, requestId, account)
    return { id: requestId, account }
  }
  const settle = async (
    account: GoogleAccount,
    options?: GoogleSettleOptions
  ): Promise<GoogleSettled> =>
    await settleGoogle(h.db, await answered(account), options)
  /** The account signed in, or nothing when a question was asked. */
  const who = (settled: GoogleSettled): string | undefined =>
    settled.status === 'signedIn' ? settled.userId : undefined
  const refusal = async (work: Promise<unknown>): Promise<string> => {
    try {
      await work
    } catch (error) {
      if (error instanceof HttpError) return `${error.status} ${error.message}`
      throw error
    }
    return 'settled'
  }
  const holder = async (subject: string): Promise<string | undefined> =>
    (
      await h.db
        .selectFrom('google_links')
        .select('user_id')
        .where('subject', '=', subject)
        .executeTakeFirst()
    )?.user_id
  const peopleOn = async (email: string): Promise<number> =>
    (
      await h.db
        .selectFrom('user_emails')
        .select('id')
        .where('email', '=', email)
        .execute()
    ).length
  /** Resolves once another transaction of this database waits for a lock. */
  const somebodyWaits = async (): Promise<void> => {
    const until = Date.now() + 10_000
    while (Date.now() < until) {
      const { rows } = await sql`select pid from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'`.execute(
        h.db
      )
      if (rows.length > 0) return
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    throw new Error('Nobody waited for a lock')
  }
  const DISABLED = '401 This account cannot sign in'

  it("makes one account with Google's name, and signs in to it from then on", async () => {
    const account = google()
    const first = await settle(account)
    expect(first).deep.include({ status: 'signedIn', createdAccount: true })
    const user = await h.db
      .selectFrom('users')
      .select(['display_name', 'login_enabled', 'onboarding_step'])
      .where('id', '=', who(first)!)
      .executeTakeFirstOrThrow()
    expect(user).deep.equals({
      display_name: 'Ichiro Suzuki',
      login_enabled: true,
      onboarding_step: 'name'
    })
    const moved = { ...account, email: `moved.${account.email}` }
    expect(await settle(moved)).deep.include({
      userId: who(first),
      createdAccount: false
    })
    expect(
      await h.db
        .selectFrom('google_links')
        .select('email')
        .where('subject', '=', account.subject)
        .execute()
    ).deep.equals([{ email: moved.email }])
    // The new address is noted on the link and given to nobody.
    expect(await peopleOn(moved.email)).equals(0)
  })

  it('names an account made without a name as an emailed code does', async () => {
    const settled = await settle(google({ name: undefined }))
    expect(
      await h.db
        .selectFrom('users')
        .select('display_name')
        .where('id', '=', who(settled)!)
        .executeTakeFirst()
    ).deep.equals({ display_name: 'New account' })
  })

  it('makes one account and one link of two first sign-ins at once', async () => {
    const account = google()
    const settled = await Promise.all([settle(account), settle(account)])
    expect(who(settled[0])).equals(who(settled[1]))
    expect(
      settled.filter(one => one.status === 'signedIn' && one.createdAccount)
    ).lengthOf(1)
    expect(await peopleOn(account.email)).equals(1)
  })

  it('asks first, spends nothing by it, then links, verifies and signs in', async () => {
    const account = google()
    const id = await person(account.email, { login_enabled: false })
    const attempt = await answered(account)
    for (let asked = 0; asked < 2; asked++)
      expect(await settleGoogle(h.db, attempt)).deep.equals({
        status: 'confirm',
        account: {
          userId: id,
          displayName: 'Ichiro Suzuki',
          email: account.email
        }
      })
    expect(await holder(account.subject)).equals(undefined)
    expect(who(await settleGoogle(h.db, attempt, { linkTo: id }))).equals(id)
    expect(await holder(account.subject)).equals(id)
    const kept = await h.db
      .selectFrom('users')
      .innerJoin('user_emails', 'user_emails.user_id', 'users.id')
      .select(['login_enabled', 'verified_at'])
      .where('users.id', '=', id)
      .executeTakeFirstOrThrow()
    expect(kept.login_enabled).equals(true)
    expect(kept.verified_at).not.equals(null)
    // The attempt is spent, and the account is linked: no question now.
    expect(await refusal(settleGoogle(h.db, attempt))).equals(
      `401 ${GOOGLE_EXPIRED}`
    )
    expect(who(await settle(account))).equals(id)
  })

  it('asks about the other account when the address moved in between', async () => {
    const account = google()
    const first = await person(account.email)
    const second = await person()
    const attempt = await answered(account)
    expect((await settleGoogle(h.db, attempt)).status).equals('confirm')
    await h.db
      .updateTable('user_emails')
      .set({ user_id: second })
      .where('email', '=', account.email)
      .execute()
    expect(await settleGoogle(h.db, attempt, { linkTo: first })).deep.include({
      status: 'confirm'
    })
    expect(await holder(account.subject)).equals(undefined)
    expect(who(await settleGoogle(h.db, attempt, { linkTo: second }))).equals(
      second
    )
  })

  it('refuses a disabled account, by its link and by its address', async () => {
    const byAddress = google()
    const byLink = google()
    const id = await person(byAddress.email)
    const linked = who(await settle(byLink))!
    await h.db
      .updateTable('users')
      .set({ disabled_at: new Date() })
      .where('id', 'in', [id, linked])
      .execute()
    expect(await refusal(settle(byAddress))).equals(DISABLED)
    expect(await refusal(settle(byLink))).equals(DISABLED)
  })

  it('makes and links nothing for somebody under 13, whose own link still signs in', async () => {
    const child = google()
    const id = await person(child.email)
    const young = { birth_year: new Date().getFullYear() - 5, birth_month: 1 }
    const attempt = await answered(child)
    expect((await settleGoogle(h.db, attempt)).status).equals('confirm')
    // The month is set between the question and the tap.
    await h.db.updateTable('users').set(young).where('id', '=', id).execute()
    const refused = `403 ${GOOGLE_NOT_AVAILABLE}`
    expect(await refusal(settleGoogle(h.db, attempt, { linkTo: id }))).equals(
      refused
    )
    expect(await refusal(settle(child))).equals(refused)
    const nobody = google()
    expect(await refusal(settle(nobody, { deviceUnder13: true }))).equals(
      refused
    )
    expect(await peopleOn(nobody.email)).equals(0)

    const linked = google()
    const own = who(await settle(linked))!
    await h.db.updateTable('users').set(young).where('id', '=', own).execute()
    expect(who(await settle(linked, { deviceUnder13: true }))).equals(own)
  })

  it('leaves no account and no link when it cannot finish', async () => {
    const nobody = google()
    const held = google()
    const id = await person(held.email)
    for (const [account, linkTo] of [
      [nobody, undefined],
      [held, id]
    ] as const) {
      const attempt = await answered(account)
      await h.db
        .updateTable('google_sign_ins')
        .set({ consumed_at: new Date() })
        .where('id', '=', attempt.id)
        .execute()
      expect(await refusal(settleGoogle(h.db, attempt, { linkTo }))).equals(
        `401 ${GOOGLE_EXPIRED}`
      )
      expect(await holder(account.subject)).equals(undefined)
    }
    expect(await peopleOn(nobody.email)).equals(0)
  })

  it('signs in to the kept account through a chain, follows a redirect, and gives an undone row back', async () => {
    const account = google()
    const closed = who(await settle(account))!
    const kept = await person()
    const last = await person()
    await closeInto(h.db, closed, kept)
    expect(who(await settle(account))).equals(kept)
    await closeInto(h.db, kept, last)
    expect(who(await settle(account))).equals(last)
    // The link never moved.
    expect(await holder(account.subject)).equals(closed)
    await h.db
      .updateTable('users')
      .set({ merged_into: null })
      .where('id', '=', closed)
      .execute()
    expect(who(await settle(account))).equals(closed)
  })

  it('waits for an unlinking, then asks to link again', async () => {
    const account = google()
    const id = who(await settle(account))!
    const attempt = await answered(account)
    let signingIn: Promise<GoogleSettled> | undefined
    await atomic(h.db, async trx => {
      await trx
        .selectFrom('users')
        .select('id')
        .where('id', '=', id)
        .forUpdate()
        .execute()
      signingIn = settleGoogle(h.db, attempt)
      await somebodyWaits()
      await trx.deleteFrom('google_links').where('user_id', '=', id).execute()
    })
    expect(await signingIn).deep.include({ status: 'confirm' })
  })

  it('waits for a deletion, then is refused as expired and makes no account', async () => {
    const account = google()
    const id = who(await settle(account))!
    const attempt = await answered(account)
    let signingIn: Promise<string> | undefined
    await atomic(h.db, async trx => {
      await trx
        .selectFrom('users')
        .select('id')
        .where('id', '=', id)
        .forUpdate()
        .execute()
      signingIn = refusal(settleGoogle(h.db, attempt))
      await somebodyWaits()
      await deleteAccount(trx, id)
    })
    expect(await signingIn).equals(`401 ${GOOGLE_EXPIRED}`)
    expect(await holder(account.subject)).equals(undefined)
    expect(await peopleOn(account.email)).equals(0)
  })
})
