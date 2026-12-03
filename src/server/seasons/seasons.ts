import { createHash } from 'node:crypto'

import {
  type Kysely,
  type SelectQueryBuilder,
  sql,
  type Transaction
} from 'kysely'

import { badRequest, conflict, notFound } from '../../common/errors'
import {
  asDivisionPairs,
  type DivisionPair
} from '../../common/gameRules/pairs'
import { asStoredGameRules } from '../../common/gameRules/stored'
import { calendarDateText } from '../../common/groupCreation'
import { makeId } from '../../common/ids'
import type { PublicGroup } from '../../common/publicGroups'
import type {
  CreateSeason,
  SeasonDetail,
  SeasonDivision,
  SeasonPage,
  SeasonSummary,
  UpdateSeason
} from '../../common/seasons'
import { sameJson, servedGameRules } from '../../common/servedGameRules'
import { programsOpen } from '../assessments/programs'
import type { Actor } from '../auth/sessions'
import type { Database } from '../db/database'
import { seasonGameRules } from '../gameRules/chain'
import { noteUnlockedGamesBelow } from '../gameRules/unlockedGames'
import { leaguePictures } from '../groups/leaguePictures'
import { servedLocality } from '../groups/publicSummary'
import { canAdminister } from '../groups/rights'
import { imageUrl, PROFILE_SIZE } from '../media/imageUrls'
import type { SpaceSettings } from '../media/spacesHls'
import { groupScopeIds, noteScopeChange } from '../socket/syncRevision'
import { supersedeDatedRequests, supersedeSeasonRequests } from './dates'
import { orderDivisions, reorderDivisions } from './order'

/**
 * A league's seasons (`157thinSeasons`), behind `/seasons`: what each holds,
 * in the league's division order, and the writes the season routes make.
 * Who may make them is the routes' to check (`requireSeasonAdmin`).
 *
 * A write that changes what a division's screen shows notes that division
 * (`noteScopeChange`), which is how its open screens, and its league's
 * League page, hear of it: a date edit the divisions whose dates changed
 * (a new first day, which moves the season on Home, all of the season's),
 * a copy the new divisions, a sort the sorted ones. Creating a season, which
 * holds no division yet, and deleting one, which holds none any more, note
 * nothing. A league division need not be in any season: it reports straight
 * to its league until one of the league's administrators adds it to one.
 */

/** How many seasons a page holds when the reader does not say. */
export const SEASON_PAGE = 20

const CALENDAR = 'YYYY-MM-DD'

/** The columns a copied division takes from the one it copies. */
const COPIED_COLUMNS = [
  'name',
  'age_group',
  'logo_path',
  'logo_sha256',
  'logo_source',
  'logo_updated_at',
  'picture_catalog_id',
  'term',
  'playing_time_rules',
  'game_rules',
  'fence_distance_ft',
  'era_innings',
  'spectator_access',
  'player_name_privacy'
] as const

/** The schedule settings a copied division takes, without dates or blackouts. */
const COPIED_SCHEDULE_COLUMNS = [
  'field_ids',
  'field_size',
  'game_minutes',
  'buffer_minutes',
  'regular_games',
  'exhibition_games',
  'doubleheaders',
  'max_games_on_weekdays',
  'max_games_on_weekend',
  'prefer_game_on'
] as const

