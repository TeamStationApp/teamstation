import { type Kysely, type RawBuilder, sql } from 'kysely'

import { badRequest } from '../../common/errors'
import { wordsOf } from '../../common/search/match'
import type { Database } from '../db/database'
import { type ReaderNaming, readerNaming } from '../groups/playerNamePrivacy'
import {
  PEOPLE_SCAN,
  PREFILTER_ROWS,
  storedNamesFound,
  TYPED_WORDS_MAX
} from '../search/gather'
import type { Reader } from './readerNames'
import { shownMatches } from './rosterCandidates'

/**
 * A long list of people, a page at a time, by name: how a season's players
 * and the people who may be added to it are read. SQL sorts by the folded
 * display name and then id, as the people search orders people, and a page
 * starts after the last person of the one before it.
 */
export const NAME_PAGE = { default: 50, max: 100 } as const
/** The most characters of typed text. */
export const NAME_QUERY_MAX = 100

export interface NameAsk {
  /** The typed text, trimmed. */
  q: string
  /** The id of the last person of the page before. */
  after?: string
  limit: number
}

/**
 * Where a page ended, by the id of its last person alone: anybody who is
 * handed the cursor can read it, and the name the list sorts by may be one
 * this reader, or a model answering them, is shown short.
 */
export function encodeNameCursor(id: string): string {
  return Buffer.from(JSON.stringify([id])).toString('base64url')
}

/** The id in a cursor a page answered, or a 400 for anything else. */
export function decodeNameCursor(text: string): string {
  try {
    const held: unknown = JSON.parse(
      Buffer.from(text, 'base64url').toString('utf8')
    )
    if (Array.isArray(held) && held.length === 1) {
      const [id] = held as unknown[]
      if (typeof id === 'string' && !id.includes('\0')) return id
    }
  } catch {}
  throw badRequest('That is not a cursor a page of this list answered')
}

/**
 * The query string of a list by name, checked: `q`, `limit` and the page's
 * cursor under `cursorKey`. Any other key but `others` is a 400.
 */
export function nameAskOf(
  query: Record<string, unknown>,
  cursorKey: 'after' | 'cursor',
  others: readonly string[] = []
): NameAsk {
  const known = ['q', 'limit', cursorKey, ...others]
  for (const [key, value] of Object.entries(query)) {
    if (!known.includes(key))
      throw badRequest(`${key} cannot be asked with this list`)
    if (typeof value !== 'string') throw badRequest(`${key} must be given once`)
  }
  const asked = query as Record<string, string | undefined>
  const q = (asked.q ?? '').trim()
  if (q.length > NAME_QUERY_MAX)
    throw badRequest(`q is at most ${NAME_QUERY_MAX} characters`)
  const limitText = asked.limit
  const limit =
    limitText == null
      ? NAME_PAGE.default
      : /^\d+$/.test(limitText)
        ? Number(limitText)
        : NaN
  if (!(limit >= 1 && limit <= NAME_PAGE.max))
    throw badRequest(`limit must be 1 to ${NAME_PAGE.max}`)
  const cursor = asked[cursorKey]
  return {
    q,
    limit,
    ...(cursor == null ? {} : { after: decodeNameCursor(cursor) })
  }
}

/** What a list's own SQL reads of each person. */
export interface NameRow {
  id: string
  first_name: string | null
  last_name: string | null
  display_name: string
}

/** One page: its rows, how the reader reads them, and where it ended. */
export interface NamedRows<T extends NameRow> {
  rows: T[]
  naming: ReaderNaming
  /** How many people there are: on the first page of the whole list only. */
  total?: number
  /** The typed words, folded, every one of which found each row. */
  typed: string[]
  nextCursor: string | null
}

function noNaming(): ReaderNaming {
  return {
    names: new Map(),
    formats: new Map(),
    compact: new Map(),
    compactFormats: new Map(),
    readsFull: new Set()
  }
}

