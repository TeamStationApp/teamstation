import { mock } from 'node:test'

import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { afterEach, describe, it } from 'mocha'

import * as access from '../access'
import type { Database } from '../db/database'
import { READER_CACHE_MS, readerCache } from './readerCache'

const db = {} as unknown as Kysely<Database>
const actor = { userId: 'reader', scopes: [], isAdmin: false }

describe('the leagues a reader administers, kept for a search socket', () => {
  afterEach(() => {
    mock.restoreAll()
  })

  /** Answers these leagues, and counts how often it is asked. */
  function scopes(leagueIds: string[], isAdmin = false): () => number {
    const read = mock.method(access, 'adminScopes', async () => ({
      leagueIds: new Set(leagueIds),
      divisionIds: new Set<string>(),
      teamIds: new Set<string>(),
      isAdmin
    }))
    return () => read.mock.callCount()
  }

  it('are read once however many keystrokes ask, and again once that old', async () => {
    const asked = scopes(['lea_a', 'lea_b'])
    let clock = 1000
    const cache = readerCache({ now: () => clock })
    for (let key = 0; key < 5; key++)
      expect([...(await cache.of(db, actor).adminLeagueIds())!]).deep.equals([
        'lea_a',
        'lea_b'
      ])
    expect([asked(), cache.reads()]).deep.equals([1, 1])
    clock += READER_CACHE_MS - 1
    await cache.of(db, actor).adminLeagueIds()
    expect(cache.reads()).equals(1)
    clock += 1
    await cache.of(db, actor).adminLeagueIds()
    expect([asked(), cache.reads()]).deep.equals([2, 2])
  })

  it('are every league for a site administrator, and another reader’s are read anew', async () => {
    const asked = scopes([], true)
    const cache = readerCache()
    expect(await cache.of(db, actor).adminLeagueIds()).equals(null)
    await cache.of(db, { ...actor, userId: 'other' }).adminLeagueIds()
    expect(asked()).equals(2)
  })

  it('are not kept from a read that failed', async () => {
    let fail = true
    mock.method(access, 'adminScopes', async () => {
      if (fail) throw new Error('down')
      return { leagueIds: new Set(['lea_a']), isAdmin: false }
    })
    const cache = readerCache()
    let message = ''
    await cache
      .of(db, actor)
      .adminLeagueIds()
      .catch((error: unknown) => {
        message = String(error)
      })
    expect(message).includes('down')
    fail = false
    expect([...(await cache.of(db, actor).adminLeagueIds())!]).deep.equals([
      'lea_a'
    ])
  })
})
