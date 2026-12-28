import { expect } from 'chai'
import type { CompiledQuery } from 'kysely'
import { describe, it } from 'mocha'

import { withQueryReplies } from '../../../test/queryReplies'
import { hashToken } from '../tokens'
import {
  attemptOfClient,
  attemptOfState,
  GOOGLE_SIGN_IN_LIFETIME_MS,
  keepAccount,
  returnedAttempt,
  spendAttempt,
  startAttempt,
  takeAnswer
} from './attempts'

const account = {
  subject: '100000000000000000001',
  email: 'ichiro.suzuki@example.test',
  name: 'Ichiro Suzuki'
}
const waiting = {
  id: 'gsi_1',
  platform: 'ios',
  scheme: 'teamstation',
  codeVerifier: 'verifier',
  nonce: 'nonce'
}
const returned = {
  id: 'gsi_1',
  platform: 'web',
  client_secret_hash: hashToken('secret'),
  return_code_hash: hashToken('code'),
  next_path: '/teams',
  subject: account.subject,
  email: account.email,
  name: account.name
}

describe('attempts to sign in with Google', () => {
  it('drops the expired ones and keeps only hashes of what the client holds', async () => {
    let asked:
      { state: string; nonce: string; codeVerifier: string } | undefined
    let stored: readonly unknown[] = []
    const before = Date.now()
    await withQueryReplies(
      [
        ['for update skip locked', []],
        [
          'insert into "google_sign_ins"',
          [],
          (query: CompiledQuery) => {
            stored = query.parameters
          }
        ]
      ],
      async db => {
        const made = await startAttempt(
          db,
          { platform: 'ios', scheme: 'teamstation-develop', next: '/teams' },
          async attempt => {
            asked = attempt
            return 'https://issuer.example.test/authorize'
          }
        )
        expect(made.url).equals('https://issuer.example.test/authorize')
        expect(made.nonce).equals(asked?.nonce)
        expect(made.expiresAt - before)
          .least(GOOGLE_SIGN_IN_LIFETIME_MS)
          .below(GOOGLE_SIGN_IN_LIFETIME_MS + 5000)
        expect(stored).includes(made.requestId)
        expect(stored).includes('teamstation-develop')
        expect(stored).includes('/teams')
        expect(stored).includes(hashToken(asked!.state))
        expect(stored).includes(hashToken(made.clientSecret))
        expect(stored).not.includes(asked!.state)
        expect(stored).not.includes(made.clientSecret)
      }
    )
  })

  it("stores nothing when Google's page cannot be had", async () => {
    await withQueryReplies([], async db => {
      let refused: unknown
      try {
        await startAttempt(db, { platform: 'web' }, async () => {
          throw new Error('away')
        })
      } catch (error) {
        refused = error
      }
      expect(String(refused)).equals('Error: away')
    })
  })

  it('finds an attempt by its state, or by its client and the secret it holds', async () => {
    const held = { ...waiting, secretHash: hashToken('secret') }
    await withQueryReplies(
      [
        [
          'where "state_hash"',
          [waiting],
          query => expect(query.parameters).deep.equals([hashToken('state')])
        ],
        ['where "id"', [held]],
        ['where "id"', [held]],
        ['where "id"', []]
      ],
      async db => {
        expect(await attemptOfState(db, 'state')).deep.equals(waiting)
        expect(await attemptOfClient(db, 'gsi_1', 'secret')).deep.equals(
          waiting
        )
        expect(await attemptOfClient(db, 'gsi_1', 'other')).equals(undefined)
        expect(await attemptOfClient(db, 'gsi_2', 'secret')).equals(undefined)
      }
    )
  })

  it('takes one answer, keeps what Google said, and is spent once', async () => {
    await withQueryReplies(
      [
        ['"returned_at" is null', [{ id: 'gsi_1' }]],
        ['"returned_at" is null', []],
        [
          'set "return_code_hash"',
          [{ id: 'gsi_1' }],
          query => expect(query.parameters).includes(account.name)
        ],
        [
          'set "return_code_hash"',
          [],
          query => expect(query.parameters).includes(null)
        ],
        ['"consumed_at" is null', [{ id: 'gsi_1' }]],
        ['"consumed_at" is null', []]
      ],
      async db => {
        expect(await takeAnswer(db, 'gsi_1')).equals(true)
        expect(await takeAnswer(db, 'gsi_1')).equals(false)
        expect(await keepAccount(db, 'gsi_1', account)).lengthOf(43)
        expect(
          await keepAccount(db, 'gsi_1', { ...account, name: undefined })
        ).equals(undefined)
        expect(await spendAttempt(db, 'gsi_1')).equals(true)
        expect(await spendAttempt(db, 'gsi_1')).equals(false)
      }
    )
  })

  it('opens an answered attempt to both secrets together, and to neither alone', async () => {
    await withQueryReplies(
      [
        ['"consumed_at" is null', [returned]],
        ['"consumed_at" is null', [{ ...returned, name: null }]],
        ['"consumed_at" is null', [returned]],
        ['"consumed_at" is null', [returned]],
        ['"consumed_at" is null', [{ ...returned, return_code_hash: null }]],
        ['"consumed_at" is null', []]
      ],
      async db => {
        expect(
          await returnedAttempt(db, 'gsi_1', 'secret', 'code')
        ).deep.equals({ id: 'gsi_1', platform: 'web', next: '/teams', account })
        expect(
          (await returnedAttempt(db, 'gsi_1', 'secret', 'code'))?.account
        ).deep.equals({ subject: account.subject, email: account.email })
        for (const [secret, code] of [
          ['other', 'code'],
          ['secret', 'other'],
          ['secret', 'code'],
          ['secret', 'code']
        ])
          expect(await returnedAttempt(db, 'gsi_1', secret, code)).equals(
            undefined
          )
      }
    )
  })
})
