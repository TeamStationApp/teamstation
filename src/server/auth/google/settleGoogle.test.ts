import { mock } from 'node:test'

import { expect } from 'chai'
import type { CompiledQuery } from 'kysely'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { HttpError } from '../../../common/errors'
import { userIdOfGumbo } from '../../../common/userId'
import { withQueryReplies } from '../../../test/queryReplies'
import * as people from '../../admin/people'
import * as emails from '../emails'
import * as sessions from '../sessions'
import * as accounts from '../settleAccount'
import * as attempts from './attempts'
import {
  GOOGLE_EXPIRED,
  GOOGLE_NOT_AVAILABLE,
  type GoogleSettled,
  type GoogleSettleOptions,
  settleGoogle
} from './settleGoogle'

const ichiro = userIdOfGumbo(1)
const other = userIdOfGumbo(2)
const made = userIdOfGumbo(3)
const attempt = {
  id: 'gsi_1',
  account: {
    subject: '100000000000000000001',
    email: 'ichiro.suzuki@example.test',
    name: 'Ichiro Suzuki'
  }
}
const session = {
  token: 'token',
  sessionId: 'ses_1',
  expiresAt: new Date('2027-01-01T00:00:00Z')
}
const found = (id: string): emails.FoundUser => ({
  id,
  displayName: 'Ichiro Suzuki',
  email: attempt.account.email,
  passwordHash: null,
  loginEnabled: true,
  isAdmin: false
})

