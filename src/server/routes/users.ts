import { Router } from 'express'
import type { Kysely } from 'kysely'

import type { SlugPerson } from '../../common/api'
import { badRequest, unauthorized } from '../../common/errors'
import { asUserId } from '../../common/userId'
import {
  canSeePerson,
  guardedPlayers,
  openablePeople,
  type VisibleScopes,
  visibleScopes
} from '../access'
import { onePerson, survivorsOf } from '../admin/people'
import {
  assessmentCandidates,
  reviewRegistrationMatches
} from '../assessments/candidates'
import type { Actor } from '../auth/sessions'
import type { Database } from '../db/database'
import {
  accessibleVideoGames,
  hasVideoFilter,
  videoCollectionFilter
} from '../events/videoCollections'
import { videoSearchDetails } from '../events/videoSearchDetails'
import { publicNames } from '../groups/playerNamePrivacy'
import { requireSeasonAdmin } from '../groups/rights'
import { imageUrl } from '../media/imageUrls'
import type { SpaceSettings } from '../media/spacesHls'
import { requireActor } from '../middleware/withAuth'
import { withAsync } from '../middleware/withErrors'
import { findSlug } from '../slugs/slugs'
import { shortNamesOf } from '../users/nameBook'
import { type NameCursors, nameCursors } from '../users/namePages'
import { peopleCandidates, peopleQueryOf } from '../users/peopleCandidates'
import { type Reader, readerOf } from '../users/readerNames'
import { candidateQueryOf, rosterCandidates } from '../users/rosterCandidates'
import {
  seasonCandidateQueryOf,
  seasonCandidates
} from '../users/seasonCandidates'
import { externalIdsAsked } from './divisions'
import { teamsOf } from './players'

/** One person another service knows, and which of the asked ids are theirs. */
export interface UserMatch {
  userId: string
  gumboId: number | null
  externalIds: string[]
  /** `Jordan P`, the short name in its format alone. */
  shortName: string
  /** Their picture, signed and short-lived; null when they have none. */
  avatarUrl: string | null
}

/**
 * Who people are here, asked by the ids another service knows them by, or
 * the players the asker is a guardian of.
 *
 * A sender names people in a play by TeamStation user id alone, so it asks
 * this first with the ids it holds. An `external_ids` row of entity type
 * `user` matches whatever its kind. A merged row answers as the person it
 * was merged into, carrying every asked id that points at any of their rows.
 * Only people the asker could open the page of are answered, so the ids are
 * no way to find out who else is here.
 *
 * `guardedBy=me` asks instead for the players the asker is a guardian of
 * (`guardedPlayers`), by short name: what Home lists as "Your Players". Only
 * `me` is accepted, and never beside `externalId`.
 *
 * `slug=<whole slug>`, alone, asks for the one person it names
 * (`personBySlug`): what the chat's mention picker looks a member up by.
 *
 * `forTeam=<teamId>`, with `forGame`, `q` and `limit`, asks for the players a
 * roster manager may add to that team (`rosterCandidates`), as the search
 * engine's people gather finds them, lexicographic only: one answer of at
 * most the engine's 50, with no further pages, so `after` answers nothing.
 * Each row lists the folded typed words that found that person (`matched`).
 * `limit` is read only beside `capped=1`, which the current client sends.
 * Installed builds still ask here; the current app asks the search socket
 * in mode `people`, which carries the same card on each person row.
 *
 * `forSeason=<seasonId>`, with `q`, `after` and `limit`, asks for the league's
 * people an administrator of it may add to that season (`seasonCandidates`),
 * by name, a page at a time.
 */
