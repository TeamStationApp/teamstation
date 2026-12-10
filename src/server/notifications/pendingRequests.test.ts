import { expect } from 'chai'
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler
} from 'kysely'
import { describe, it } from 'mocha'

import type { Database } from '../db/database'
import { pendingRequests } from './pendingRequests'

const db = new Kysely<Database>({
  dialect: {
    createAdapter: () => new PostgresAdapter(),
    createDriver: () => new DummyDriver(),
    createIntrospector: db => new PostgresIntrospector(db),
    createQueryCompiler: () => new PostgresQueryCompiler()
  }
})

describe('pending request candidate selection', () => {
  const now = new Date('2027-01-01T00:00:00Z')
  const query = db
    .selectFrom('group_requests')
    .selectAll()
    .where(eb =>
      eb.or([
        eb('sender_id', '=', 'reader'),
        eb('id', '=', 'authorized-request')
      ])
    )
  it('ANDs expiry and actionable states beneath the existing authorized OR, using bound values', () => {
    const compiled = pendingRequests(query, 'pending', now).compile()
    expect(compiled.sql).equals(
      'select * from "group_requests" where ("sender_id" = $1 or "id" = $2) and "held" = $3 and "expires_at" > $4 and ("status" = $5 or ("kind" = $6 and "status" = $7))'
    )
    expect(compiled.parameters).deep.equals([
      'reader',
      'authorized-request',
      false,
      now,
      'pending',
      'playerAdd',
      'applied'
    ])
    expect(compiled.sql).not.contains('limit')
  })
  for (const mode of ['sent', 'history'] as const)
    it(`keeps the authorization for ${mode} and hides any held requests`, () => {
      const compiled = pendingRequests(query, mode, now).compile()
      expect(compiled.sql).equals(
        'select * from "group_requests" where ("sender_id" = $1 or "id" = $2) and "held" = $3'
      )
      expect(compiled.parameters).deep.equals([
        'reader',
        'authorized-request',
        false
      ])
    })
})
