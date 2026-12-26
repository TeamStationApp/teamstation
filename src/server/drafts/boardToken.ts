import { createHash } from 'node:crypto'

import { type Kysely, sql } from 'kysely'

import type { DraftRatings } from '../../common/draftRatings'
import type { Actor } from '../auth/sessions'
import type { Database } from '../db/database'
import type { DraftRow } from './turns'

/**
 * What an open board's poll sends back, so that the server can say that nothing
 * changed without reading the board again. It is made of versions that only go
 * up, and of the league's age cutoff, and covers whatever a write to a draft of
 * the season, or to an assessment the pool came from, changes. What it does not
 * cover (a name, a roster, a closed account) reaches an open board within
 * `WHOLE_AFTER_MS`; a pick checks all of it again itself.
 */
export const WHOLE_AFTER_MS = 60_000

const digest = (parts: unknown): string =>
  createHash('sha256').update(JSON.stringify(parts)).digest('base64url')

/** The draft's pool, mappings and what its assessments say of its players. */
export async function ratingsToken(
  db: Kysely<Database>,
  draft: DraftRow
): Promise<string> {
  const { rows } = await sql<{ id: string; held: string }>`
    select a.id, concat_ws('.', a.version,
      (select coalesce(sum(e.version), 0) from assessment_entries e
        where e.assessment_id = a.id),
      (select coalesce(sum(i.version), 0) from assessment_inclusions i
        where i.assessment_id = a.id)
    ) as held
    from league_assessments a
    where a.id in (
      select assessment_id from draft_player_sources where draft_id = ${draft.id}
    )
    order by a.id`.execute(db)
  return digest([
    // Only setup changes the pool and its mappings.
    draft.state === 'setup' ? draft.version : 'started',
    rows.map(row => [row.id, row.held])
  ])
}

/**
 * The whole board as this reader sees it: its ratings, every pick of the
 * season, and the cutoff its players' league ages are worked out from.
 */
export async function boardToken(
  db: Kysely<Database>,
  actor: Actor,
  draft: DraftRow,
  canAdmin: boolean,
  ratings: string
): Promise<string> {
  const drafts = await db
    .selectFrom('league_drafts as d')
    .innerJoin('leagues as l', 'l.id', 'd.league_id')
    .select([
      'd.id',
      'd.version',
      sql<string | null>`l.league_age_cutoff::text`.as('cutoff')
    ])
    .where('d.season_id', '=', draft.season_id)
    .orderBy('d.id')
    .execute()
  return digest([
    actor.userId,
    canAdmin,
    ratings,
    drafts[0]?.cutoff ?? null,
    drafts.map(row => [row.id, row.version])
  ])
}

/** The token as it is sent, with when its board was read. */
export function sentToken(token: string, now = Date.now()): string {
  return `${token}.${now.toString(36)}`
}

/** Whether a board sent with `since` is recent and still what `token` stands for. */
export function stands(
  since: string,
  token: string,
  now = Date.now()
): boolean {
  const [held, at = ''] = since.split('.')
  const age = now - parseInt(at, 36)
  return held === token && age >= 0 && age < WHOLE_AFTER_MS
}

/** The most drafts whose ratings one process holds. */
export const RATINGS_HELD = 50

/** Each draft's ratings as last worked out, without the players' names. */
const held = new Map<
  string,
  { key: string; at: number; ratings: Promise<DraftRatings> }
>()

/**
 * The draft's ratings for `key`, worked out once however many boards ask for
 * them at the same moment. Nobody is named in them: each reader's own names
 * for the players go in afterwards.
 */
export async function sharedRatings(
  draftId: string,
  key: string,
  work: () => Promise<DraftRatings>,
  now = Date.now()
): Promise<DraftRatings> {
  const known = held.get(draftId)
  if (known?.key === key && now - known.at < WHOLE_AFTER_MS) {
    try {
      return await known.ratings
    } catch {
      // That reader's own read failed, such as for a connection lost.
      return await work()
    }
  }
  const ratings = work()
  const entry = { key, at: now, ratings }
  // Last in, and the longest unused out.
  held.delete(draftId)
  held.set(draftId, entry)
  // Nobody is given one that old: a draft no one has open goes with it.
  for (const [id, one] of held)
    if (now - one.at >= WHOLE_AFTER_MS) held.delete(id)
  if (held.size > RATINGS_HELD) held.delete([...held.keys()][0])
  try {
    return await ratings
  } catch (error) {
    if (held.get(draftId) === entry) held.delete(draftId)
    throw error
  }
}