/** Each season's divisions, in the league's division order. */
export async function seasonDivisions(
  db: Kysely<Database>,
  space: SpaceSettings,
  seasonIds: string[]
): Promise<Map<string, SeasonDivision[]>> {
  const held = new Map(seasonIds.map(id => [id, [] as SeasonDivision[]]))
  if (seasonIds.length === 0) return held
  const rows = await db
    .selectFrom('divisions')
    .leftJoin(
      'division_umpire_priorities as p',
      'p.division_id',
      'divisions.id'
    )
    .select([
      'divisions.id',
      'divisions.name',
      'divisions.season_id',
      'divisions.league_id',
      'divisions.logo_path',
      'divisions.starts_on',
      'p.position'
    ])
    .select(
      sql<number>`(select count(*)::int from division_teams t where t.division_id = divisions.id and t.active)`.as(
        'teams'
      )
    )
    .where('divisions.season_id', 'in', seasonIds)
    .execute()
  const pictures = await leaguePictures(
    db,
    space,
    rows.map(row => row.league_id)
  )
  for (const row of orderDivisions(rows))
    held.get(row.season_id!)?.push({
      id: row.id,
      name: row.name,
      logoUrl: imageUrl(space, row.logo_path),
      leaguePictureUrl:
        row.league_id == null ? null : (pictures.get(row.league_id) ?? null),
      teams: row.teams
    })
  return held
}

/** The most divisions `leagueDivisionGroups` answers, newest first. */
export const LEAGUE_DIVISIONS_LIMIT = 500

/**
 * Every division of the league, in a season or in none, as
 * `GET /divisions?view=public&league=` answers them, each as a public
 * group carries a league division (`publicGroup`): the league's name as its
 * parent, the league's picture and locality, and its season. Newest start
 * first, then by name and id, at most `LEAGUE_DIVISIONS_LIMIT`. One query,
 * over the league's divisions only (index `divisions_league`): no games,
 * teams or people. 404 for a league there is not.
 */
export async function leagueDivisionGroups(
  db: Kysely<Database>,
  space: SpaceSettings,
  leagueId: string
): Promise<PublicGroup[]> {
  const rows = await db
    .selectFrom('leagues')
    .leftJoin('divisions', 'divisions.league_id', 'leagues.id')
    .leftJoin('seasons', 'seasons.id', 'divisions.season_id')
    .select([
      'leagues.name as leagueName',
      'leagues.logo_path as leagueLogoPath',
      'leagues.locality as leagueLocality',
      'divisions.id',
      'divisions.name',
      'divisions.starts_on',
      'divisions.ends_on',
      'divisions.timezone',
      'divisions.logo_path',
      'divisions.dates_overridden',
      'seasons.id as seasonId',
      'seasons.name as seasonName'
    ])
    .where('leagues.id', '=', leagueId)
    .orderBy('divisions.starts_on', ob => ob.desc().nullsLast())
    .orderBy('divisions.name')
    .orderBy('divisions.id')
    // A league adds divisions year after year: its newest, a bounded read.
    .limit(LEAGUE_DIVISIONS_LIMIT)
    .execute()
  if (rows.length === 0) throw notFound()
  const [first] = rows
  const leaguePictureUrl = imageUrl(space, first.leagueLogoPath, PROFILE_SIZE)
  const divisions: PublicGroup[] = []
  // The rows read are the newest; the database's name order is not the app's.
  const held = rows.flatMap(({ id, name, ...row }) =>
    id == null || name == null ? [] : [{ ...row, id, name }]
  )
  for (const row of orderDivisions(held))
    divisions.push({
      id: row.id,
      kind: 'division',
      name: row.name,
      parentNames: [first.leagueName],
      imageUrl: imageUrl(space, row.logo_path, PROFILE_SIZE),
      // Each is a row of its own, so each gets its own copy.
      locality: servedLocality(first.leagueLocality),
      startsOn: calendarDateText(row.starts_on),
      endsOn: calendarDateText(row.ends_on),
      timezone: row.timezone ?? 'UTC',
      external: false,
      leagueId,
      leaguePictureUrl,
      season:
        row.seasonId == null || row.seasonName == null
          ? null
          : { id: row.seasonId, name: row.seasonName },
      datesOverridden: row.dates_overridden === true
    })
  return divisions
}

/** A season as its row reads, without its divisions. */
type SeasonRow = Omit<SeasonSummary, 'divisions'>