export function userRoutes(
  db: Kysely<Database>,
  space?: SpaceSettings,
  cursors: NameCursors = nameCursors()
): Router {
  const router = Router()

  router.get(
    '/users',
    requireActor,
    withAsync(async (req, res) => {
      const actor = req.actor
      if (actor == null) throw unauthorized()
      if (
        req.query.registrationFirstName !== undefined ||
        req.query.registrationLastName !== undefined
      ) {
        res.set('Cache-Control', 'private, no-store')
        res.json(await reviewRegistrationMatches(db, actor, req.query))
        return
      }
      if (
        req.query.poolLeague !== undefined ||
        req.query.poolRole !== undefined ||
        Object.keys(req.query).some(key =>
          ['sourceTeam', 'sourceDivision'].includes(key)
        )
      ) {
        res.json(await assessmentCandidates(db, actor, req.query))
        return
      }
      if (
        req.query.forGroupKind !== undefined ||
        req.query.forGroupId !== undefined
      ) {
        res.json(
          await peopleCandidates(
            db,
            actor,
            peopleQueryOf(req.query),
            space,
            await visibleScopes(db, actor.userId, actor.isAdmin)
          )
        )
        return
      }
      if (req.query.forSeason !== undefined) {
        const ask = seasonCandidateQueryOf(cursors, req.query)
        const leagueId = await requireSeasonAdmin(db, actor, ask.seasonId)
        res.json(await seasonCandidates(db, actor, leagueId, ask, space))
        return
      }
      if (req.query.slug !== undefined) {
        res.json(await personBySlug(db, actor, req.query))
        return
      }
      if (hasVideoFilter(req.query)) {
        const filter = videoCollectionFilter(req.query)
        const games = await accessibleVideoGames(db, actor, filter)
        const details = await videoSearchDetails(
          db,
          games.map(game => game.gameId),
          true
        )
        const slug = await findSlug(db, actor, filter.q, ['user'])
        const named = slug != null && details.players.has(slug.id)
        const ids = named ? [slug.id] : [...details.players.keys()]
        const people = await describe(
          db,
          space,
          ids.map(userId => ({ userId, externalIds: [] })),
          readerOf(actor)
        )
        res.json(
          people
            .map(person => ({
              ...person,
              recentVideoTeams: details.players.get(person.userId) ?? []
            }))
            .filter(
              person =>
                named ||
                person.shortName.toLowerCase().includes(filter.q.toLowerCase())
            )
            .sort(
              (a, b) =>
                [
                  a.shortName.localeCompare(b.shortName),
                  a.userId.localeCompare(b.userId)
                ].find(order => order !== 0) ?? 0
            )
            .slice(filter.offset, filter.offset + filter.limit)
        )
        return
      }
      if (req.query.forTeam !== undefined) {
        const ask = candidateQueryOf(req.query)
        res.json(
          await rosterCandidates(
            db,
            actor,
            ask,
            space,
            await visibleScopes(db, actor.userId, actor.isAdmin)
          )
        )
        return
      }
      const guardedBy = req.query.guardedBy
      if (guardedBy !== undefined) {
        if (guardedBy !== 'me') throw badRequest('guardedBy must be me')
        if (req.query.externalId !== undefined) {
          throw badRequest('Ask by externalId or by guardedBy, not both')
        }
        const guarded = await guardedPlayers(db, actor.userId)
        const people = await describe(
          db,
          space,
          guarded.map(userId => ({ userId, externalIds: [] })),
          readerOf(actor)
        )
        res.json(
          people.sort((a, b) => {
            const byName = a.shortName.localeCompare(b.shortName)
            return byName === 0 ? a.userId.localeCompare(b.userId) : byName
          })
        )
        return
      }
      // Asked for nothing, it would be a list of everybody, which is not what
      // this is for.
      const asked = externalIdsAsked(req.query.externalId)
      if (asked == null) throw badRequest('externalId is required')
      const scopes = await visibleScopes(db, actor.userId, actor.isAdmin)
      const system = req.query.system
      if (system != null && (typeof system !== 'string' || system === ''))
        throw badRequest('system must be a nonempty string')
      const matches = await usersByExternalId(
        db,
        asked,
        scopes,
        actor.userId,
        system
      )
      res.json(await describe(db, space, matches, readerOf(actor)))
    })
  )

  return router
}

/**
 * The person a whole slug names, by id and public short name alone, or
 * nobody. Past the guessing limit (`findSlug`), only somebody whose page the
 * reader may open.
 */
