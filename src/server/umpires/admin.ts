import type { Kysely, Selectable, Transaction } from 'kysely'

import { badRequest, conflict, notFound } from '../../common/errors'
import { calendarDateText } from '../../common/groupCreation'
import { makeId } from '../../common/ids'
import {
  type UmpireCertification,
  type UmpireDivision,
  type UmpireLevel,
  umpireLevelName,
  type UmpirePerson,
  umpirePositions,
  type UmpireTypeCount
} from '../../common/umpires'
import { localDate } from '../../common/umpireTime'
import type { VisibleScopes } from '../access'
import { type OnePerson, onePerson } from '../admin/people'
import type { Database, UmpireLevelsTable } from '../db/database'
import { publicNames, type PublicPerson } from '../groups/playerNamePrivacy'
import { imageUrl } from '../media/imageUrls'
import type { MediaContext } from '../media/mediaContext'
import { orderDivisions, reorderDivisions } from '../seasons/order'
import { personAffiliations } from '../users/personAffiliations'
import { fullNamesFor, type Reader } from '../users/readerNames'
import { requireType, types } from './types'

export async function levels(
  db: Kysely<Database>,
  leagueId: string
): Promise<UmpireLevel[]> {
  return await db
    .selectFrom('umpire_levels')
    .select(['id', 'name', 'position'])
    .select(eb =>
      eb
        .exists(
          eb
            .selectFrom('division_umpire_requirements')
            .select('division_id')
            .whereRef('level_id', '=', 'umpire_levels.id')
        )
        .$castTo<boolean>()
        .as('inUse')
    )
    .where('league_id', '=', leagueId)
    .orderBy('position')
    .orderBy('id')
    .execute()
}
export async function addLevel(
  db: Transaction<Database>,
  leagueId: string,
  raw: unknown
): Promise<UmpireLevel> {
  const held = await levels(db, leagueId)
  let name: string
  try {
    name = umpireLevelName(
      raw,
      held.map(l => l.name)
    )
  } catch (e) {
    throw badRequest((e as Error).message)
  }
  const level = {
    id: makeId('umpireLevel'),
    name,
    position: (held.at(-1)?.position ?? -1) + 1
  }
  await db
    .insertInto('umpire_levels')
    .values({ ...level, league_id: leagueId })
    .execute()
  return { ...level, inUse: false }
}
export async function requireLevel(
  db: Kysely<Database>,
  leagueId: string,
  id: string
): Promise<Selectable<UmpireLevelsTable>> {
  const level = await db
    .selectFrom('umpire_levels')
    .selectAll()
    .where('id', '=', id)
    .where('league_id', '=', leagueId)
    .executeTakeFirst()
  if (level == null) throw notFound('No umpire level in this league')
  return level
}
export async function removeLevel(
  db: Transaction<Database>,
  leagueId: string,
  id: string
): Promise<void> {
  await requireLevel(db, leagueId, id)
  await db
    .deleteFrom('umpire_assignments')
    .where(
      'game_id',
      'in',
      db
        .selectFrom('games')
        .innerJoin(
          'division_umpire_requirements as r',
          'r.division_id',
          'games.division_id'
        )
        .select('games.id')
        .where('r.level_id', '=', id)
    )
    .execute()
  await db.deleteFrom('umpire_levels').where('id', '=', id).execute()
}
/** Whether a division is current or upcoming: it ends today or later, its time. */
function divisionCurrent(
  division: { ends_on: unknown; timezone: string },
  now: number
): boolean {
  return (
    calendarDateText(division.ends_on)! >= localDate(now, division.timezone)
  )
}
/**
 * The league's division ids: those `requirements` lists, current and upcoming,
 * and those that have ended.
 */