/** The seasons as `seasonsQuery` reads them, with their divisions. */
async function summaries(
  db: Kysely<Database>,
  space: SpaceSettings,
  rows: SeasonRow[]
): Promise<SeasonSummary[]> {
  const divisions = await seasonDivisions(
    db,
    space,
    rows.map(row => row.id)
  )
  return rows.map(row => ({ ...row, divisions: divisions.get(row.id) ?? [] }))
}

function seasonsQuery(
  db: Kysely<Database>
): SelectQueryBuilder<Database, 'seasons', SeasonRow> {
  return db
    .selectFrom('seasons')
    .select([
      'seasons.id',
      'seasons.name',
      'seasons.timezone',
      'seasons.league_id as leagueId'
    ])
    .select([
      sql<string>`to_char(seasons.starts_on, ${CALENDAR})`.as('startsOn'),
      sql<string>`to_char(seasons.ends_on, ${CALENDAR})`.as('endsOn')
    ])
}

/**
 * A page of the league's seasons, newest-ending first; `more` while seasons
 * remain after it. 404 for a league there is not.
 */
export async function seasonPage(
  db: Kysely<Database>,
  space: SpaceSettings,
  leagueId: string,
  page: { limit: number; offset: number }
): Promise<SeasonPage> {
  const league = await db
    .selectFrom('leagues')
    .select('id')
    .where('id', '=', leagueId)
    .executeTakeFirst()
  if (league == null) throw notFound()
  const rows = await seasonsQuery(db)
    .where('seasons.league_id', '=', leagueId)
    .orderBy('seasons.ends_on', 'desc')
    .orderBy('seasons.starts_on', 'desc')
    .orderBy('seasons.name')
    .orderBy('seasons.id')
    .limit(page.limit + 1)
    .offset(page.offset)
    .execute()
  return {
    seasons: await summaries(db, space, rows.slice(0, page.limit)),
    more: rows.length > page.limit
  }
}

/**
 * The season's division pairs that name only its own divisions. A division
 * can leave its season without the season being written (a move to another
 * season, or out of its league), so its pairs stay in `division_pairs`: they
 * are neither served, kept by the next save, nor applied.
 */
export async function seasonPairs(
  db: Kysely<Database>,
  seasonId: string,
  raw: unknown
): Promise<DivisionPair[]> {
  const pairs = asDivisionPairs(raw)
  if (pairs.length === 0) return pairs
  const held = new Set(
    (
      await db
        .selectFrom('divisions')
        .select('id')
        .where('season_id', '=', seasonId)
        .execute()
    ).map(row => row.id)
  )
  return pairs.filter(pair => held.has(pair.a) && held.has(pair.b))
}

/** What only a season's administrators read: its own rules and pairs. */
type AdminFields = 'gameRules' | 'divisionPairs'

/** A season as served: its stored rules go only to an administrator. */
export type ServedSeasonDetail = Omit<SeasonDetail, AdminFields> &
  Partial<Pick<SeasonDetail, AdminFields>>

/** The season's own stored rules and its pairs, for its administrators. */
async function storedRulesOf(
  db: Kysely<Database>,
  seasonId: string
): Promise<Pick<SeasonDetail, AdminFields>> {
  const row = await db
    .selectFrom('seasons')
    .select(['game_rules', 'division_pairs'])
    .where('id', '=', seasonId)
    .executeTakeFirstOrThrow()
  const pairs = await seasonPairs(db, seasonId, row.division_pairs)
  return {
    gameRules:
      row.game_rules == null ? null : asStoredGameRules(row.game_rules),
    divisionPairs: pairs.length === 0 ? null : pairs
  }
}

/**
 * One season, with its league and whether `actor` may manage it (its
 * league's administrators may), and the Game Rules it resolves to; its
 * administrators also read its own rules and division pairs. 404 when there
 * is none.
 */
