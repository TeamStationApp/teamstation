import { expect } from 'chai'
import { describe, it } from 'mocha'

import { migration165GoogleSignIn as migration } from './165googleSignIn'
import { migrations } from './index'

/** A migration's statements, one line each. */
function statementsOf(sql: string): string[] {
  return sql
    .split(';')
    .map(statement => statement.trim().replace(/\s+/g, ' '))
    .filter(statement => statement !== '')
}

describe('165: the Google sign-in tables', function () {
  it('follows 164 in the catalog', function () {
    const names = migrations.map(step => step.name)
    expect(names.indexOf(migration.name)).equals(
      names.indexOf('164scheduleIndexes') + 1
    )
  })

  it('makes two tables of its own and their indexes, and locks no table for writing but them', function () {
    const statements = statementsOf(migration.up)
    expect(
      statements.map(statement => statement.split(' ').slice(0, 5).join(' '))
    ).deep.equals([
      'create table google_links ( id',
      'create index google_links_user on google_links',
      'create table google_sign_ins ( id',
      'create index google_sign_ins_expiry on google_sign_ins'
    ])
    expect(statements[0])
      .includes('references users (id) on delete cascade')
      .includes('subject text not null unique')
    expect(statements[1]).includes('(user_id)')
    expect(statements[2]).includes('state_hash text not null unique')
    expect(statements[3]).includes('(expires_at)')
  })

  it('drops both, and nothing else', function () {
    expect(statementsOf(migration.down)).deep.equals([
      'drop table google_sign_ins',
      'drop table google_links'
    ])
  })
})