export async function leagueDivisions(
  db: Kysely<Database>,
  leagueId: string,
  now: number
): Promise<{ current: Set<string>; ended: Set<string> }> {
  const rows = await db
    .selectFrom('divisions')
    .select(['id', 'ends_on', 'timezone'])
    .where('league_id', '=', leagueId)
    .execute()
  const current = new Set<string>()
  const ended = new Set<string>()
  for (const row of rows)
    (divisionCurrent(row, now) ? current : ended).add(row.id)
  return { current, ended }
}
export async function requirements(
  db: Kysely<Database>,
  leagueId: string,
  now: number,
  media?: MediaContext
): Promise<UmpireDivision[]> {
  const rows = await db
    .selectFrom('divisions')
    .leftJoin(
      'division_umpire_requirements as r',
      'r.division_id',
      'divisions.id'
    )
    .leftJoin('umpire_levels as l', 'l.id', 'r.level_id')
    .leftJoin(
      'division_umpire_priorities as p',
      'p.division_id',
      'divisions.id'
    )
    .innerJoin('leagues', 'leagues.id', 'divisions.league_id')
    .select([
      'divisions.id',
      'divisions.name',
      'divisions.logo_path',
      'leagues.logo_path as league_logo_path',
      'divisions.starts_on',
      'divisions.ends_on',
      'divisions.timezone',
      'r.level_id',
      'l.name as level_name',
      'p.position'
    ])
    .where('divisions.league_id', '=', leagueId)
    .execute()
  const counts = await db
    .selectFrom('division_umpire_type_requirements as c')
    .innerJoin('umpire_types as t', 't.id', 'c.type_id')
    .select([
      'c.division_id',
      'c.type_id',
      'c.required_count',
      'c.optional_count'
    ])
    .where('t.league_id', '=', leagueId)
    .orderBy('t.position')
    .orderBy('t.id')
    .execute()
  // The league's division order, which every season's divisions follow too.
  return orderDivisions(rows)
    .filter(row => divisionCurrent(row, now))
    .map(row => ({
      id: row.id,
      name: row.name,
      logoUrl: media == null ? null : imageUrl(media.space, row.logo_path),
      leagueId,
      leaguePictureUrl:
        media == null ? null : imageUrl(media.space, row.league_logo_path),
      priority: row.position,
      requirement:
        row.level_id == null
          ? null
          : {
              levelId: row.level_id,
              levelName: row.level_name!,
              types: counts
                .filter(c => c.division_id === row.id)
                .map(c => ({
                  typeId: c.type_id,
                  required: c.required_count,
                  optional: c.optional_count
                }))
            }
    }))
}
/**
 * Writes the league's division order for `divisionIds`, the current and
 * upcoming divisions first to last: they take the positions they already
 * held, plus new ones after the league's last for those with none. Every
 * other division keeps its position, so an ended season keeps its order.
 */
export async function savePriority(
  db: Transaction<Database>,
  leagueId: string,
  divisionIds: string[]
): Promise<void> {
  await reorderDivisions(db, leagueId, divisionIds)
}
export async function applyRequirements(
  db: Transaction<Database>,
  leagueId: string,
  body: { divisionIds?: unknown; levelId?: unknown; types?: unknown },
  now: number
): Promise<void> {
  if (
    !Array.isArray(body?.divisionIds) ||
    body.divisionIds.length === 0 ||
    body.divisionIds.length > 500 ||
    body.divisionIds.some(id => typeof id !== 'string') ||
    typeof body.levelId !== 'string' ||
    !Array.isArray(body.types)
  )
    throw badRequest('Choose divisions, a level and type counts')
  await requireLevel(db, leagueId, body.levelId)
  const catalog = await types(db, leagueId)
  const ids = new Set<string>()
  const counts: UmpireTypeCount[] = body.types.map(c => {
    if (
      c == null ||
      typeof c.typeId !== 'string' ||
      ids.has(c.typeId) ||
      !Number.isInteger(c.required) ||
      c.required < 0 ||
      c.required > 6 ||
      !Number.isInteger(c.optional) ||
      c.optional < 0 ||
      c.optional > 6
    )
      throw badRequest('Choose unique types and counts from 0 through 6')
    ids.add(c.typeId)
    return { typeId: c.typeId, required: c.required, optional: c.optional }
  })
  if (
    catalog.length === 0 ||
    ids.size !== catalog.length ||
    catalog.some(t => !ids.has(t.id))
  )
    throw conflict('Umpire types changed. Reload requirements and try again.')
  const eligible = new Set(
    (await requirements(db, leagueId, now)).map(r => r.id)
  )
  const slots = umpirePositions(catalog, counts).map(p => p.slot)
  for (const divisionId of new Set<string>(body.divisionIds)) {
    if (!eligible.has(divisionId))
      throw badRequest('Choose a current or upcoming division in this league')
    await db
      .insertInto('division_umpire_requirements')
      .values({ division_id: divisionId, level_id: body.levelId })
      .onConflict(oc =>
        oc
          .column('division_id')
          .doUpdateSet({ level_id: body.levelId as string })
      )
      .execute()
    await db
      .deleteFrom('division_umpire_type_requirements')
      .where('division_id', '=', divisionId)
      .execute()
    await db
      .insertInto('division_umpire_type_requirements')
      .values(
        counts.map(c => ({
          division_id: divisionId,
          type_id: c.typeId,
          required_count: c.required,
          optional_count: c.optional
        }))
      )
      .execute()
    let deletion = db
      .deleteFrom('umpire_assignments')
      .where(
        'game_id',
        'in',
        db
          .selectFrom('games')
          .select('id')
          .where('division_id', '=', divisionId)
      )
    if (slots.length > 0) deletion = deletion.where('slot', 'not in', slots)
    await deletion.execute()
  }
}
/**
 * Resolve aliases before unioning affiliation and role rows. Names leave here
 * abbreviated, except those `reader` may read in full, and `query` matches
 * the name each row shows, and the stored names only of those.
 */
