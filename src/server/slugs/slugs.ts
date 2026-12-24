import { type Kysely, sql } from 'kysely'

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
  kind: 'team' | 'user'
  id: string
}

export interface SlugMatch extends SlugRef {
  /**
   * A person found by an account that has used up its misses: the caller
   * offers them only when its ordinary search already reaches them. Always
   * false for a team, which anybody finds by its name.
   */
  pastLimit: boolean
}

/**
 * How many slugs that name nothing one account may look up. Without it an
 * account could try suffixes until a stranger's child appeared.
 */
export function slugMissLimit(userId: string): LimitRule {
  return { scope: 'slug.miss', key: userId, limit: 60, windowSec: 600 }
}

/**
 * The team or person of one of `kinds` whose slug `text` is, whole, and who
 * they are now when they were merged. Whether the reader's field may offer
 * them is the caller's test.
 *
 * Text without a slug's shape runs no query. Nobody signed out is told of a
 * person. A slug that names nothing is counted against the account, which is
 * a write: call this on the pool, before opening any read transaction.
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
  const teams = kinds.includes('team')
  if (!people && !teams) return undefined

  const rules = actor == null ? [] : [slugMissLimit(actor.userId)]
  const pastLimit = rules.length > 0 && (await attemptsLeft(db, rules)) === 0

  const row = await db
    .selectFrom('slugs')
    .select(['user_id', 'team_id'])
    .where('slug', '=', slug)
    .executeTakeFirst()
  if (teams && row?.team_id != null)
    return {
      kind: 'team',
      id: await followMerges(db, row.team_id),
      pastLimit: false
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
 * The slug of one team or person, the survivor's when they were merged, or
 * undefined for a deleted person and for nobody. One query.
 */
export async function slugFor(
  db: Kysely<Database>,
  ref: SlugRef
): Promise<string | undefined> {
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