async function personBySlug(
  db: Kysely<Database>,
  actor: Actor,
  query: Record<string, unknown>
): Promise<SlugPerson[]> {
  if (Object.keys(query).length > 1)
    throw badRequest('slug cannot be combined with other parameters')
  if (typeof query.slug !== 'string' || query.slug.trim() === '')
    throw badRequest('slug must be one whole slug')
  const slug = await findSlug(db, actor, query.slug, ['user'])
  if (slug == null) return []
  const open = await db
    .selectFrom('users')
    .select('id')
    .where('id', '=', slug.id)
    .where('disabled_at', 'is', null)
    .executeTakeFirst()
  if (open == null) return []
  if (slug.pastLimit) {
    const scopes = await visibleScopes(db, actor.userId, actor.isAdmin)
    const reached = await openablePeople(db, scopes, actor.userId, [slug.id])
    if (!reached.has(slug.id)) return []
  }
  const names = await shortNamesOf(db, [slug.id])
  return [{ userId: slug.id, shortName: names.get(slug.id) ?? '' }]
}

/**
 * Each person's name, in full for those `reader` may read in full, and
 * picture, beside what was already known.
 */
async function describe(
  db: Kysely<Database>,
  space: SpaceSettings | undefined,
  people: Array<Pick<UserMatch, 'userId' | 'externalIds'>>,
  reader: Reader | undefined
): Promise<UserMatch[]> {
  if (people.length === 0) return []
  const rows = await db
    .selectFrom('users')
    .leftJoin('gumbo_ids', 'gumbo_ids.user_id', 'users.id')
    .select([
      'gumbo_ids.gumbo_id as gumboId',
      'id',
      'display_name as displayName',
      'first_name as firstName',
      'last_name as lastName',
      'avatar_path as avatarPath'
    ])
    .where(
      'id',
      'in',
      people.map(person => person.userId)
    )
    .execute()
  const names = await publicNames(
    db,
    rows.map(person => ({ person })),
    { reader }
  )
  const byId = new Map(rows.map(row => [row.id, row]))
  return people.map(person => {
    const row = byId.get(person.userId)
    return {
      ...person,
      gumboId: row?.gumboId ?? null,
      shortName: names.get(person.userId) ?? '',
      avatarUrl: space == null ? null : imageUrl(space, row?.avatarPath ?? null)
    }
  })
}

async function usersByExternalId(
  db: Kysely<Database>,
  externalIds: string[],
  scopes: VisibleScopes,
  actorUserId: string,
  system?: string
): Promise<Array<Pick<UserMatch, 'userId' | 'externalIds'>>> {
  let query = db
    .selectFrom('external_ids')
    .innerJoin('users', 'users.id', 'external_ids.entity_id')
    .select(['entity_id as entityId', 'external_id as externalId'])
    .where('entity_type', '=', 'user')
    .where('external_id', 'in', externalIds)
  if (system != null) query = query.where('system', '=', system)
  const rows = await query.execute()

  const held: Array<{ userId: string; externalId: string }> = []
  for (const row of rows) {
    // A row that does not hold a user id points at nobody to answer with.
    let userId: string
    try {
      userId = asUserId(row.entityId)
    } catch {
      continue
    }
    held.push({ userId, externalId: row.externalId })
  }
  const survivors = await survivorsOf(
    db,
    held.map(row => row.userId)
  )

  const bySurvivor = new Map<string, Set<string>>()
  for (const row of held) {
    const survivor = survivors.get(row.userId)
    if (survivor == null) continue
    const ids = bySurvivor.get(survivor) ?? new Set<string>()
    ids.add(row.externalId)
    bySurvivor.set(survivor, ids)
  }

  const out: Array<Pick<UserMatch, 'userId' | 'externalIds'>> = []
  for (const [userId, ids] of bySurvivor) {
    const person = await onePerson(db, userId)
    const teams = await teamsOf(db, person.userIds)
    const isSelf = person.userIds.includes(actorUserId)
    if (!canSeePerson(scopes, isSelf, teams)) continue
    out.push({ userId, externalIds: [...ids].sort() })
  }
  return out.sort((a, b) => a.userId.localeCompare(b.userId))
}
