import { type Kysely, type RawBuilder, sql } from 'kysely'

import { HttpError } from '../../common/errors'
import type { NamedPerson } from '../../common/names'
import {
  assignedScore,
  compareMatches,
  fold,
  type Matchable,
  type MatchScore,
  matchScore,
  ownWords,
  type ScoredMatch,
  wordsOf
} from '../../common/search/match'
import type { SearchAsk, SearchGroupKind } from '../../common/search/types'
import { type FullNameGrants, guardedRows } from '../access'
import {
  eligibleAssessor,
  eligibleAssessorOne,
  eligiblePoolPlayer,
  eligiblePoolPlayerOne
} from '../assessments/access'
import type { Actor } from '../auth/sessions'
import type { Database } from '../db/database'
import { type ReaderNaming, readerNaming } from '../groups/playerNamePrivacy'
import { canAdminister } from '../groups/rights'
import { adminReadsInFull } from '../seasons/players'
import { findSlug, type SlugMatch } from '../slugs/slugs'
import { readerOf } from '../users/readerNames'
import {
  addablePlayer,
  type CandidateTarget,
  candidateTarget,
  heldSql,
  shownMatchWords
} from '../users/rosterCandidates'
import { cityCoordinates, countrySpellings, regionSpellings } from './locations'
import {
  emptyReach,
  reachTeamsSql,
  type SearchReach,
  searchReach
} from './reach'
import { adminLeagueIdsOf, type ReaderReads } from './readerCache'

/**
 * What a search can answer, before any ranking but its own: in mode `all`,
 * at most `PER_KIND` leagues, divisions, teams and people; in mode `people`,
 * at most `PEOPLE_ONLY_MAX` people. Either way up to 80 candidates. In mode
 * `adminLeagues`, at most `PER_KIND` leagues, all of them the reader's to
 * administer.
 *
 * Every query narrows in SQL first. An organization is kept when any typed
 * word is in its folded name (`ts_name_fold`) or its locality's folded city,
 * region or country (a division's is its league's), the best
 * `PREFILTER_ROWS` of each kind by words found, then words found at a word's
 * start, then a shorter name; `lexicographicTop`'s key then picks the
 * `PER_KIND`. A city pill keeps the organizations in that city first and
 * widens to the nearest outside it, in `RING_MILES` rings, in the same one
 * query per kind. A region or country pill only filters.
 *
 * People are found only inside the reader's reach (`searchReach`), or
 * through the reader's own guardian links, and only with no pill, by the
 * name the reader is shown (`readerNaming`), or by their stored first and
 * last names typed whole (`shownMatchWords`). Mode `people` with `forTeam`
 * (Add Existing Player) finds only somebody every typed word finds, each in
 * a name word of its own (`keepsPerson`, `ownWords`), and lists them with
 * nothing typed too, nearest first by `tier`. Mode `people` with `forLeague`
 * (a league's player or assessor search) finds people only among the
 * league's players (`eligiblePoolPlayer`) or assessors (`eligibleAssessor`)
 * instead of the reach, and nobody for a reader who may not administer the
 * league.
 *
 * Text that is a whole slug (`findSlug`) finds the one group or person it
 * names, whatever the pill, and is then the whole answer: any league,
 * division, season or full team, and for a signed-in reader any person, in
 * reach or not. Nothing else finds a season. Mode `adminLeagues` finds only a
 * league the reader administers, Add Existing Player only whom its add accepts
 * (`addablePlayer`), and a league search only whom it finds by name. A slug nobody may be offered by searches as words.
 */
export const PER_KIND = 20
/** The most people mode `people` gathers: as many as mode `all`'s four kinds. */
export const PEOPLE_ONLY_MAX = 4 * PER_KIND
export const PREFILTER_ROWS = 200
/**
 * The most people rows a search reads, `PREFILTER_ROWS` at a time, to fill
 * its answer past rows a hidden surname alone found.
 */
export const PEOPLE_SCAN = 1000
export const RING_MILES = 5
/**
 * With a pill and nothing typed, the most organizations of a kind whose
 * recent activity is read, nearest first, to list the `PER_KIND` most
 * recently active of.
 */
export const ACTIVITY_ROWS = 200
/** The most typed words a search reads; more are left out. */
export const TYPED_WORDS_MAX = 8

const EARTH_MILES = 3958.8

/** A league, division or team a search may answer. */
export interface GroupCandidate extends Matchable {
  kind: SearchGroupKind
  /** Its city, region and country: a division's are its league's. */
  place: [string | null, string | null, string | null]
  logoPath: string | null
  /** A division's league's picture, which it is drawn with when it has none. */
  leagueLogoPath: string | null
  /** A team's or division's league. */
  leagueId: string | null
  /** A division's dates, `YYYY-MM-DD`. */
  startsOn: string | null
  endsOn: string | null
  /** A division's season; null for one with no league, a team or a league. */
  season: { id: string; name: string } | null
  /** Inside the chosen location, or true when there is none. */
  inside: boolean
  /** With a city pill, the miles from that city; null for no coordinates. */
  miles: number | null
  /** With no typed text, its most recent game or team event. */
  lastActivityAt: Date | null
  /** In mode `adminLeagues`, whether the league has a season; else null. */
  hasSeason: boolean | null
}

/** A person a search may answer, named as the reader is shown them. */
export interface PersonCandidate extends Matchable {
  kind: 'person'
  firstName: string | null
  lastName: string | null
  displayName: string
  avatarPath: string | null
  bats: 'left' | 'right' | 'switch' | null
  throws: 'left' | 'right' | null
  gumboId: number | null
  /**
   * Mode `people` with `forTeam`: how near the person is to the reader and
   * the target, as Add Existing Player orders an empty field. `mine` plays
   * on, or holds a place on, one of the reader's teams, or is one the reader
   * guards; `division` is on a team of the target's division (the game's, or any
   * the team is in); `league` is anybody else in the reach. Null otherwise.
   */
  tier: PersonTier | null
  /**
   * The typed words (folded) that found this person: each matched one of
   * the names the reader may find them by. None with nothing typed; every
   * typed word in mode `people` with `forTeam`.
   */
  matched: string[]
}