describe('who a Google account signs in', () => {
  /** The link the subject has, at each read of it; the last one stays. */
  let links: Array<{ id: string; user_id: string } | undefined>
  /** Who the address finds, at each read. */
  let holders: Array<emails.FoundUser | undefined>
  let user: Record<string, unknown>
  let spent: boolean
  let created: boolean
  let writes: CompiledQuery[]

  const next = <T>(replies: T[]): T =>
    replies.length > 1 ? replies.shift()! : replies[0]

  beforeEach(() => {
    links = [undefined]
    holders = [undefined]
    user = {
      disabled_at: null,
      disabledAt: null,
      loginEnabled: true,
      birth_year: null,
      birth_month: null,
      is_adult: false
    }
    spent = true
    created = true
    writes = []
    mock.method(people, 'openRowOf', async (_db: unknown, id: string) => id)
    mock.method(emails, 'findUserByEmail', async () => next(holders))
    mock.method(sessions, 'createSession', async () => session)
    mock.method(attempts, 'spendAttempt', async () => spent)
    mock.method(accounts, 'settleAccount', async () => ({
      userId: made,
      displayName: 'Ichiro Suzuki',
      createdAccount: created
    }))
  })
  afterEach(() => {
    mock.restoreAll()
  })

  const settle = async (
    options?: GoogleSettleOptions
  ): Promise<GoogleSettled> => {
    let settled: GoogleSettled | undefined
    await withQueryReplies(
      query => {
        if (
          query.sql.startsWith('select') &&
          query.sql.includes('google_links')
        ) {
          const link = next(links)
          return link == null ? [] : [link]
        }
        if (query.sql.startsWith('select') && query.sql.includes('"users"'))
          return [user]
        if (/^(insert|update|delete)/.test(query.sql)) writes.push(query)
        return []
      },
      async db => {
        settled = await settleGoogle(db, attempt, options)
      }
    )
    return settled!
  }
  const refusal = async (options?: GoogleSettleOptions): Promise<string> => {
    try {
      await settle(options)
    } catch (error) {
      if (error instanceof HttpError) return `${error.status} ${error.message}`
      throw error
    }
    return 'settled'
  }
  const signedIn = (userId: string, createdAccount = false): GoogleSettled => ({
    status: 'signedIn',
    userId,
    createdAccount,
    session
  })
  const DISABLED = '401 This account cannot sign in'

  describe('linked already', () => {
    beforeEach(() => {
      links = [{ id: 'glk_1', user_id: ichiro }]
    })

    it('signs in at once, whatever its age, and notes the address and the use', async () => {
      user = {
        ...user,
        birth_year: new Date().getFullYear() - 5,
        birth_month: 1
      }
      expect(await settle({ deviceUnder13: true })).deep.equals(
        signedIn(ichiro)
      )
      expect(writes).lengthOf(1)
      expect(writes[0].sql).includes('update "google_links"')
      expect(writes[0].parameters).includes(attempt.account.email)
    })

    it('turns signing in on for an account that has never had it', async () => {
      user.loginEnabled = false
      expect(await settle()).deep.equals(signedIn(ichiro))
      expect(writes[0].sql).includes('update "users"')
    })

    it('refuses a disabled account and a chain that reaches no open one', async () => {
      user.disabledAt = new Date()
      expect(await refusal()).equals(DISABLED)
      mock.method(people, 'openRowOf', async () => undefined)
      expect(await refusal()).equals(DISABLED)
      expect(writes).deep.equals([])
    })

    it('follows a link to where a merge has just taken it', async () => {
      const chain = [ichiro, other]
      mock.method(people, 'openRowOf', async () => next(chain))
      expect(await settle()).deep.equals(signedIn(other))
    })

    it('gives up on a link that never settles', async () => {
      const chain = [ichiro, other, ichiro, other, ichiro, other]
      mock.method(people, 'openRowOf', async () => next(chain))
      expect(await refusal()).equals(DISABLED)
    })

    it('asks again when the link was removed while it waited', async () => {
      links = [{ id: 'glk_1', user_id: ichiro }, undefined]
      holders = [found(ichiro)]
      expect((await settle()).status).equals('confirm')
    })

    it('is undone when the attempt is spent by then', async () => {
      spent = false
      expect(await refusal()).equals(`401 ${GOOGLE_EXPIRED}`)
    })
  })

  describe('on an address an account holds', () => {
    beforeEach(() => {
      holders = [found(ichiro)]
    })
    const confirm = (userId: string): GoogleSettled => ({
      status: 'confirm',
      account: {
        userId,
        displayName: 'Ichiro Suzuki',
        email: attempt.account.email
      }
    })

    it('names the account and writes nothing until it is tapped', async () => {
      spent = false
      expect(await settle()).deep.equals(confirm(ichiro))
      expect(writes).deep.equals([])
    })

    it('links the account that was shown', async () => {
      expect(await settle({ linkTo: ichiro })).deep.equals(signedIn(ichiro))
      expect(writes).lengthOf(1)
      expect(writes[0].sql).includes('insert into "google_links"')
      expect(writes[0].parameters).includes(ichiro)
    })

    it('asks again when the address is on another account by then', async () => {
      expect(await settle({ linkTo: other })).deep.equals(confirm(ichiro))
      // Moved while the first account's row was waited for.
      holders = [found(ichiro), found(other)]
      expect(await settle({ linkTo: ichiro })).deep.equals(confirm(other))
      expect(writes).deep.equals([])
    })

    it('refuses a disabled account, and one under 13 by its month or the device, before and after the tap', async () => {
      for (const linkTo of [undefined, ichiro]) {
        expect(await refusal({ linkTo, deviceUnder13: true })).equals(
          `403 ${GOOGLE_NOT_AVAILABLE}`
        )
        const child = { ...user, birth_year: new Date().getFullYear() - 5 }
        const before = user
        user = { ...child, birth_month: 1 }
        expect(await refusal({ linkTo })).equals(`403 ${GOOGLE_NOT_AVAILABLE}`)
        user = { ...before, disabled_at: new Date() }
        expect(await refusal({ linkTo })).equals(DISABLED)
        user = before
      }
      expect(writes).deep.equals([])
      expect(GOOGLE_NOT_AVAILABLE).not.match(/13|age|old|young/i)
    })
  })

  describe('matching nobody', () => {
    it("makes an account with Google's name and links it", async () => {
      expect(await settle()).deep.equals(signedIn(made, true))
      const settled = accounts.settleAccount as unknown as {
        mock: { calls: Array<{ arguments: unknown[] }> }
      }
      expect(settled.mock.calls[0].arguments.slice(1)).deep.equals([
        attempt.account.email,
        { displayName: 'Ichiro Suzuki' }
      ])
      expect(writes).lengthOf(1)
      expect(writes[0].parameters).includes(made)
    })

    it('makes none for a device under 13', async () => {
      expect(await refusal({ deviceUnder13: true })).equals(
        `403 ${GOOGLE_NOT_AVAILABLE}`
      )
    })

    it('links nobody who got the address meanwhile, unasked', async () => {
      created = false
      expect(await refusal()).match(/^503 /)
      expect(writes).deep.equals([])
    })
  })
})
