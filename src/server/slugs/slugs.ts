import { type Kysely, sql } from 'kysely'

import type { GroupKind } from '../../common/groupCreation'
import { slugOf } from '../../common/slug'
import type { LimitRule } from '../auth/rateLimit'
import { attemptsLeft, recordAttempts } from '../auth/rateLimit'
import type { Actor } from '../auth/sessions'
import type { Database } from '../db/database'
import { followMerges } from '../teams/followMerges'
import { isDeleted } from '../users/deleted'
import { survivorsOf } from '../users/survivors'

/** What a slug names. */
export interface SlugRef {
  kind: SlugKind
  id: string
}

type SlugKind = GroupKind | 'season' | 'user'

/** The column of `slugs` that holds each kind of group's id. */
const GROUP_COLUMN = {
  team: 'team_id',
  league: 'league_id',
  division: 'division_id',
  season: 'season_id'
} as const
const GROUPS = ['team', 'league', 'division', 'season'] as const

export interface SlugMatch extends SlugRef {
  /**
   * A person found by an account that has used up its misses: the caller
   * offers them only when its ordinary search already reaches them. Always
   * false for a group, which anybody may read.
   */
  pastLimit: boolean
}

/**
 * How many slugs that name nothing its field looks for one account may look
 * up. Without it an account could try suffixes until a stranger's child
 * appeared. A slug of another kind counts like one that names nothing: were it
 * free, a field for teams would tell, by what is left, which guesses name a
 * person. The limit is read before a lookup and a miss written after it, so
 * lookups sent together can pass it by as many as are under way.
 */
export function slugMissLimit(userId: string): LimitRule {
  return { scope: 'slug.miss', key: userId, limit: 60, windowSec: 600 }
}

/**
 * The group or person of one of `kinds` whose slug `text` is, whole, and who
 * they are now when they were merged. Whether the reader's field may offer
 * them is the caller's test.
 *
 * Text without a slug's shape runs no query. Nobody signed out is told of a
 * person. A slug that names nothing of `kinds` is counted against the account,
 * which is a write: call this on the pool, before opening any read transaction.
 */
export async function findSlug(
  db: Kysely<Database>,
  actor: Actor | null,
  text: string,
  kinds: ReadonlyArray<SlugRef['kind']>
): Promise<SlugMatch | undefined> {
  const slug = slugOf(text)
  if (slug == null) return undefined
  const people = actor != null && kinds.includes('user')
  const groups = GROUPS.filter(kind => kinds.includes(kind))
  if (!people && groups.length === 0) return undefined

  const rules = actor == null ? [] : [slugMissLimit(actor.userId)]
  const pastLimit = rules.length > 0 && (await attemptsLeft(db, rules)) === 0

  const row = await db
    .selectFrom('slugs')
    .select(['user_id', 'team_id', 'league_id', 'division_id', 'season_id'])
    .where('slug', '=', slug)
    .executeTakeFirst()
  for (const kind of groups) {
    const id = row?.[GROUP_COLUMN[kind]]
    if (id != null)
      return {
        kind,
        id: kind === 'team' ? await followMerges(db, id) : id,
        pastLimit: false
      }
  }
  if (people && row?.user_id != null) {
    const id = (await survivorsOf(db, [row.user_id])).get(row.user_id)!
    if (id === row.user_id || !(await isDeleted(db, id)))
      return { kind: 'user', id, pastLimit }
  }
  if (!pastLimit) await recordAttempts(db, rules)
  return undefined
}

/**
 * The slug of one group or person, the survivor's when they were merged, or
 * undefined for a deleted person and for nobody. One query.
 */
export async function slugFor(
  db: Kysely<Database>,
  ref: SlugRef
): Promise<string | undefined> {
  if (ref.kind !== 'team' && ref.kind !== 'user') {
    const row = await db
      .selectFrom('slugs')
      .select('slug')
      .where(GROUP_COLUMN[ref.kind], '=', ref.id)
      .executeTakeFirst()
    return row?.slug
  }
  const { rows } =
    ref.kind === 'team'
      ? await sql<{ slug: string }>`
          with recursive merged as (
            select id, merged_into from teams where id = ${ref.id}
            union
            select t.id, t.merged_into from teams t
              join merged m on t.id = m.merged_into
          )
          select s.slug from merged m join slugs s on s.team_id = m.id
           where m.merged_into is null`.execute(db)
      : await sql<{ slug: string }>`
          with recursive merged as (
            select id, merged_into, deleted_at from users where id = ${ref.id}
            union
            select u.id, u.merged_into, u.deleted_at from users u
              join merged m on u.id = m.merged_into
          )
          select s.slug from merged m join slugs s on s.user_id = m.id
           where m.merged_into is null and m.deleted_at is null`.execute(db)
  return rows[0]?.slug
}