/** How near a person found for Add Existing Player is, nearest first. */
export const PERSON_TIERS = ['mine', 'division', 'league'] as const
export type PersonTier = (typeof PERSON_TIERS)[number]

export type Candidate = GroupCandidate | PersonCandidate

/** What `gather` found, and what it read on the way. */
export interface Gathered {
  /** The folded typed words, at most `TYPED_WORDS_MAX`. */
  typed: string[]
  reach: SearchReach
  /** Each kind's best, at most `PER_KIND` of each, in no particular order. */
  candidates: Array<ScoredMatch<Candidate>>
  /** The people's names as the reader reads them. */
  naming: ReaderNaming | null
  /** Mode `people` with `forTeam`: where the person would be added. */
  target: CandidateTarget | null
  /** The text was a slug, and the one candidate, or `season`, is what it names. */
  bySlug: boolean
  /** The season a slug named; there is then no candidate. */
  season?: SlugSeason
}

/** A season its slug found, with the league it is drawn with. */
export interface SlugSeason {
  id: string
  name: string
  leagueId: string
  leagueName: string
  leagueLogoPath: string | null
}

const NO_MATCH: MatchScore = { matched: 0, points: 0, coverage: 0, words: [] }

/** Text compared as `LIKE` matches it: `%`, `_` and `\` only themselves. */
function literal(word: string): string {
  return word.replace(/[\\%_]/g, '\\$&')
}

/**
 * The order of a search's answer. Typed text ranks by `compareMatches`,
 * after, with a city pill, inside the city first and then by 5-mile ring
 * outward. No typed text ranks by recent activity, then nearest, then name.
 */
export function candidateOrder(
  ask: Pick<SearchAsk, 'text' | 'location'>
): (a: ScoredMatch<Candidate>, b: ScoredMatch<Candidate>) => number {
  const typed = wordsOf(ask.text).length > 0
  const city = ask.location?.kind === 'city'
  const ring = (candidate: Candidate): number =>
    candidate.kind === 'person' || candidate.inside
      ? -1
      : candidate.miles == null
        ? Infinity
        : Math.floor(candidate.miles / RING_MILES)
  const miles = (candidate: Candidate): number =>
    candidate.kind === 'person' || candidate.inside
      ? 0
      : (candidate.miles ?? Infinity)
  const activity = (candidate: Candidate): number =>
    candidate.kind === 'person'
      ? -Infinity
      : (candidate.lastActivityAt?.getTime() ?? -Infinity)
  return (a, b) => {
    if (city) {
      const rings = ring(a.candidate) - ring(b.candidate)
      if (rings !== 0 && !Number.isNaN(rings)) return rings
    }
    if (typed) return compareMatches(a, b)
    if (a.candidate.kind === 'person' && b.candidate.kind === 'person')
      return personOrder(a.candidate, b.candidate)
    const recent = activity(b.candidate) - activity(a.candidate)
    if (recent !== 0 && !Number.isNaN(recent)) return recent
    const near = miles(a.candidate) - miles(b.candidate)
    if (near !== 0 && !Number.isNaN(near)) return near
    return compareMatches(a, b)
  }
}