export async function seasonDetail(
  db: Kysely<Database>,
  space: SpaceSettings,
  seasonId: string,
  actor?: Actor
): Promise<ServedSeasonDetail> {
  const row = await seasonsQuery(db)
    .innerJoin('leagues', 'leagues.id', 'seasons.league_id')
    .select(['leagues.name as leagueName', 'leagues.logo_path'])
    .where('seasons.id', '=', seasonId)
    .executeTakeFirst()
  if (row == null) throw notFound()
  const { leagueName, logo_path: logoPath, ...season } = row
  const [summary] = await summaries(db, space, [season])
  // A machine opens none of its screens.
  const person = actor?.apiTokenId == null ? actor : undefined
  const canManage =
    person != null &&
    (await canAdminister(db, person, { kind: 'league', id: season.leagueId }))
  return {
    ...summary,
    league: {
      id: season.leagueId,
      name: leagueName,
      logoUrl: imageUrl(space, logoPath, PROFILE_SIZE)
    },
    canManage,
    ...(person == null
      ? { canOpenAssessments: false, canOpenDrafts: false }
      : await programsOpen(
          db,
          person,
          { leagueId: season.leagueId, seasonId },
          canManage
        )),
    ...(canManage ? await storedRulesOf(db, seasonId) : {}),
    resolvedGameRules: servedGameRules(await seasonGameRules(db, seasonId))
  }
}

/**
 * One of the league's seasons, for a write that puts something in it: 404
 * for another league's. The caller holds the parent graph's shared lock, so
 * the season is not deleted under it.
 */
export async function leagueSeason(
  db: Kysely<Database>,
  leagueId: string,
  seasonId: string
): Promise<{ id: string; name: string }> {
  const season = await db
    .selectFrom('seasons')
    .select(['id', 'name'])
    .where('id', '=', seasonId)
    .where('league_id', '=', leagueId)
    .executeTakeFirst()
  if (season == null) throw notFound('Choose a season of this league')
  return season
}

/**
 * Makes a season in its league, holding no division yet, and answers its id.
 * Its retry key replays, as a group's create does (`creation_idempotency`):
 * the same key with the same details answers the season it made first, and
 * makes nothing; with other details it is 409. The caller holds the key's
 * lock (`creationLock`).
 */
export async function createSeason(
  trx: Transaction<Database>,
  userId: Actor['userId'],
  body: CreateSeason,
  at: Date
): Promise<string> {
  const hash = createHash('sha256')
    .update(JSON.stringify({ kind: 'season', ...body }))
    .digest('hex')
  const held = await trx
    .selectFrom('creation_idempotency')
    .select(['body_hash', 'response'])
    .where('user_id', '=', userId)
    .where('key', '=', body.idempotencyKey)
    .executeTakeFirst()
  if (held != null) {
    if (held.body_hash !== hash)
      throw conflict(
        'This retry key already belongs to different season details'
      )
    return (held.response as { id: string }).id
  }
  const id = makeId('season')
  await trx
    .insertInto('seasons')
    .values({
      id,
      league_id: body.leagueId,
      name: body.name,
      starts_on: body.startsOn,
      ends_on: body.endsOn,
      timezone: body.timezone,
      created_at: at,
      updated_at: at
    })
    .execute()
  await trx
    .insertInto('creation_idempotency')
    .values({
      user_id: userId,
      key: body.idempotencyKey,
      body_hash: hash,
      response: { id }
    })
    .execute()
  return id
}

/** The lock a create with this retry key holds, as a group's create does. */
export function creationLock(
  userId: Actor['userId'],
  idempotencyKey: string
): string {
  return `creation:${userId}:${idempotencyKey}`
}

/** Each of the season's divisions that takes its dates, with those dates. */
async function datedDivisions(
  trx: Transaction<Database>,
  seasonId: string
): Promise<Map<string, string>> {
  const rows = await trx
    .selectFrom('divisions')
    .select('id')
    .select(
      sql<string>`to_char(starts_on, ${CALENDAR}) || ' ' || to_char(ends_on, ${CALENDAR}) || ' ' || timezone`.as(
        'dates'
      )
    )
    .where('season_id', '=', seasonId)
    .where('dates_overridden', '=', false)
    .execute()
  return new Map(rows.map(row => [row.id, row.dates]))
}