/** Somebody it answers must have an account that is open. */
export const LIVE_USER = sql<boolean>`(u.merged_into is null
  and u.disabled_at is null and u.deleted_at is null)`

/**
 * A page of the people `people` gives. `people` is a query whose rows have
 * the `users` columns `id`, `first_name`, `last_name` and `display_name`,
 * and whatever else the list draws; it is read once whole and its names
 * folded after, so the fold runs over the list's people and not everybody's.
 *
 * With nothing typed the page is the next `limit` rows. Typed text is first
 * narrowed in SQL to people whose stored names hold every typed word, and
 * then kept by the name the reader is shown (`shownMatches`), so a surname
 * the reader does not see finds nobody by a part of it. Those are named
 * `PREFILTER_ROWS` at a time until the page is full. After `PEOPLE_SCAN` of
 * them it answers what it has, which may be nobody, with a cursor to go on
 * from.
 *
 * `readsFull` says whom of some people the reader reads in full, for a list
 * with a rule of its own; left out, it is whom they may anywhere.
 */
export async function namePage<T extends NameRow>(
  db: Kysely<Database>,
  reader: Reader | undefined,
  people: RawBuilder<unknown>,
  ask: NameAsk,
  readsFull?: (userIds: string[]) => string[] | undefined
): Promise<NamedRows<T>> {
  const typed = [...new Set(wordsOf(ask.q))].slice(0, TYPED_WORDS_MAX)
  // Text with no letter or digit in it is nobody's name.
  if (ask.q !== '' && typed.length === 0)
    return { rows: [], naming: noNaming(), typed, nextCursor: null }
  const searching = typed.length > 0
  const most = searching ? PEOPLE_SCAN : ask.limit
  const counting = !searching && ask.after == null
  const { rows } = await sql<T & { total: number }>`
    with everybody as materialized (${people}),
    sorted as (
      select u.*, ts_name_fold(u.display_name) as sort from everybody u
        where ${storedNamesFound(typed, true)}
    )
    select *${
      counting ? sql`, (select count(*)::int from everybody) as total` : sql``
    } from sorted
      where ${
        ask.after == null
          ? sql`true`
          : sql`(sort, id) > (select ts_name_fold(last.display_name), last.id
              from users last where last.id = ${ask.after})`
      }
      order by sort, id
      limit ${most + 1}`.execute(db)
  const read = rows.slice(0, most)
  const more = rows.length > most
  const step = searching ? PREFILTER_ROWS : Math.max(1, ask.limit)
  const kept: T[] = []
  const naming = noNaming()
  for (let from = 0; from < read.length; from += step) {
    const some = read.slice(from, from + step)
    const named = await readerNaming(
      db,
      some.map(row => ({
        person: {
          id: row.id,
          firstName: row.first_name,
          lastName: row.last_name,
          displayName: row.display_name
        }
      })),
      reader,
      { readsFull: readsFull?.(some.map(row => row.id)) }
    )
    for (const row of some) {
      const shown = named.names.get(row.id) ?? ''
      if (searching && !shownMatches(typed, shown, row)) continue
      // One more than the page holds: there is another page.
      if (kept.length === ask.limit)
        return {
          rows: kept,
          naming,
          typed,
          nextCursor: encodeNameCursor(kept[kept.length - 1].id)
        }
      kept.push(row)
      naming.names.set(row.id, shown)
      copyEntry(named.formats, naming.formats, row.id)
      copyEntry(named.compact, naming.compact, row.id)
      copyEntry(named.compactFormats, naming.compactFormats, row.id)
      if (named.readsFull.has(row.id)) naming.readsFull.add(row.id)
    }
  }
  return {
    rows: kept,
    naming,
    typed,
    nextCursor: more ? encodeNameCursor(read[read.length - 1].id) : null,
    ...(counting ? { total: rows[0]?.total ?? 0 } : {})
  }
}

function copyEntry<V>(
  from: Map<string | number, V>,
  into: Map<string | number, V>,
  id: string
): void {
  const held = from.get(id)
  if (held !== undefined) into.set(id, held)
}
