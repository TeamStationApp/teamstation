import { expect } from 'chai'
import type { CompiledQuery } from 'kysely'
import { describe, it } from 'mocha'

import { HttpError } from '../../common/errors'
import { withQueryReplies } from '../../test/queryReplies'
import { atomic } from '../db/atomic'
import {
  clearIncorrect,
  countIncorrect,
  lockAttempts,
  waitAfter
} from './codeAttempts'

const NOW = new Date('2026-05-02T18:00:00Z')

describe('the wait after incorrect invite codes', () => {
  it('starts with the third, doubles to 1280 minutes, then stays at a day', () => {
    expect(Array.from({ length: 14 }, (_, n) => waitAfter(n))).deep.equals([
      0, 0, 0, 10, 20, 40, 80, 160, 320, 640, 1280, 1440, 1440, 1440
    ])
  })

  it('locks the account before its attempts, and answers its wait', async () => {
    for (const waitUntil of [null, NOW])
      await withQueryReplies(
        [
          [
            'on conflict (user_id) do update',
            [{ waitUntil }],
            ({ sql, parameters }) => {
              expect(sql.replace(/\s+/g, ' ')).includes(
                'select id from users where id = $1 and disabled_at is null for key share'
              )
              expect(parameters).deep.equals(['usr_one'])
            }
          ]
        ],
        async db => {
          expect(
            await atomic(db, async trx => await lockAttempts(trx, 'usr_one'))
          ).equals(waitUntil)
        }
      )
  })

  it('finds nobody for an account that is deleted or suspended', async () => {
    await withQueryReplies(
      () => [],
      async db => {
        try {
          await atomic(db, async trx => await lockAttempts(trx, 'usr_gone'))
        } catch (error) {
          expect(error).instanceOf(HttpError)
          expect((error as HttpError).code).equals('unauthorized')
          return
        }
        throw new Error('Nothing was refused')
      }
    )
  })

  /** Counts a code whose row is new or not, and answers what that sent. */
  const counted = async (
    added: boolean,
    incorrect: number
  ): Promise<{ waitSec: number; queries: CompiledQuery[] }> => {
    const queries: CompiledQuery[] = []
    let waitSec = -1
    await withQueryReplies(
      query => {
        queries.push(query)
        if (query.sql.startsWith('insert')) return added ? [{ code: 'x' }] : []
        // A count comes back as text, as Postgres sends one.
        return [{ incorrect: String(incorrect) }]
      },
      async db => {
        waitSec = await atomic(
          db,
          async trx => await countIncorrect(trx, 'usr_one', 'aB3xYz', NOW)
        )
      }
    )
    return { waitSec, queries }
  }

  it('starts the wait the count is up to, for a code sent the first time', async () => {
    const second = await counted(true, 2)
    expect(second.waitSec).equals(0)
    expect(second.queries).lengthOf(2)
    expect(second.queries[0].sql).includes(
      'on conflict ("user_id", "code") do nothing'
    )
    expect(second.queries[0].parameters).deep.equals(['usr_one', 'aB3xYz'])

    const third = await counted(true, 3)
    expect(third.waitSec).equals(600)
    expect(third.queries[2].sql).includes('update "invite_code_attempts"')
    expect(third.queries[2].parameters).deep.equals([
      new Date('2026-05-02T18:10:00Z'),
      'usr_one'
    ])
  })

  it('counts nothing for one sent before', async () => {
    const { waitSec, queries } = await counted(false, 5)
    expect(waitSec).equals(0)
    expect(queries).lengthOf(1)
  })

  it('forgets the codes and the wait together', async () => {
    await withQueryReplies(
      [
        ['delete from "incorrect_invite_codes"', []],
        [
          'update "invite_code_attempts"',
          [],
          ({ parameters }) => {
            expect(parameters).deep.equals([null, 'usr_one'])
          }
        ]
      ],
      async db => {
        await atomic(db, async trx => {
          await clearIncorrect(trx, 'usr_one')
        })
      }
    )
  })
})