/**
 * Renames the season, changes its dates, or sets its Game Rules and division
 * pairs. A date sent alone keeps the stored other one, and the end may not
 * precede the start. The new dates reach every division that takes the
 * season's (`seasons_dates_to_divisions`); those whose dates changed have
 * their pending requests superseded, since the terms named the old dates,
 * and are noted. The pending parent requests that link a division into the
 * season are superseded too, since their terms gave its old dates. A new
 * first day moves the season among those on Home, so the divisions with dates
 * of their own are noted too. A pair naming a division outside the season is
 * dropped, not refused (`seasonPairs`), and none left stores null. When the
 * rules or pairs change, the season's unlocked games around now are noted
 * (`noteUnlockedGamesBelow`). The caller holds the parent graph's lock, as a
 * division's move does, so no division leaves between the read and the
 * write. Answers the divisions whose dates changed.
 */
export async function updateSeason(
  trx: Transaction<Database>,
  seasonId: string,
  fields: UpdateSeason,
  at: Date
): Promise<string[]> {
  const season = await seasonsQuery(trx)
    .where('seasons.id', '=', seasonId)
    .executeTakeFirst()
  if (season == null) throw notFound()
  const startsOn = fields.startsOn ?? season.startsOn
  const endsOn = fields.endsOn ?? season.endsOn
  if (endsOn < startsOn) throw badRequest('End date precedes start date')
  if (Object.keys(fields).length === 0) return []
  const timezone = fields.timezone ?? season.timezone
  const before = await datedDivisions(trx, seasonId)
  const pairs =
    fields.divisionPairs == null
      ? fields.divisionPairs
      : await seasonPairs(trx, seasonId, fields.divisionPairs)
  const rulesBefore = await trx
    .selectFrom('seasons')
    .select(['game_rules', 'division_pairs'])
    .where('id', '=', seasonId)
    .executeTakeFirst()
  const gameRules =
    fields.gameRules === undefined ? undefined : (fields.gameRules ?? null)
  const divisionPairs =
    pairs === undefined
      ? undefined
      : pairs == null || pairs.length === 0
        ? null
        : pairs
  await trx
    .updateTable('seasons')
    .set({
      ...(fields.name == null ? {} : { name: fields.name }),
      ...(gameRules === undefined
        ? {}
        : {
            game_rules: gameRules == null ? null : JSON.stringify(gameRules)
          }),
      ...(divisionPairs === undefined
        ? {}
        : {
            division_pairs:
              divisionPairs == null ? null : JSON.stringify(divisionPairs)
          }),
      starts_on: startsOn,
      ends_on: endsOn,
      timezone,
      updated_at: at
    })
    .where('id', '=', seasonId)
    .execute()
  if (
    startsOn !== season.startsOn ||
    endsOn !== season.endsOn ||
    timezone !== season.timezone
  )
    await supersedeSeasonRequests(trx, seasonId, at)
  const after = await datedDivisions(trx, seasonId)
  const changed = [...after]
    .filter(([id, dates]) => before.get(id) !== dates)
    .map(([id]) => id)
  if (changed.length > 0) await supersedeDatedRequests(trx, changed, at)
  const noted = [...changed]
  if (startsOn !== season.startsOn) {
    const own = await trx
      .selectFrom('divisions')
      .select('id')
      .where('season_id', '=', seasonId)
      .where('dates_overridden', '=', true)
      .execute()
    noted.push(...own.map(row => row.id))
  }
  for (const id of noted) noteScopeChange(trx, groupScopeIds('division', id))
  // Every game of its divisions not locked yet is served other rules now.
  if (
    (gameRules !== undefined &&
      !sameJson(rulesBefore?.game_rules ?? null, gameRules)) ||
    (divisionPairs !== undefined &&
      !sameJson(rulesBefore?.division_pairs ?? null, divisionPairs))
  )
    await noteUnlockedGamesBelow(trx, { kind: 'season', id: seasonId }, at)
  return changed
}

