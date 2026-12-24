import { expect } from 'chai'
import type { Kysely } from 'kysely'
import { describe, it } from 'mocha'

import type { Actor } from '../auth/sessions'
import type { Database } from '../db/database'
import { findSlug } from './slugs'

/** A database nothing may ask. */
const untouched = new Proxy(
  {},
  {
    get: (_target, name) => {
      throw new Error(`asked the database for ${String(name)}`)
    }
  }
) as Kysely<Database>
const actor: Actor = { userId: 'usr_reader', isAdmin: false, scopes: [] }

describe('findSlug', () => {
  it('asks the database nothing about text without the shape of a slug', async () => {
    for (const text of ['', 'Mookie Betts', 'jean-pierre', 'moob-7k2q9xw'])
      expect(
        await findSlug(untouched, actor, text, ['team', 'user']),
        text
      ).equals(undefined)
  })

  it('asks nothing for a reader who can be told of none of the kinds', async () => {
    expect(await findSlug(untouched, null, 'moob-7k2q9xwd', ['user'])).equals(
      undefined
    )
    expect(await findSlug(untouched, actor, 'moob-7k2q9xwd', [])).equals(
      undefined
    )
  })
})