export async function people(
  db: Kysely<Database>,
  leagueId: string,
  query?: string,
  media?: MediaContext,
  reader?: Reader,
  /** What the reader may see, for the affiliation lines; none leaves them empty. */
  scopes?: VisibleScopes,
  /** The person `query` names as a slug: alone, when the search may find them. */
  slugged?: string
): Promise<UmpirePerson[]> {
  return (
    await peopleWithAccounts(
      db,
      leagueId,
      query,
      media,
      reader,
      scopes,
      slugged
    )
  ).people
}

/**
 * `people`, with each person's accounts as the walk here resolved them (their
 * open row and every row merged into it), for a caller that reads by person
 * and would otherwise resolve them all again.
 */
export async function peopleWithAccounts(
  db: Kysely<Database>,
  leagueId: string,
  query?: string,
  media?: MediaContext,
  reader?: Reader,
  scopes?: VisibleScopes,
  slugged?: string
): Promise<{ people: UmpirePerson[]; accounts: Map<string, OnePerson> }> {
  if (query?.trim() === '') return { people: [], accounts: new Map() }
  const users = await db
    .selectFrom('users')
    .select([
      'id',
      'first_name',
      'last_name',
      'display_name',
      'avatar_path',
      'merged_into',
      'disabled_at'
    ])
    .execute()
  const mergedInto = new Map(users.map(u => [u.id, u.merged_into]))
  const canonical = new Map<string, string>()
  for (const u of users) {
    let survivor = u.id
    const walked = new Set([survivor])
    // Match onePerson's bounded traversal without querying once per account.
    for (let depth = 0; depth < 16; depth += 1) {
      const next = mergedInto.get(survivor)
      if (next == null || walked.has(next)) break
      walked.add(next)
      survivor = next
    }
    canonical.set(u.id, survivor)
  }
  const canon = (id: string): string => canonical.get(id) ?? id
  const teams = await db
    .selectFrom('teams')
    .select(['id', 'name'])
    .where(eb =>
      eb.or([
        eb('league_id', '=', leagueId),
        eb(
          'id',
          'in',
          db
            .selectFrom('division_teams')
            .innerJoin(
              'divisions',
              'divisions.id',
              'division_teams.division_id'
            )
            .select('team_id')
            .where('divisions.league_id', '=', leagueId)
        )
      ])
    )
    .execute()
  const members =
    teams.length === 0
      ? []
      : await db
          .selectFrom('memberships')
          .select(['user_id', 'team_id', 'is_player'])
          .where(
            'team_id',
            'in',
            teams.map(t => t.id)
          )
          .execute()
  const leagueMembers = await db
    .selectFrom('league_members')
    .select('user_id')
    .where('league_id', '=', leagueId)
    .execute()
  const divisionMembers = await db
    .selectFrom('division_members')
    .innerJoin('divisions', 'divisions.id', 'division_members.division_id')
    .select('user_id')
    .where('divisions.league_id', '=', leagueId)
    .execute()
  const initial = new Set(
    [...members, ...leagueMembers, ...divisionMembers].map(m =>
      canon(m.user_id)
    )
  )
  const links = await db
    .selectFrom('user_links')
    .selectAll()
    .where('kind', 'in', ['guardian', 'family'])
    .execute()
  const population = new Set(initial)
  for (const l of links) {
    if (initial.has(canon(l.user_id))) population.add(canon(l.related_user_id))
    if (initial.has(canon(l.related_user_id))) population.add(canon(l.user_id))
  }
  // Whoever holds a role on the league, one of its divisions or one of its
  // teams, its administrators included, so one may grant themselves; their
  // relatives come in only by their own ties.
  const roleHolders = await db
    .selectFrom('scope_roles')
    .select('user_id')
    .where(eb =>
      eb.or([
        eb.and([
          eb('scope_type', '=', 'league'),
          eb('scope_id', '=', leagueId)
        ]),
        eb.and([
          eb('scope_type', '=', 'division'),
          eb(
            'scope_id',
            'in',
            db
              .selectFrom('divisions')
              .select('id')
              .where('league_id', '=', leagueId)
          )
        ]),
        ...(teams.length === 0
          ? []
          : [
              eb.and([
                eb('scope_type', '=', 'team'),
                eb(
                  'scope_id',
                  'in',
                  teams.map(t => t.id)
                )
              ])
            ])
      ])
    )
    .execute()
  for (const row of roleHolders) population.add(canon(row.user_id))
  const roles = new Set(
    (
      await db
        .selectFrom('league_umpires')
        .select('user_id')
        .where('league_id', '=', leagueId)
        .execute()
    ).map(r => canon(r.user_id))
  )
  const pool = users.filter(
    u =>
      u.merged_into == null &&
      u.disabled_at == null &&
      (query == null
        ? roles.has(u.id)
        : population.has(u.id) && !roles.has(u.id))
  )
  const players = new Set([
    ...links
      .filter(l => l.kind === 'guardian')
      .map(l => canon(l.related_user_id)),
    ...members.filter(m => m.is_player).map(m => canon(m.user_id))
  ])
  const asPerson = (u: (typeof pool)[number]): PublicPerson => ({
    person: {
      id: u.id,
      firstName: u.first_name,
      lastName: u.last_name,
      displayName: u.display_name
    },
    player: players.has(u.id)
  })
  const holds = (name: string | null | undefined, typed: string): boolean =>
    name?.toLowerCase().includes(typed) === true
  // A search matches the name the row shows, and the stored names only of
  // those the reader reads in full: a hidden surname finds nobody. The
  // public label is read for the whole pool, and who reads in full only for
  // the rows the search can match, so a keystroke asks about a handful.
  const typed = query?.trim().toLowerCase()
  // Everybody of the pool is found by the name shown too, so a slug tells
  // nothing the guessing limit would hide.
  const named = pool.filter(u => u.id === slugged)
  let matching = named.length > 0 ? named : pool
  /** Found by a stored name alone: kept only if the reader reads it. */
  const byStored = new Set<string>()
  if (typed != null && named.length === 0) {
    const shown = await publicNames(db, pool.map(asPerson))
    matching = pool.filter(u => {
      if (holds(shown.get(u.id), typed)) return true
      if (
        ![u.first_name, u.last_name, u.display_name].some(n => holds(n, typed))
      )
        return false
      byStored.add(u.id)
      return true
    })
  }
  const full = await fullNamesFor(
    db,
    reader,
    matching.map(u => u.id)
  )
  const rows = matching.filter(u => !byStored.has(u.id) || full.has(u.id))
  // The list's people, each in the built-in format or their own as a
  // player, and in full for whoever may read them so.
  const names = await publicNames(db, rows.map(asPerson), {
    reader,
    readsFull: full
  })
  // Their affiliation lines name only the league's teams.
  const affiliations = await personAffiliations(
    db,
    rows.map(u => u.id),
    { reader, scopes, teams: new Set(teams.map(t => t.id)), readsFull: full }
  )
  const certifications = await db
    .selectFrom('umpire_certifications as c')
    .innerJoin('umpire_levels as l', 'l.id', 'c.level_id')
    .select(['c.user_id', 'c.level_id', 'c.type_id', 'c.enabled'])
    .where('l.league_id', '=', leagueId)
    .execute()
  const accounts = new Map<string, OnePerson>(
    rows.map(u => [u.id, { userId: u.id, userIds: [u.id] }])
  )
  for (const [account, survivor] of canonical)
    if (account !== survivor) accounts.get(survivor)?.userIds.push(account)
  const listed = rows
    .map(u => {
      const certs = new Map<string, UmpireCertification>()
      for (const c of certifications.filter(c => canon(c.user_id) === u.id)) {
        const key = JSON.stringify([c.level_id, c.type_id])
        const held = certs.get(key)
        certs.set(key, {
          levelId: c.level_id,
          typeId: c.type_id,
          enabled: c.enabled || held?.enabled === true
        })
      }
      return {
        id: u.id,
        name: String(names.get(u.id)),
        avatarUrl: media == null ? null : imageUrl(media.space, u.avatar_path),
        affiliations: affiliations.get(u.id) ?? '',
        certifications: [...certs.values()]
      }
    })
    .sort((a, b) => {
      const order = a.name.localeCompare(b.name)
      return order === 0 ? a.id.localeCompare(b.id) : order
    })
  return { people: listed, accounts }
}
export async function grant(
  db: Transaction<Database>,
  leagueId: string,
  userId: string,
  actorId: string
): Promise<void> {
  const person = await onePerson(db, userId)
  const user = await db
    .selectFrom('users')
    .select(['id', 'display_name'])
    .where('id', '=', person.userId)
    .where('disabled_at', 'is', null)
    .executeTakeFirst()
  if (user == null) throw notFound('No person')
  const held = await db
    .selectFrom('league_umpires')
    .select('user_id')
    .where('league_id', '=', leagueId)
    .where('user_id', 'in', person.userIds)
    .executeTakeFirst()
  if (held != null) return
  // Asked as a reader of every name: the check answers nobody, and the
  // search must find them by the whole name stored.
  if (
    !(
      await people(db, leagueId, user.display_name, undefined, {
        userId: actorId,
        isAdmin: true
      })
    ).some(p => p.id === person.userId)
  )
    throw badRequest('Choose a person affiliated with this league')
  await db
    .insertInto('league_umpires')
    .values({
      league_id: leagueId,
      user_id: person.userId,
      granted_by: actorId
    })
    .onConflict(oc => oc.doNothing())
    .execute()
}
export async function revoke(
  db: Transaction<Database>,
  leagueId: string,
  userId: string
): Promise<void> {
  const person = await onePerson(db, userId)
  await db
    .deleteFrom('league_umpires')
    .where('league_id', '=', leagueId)
    .where('user_id', 'in', person.userIds)
    .execute()
  await db
    .deleteFrom('umpire_assignments')
    .where('user_id', 'in', person.userIds)
    .where(
      'game_id',
      'in',
      db
        .selectFrom('games')
        .innerJoin('divisions', 'divisions.id', 'games.division_id')
        .select('games.id')
        .where('divisions.league_id', '=', leagueId)
        .where('games.status', '!=', 'final')
    )
    .execute()
}
export async function certify(
  db: Transaction<Database>,
  leagueId: string,
  userId: string,
  body: { levelId?: unknown; typeId?: unknown; enabled?: unknown }
): Promise<void> {
  const person = await onePerson(db, userId)
  if (
    typeof body?.levelId !== 'string' ||
    typeof body.typeId !== 'string' ||
    typeof body.enabled !== 'boolean'
  )
    throw badRequest('Choose a level, type and certification')
  await requireLevel(db, leagueId, body.levelId)
  await requireType(db, leagueId, body.typeId)
  const role = await db
    .selectFrom('league_umpires')
    .select('user_id')
    .where('league_id', '=', leagueId)
    .where('user_id', 'in', person.userIds)
    .executeTakeFirst()
  if (role == null) throw badRequest('Not an umpire for this league')
  await db
    .deleteFrom('umpire_certifications')
    .where('user_id', 'in', person.userIds)
    .where('level_id', '=', body.levelId)
    .where('type_id', '=', body.typeId)
    .execute()
  await db
    .insertInto('umpire_certifications')
    .values({
      user_id: person.userId,
      level_id: body.levelId,
      type_id: body.typeId,
      enabled: body.enabled
    })
    .execute()
}