/**
 * Deletes the season once it holds nothing: 409 while it holds a division, an
 * assessment or a draft. A division moved out leaves its old season here,
 * empty, for this. The players added straight to it go with it.
 */
export async function deleteSeason(
  trx: Transaction<Database>,
  seasonId: string
): Promise<void> {
  const held = await trx
    .selectFrom('divisions')
    .select('id')
    .where('season_id', '=', seasonId)
    .limit(1)
    .executeTakeFirst()
  if (held != null) throw conflict('Move or remove its divisions first')
  for (const [table, what] of [
    ['league_assessments', 'an assessment'],
    ['league_drafts', 'a draft']
  ] as const) {
    const kept = await trx
      .selectFrom(table)
      .select('id')
      .where('season_id', '=', seasonId)
      .limit(1)
      .executeTakeFirst()
    if (kept != null)
      throw conflict(`A season that has ${what} cannot be deleted`)
  }
  await trx.deleteFrom('seasons').where('id', '=', seasonId).execute()
}

/**
 * Appends to the season's division pairs the source season's pairs whose two
 * divisions were both copied, naming the copies. A pair with a division that
 * was not copied is not carried.
 */
async function copyPairs(
  trx: Transaction<Database>,
  seasonId: string,
  fromSeasonId: string,
  copyOf: ReadonlyMap<string, string>
): Promise<void> {
  const rows = await trx
    .selectFrom('seasons')
    .select(['id', 'division_pairs'])
    .where('id', 'in', [seasonId, fromSeasonId])
    .execute()
  const pairsOf = (id: string): DivisionPair[] =>
    asDivisionPairs(rows.find(row => row.id === id)?.division_pairs)
  const carried = pairsOf(fromSeasonId).flatMap(pair => {
    const a = copyOf.get(pair.a)
    const b = copyOf.get(pair.b)
    return a == null || b == null ? [] : [{ ...pair, a, b }]
  })
  if (carried.length === 0) return
  await trx
    .updateTable('seasons')
    .set({
      division_pairs: JSON.stringify(
        asDivisionPairs([...pairsOf(seasonId), ...carried])
      )
    })
    .where('id', '=', seasonId)
    .execute()
}

/**
 * Makes one division in the season for each division of another season of
 * its league, in that season's order: its settings and its schedule settings,
 * never its teams, games, people, roles, umpire needs or dates, which are this
 * season's. The copies of divisions a manual sort placed join the end of the
 * sorted ones, in that order; those of divisions with no position have none,
 * and go by their dates as any division made in the season does. All are
 * noted. Answers their ids.
 *
 * With a retry key it replays, as a create does (`creation_idempotency`): the
 * same key for the same two seasons answers the copies it made first, and
 * copies nothing again; for others it is 409. The caller holds the key's lock
 * (`creationLock`).
 */
