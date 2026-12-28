import { expect } from 'chai'
import type { CompiledQuery } from 'kysely'
import { describe, it } from 'mocha'

import { withQueryReplies } from '../../test/queryReplies'
import { atomic } from '../db/atomic'
import { grantGame } from './gameAccess'

const isInsert = (query: CompiledQuery): boolean =>
  query.sql.startsWith('insert into "game_access"')

describe('letting somebody into one game', () => {
  it('adds the row and tells that person alone, after it', async () => {
    const queries: CompiledQuery[] = []
    await withQueryReplies(
      query => {
        queries.push(query)
        return isInsert(query) ? [{ id: 'gac_new' }] : []
      },
      async db => {
        expect(
          await atomic(
            db,
            async trx => await grantGame(trx, 'gam_one', 'usr_holder')
          )
        ).equals(true)
      }
    )
    expect(queries).lengthOf(2)
    const [insert, notice] = queries
    expect(insert.sql).includes(
      'on conflict ("game_id", "user_id") do nothing returning "id"'
    )
    const [id, ...rest] = insert.parameters
    expect(id).match(/^gac_/)
    expect(rest).deep.equals(['gam_one', 'usr_holder'])
    // It names no game: that would reload everybody's screen who sees it.
    expect(notice.sql).includes('pg_notify')
    expect(notice.parameters).deep.equals([
      'screen_scopes',
      ['{"userId":"usr_holder"}']
    ])
  })

  it('says so and tells nobody when they were let in before', async () => {
    const queries: CompiledQuery[] = []
    await withQueryReplies(
      query => {
        queries.push(query)
        return []
      },
      async db => {
        expect(
          await atomic(
            db,
            async trx => await grantGame(trx, 'gam_one', 'usr_holder')
          )
        ).equals(false)
      }
    )
    expect(queries.filter(isInsert)).lengthOf(1)
    expect(queries).lengthOf(1)
  })
})
