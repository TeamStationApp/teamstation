import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'

import { userIdOfGumbo } from '../../common/userId'
import { withQueryReplies } from '../../test/queryReplies'
import { atomic } from '../db/atomic'
import * as users from '../users/insertUser'
import * as emails from './emails'
import { settleAccount } from './settleAccount'

const id = userIdOfGumbo(1)
const EMAIL = 'ichiro.suzuki@example.test'

describe('settling a proved address', () => {
  afterEach(() => {
    mock.restoreAll()
  })

  for (const loginEnabled of [true, false])
    it(`verifies the address of an account found, and turns on signing in only when it is off (${String(loginEnabled)})`, async () => {
      mock.method(emails, 'findUserByEmail', async () => ({
        id,
        displayName: 'Ichiro Suzuki',
        email: EMAIL,
        passwordHash: null,
        loginEnabled,
        isAdmin: false
      }))
      await withQueryReplies(
        [
          ['pg_advisory_xact_lock', []],
          ['select "disabled_at"', [{ disabled_at: null }]],
          ['update "user_emails"', []],
          ...(loginEnabled
            ? []
            : [['update "users" set "login_enabled"', []] as [string, []]])
        ],
        async db => {
          expect(await settleAccount(db, EMAIL)).deep.equals({
            userId: id,
            displayName: 'Ichiro Suzuki',
            createdAccount: false
          })
        }
      )
    })

  it("is undone with the caller's transaction, being part of it", async () => {
    mock.method(emails, 'findUserByEmail', async () => undefined)
    mock.method(emails, 'addEmail', async () => ({ added: true }))
    const made = mock.method(users, 'insertUser', async () => id)
    await withQueryReplies([['pg_advisory_xact_lock', []]], async db => {
      await atomic(db, async trx => {
        expect(
          (await settleAccount(trx, EMAIL, { displayName: 'Ichiro' }))
            .createdAccount
        ).equals(true)
        expect(made.mock.calls[0].arguments[0]).equals(trx)
      })
    })
  })
})
