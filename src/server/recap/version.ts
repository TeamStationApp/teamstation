import { createHash } from 'node:crypto'

import { asArray, asNumber, asObject, asString, asTuple } from 'cleaners'
import type { Kysely } from 'kysely'

import type { Database } from '../db/database'
import { booksOver, type GameScope, withWithdrawn } from '../users/nameBook'
import { runSpoken } from '../users/readerNames'
import { recapHeader } from './input'

/** The people and teams a recap was named from, as `names_scope` keeps them. */
export interface StoredScope {
  ids: number[]
  teams: Array<[number, string]>
}

/** Ids alone, each once and in order, so a scope is stored one way. */
export function storedScope(scope: GameScope): StoredScope {
  return {
    ids: [...new Set(scope.ids)].sort((a, b) => a - b),
    teams: [...scope.teams].sort(([a], [b]) => a - b)
  }
}

const asStoredScope = asObject({
  ids: asArray(asNumber),
  teams: asArray(asTuple(asNumber, asString))
})

/** A scope read back from `names_scope`. */
export function scopeOf(raw: unknown): GameScope {
  const { ids, teams } = asStoredScope(raw)
  return { ids, teams: new Map(teams) }
}

/**
 * What a recap says besides its plays, as a digest: the header a model would
 * be given now, and the spoken names, as they read now, of the people and
 * teams it was named from. A recap is true while this stands. It reads no
 * play, in a fixed number of queries, and is the same whoever asks.
 */
export async function recapVersion(
  db: Kysely<Database>,
  gameId: string,
  scope: GameScope
): Promise<string> {
  return await runSpoken(async () => {
    const header = await recapHeader(db, gameId)
    const books = await booksOver(db, new Map([[gameId, scope]]), {
      spoken: true
    })
    const { digest } = await withWithdrawn(db, gameId, books.get(gameId)!)
    return createHash('sha256')
      .update(JSON.stringify([header, digest]))
      .digest('hex')
  })
}