/** People with nothing typed: nearest tier, then name, then id. */
function personOrder(a: PersonCandidate, b: PersonCandidate): number {
  const tier = (person: PersonCandidate): number =>
    person.tier == null
      ? PERSON_TIERS.length
      : PERSON_TIERS.indexOf(person.tier)
  const tiers = tier(a) - tier(b)
  if (tiers !== 0) return tiers
  const names = fold(a.name).localeCompare(fold(b.name))
  if (names !== 0) return names
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/**
 * The SQL of a group's most recent game or team event, by its id
 * (`idRef`): a team's own, a division's games and its teams' events, a
 * league's divisions' games and its teams' events.
 */
export function lastActivitySql(
  kind: SearchGroupKind,
  idRef: RawBuilder<string>
): RawBuilder<Date | null> {
  if (kind === 'team')
    return sql<Date | null>`greatest(
      (select max(g.start_at) from games g
        where g.home_team_id = ${idRef} or g.away_team_id = ${idRef}),
      (select max(e.start_at) from team_events e where e.team_id = ${idRef}))`
  if (kind === 'division')
    return sql<Date | null>`greatest(
      (select max(g.start_at) from games g where g.division_id = ${idRef}),
      (select max(e.start_at) from team_events e
        where e.team_id in (
          select team_id from division_team_parents where division_id = ${idRef}
          union
          select team_id from division_teams where division_id = ${idRef} and active)))`
  return sql<Date | null>`greatest(
    (select max(g.start_at) from games g
      where g.division_id in (select id from divisions where league_id = ${idRef})),
    (select max(e.start_at) from team_events e
      where e.team_id in (select id from teams where league_id = ${idRef})))`
}

/** The miles from a point to a row's `latitude` and `longitude`. */
export function milesSql(
  latitude: number,
  longitude: number,
  rowLatitude: RawBuilder<number | null>,
  rowLongitude: RawBuilder<number | null>
): RawBuilder<number | null> {
  return sql<number | null>`(${EARTH_MILES}::float8 * 2 * asin(least(1, sqrt(
    power(sin(radians(${rowLatitude} - ${latitude}::float8) / 2), 2)
    + cos(radians(${latitude}::float8)) * cos(radians(${rowLatitude}))
      * power(sin(radians(${rowLongitude} - ${longitude}::float8) / 2), 2)))))`
}

/** The leagues a reader administers: these, or every one (null). */
interface AdminLeagues {
  leagueIds: readonly string[] | null
}

/** A kind's rows; of leagues, those of `admin` alone when it is given. */
function sourceOf(
  kind: SearchGroupKind,
  admin?: AdminLeagues
): RawBuilder<unknown> {
  if (kind === 'league')
    return sql`select l.id, l.name, l.locality, l.latitude, l.longitude,
        l.logo_path, null::text as league_logo_path, null::text as league_id,
        null::text as starts_on, null::text as ends_on,
        null::text as season_id, null::text as season_name
      from leagues l${
        admin?.leagueIds == null
          ? sql``
          : sql` where l.id = any(${[...admin.leagueIds]}::text[])`
      }`
  if (kind === 'division')
    return sql`select s.id, s.name, l.locality, l.latitude, l.longitude,
        s.logo_path, l.logo_path as league_logo_path, s.league_id,
        s.starts_on::text as starts_on, s.ends_on::text as ends_on,
        z.id as season_id, z.name as season_name
      from divisions s left join leagues l on l.id = s.league_id
        left join seasons z on z.id = s.season_id`
  return sql`select t.id, t.name, t.locality, t.latitude, t.longitude,
      t.logo_path, null::text as league_logo_path, t.league_id,
      null::text as starts_on, null::text as ends_on,
      null::text as season_id, null::text as season_name
    from teams t where t.kind = 'full' and t.merged_into is null`
}

interface GroupRow {
  id: string
  name: string
  city: string | null
  region: string | null
  country: string | null
  logo_path: string | null
  league_logo_path: string | null
  league_id: string | null
  starts_on: string | null
  ends_on: string | null
  season_id: string | null
  season_name: string | null
  inside: boolean
  miles: number | null
  last_activity: Date | null
  has_season: boolean | null
}

function groupCandidate(kind: SearchGroupKind, row: GroupRow): GroupCandidate {
  return {
    kind,
    id: row.id,
    name: row.name,
    place: [row.city, row.region, row.country],
    logoPath: row.logo_path,
    leagueLogoPath: row.league_logo_path,
    leagueId: row.league_id,
    startsOn: row.starts_on,
    endsOn: row.ends_on,
    season:
      row.season_id == null || row.season_name == null
        ? null
        : { id: row.season_id, name: row.season_name },
    inside: row.inside,
    miles: row.miles == null ? null : Number(row.miles),
    lastActivityAt: row.last_activity,
    hasSeason: row.has_season
  }
}

/** Whether the league `id` has a season, asked only of an administrator's. */
const hasSeasonSql = (
  admin: AdminLeagues | undefined,
  id: RawBuilder<unknown>
): RawBuilder<unknown> =>
  admin == null
    ? sql`null::boolean`
    : sql`exists (select 1 from seasons z where z.league_id = ${id})`

/**
 * The group a slug named; none for a placeholder team, or for a league that is
 * not one of `admin` when that is given.
 */
async function groupBySlug(
  db: Kysely<Database>,
  kind: SearchGroupKind,
  id: string,
  admin?: AdminLeagues
): Promise<GroupCandidate | undefined> {
  const { rows } = await sql<GroupRow>`
    select src.id, src.name, src.locality->>'city' as city,
        src.locality->>'region' as region, src.locality->>'country' as country,
        src.logo_path, src.league_logo_path, src.league_id, src.starts_on,
        src.ends_on, src.season_id, src.season_name, true as inside, null::float8 as miles,
        null::timestamptz as last_activity, ${hasSeasonSql(admin, sql`src.id`)} as has_season
      from (${sourceOf(kind, admin)}) src
      where src.id = ${id}`.execute(db)
  return rows[0] == null ? undefined : groupCandidate(kind, rows[0])
}

/** The season a slug named, or none when it has just been deleted. */
async function seasonBySlug(
  db: Kysely<Database>,
  id: string
): Promise<SlugSeason | undefined> {
  return await db
    .selectFrom('seasons')
    .innerJoin('leagues', 'leagues.id', 'seasons.league_id')
    .select([
      'seasons.id',
      'seasons.name',
      'leagues.id as leagueId',
      'leagues.name as leagueName',
      'leagues.logo_path as leagueLogoPath'
    ])
    .where('seasons.id', '=', id)
    .executeTakeFirst()
}

/** One kind's organizations for this search: at most `PER_KIND`. */
async function gatherKind(
  db: Kysely<Database>,
  kind: SearchGroupKind,
  ask: SearchAsk,
  typed: string[],
  admin?: AdminLeagues
): Promise<Array<ScoredMatch<GroupCandidate>>> {
  const location = ask.location
  const fields = [sql`f.fname`, sql`f.fcity`, sql`f.fregion`, sql`f.fcountry`]
  const hit = (word: string): RawBuilder<boolean> =>
    sql<boolean>`(${sql.join(
      fields.map(
        field => sql`${field} like '%' || ts_name_fold(${literal(word)}) || '%'`
      ),
      sql` or `
    )})`
  const atStart = (word: string): RawBuilder<boolean> =>
    sql<boolean>`(f.fwords like '% ' || ts_name_fold(${literal(word)}) || '%')`
  const count = (
    test: (word: string) => RawBuilder<boolean>
  ): RawBuilder<number> =>
    sql<number>`(${sql.join(
      typed.map(word => sql`(case when ${test(word)} then 1 else 0 end)`),
      sql` + `
    )})`
  const insideCity =
    location?.kind === 'city'
      ? sql<boolean>`(f.fcity = ts_name_fold(${location.city ?? ''})
          and f.fregion in (${sql.join(regionSpellings(location.country, location.region ?? ''))})
          and f.fcountry in (${sql.join(countrySpellings(location.country))}))`
      : null
  const inside =
    location == null
      ? sql<boolean>`true`
      : location.kind === 'city'
        ? insideCity!
        : location.kind === 'region'
          ? sql<boolean>`(f.fregion in (${sql.join(regionSpellings(location.country, location.region ?? ''))})
              and f.fcountry in (${sql.join(countrySpellings(location.country))}))`
          : sql<boolean>`(f.fcountry in (${sql.join(countrySpellings(location.country))}))`
  const point = location?.kind === 'city' ? cityCoordinates(location) : null
  const miles =
    point == null
      ? sql<number | null>`null::float8`
      : milesSql(
          point.latitude,
          point.longitude,
          sql`f.latitude`,
          sql`f.longitude`
        )
  // A city widens to what has coordinates; a region or country only filters.
  const where =
    location == null
      ? sql`true`
      : point != null
        ? sql`(${inside} or f.latitude is not null)`
        : inside
  const ring =
    point == null
      ? sql``
      : sql`case when ${inside} then -1 else floor(${miles} / ${RING_MILES}::float8) end,`
  const text = typed.length > 0
  const folded = sql`
    f as (
      select src.*,
        ts_name_fold(src.name) as fname,
        ts_name_fold(src.locality->>'city') as fcity,
        ts_name_fold(src.locality->>'region') as fregion,
        ts_name_fold(src.locality->>'country') as fcountry,
        ' ' || regexp_replace(concat_ws(' ', ts_name_fold(src.name),
            ts_name_fold(src.locality->>'city'),
            ts_name_fold(src.locality->>'region'),
            ts_name_fold(src.locality->>'country')),
          '[^[:alnum:]'']+', ' ', 'g') as fwords
      from src
    )`
  const columns = sql`f.id, f.name, f.locality->>'city' as city,
      f.locality->>'region' as region, f.locality->>'country' as country,
      f.logo_path, f.league_logo_path, f.league_id, f.starts_on, f.ends_on,
      f.season_id, f.season_name, ${inside} as inside, ${miles} as miles,
      ${hasSeasonSql(admin, sql`f.id`)} as has_season`
  // Typed text ranks by words found. With a pill and nothing typed, the
  // nearest `ACTIVITY_ROWS` (by ring, distance, then name) are kept first,
  // and only theirs read for recent activity, the order they are then
  // listed in: three aggregates a row over the whole pill would be a scan.
  const { rows } = text
    ? await sql<GroupRow>`
    with src as (${sourceOf(kind, admin)}), ${folded}
    select ${columns}, null::timestamptz as last_activity
    from f
    where ${where} and (${sql.join(typed.map(hit), sql` or `)})
    order by ${location == null ? sql`` : sql`${inside} desc,`} ${ring}
      ${count(hit)} desc, ${count(atStart)} desc, length(f.name),
      f.name, f.id
    limit ${PREFILTER_ROWS}
  `.execute(db)
    : await sql<GroupRow>`
    with src as (${sourceOf(kind, admin)}), ${folded},
    near as (
      select ${columns}
      from f
      where ${where}
      order by ${inside} desc, ${ring} ${miles} nulls first, f.name, f.id
      limit ${ACTIVITY_ROWS}
    )
    select near.*, ${lastActivitySql(kind, sql`near.id`)} as last_activity
    from near
    order by near.inside desc,
      ${
        point == null
          ? sql``
          : sql`case when near.inside then -1
              else floor(near.miles / ${RING_MILES}::float8) end,`
      }
      last_activity desc nulls last, near.miles nulls first, near.name, near.id
    limit ${PER_KIND}
  `.execute(db)
  const scored = rows.map(row => {
    const candidate = groupCandidate(kind, row)
    const score = text
      ? matchScore(typed, {
          name: wordsOf(candidate.name),
          place: candidate.place.flatMap(part =>
            part == null ? [] : wordsOf(part)
          )
        })
      : NO_MATCH
    return { candidate, score }
  })
  return scored
    .filter(entry => !text || entry.score.matched > 0)
    .sort(candidateOrder(ask))
    .slice(0, PER_KIND)
}

interface PersonRow {
  id: string
  first_name: string | null
  last_name: string | null
  display_name: string
  avatar_path: string | null
  bats: PersonCandidate['bats']
  throws: PersonCandidate['throws']
  gumbo_id: number | null
  tier: number | null
  /** False only for somebody a slug found whom no name would have. */
  reached: boolean
}

/** The folded stored names of `u`, the users row a people query reads. */
const STORED_NAMES = sql`ts_name_fold(concat_ws(' ', u.first_name, u.last_name, u.display_name))`

/** Whether `word` is in the stored names of `u`. */
function storedHit(word: string): RawBuilder<boolean> {
  return sql<boolean>`(${STORED_NAMES} like '%' || ts_name_fold(${literal(word)}) || '%')`
}

/**
 * Whether the stored names of `u` hold any one of the typed words, or with
 * `every` each of them; with no typed word, true. Add Existing Player (a
 * target) asks for every word: it keeps only somebody every typed word finds
 * (`keepsPerson`), and a word found in the name the reader is shown is in
 * the stored names too, so a row missing one is never kept, and reading it
 * would only page on through rows it then drops.
 */
export function storedNamesFound(
  typed: readonly string[],
  every: boolean
): RawBuilder<boolean> {
  if (typed.length === 0) return sql<boolean>`true`
  return sql<boolean>`(${sql.join(
    typed.map(storedHit),
    every ? sql` and ` : sql` or `
  )})`
}

/**
 * How many of the typed words the stored names of `u` hold, to read the rows
 * that hold most first; 0 with no typed word, and with `every`, where
 * `storedNamesFound` has asked for rows that hold them all.
 */
export function storedHits(
  typed: readonly string[],
  every: boolean
): RawBuilder<number> {
  if (typed.length === 0 || every) return sql<number>`0`
  return sql<number>`(${sql.join(
    typed.map(word => sql`(case when ${storedHit(word)} then 1 else 0 end)`),
    sql` + `
  )})`
}

/**
 * The people inside the reach whose stored names hold any typed word, or for
 * a target every typed word (with no typed word, everybody in it),
 * `PREFILTER_ROWS` of them from `offset` on, leaving out who the target
 * holds already.
 *
 * Inside the reach is a membership or a role on a reach team, on a team of
 * a reach division or league, or on a reach division or league itself; or a
 * guardian link to a player found so; or one of `guarded`, the reader's own
 * wards. For a target (Add Existing Player) only players are found: a
 * player membership on a team inside the reach, or one of `guarded`. A
 * person found under an account merged since is found as the account it was
 * merged into. With `league` (`leaguePeople`), whom it holds of `u` are
 * found in place of the reach and `guarded`.
 *
 * With `slug`, at most the one person it names, whatever they are called: of
 * `league`'s people, or for a target whom its add accepts (`addablePlayer`),
 * or else anybody. Past the guessing limit, only inside the reach.
 */
async function peopleRows(
  db: Kysely<Database>,
  actor: Actor,
  reach: SearchReach,
  guarded: string[],
  typed: string[],
  target: CandidateTarget | null,
  league: RawBuilder<boolean> | null,
  offset: number,
  slug?: SlugMatch
): Promise<PersonRow[]> {
  const teams = [...reach.teamIds]
  const divisions = [...reach.divisionIds]
  const leagues = [...reach.leagueIds]
  if (
    slug == null &&
    league == null &&
    teams.length + divisions.length + leagues.length + guarded.length === 0
  )
    return []
  const words = slug == null ? typed : []
  const hits = storedHits(words, target != null)
  const inside = sql<boolean>`u.id in (select id from resolved)`
  const mayFind =
    league ??
    (slug == null || slug.pastLimit
      ? inside
      : target == null
        ? sql<boolean>`true`
        : addablePlayer('u'))
  // Somebody only their slug reached is shown with no picture.
  const known =
    slug == null || league != null
      ? sql<boolean>`true`
      : sql<boolean>`(${inside} or u.id = ${actor.userId})`
  const tiers =
    target == null
      ? sql``
      : sql`,
    team_divisions as (
      select division_id, team_id from division_teams where active
      union
      select division_id, team_id from division_team_parents
    ),
    target_divisions as (${
      target.gameDivisionId != null
        ? sql`select ${target.gameDivisionId}::text as division_id`
        : sql`select division_id from team_divisions where team_id = ${target.teamId}`
    }),
    caller_teams as (
      select team_id from memberships where user_id = ${actor.userId}
      union
      select scope_id from scope_roles
        where user_id = ${actor.userId} and scope_type = 'team'
    ),
    -- Who plays on one of the caller's teams, or the target's divisions: a
    -- membership of the person or of an account merged into them. Read once
    -- here, for every person, not once per person in the tier: per person
    -- it scanned resolved for each of thousands of people, for minutes.
    caller_held as (
      select r.id from resolved r
        join memberships m on m.user_id = r.origin
        where m.team_id in (select team_id from caller_teams)
    ),
    division_held as (
      select r.id from resolved r
        join memberships m on m.user_id = r.origin
        where m.team_id in (select team_id from team_divisions
          where division_id in (select division_id from target_divisions))
    )`
  const tier =
    target == null
      ? sql<number | null>`null::int`
      : sql<number>`(case
          when u.id in (select unnest(${guarded}::text[]))
            or u.id in (select id from caller_held) then 0
          when u.id in (select id from division_held) then 1
          else 2
        end)`
  // Add Existing Player (a target) offers players only: whoever plays on a
  // team in reach, and the reader’s own guarded players, even on no team. Its
  // coaches, staff, spectators, guardians and scope holders are not.
  const players = target == null ? sql`` : sql`and m.is_player`
  const reached = sql`
    ${reachTeamsSql(reach)},
    found as (
      select m.user_id from memberships m
        join teams t on t.id = m.team_id and t.merged_into is null
        where m.team_id in (select id from inside_teams)
          ${players}
      ${
        target != null
          ? sql``
          : sql`union
      select user_id from scope_roles
        where (scope_type = 'team' and scope_id in (select id from inside_teams))
          or (scope_type = 'division' and scope_id in (select id from reach_divisions))
          or (scope_type = 'league' and scope_id in (select id from reach_leagues))
      union
      select user_id from division_members
        where division_id in (select id from reach_divisions)
      union
      select user_id from league_members
        where league_id in (select id from reach_leagues)`
      }
    ),
    linked as (
      select user_id from found
      ${
        target != null
          ? sql``
          : sql`union
      select l.user_id from user_links l
        where l.kind = 'guardian'
          and l.related_user_id in (select user_id from found)`
      }
      union
      select unnest(${guarded}::text[])
    ),
    resolved as (
      select user_id as origin, user_id as id from linked
      union
      select r.origin, u.merged_into from resolved r
        join users u on u.id = r.id
        where u.merged_into is not null
    )
    ${tiers}
    ${target == null ? sql`` : sql`, held as (${heldSql(target)})`},`
  const { rows } = await sql<PersonRow>`
    with recursive
    ${league == null ? reached : sql``}
    shown as (
      select u.id, u.first_name, u.last_name, u.display_name, u.avatar_path,
        u.bats, u.throws, g.gumbo_id, ${tier} as tier, ${hits} as hits,
        ${known} as reached
      from users u
      left join gumbo_ids g on g.user_id = u.id
      where ${mayFind} ${slug == null ? sql`` : sql`and u.id = ${slug.id}`}
        and u.merged_into is null and u.disabled_at is null
        and u.deleted_at is null
        and ${storedNamesFound(words, target != null)}
        ${target == null ? sql`` : sql`and u.id not in (select id from held where id is not null)`}
    )
    select id, first_name, last_name, display_name, avatar_path, bats, throws,
      gumbo_id, tier, reached
    from shown
    order by ${
      words.length === 0
        ? sql`tier nulls last, ts_name_fold(display_name)`
        : sql`hits desc, length(display_name)`
    }, id
    limit ${PREFILTER_ROWS} offset ${offset}
  `.execute(db)
  return rows
}

/**
 * Whether a person the typed words found (`matched`, the typed words that
 * found them, each with a name word of its own: `ownWords`) stays in the
 * answer. Add Existing Player (`forTeam`, a target) keeps only somebody
 * every typed word found, so a stranger's whole name never lists somebody in
 * reach who shares his first name; the search elsewhere keeps anybody one
 * found, best first by how many. With nothing typed, everybody stays.
 */
export function keepsPerson(
  typed: readonly string[],
  matched: readonly string[],
  forTeam: boolean
): boolean {
  if (typed.length === 0) return true
  return forTeam ? matched.length === typed.length : matched.length > 0
}

/**
 * A person's name words, each once it is in their names: the first and last
 * names' words, then those of the display name the first and last names do
 * not already hold. A roster player's display name is "First Last", and
 * read twice his names would let two typed words share one (`ownWords`).
 */
export function nameWords(
  first: string | null,
  last: string | null,
  display: string
): string[] {
  const words = wordsOf([first, last].join(' '))
  const unheld = [...words]
  const added = wordsOf(display).filter(word => {
    const at = unheld.indexOf(word)
    if (at < 0) return true
    unheld.splice(at, 1)
    return false
  })
  return [...words, ...added]
}

/**
 * How a person ranks for the typed words: by the name the reader is shown
 * (`shownWords`), or, for somebody the reader reads in full, by the stored
 * names when they match more. Add Existing Player (`forTeam`) ranks on the
 * words that decide whom it keeps: the person's name words once each
 * (`nameWords`), each typed word on one of its own (`assignedScore`), so a
 * display name that repeats the first and last names lifts nobody. The
 * search elsewhere ranks each typed word in turn on all three names
 * (`matchScore`). Somebody Add Existing Player keeps by the stored names
 * typed whole although the reader is shown less (`shownMatchWords`) ranks on
 * the words that kept him (`found`), as if read in full.
 */
export function personScore(
  typed: readonly string[],
  shownWords: readonly string[],
  row: {
    first_name: string | null
    last_name: string | null
    display_name: string
  },
  full: boolean,
  forTeam: boolean,
  found: readonly string[] | null = null
): MatchScore {
  const onShown = forTeam
    ? assignedScore(typed, shownWords)
    : matchScore(typed, { name: shownWords })
  const onStored = !full
    ? forTeam && found != null
      ? assignedScore(typed, found)
      : NO_MATCH
    : forTeam
      ? assignedScore(
          typed,
          nameWords(row.first_name, row.last_name, row.display_name)
        )
      : matchScore(typed, {
          name: wordsOf(
            [row.first_name, row.last_name, row.display_name].join(' ')
          )
        })
  return onStored.matched > onShown.matched ? onStored : onShown
}

/** Every name of `page` added to `into`. */
function addNaming(into: ReaderNaming, page: ReaderNaming): void {
  for (const [key, value] of page.names) into.names.set(key, value)
  for (const [key, value] of page.formats) into.formats.set(key, value)
  for (const [key, value] of page.compact) into.compact.set(key, value)
  for (const [key, value] of page.compactFormats)
    into.compactFormats.set(key, value)
  for (const id of page.readsFull) into.readsFull.add(id)
}

/**
 * People for this search, at most `max` (`PER_KIND`, or `PEOPLE_ONLY_MAX` in
 * mode `people`), and how the reader reads them. The rows are read
 * `PREFILTER_ROWS` at a time, each page named as it comes, until `max` are
 * found by the name the reader is shown, none are left, or `PEOPLE_SCAN`
 * have been read: a row a hidden surname alone found is not found, and
 * reading on finds whom it pushed out. `onPeople` hears of the first
 * page's first `max` rows only, as they start to be named.
 *
 * With `slug`, the one person it names, found by every typed word, and with
 * no picture when only the slug reached them.
 */
async function gatherPeople(
  db: Kysely<Database>,
  actor: Actor,
  reach: SearchReach,
  guarded: string[],
  typed: string[],
  target: CandidateTarget | null,
  league: RawBuilder<boolean> | null,
  /** Whom of some people the reader reads in full, by the search's own rule. */
  readsFull: ((userIds: string[]) => string[] | undefined) | undefined,
  max: number,
  grants: Promise<FullNameGrants> | undefined,
  onPeople?: GatherOptions['onPeople'],
  slug?: SlugMatch
): Promise<{
  people: Array<ScoredMatch<PersonCandidate>>
  naming: ReaderNaming | null
}> {
  const named = (row: PersonRow): NamedPerson => ({
    id: row.id,
    firstName: row.first_name,
    lastName: row.last_name,
    displayName: row.display_name
  })
  let naming: ReaderNaming | null = null
  const people: Array<ScoredMatch<PersonCandidate>> = []
  for (let offset = 0; offset < PEOPLE_SCAN; offset += PREFILTER_ROWS) {
    const rows = await peopleRows(
      db,
      actor,
      reach,
      guarded,
      typed,
      target,
      league,
      offset,
      slug
    )
    if (rows.length === 0) break
    const naming$ = (async () => {
      // The grants were read beside the reach and the first page.
      const held = grants == null ? undefined : await grants
      return await readerNaming(
        db,
        rows.map(row => ({ person: named(row) })),
        readerOf(actor),
        {
          ...(held == null ? {} : { grants: held }),
          readsFull: readsFull?.(rows.map(row => row.id))
        }
      )
    })()
    // The first page's first `max` rows are the likeliest answered: what
    // the caller reads about them starts while they are named.
    if (offset === 0)
      onPeople?.({
        ids: rows.slice(0, max).map(row => row.id),
        readsFull: naming$.then(found => found.readsFull)
      })
    const page = await naming$
    if (naming == null) naming = page
    else addNaming(naming, page)
    for (const row of rows) {
      const shown = page.names.get(row.id) ?? ''
      const shownWords = wordsOf(shown)
      // A stored name is a finder only for somebody the reader reads in
      // full (any of the first, last and display names), or typed whole: no
      // word confirms a surname the row hides. Typed whole, every typed word
      // found them.
      const full = page.readsFull.has(row.id)
      const ownShown = ownWords(typed, shownWords)
      const ownStored = full
        ? ownWords(
            typed,
            nameWords(row.first_name, row.last_name, row.display_name)
          )
        : []
      const found = ownStored.length > ownShown.length ? ownStored : ownShown
      const byShown =
        !full && found.length < typed.length
          ? shownMatchWords(typed, shown, row)
          : null
      const matched = byShown != null || slug != null ? typed : found
      const score = personScore(
        typed,
        shownWords,
        row,
        full,
        target != null,
        byShown
      )
      if (!keepsPerson(typed, matched, target != null)) continue
      people.push({
        candidate: {
          kind: 'person',
          id: row.id,
          name: shown,
          firstName: row.first_name,
          lastName: row.last_name,
          displayName: row.display_name,
          avatarPath: row.reached ? row.avatar_path : null,
          bats: row.bats,
          throws: row.throws,
          gumboId: row.gumbo_id,
          tier: row.tier == null ? null : (PERSON_TIERS[row.tier] ?? null),
          matched
        },
        score
      })
    }
    if (people.length >= max || rows.length < PREFILTER_ROWS) break
  }
  if (naming == null) return { people: [], naming: null }
  return {
    people: people
      .sort(
        typed.length === 0
          ? (a, b) => personOrder(a.candidate, b.candidate)
          : compareMatches
      )
      .slice(0, max),
    naming
  }
}

export interface GatherOptions {
  /**
   * Called once, as the first people rows start to be named: the first
   * `max` of them (`ids`), the likeliest the search answers, and whom of
   * them the reader reads in full, once the naming has found it. Whatever
   * the caller reads about them next can start while they are; a person
   * answered outside `ids` (past a row a hidden surname found) the caller
   * reads after.
   */
  onPeople?: (found: {
    ids: string[]
    readsFull: Promise<ReadonlySet<string>>
  }) => void
  /**
   * Called once the organizations are found, with them, while the people
   * may still be read.
   */
  onGroups?: (groups: GroupCandidate[]) => void
  /** The socket's reads of this reader, kept between its searches. */
  reader?: ReaderReads
  /**
   * The most people mode `people` gathers: `PEOPLE_ONLY_MAX` by default.
   * `GET /users?forTeam=` asks for its `limit`, up to 100.
   */
  peopleMax?: number
}

/**
 * Whether a search lists people with nothing typed: Add Existing Player's
 * empty field, in mode `people` with `forTeam`. Text with no words in it
 * (`%%%`) is not nothing typed: it finds nobody.
 */
export function listsEveryone(ask: SearchAsk): boolean {
  return ask.mode === 'people' && ask.forTeam != null && ask.text.trim() === ''
}

/** The league a search looks in: mode `people` with `forLeague`, not `forTeam`. */
function leagueOf(ask: SearchAsk): string | null {
  return ask.mode === 'people' && ask.forTeam == null
    ? (ask.forLeague ?? null)
    : null
}

/**
 * Whom a league search may find, as a test on `u`: the league's players
 * (`eligiblePoolPlayer`) or, with `leagueRole` `assessor`, its assessors
 * (`eligibleAssessor`), the same tests the writes that add them make. Null
 * when the reader may not administer the league.
 */
async function leaguePeople(
  db: Kysely<Database>,
  actor: Actor,
  leagueId: string,
  role: SearchAsk['leagueRole'],
  /** The query asks about one person: found from their own rows. */
  one: boolean
): Promise<RawBuilder<boolean> | null> {
  try {
    if (!(await canAdminister(db, actor, { kind: 'league', id: leagueId })))
      return null
  } catch (error) {
    // A reader who may manage nothing (`currentActor` refuses) finds nobody.
    if (error instanceof HttpError) return null
    throw error
  }
  if (role === 'assessor')
    return (one ? eligibleAssessorOne : eligibleAssessor)(leagueId, 'u')
  return (one ? eligiblePoolPlayerOne : eligiblePoolPlayer)(leagueId, 'u')
}

/**
 * Up to `PER_KIND` candidates of each kind for this search (in mode
 * `people`, up to `PEOPLE_ONLY_MAX` people). Organizations
 * in mode `all`, and in mode `adminLeagues` the leagues the reader
 * administers, which nobody signed out does; people only with no pill and typed text (or, in mode
 * `people` with `forTeam`, an empty field: `listsEveryone`), and in mode
 * `people` with `forTeam` only where `candidateTarget` lets the reader add
 * players, leaving out who is on the team or in the game already. In mode
 * `people` with `forLeague`, people only among the league's players or
 * assessors (`leaguePeople`), and none for a reader who may not administer
 * it. A whole slug this search may answer is its one candidate, or its
 * `season` (`bySlug`); in mode `adminLeagues`, only a league the reader
 * administers.
 *
 * A slug that names nothing is a write (`findSlug`): `db` is the pool, never
 * a read transaction.
 */
export async function gather(
  db: Kysely<Database>,
  actor: Actor | null,
  ask: SearchAsk,
  options: GatherOptions = {}
): Promise<Gathered> {
  const typed = [...new Set(wordsOf(ask.text))].slice(0, TYPED_WORDS_MAX)
  // The organizations need nothing of the reader's: they are read while the
  // reach, the reader's wards and then their people are.
  const asked = typed.length > 0 || ask.location != null
  /** The leagues the reader administers, or undefined for one of none. */
  const administered = async (): Promise<AdminLeagues | undefined> => {
    if (actor == null) return undefined
    const leagueIds = await (options.reader?.adminLeagueIds() ??
      adminLeagueIdsOf(db, actor))
    if (leagueIds?.size === 0) return undefined
    return { leagueIds: leagueIds == null ? null : [...leagueIds] }
  }
  const adminLeagues = async (): Promise<
    Array<ScoredMatch<GroupCandidate>>
  > => {
    const admin = asked ? await administered() : undefined
    return admin == null
      ? []
      : await gatherKind(db, 'league', ask, typed, admin)
  }
  const groups = async (): Promise<Array<ScoredMatch<GroupCandidate>>> => {
    if (ask.mode === 'adminLeagues') {
      const found = await adminLeagues()
      options.onGroups?.(found.map(entry => entry.candidate))
      return found
    }
    const found =
      ask.mode === 'all' && asked
        ? (
            await Promise.all(
              (['league', 'division', 'team'] as const).map(
                async kind => await gatherKind(db, kind, ask, typed)
              )
            )
          ).flat()
        : []
    options.onGroups?.(found.map(entry => entry.candidate))
    return found
  }
  const reader = async (
    slug?: SlugMatch
  ): Promise<
    Omit<Gathered, 'typed' | 'candidates' | 'bySlug'> & {
      people: Array<ScoredMatch<PersonCandidate>>
    }
  > => {
    const target =
      ask.mode === 'people' && ask.forTeam != null && actor != null
        ? await candidateTarget(db, actor, ask.forTeam, ask.forGame)
        : null
    const findsPeople =
      ask.mode !== 'adminLeagues' &&
      actor != null &&
      (slug != null ||
        (ask.location == null &&
          (typed.length > 0 || (target != null && listsEveryone(ask)))))
    const leagueId = leagueOf(ask)
    const kept = options.reader
    // The reader's grants are read beside the reach, for the naming after.
    const grants = findsPeople ? kept?.grants() : undefined
    grants?.catch(() => undefined)
    // A league search finds the league's people, not the reader's wards.
    const [reach, guarded, league] = await Promise.all([
      kept?.reach(target?.teamId, target?.gameDivisionId) ??
        searchReach(db, actor, target?.teamId, target?.gameDivisionId),
      findsPeople && leagueId == null
        ? (kept?.guarded() ?? guardedRows(db, actor.userId))
        : [],
      findsPeople && leagueId != null
        ? leaguePeople(db, actor, leagueId, ask.leagueRole, slug != null)
        : null
    ])
    const { people, naming } =
      findsPeople && (leagueId == null || league != null)
        ? await gatherPeople(
            db,
            actor,
            reach,
            guarded,
            typed,
            target,
            league,
            // Whoever may ask for a league's players administers it.
            league != null && ask.leagueRole !== 'assessor'
              ? adminReadsInFull
              : undefined,
            ask.mode === 'people'
              ? (options.peopleMax ?? PEOPLE_ONLY_MAX)
              : PER_KIND,
            grants,
            options.onPeople,
            slug
          )
        : { people: [], naming: null }
    return { reach, people, naming, target }
  }
  const slug = await findSlug(
    db,
    actor,
    ask.text,
    ask.mode === 'all'
      ? ['league', 'division', 'season', 'team', 'user']
      : ask.mode === 'people'
        ? ['user']
        : ['league']
  )
  if (slug?.kind === 'season') {
    const season = await seasonBySlug(db, slug.id)
    if (season != null)
      return {
        typed,
        reach: emptyReach(),
        candidates: [],
        naming: null,
        target: null,
        bySlug: true,
        season
      }
  } else if (slug != null && slug.kind !== 'user') {
    const { kind, id } = slug
    const named = async (): Promise<GroupCandidate | undefined> => {
      if (ask.mode !== 'adminLeagues') return await groupBySlug(db, kind, id)
      const admin = await administered()
      return admin == null ? undefined : await groupBySlug(db, kind, id, admin)
    }
    const [group, reach] = await Promise.all([
      named(),
      options.reader?.reach() ?? searchReach(db, actor)
    ])
    if (group != null) {
      options.onGroups?.([group])
      return {
        typed,
        reach,
        candidates: [{ candidate: group, score: NO_MATCH }],
        naming: null,
        target: null,
        bySlug: true
      }
    }
  } else if (slug != null) {
    const { people, ...found } = await reader(slug)
    if (people.length > 0)
      return { typed, ...found, candidates: people, bySlug: true }
  }
  const [organizations, found] = await Promise.all([groups(), reader()])
  return {
    typed,
    reach: found.reach,
    candidates: [...organizations, ...found.people],
    naming: found.naming,
    target: found.target,
    bySlug: false
  }
}