export async function copyDivisions(
  trx: Transaction<Database>,
  seasonId: string,
  fromSeasonId: string,
  retry?: { userId: Actor['userId']; idempotencyKey: string }
): Promise<string[]> {
  const hash = createHash('sha256')
    .update(JSON.stringify({ kind: 'copy-divisions', seasonId, fromSeasonId }))
    .digest('hex')
  if (retry != null) {
    const held = await trx
      .selectFrom('creation_idempotency')
      .select(['body_hash', 'response'])
      .where('user_id', '=', retry.userId)
      .where('key', '=', retry.idempotencyKey)
      .executeTakeFirst()
    if (held != null) {
      if (held.body_hash !== hash)
        throw conflict('This retry key already belongs to another copy')
      return (held.response as { ids: string[] }).ids
    }
  }
  const seasons = await seasonsQuery(trx)
    .where('seasons.id', 'in', [seasonId, fromSeasonId])
    .execute()
  const season = seasons.find(row => row.id === seasonId)
  if (season == null) throw notFound()
  const from = seasons.find(row => row.id === fromSeasonId)
  if (fromSeasonId === seasonId)
    throw badRequest('Choose another season of this league')
  // Deleted since the sheet was read, say: not there, not another league's.
  if (from == null) throw notFound('Choose a season of this league')
  if (from.leagueId !== season.leagueId)
    throw conflict('That season belongs to another league')
  const sources = orderDivisions(
    await trx
      .selectFrom('divisions')
      .leftJoin(
        'division_umpire_priorities as p',
        'p.division_id',
        'divisions.id'
      )
      .select(['divisions.id', 'divisions.starts_on', 'p.position'])
      .select(COPIED_COLUMNS.map(column => `divisions.${column}` as const))
      .where('divisions.season_id', '=', fromSeasonId)
      .execute()
  )
  const copies: string[] = []
  /** The copies of divisions that hold a position, in their order. */
  const sorted: string[] = []
  for (const source of sources) {
    const id = makeId('division')
    const copied = Object.fromEntries(
      COPIED_COLUMNS.map(column => [column, source[column]])
    ) as Pick<typeof source, (typeof COPIED_COLUMNS)[number]>
    await trx
      .insertInto('divisions')
      .values({
        ...copied,
        id,
        league_id: season.leagueId,
        season_id: seasonId,
        // The season's dates, which the trigger would give it anyway.
        year: Number(season.startsOn.slice(0, 4)),
        starts_on: season.startsOn,
        ends_on: season.endsOn,
        timezone: season.timezone
      })
      .execute()
    const schedule = await trx
      .selectFrom('division_schedule_settings')
      .select(COPIED_SCHEDULE_COLUMNS)
      .where('division_id', '=', source.id)
      .executeTakeFirst()
    if (schedule != null)
      await trx
        .insertInto('division_schedule_settings')
        .values({
          ...schedule,
          division_id: id,
          starts_on: season.startsOn,
          ends_on: season.endsOn
        })
        .execute()
    copies.push(id)
    if (source.position != null) sorted.push(id)
  }
  await copyPairs(
    trx,
    seasonId,
    fromSeasonId,
    new Map(sources.map((source, i) => [source.id, copies[i]]))
  )
  await reorderDivisions(trx, season.leagueId, sorted)
  for (const id of copies) noteScopeChange(trx, groupScopeIds('division', id))
  if (retry != null)
    await trx
      .insertInto('creation_idempotency')
      .values({
        user_id: retry.userId,
        key: retry.idempotencyKey,
        body_hash: hash,
        response: { ids: copies }
      })
      .execute()
  return copies
}

/**
 * Sorts the season's divisions: `divisionIds` must list each of them once and
 * nothing else (400). They swap the slots they hold in the league's order,
 * which the umpire priority screen shows too, and are noted.
 */
export async function sortDivisions(
  trx: Transaction<Database>,
  seasonId: string,
  leagueId: string,
  divisionIds: unknown
): Promise<void> {
  const refused = badRequest('List every division of this season once')
  if (
    !Array.isArray(divisionIds) ||
    divisionIds.some(id => typeof id !== 'string') ||
    new Set(divisionIds).size !== divisionIds.length
  )
    throw refused
  const held = await trx
    .selectFrom('divisions')
    .select('id')
    .where('season_id', '=', seasonId)
    .execute()
  const own = new Set(held.map(row => row.id))
  if (
    divisionIds.length !== own.size ||
    divisionIds.some(id => !own.has(id as string))
  )
    throw refused
  await reorderDivisions(trx, leagueId, divisionIds as string[])
  for (const id of divisionIds as string[])
    noteScopeChange(trx, groupScopeIds('division', id))
}
