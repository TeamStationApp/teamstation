import { mock } from 'node:test'

import { expect } from 'chai'
import type { CompiledQuery } from 'kysely'
import { afterEach, describe, it } from 'mocha'

import { userIdOfGumbo } from '../../common/userId'
import { withQueryReplies } from '../../test/queryReplies'
import * as people from '../admin/people'
import * as sessions from '../auth/sessions'
import * as streams from '../live/revokeStreams'
import * as analytics from '../observability/analytics'
import * as games from '../socket/gameChanges'
import { deleteAccount } from './deleteAccount'

const kept = userIdOfGumbo(1)
const merged = userIdOfGumbo(2)

describe('what deleting an account does to its Google sign-ins', () => {
  afterEach(() => {
    mock.restoreAll()
  })

  /** The deletes from Google's tables, with these links and addresses held. */
  const deletes = async (
    subjects: string[],
    addresses: string[]
  ): Promise<CompiledQuery[]> => {
    mock.method(people, 'onePerson', async () => ({
      userId: kept,
      userIds: [kept, merged]
    }))
    mock.method(sessions, 'signOutEverywhere', async () => undefined)
    mock.method(analytics, 'eraseAnalytics', async () => undefined)
    mock.method(streams, 'revokeStreams', async () => undefined)
    mock.method(games, 'notifyLiveGamesRenamed', async () => undefined)
    const seen: CompiledQuery[] = []
    await withQueryReplies(
      query => {
        if (query.sql.startsWith('delete from "google_')) seen.push(query)
        if (query.sql.includes('delete from "google_links"'))
          return subjects.map(subject => ({ subject }))
        if (query.sql.startsWith('select "email"'))
          return addresses.map(email => ({ email }))
        if (query.sql.startsWith('select "is_admin"'))
          return [{ is_admin: false }]
        return []
      },
      async db => {
        expect(await deleteAccount(db, kept)).deep.equals([kept, merged])
      }
    )
    return seen
  }

  it('removes the links of every merged row, then the attempts that hold one', async () => {
    const [links, attempts, ...rest] = await deletes(
      ['100000000000000000001'],
      ['Ichiro.Suzuki@example.test']
    )
    expect(rest).deep.equals([])
    expect(links.sql).includes('delete from "google_links"')
    expect(links.parameters).deep.equals([kept, merged])
    expect(attempts.sql).includes('delete from "google_sign_ins"')
    expect(attempts.parameters).deep.equals([
      ['100000000000000000001'],
      ['ichiro.suzuki@example.test']
    ])
  })

  it('looks for no attempts of somebody with neither', async () => {
    expect(await deletes([], [])).lengthOf(1)
  })
})
