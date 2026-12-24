import { createHash } from 'node:crypto'

import { type Kysely, type RawBuilder, sql } from 'kysely'

import { modelLabel } from '../../common/names'
import {
  DEFAULT_PLAYER_NAME_PRIVACY,
  mostRestrictive,
  type PlayerNamePrivacy,
  spokenFormat
} from '../../common/playerNamePrivacy'
import type { NameOf } from '../../common/scoring/storedNames'
import type { Database } from '../db/database'
import { atBatOf } from '../events/atBatInProgress'
import {
  currentFormats,
  formatForReader,
  lentFormat,
  lentPlayers,
  teamFormats
} from '../groups/playerNamePrivacy'
import { openAddsOf } from '../openAdds'
import { playerTeamsIn, scoringIdsIn } from '../scoring/projection'
import { fullNamesFor, isSpoken, type Reader } from './readerNames'
import { survivorsOf } from './survivors'

/**
 * Names read from `users`, a response at a time. A **name book** answers the
 * name of each gumbo id it was built for: one query of `gumbo_ids` joined to
 * `users` for every id of a response, merged accounts followed to their
 * survivor, and names written over a **scope**, the people one surface
 * shows together, each name in its format alone: two players whose names
 * format the same read the same. Each player is written in the public format
 * of the team they appear for, and somebody with no team here in the format of the teams they play
 * for now (`currentFormats`). A book carries a full name the formats do not
 * show only when it is built for a reader: then everyone that reader may read
 * in full (`fullNamesFor`) is written in full, unless its names go to a
 * model. A book built for nobody is what public scoreboards, the live board
 * and stored documents read. A book never carries first or last names:
 * `nameHalves` answers them, for whoever may correct them.
 */

/** A scope's names, and what they were made from. */
export interface NameBook {
  /** The public name of the player with this gumbo id, or undefined. */
  nameOf: NameOf
  /** The format this player was written in, or undefined outside the book. */
  formatOf: (id: number) => PlayerNamePrivacy | undefined
  /**
   * The account the book names this player from, its survivor's when
   * merged, or undefined outside the book or for a placeholder.
   */
  personOf: (id: number) => Readonly<Person> | undefined
  /**
   * A digest of every account the book can name: each account, its display,
   * first and last names and its format, whichever of its ids the scope
   * holds. It moves on any rename, deletion or merge of somebody the book can
   * name and on any change of their privacy, and a scope of ids as stored
   * reads the same as one of their survivors' ids.
   */
  digest: string
}

/** The people one surface shows, and the team each appears for. */
export interface GameScope {
  ids: readonly number[]
  teams: ReadonlyMap<number, string>
}

/** One player a game's `event_players` hold, and the team they played for. */
export interface GamePlayerRow {
  gumboId: number
  teamId: string | null
}

const scopeOfIds = (ids: Iterable<number>): GameScope => ({
  ids: [...ids],
  teams: new Map()
})

type Db = Kysely<Database>

/** An account as a name book reads it. */
export interface Person {
  userId: string
  displayName: string
  firstName: string | null
  lastName: string | null
}

/** Each gumbo id's account as it reads now: its survivor's, when merged. */
async function peopleOf(
  db: Db,
  gumboIds: Iterable<number>
): Promise<Map<number, Person>> {
  const wanted = [...new Set(gumboIds)]
  if (wanted.length === 0) return new Map()
  const rows = await db
    .selectFrom('gumbo_ids')
    .innerJoin('users', 'users.id', 'gumbo_ids.user_id')
    .select([
      'gumbo_ids.gumbo_id as gumboId',
      'users.id as userId',
      'users.merged_into as mergedInto',
      'users.display_name as displayName',
      'users.first_name as firstName',
      'users.last_name as lastName'
    ])
    .where('gumbo_ids.gumbo_id', 'in', wanted)
    .execute()
  const people = new Map<number, Person>()
  const merged = rows.filter(row => row.mergedInto != null)
  const survivors =
    merged.length === 0
      ? new Map<string, string>()
      : await survivorsOf(
          db,
          merged.map(row => row.userId)
        )
  const survivorRows =
    survivors.size === 0
      ? []
      : await db
          .selectFrom('users')
          .select([
            'id as userId',
            'display_name as displayName',
            'first_name as firstName',
            'last_name as lastName'
          ])
          .where('id', 'in', [...new Set(survivors.values())])
          .execute()
  const byUser = new Map(survivorRows.map(row => [row.userId, row]))
  for (const row of rows) {
    const survivor =
      row.mergedInto == null
        ? undefined
        : byUser.get(survivors.get(row.userId)!)
    const person = survivor ?? row
    people.set(Number(row.gumboId), {
      userId: person.userId,
      displayName: person.displayName,
      firstName: person.firstName,
      lastName: person.lastName
    })
  }
  return people
}

/** A book over one scope of `people`. */
function bookOf(
  people: ReadonlyMap<number, Person>,
  scope: Iterable<number>,
  formatOf: (id: number, person: Person) => PlayerNamePrivacy,
  spoken?: boolean
): NameBook {
  const ids = [...new Set(scope)]
    .filter(id => people.has(id))
    .sort((a, b) => a - b)
  // An account two of whose ids are in the scope is one person, in the more
  // restrictive of their formats.
  const formats = new Map<string, PlayerNamePrivacy>()
  for (const id of ids) {
    const person = people.get(id)!
    const format = formatOf(id, person)
    const held = formats.get(person.userId)
    formats.set(
      person.userId,
      held == null ? format : mostRestrictive([held, format])
    )
  }
  const labels = formatForReader(
    ids.map(id => {
      const person = people.get(id)!
      return {
        person: {
          id: person.userId,
          displayName: person.displayName,
          firstName: person.firstName,
          lastName: person.lastName
        },
        format: formats.get(person.userId)!
      }
    }),
    spoken
  )
  const inScope = new Set(ids)
  const accounts = new Map(
    ids.map(id => {
      const person = people.get(id)!
      return [person.userId, person] as const
    })
  )
  return {
    nameOf: id =>
      inScope.has(id) ? labels.get(people.get(id)!.userId) : undefined,
    formatOf: id =>
      inScope.has(id) ? formats.get(people.get(id)!.userId) : undefined,
    personOf: id => (inScope.has(id) ? people.get(id) : undefined),
    digest: createHash('md5')
      .update(
        JSON.stringify(
          // A list going to a model is written as a model is given it
          // (`modelLabel`), whatever its formats.
          [
            spoken ?? isSpoken(),
            ...[...accounts.values()]
              .sort((a, b) =>
                a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0
              )
              .map(person => [
                person.userId,
                person.displayName,
                person.firstName,
                person.lastName,
                formats.get(person.userId)
              ])
          ]
        )
      )
      .digest('hex')
  }
}

/**
 * The placeholder each game's withdrawn players read as, by every gumbo id of
 * theirs: the rows merged into them, and the row they were merged into, whose
 * ids a game's documents may hold. One query for all the games.
 */
export async function withdrawnLabels(
  db: Db,
  gameIds: readonly string[]
): Promise<Map<string, Map<number, string>>> {
  const labels = new Map<string, Map<number, string>>()
  if (gameIds.length === 0) return labels
  const { rows } = await sql<{
    game_id: string
    label: string
    gumbo_id: string
  }>`with recursive family(game_id, label, id) as (
      select game_id, label, user_id from game_withdrawn_players
        where game_id in (${sql.join(gameIds)})
      union
      select f.game_id, f.label, related.id from family f
        join users u on u.id = f.id
        join users related
          on related.id = u.merged_into or related.merged_into = u.id
    )
    select family.game_id, family.label, gumbo_ids.gumbo_id from family
      join gumbo_ids on gumbo_ids.user_id = family.id`.execute(db)
  for (const row of rows) {
    const held = labels.get(row.game_id) ?? new Map<number, string>()
    held.set(Number(row.gumbo_id), row.label)
    labels.set(row.game_id, held)
  }
  return labels
}

/** `book` with a game's withdrawn players read as their placeholders. */
function labelled(
  book: NameBook,
  labels: ReadonlyMap<number, string> | undefined
): NameBook {
  if (labels == null) return book
  return {
    nameOf: id => labels.get(id) ?? book.nameOf(id),
    // A placeholder is no name to format.
    formatOf: id => (labels.has(id) ? undefined : book.formatOf(id)),
    personOf: id => (labels.has(id) ? undefined : book.personOf(id)),
    digest: createHash('md5')
      .update(book.digest)
      .update(JSON.stringify([...labels].sort(([a], [b]) => a - b)))
      .digest('hex')
  }
}

/** `book`, one game's, with that game's withdrawn players relabelled. */
export async function withWithdrawn(
  db: Db,
  gameId: string,
  book: NameBook
): Promise<NameBook> {
  return labelled(book, (await withdrawnLabels(db, [gameId])).get(gameId))
}

/**
 * A book for each scope, read in one query for all of them: what a response
 * that shows several games, each named over its own players, reads. The
 * people `options.reader` may read in full are written in full, unless the
 * book is `spoken`.
 */
export async function booksOver<K>(
  db: Db,
  scopes: ReadonlyMap<K, GameScope | Iterable<number>>,
  options: { spoken?: boolean; reader?: Reader } = {}
): Promise<Map<K, NameBook>> {
  const lists = new Map(
    [...scopes].map(([key, scope]) => [
      key,
      'ids' in scope ? scope : scopeOfIds(scope)
    ])
  )
  const everyone = [...lists.values()]
  const people = await peopleOf(
    db,
    everyone.flatMap(scope => scope.ids)
  )
  const teams = await teamFormats(
    db,
    everyone.flatMap(scope => [...scope.teams.values()])
  )
  const teamOf = (scope: GameScope, id: number): string | undefined => {
    const team = scope.teams.get(id)
    return team != null && teams.has(team) ? team : undefined
  }
  const lent = await lentPlayers(
    db,
    everyone.flatMap(scope =>
      scope.ids.flatMap(id => {
        const teamId = teamOf(scope, id)
        return teamId == null || !people.has(id)
          ? []
          : [{ userId: people.get(id)!.userId, teamId }]
      })
    )
  )
  const isLent = (scope: GameScope, id: number): boolean =>
    people.has(id) && lent.has(`${teamOf(scope, id)} ${people.get(id)!.userId}`)
  const current = await currentFormats(
    db,
    everyone.flatMap(scope =>
      scope.ids.flatMap(id =>
        !people.has(id) || (teamOf(scope, id) != null && !isLent(scope, id))
          ? []
          : [people.get(id)!.userId]
      )
    )
  )
  const full = await fullNamesFor(
    db,
    options.spoken === true ? undefined : options.reader,
    [...people.values()].map(person => person.userId)
  )
  return new Map(
    [...lists].map(([key, scope]) => [
      key,
      bookOf(
        people,
        scope.ids,
        (id, person) => {
          if (full.has(person.userId)) return 'full'
          const team = teamOf(scope, id)
          const own = current.get(person.userId)
          const format =
            team == null
              ? (own ?? DEFAULT_PLAYER_NAME_PRIVACY)
              : isLent(scope, id)
                ? lentFormat(teams.get(team)!, own)
                : (teams.get(team) ?? DEFAULT_PLAYER_NAME_PRIVACY)
          return options.spoken === true ? spokenFormat(format) : format
        },
        options.spoken === true ? true : undefined
      )
    ])
  )
}

/** `rows` in lists by `key`, each in its order. */
function groupedBy<T>(
  rows: readonly T[],
  key: (row: T) => string
): Map<string, T[]> {
  const groups = new Map<string, T[]>()
  for (const row of rows) {
    const group = groups.get(key(row))
    if (group == null) groups.set(key(row), [row])
    else group.push(row)
  }
  return groups
}

/** Each game's `event_players`, every game read at once. */
export async function gamePlayers(
  db: Db,
  gameIds: readonly string[]
): Promise<Map<string, GamePlayerRow[]>> {
  if (gameIds.length === 0) return new Map()
  const players = await db
    .selectFrom('event_players')
    .innerJoin('events', 'events.id', 'event_players.event_id')
    .select([
      'events.gameId as gameId',
      'event_players.gumbo_id as gumboId',
      'event_players.team_id as teamId'
    ])
    .where('events.gameId', 'in', gameIds)
    .execute()
  return new Map(
    [...groupedBy(players, row => row.gameId)].map(([gameId, rows]) => [
      gameId,
      rows.map(row => ({ gumboId: Number(row.gumboId), teamId: row.teamId }))
    ])
  )
}

/**
 * `gamePlayers` for one game, each player once for each team they are held
 * under, however many of its plays name them.
 */
export async function distinctGamePlayers(
  db: Db,
  gameId: string
): Promise<GamePlayerRow[]> {
  const players = await db
    .selectFrom('event_players')
    .innerJoin('events', 'events.id', 'event_players.event_id')
    .select([
      'event_players.gumbo_id as gumboId',
      'event_players.team_id as teamId'
    ])
    .distinct()
    .where('events.gameId', '=', gameId)
    .execute()
  return players.map(row => ({
    gumboId: Number(row.gumboId),
    teamId: row.teamId
  }))
}

/**
 * A game's scope: everyone its stored plays and its at-bat in progress name
 * — the setups' players and each `addPlayer` action's guest, read from the
 * upgraded record, every reference, sentence, credit and assist — with the
 * game's `event_players`. Every surface that names a game names it over
 * this, so a player reads the same in its plays, highlights and lineups.
 * Each player's team is the one their `event_players` row holds, the only
 * source for an imported game, or the one the setups give them.
 */
export function scopeOf(
  stored: { plays: readonly unknown[]; currentPlay: unknown },
  players: readonly GamePlayerRow[]
): GameScope {
  const teams = new Map<number, string>()
  for (const { gumboId, teamId } of players)
    if (teamId != null) teams.set(gumboId, teamId)
  for (const [id, teamId] of playerTeamsIn(stored)) teams.set(id, teamId)
  return {
    ids: [...scoringIdsIn(stored), ...players.map(row => row.gumboId)],
    teams
  }
}

/**
 * Each game's scope (`scopeOf`), its documents read. Before the first
 * pitch the at-bat is the game's pregame lineups (`atBatOf`). Every game is
 * read at once.
 */
async function gameScopes(
  db: Db,
  gameIds: readonly string[]
): Promise<Map<string, GameScope>> {
  const games = await db
    .selectFrom('games')
    .select(['id', 'currentPlay', 'pregame'])
    .where('id', 'in', gameIds)
    .execute()
  const plays = await db
    .selectFrom('events')
    .select(['gameId', 'gumbo'])
    .where('gameId', 'in', gameIds)
    .execute()
  const players = await gamePlayers(db, gameIds)
  // Grouped by game once: a page of many games reads each row once.
  const playsOf = groupedBy(plays, row => row.gameId)
  const scopes = new Map<string, GameScope>()
  for (const game of games) {
    const stored = (playsOf.get(game.id) ?? []).map(row => row.gumbo)
    scopes.set(
      game.id,
      scopeOf(
        { plays: stored, currentPlay: atBatOf(game, stored.length > 0) },
        players.get(game.id) ?? []
      )
    )
  }
  return scopes
}

/**
 * What a games row's scope is read from, as one short text the database
 * works out without reading a document: the row version (`xmin`) of the
 * game, which holds its at-bat in progress and pregame, and of each of its
 * plays and `event_players` rows. Any write of any of them moves it. Select
 * it beside whatever else a check reads of the game.
 */
export function scopeStampOf(table = 'games'): RawBuilder<string> {
  const id = sql.ref(`${table}.id`)
  return sql<string>`${sql.ref(`${table}.xmin`)}::text || ':' || coalesce((select md5(string_agg(events.id || '@' || events.xmin::text, ',' order by events.id)) from events where events."gameId" = ${id}), '') || ':' || coalesce((select md5(string_agg(event_players.id || '@' || event_players.xmin::text, ',' order by event_players.id)) from event_players inner join events on events.id = event_players.event_id where events."gameId" = ${id}), '')`
}

/** How many games' scopes are kept. */
const SCOPES_KEPT = 200

/** The scopes read, by game, under their stamps, least recently asked first. */
const keptScopes = new Map<string, { stamp: string; scope: GameScope }>()

/** Keeps a game's scope as it was read under `stamp` (`scopeStampOf`). */
export function keepScope(
  gameId: string,
  stamp: string,
  scope: GameScope
): void {
  keptScopes.delete(gameId)
  keptScopes.set(gameId, { stamp, scope })
  while (keptScopes.size > SCOPES_KEPT)
    keptScopes.delete(keptScopes.keys().next().value!)
}

/**
 * The game's scope kept under `stamp`, or undefined once a write has moved
 * it (or none was kept): what a check reads instead of the game's plays.
 */
export function keptScope(
  gameId: string,
  stamp: string
): GameScope | undefined {
  const kept = keptScopes.get(gameId)
  if (kept?.stamp !== stamp) return undefined
  keptScopes.delete(gameId)
  keptScopes.set(gameId, kept)
  return kept.scope
}

/**
 * A game's scope under `stamp`, its stamp as just read: the kept one, or
 * read from its documents and kept. The stamp is read first, so a write
 * between the two reads only makes the next check read the scope again.
 */
export async function scopeUnder(
  db: Db,
  gameId: string,
  stamp: string
): Promise<GameScope> {
  const kept = keptScope(gameId, stamp)
  if (kept != null) return kept
  const scope = (await gameScopes(db, [gameId])).get(gameId) ?? scopeOfIds([])
  keepScope(gameId, stamp, scope)
  return scope
}

/**
 * Each game's book: its players (`scopeOf`), every game of a response read
 * at once, and its names in one query, for `options.reader` (`booksOver`).
 * The games' stamps are read first: a game whose scope is kept under its
 * stamp reads no document, and the others' documents are read together, and
 * their scopes kept.
 */
export async function gameNames(
  db: Db,
  gameIds: Iterable<string>,
  options: { reader?: Reader } = {}
): Promise<Map<string, NameBook>> {
  const wanted = [...new Set(gameIds)]
  if (wanted.length === 0) return new Map()
  const stamps = await db
    .selectFrom('games')
    .select(['games.id as id', scopeStampOf('games').as('stamp')])
    .where('games.id', 'in', wanted)
    .execute()
  const scopes = new Map<string, GameScope>()
  const unkept = stamps.filter(row => {
    const kept = keptScope(row.id, row.stamp)
    if (kept != null) scopes.set(row.id, kept)
    return kept == null
  })
  if (unkept.length > 0) {
    const read = await gameScopes(
      db,
      unkept.map(row => row.id)
    )
    for (const row of unkept) {
      const scope = read.get(row.id) ?? scopeOfIds([])
      keepScope(row.id, row.stamp, scope)
      scopes.set(row.id, scope)
    }
  }
  const books = await booksOver(db, scopes, options)
  const labels = await withdrawnLabels(db, wanted)
  return new Map(
    [...books].map(([id, book]) => [id, labelled(book, labels.get(id))])
  )
}

/**
 * The digest of the book over `scope` (`NameBook.digest`), one game's: a
 * rejection moves it, as a rename does.
 */
export async function scopeDigest(
  db: Db,
  scope: GameScope,
  gameId: string
): Promise<string> {
  const book = (await booksOver(db, new Map([[0, scope]]))).get(0)!
  return (await withWithdrawn(db, gameId, book)).digest
}

/**
 * The digest of one game's book (`gameNames`), or '' for no such game: the
 * check every narration read makes, so it reads no play. The game's scope
 * is kept under its stamp (`scopeStampOf`) and read again only once a write
 * moves it; the accounts are read every time, so a rename, deletion or
 * merge moves the digest at once.
 */
export async function gameNamesDigest(db: Db, gameId: string): Promise<string> {
  const row = await db
    .selectFrom('games')
    .select(scopeStampOf('games').as('stamp'))
    .where('games.id', '=', gameId)
    .executeTakeFirst()
  if (row == null) return ''
  return await scopeDigest(db, await scopeUnder(db, gameId, row.stamp), gameId)
}

/**
 * A team's names: public names over the team's members, as its roster
 * shows them, with `gumboIds` (anyone else the answer names) among them, for
 * `options.reader` (`booksOver`).
 */
export async function teamNames(
  db: Db,
  teamId: string,
  gumboIds: Iterable<number> = [],
  options: { reader?: Reader } = {}
): Promise<NameOf> {
  const members = await db
    .selectFrom('memberships')
    .innerJoin('gumbo_ids', 'gumbo_ids.user_id', 'memberships.user_id')
    .select('gumbo_ids.gumbo_id as gumboId')
    .where('memberships.team_id', '=', teamId)
    .execute()
  const ids = [...members.map(row => Number(row.gumboId)), ...gumboIds]
  const scope = { ids, teams: new Map(ids.map(id => [id, teamId])) }
  return (await booksOver(db, new Map([[teamId, scope]]), options)).get(teamId)!
    .nameOf
}

/**
 * What a model is told each player of these teams is called, by gumbo id:
 * first name and last initial whatever the public format is. It holds no
 * surname, and goes only to whoever may dictate about those teams.
 */
export async function modelNames(
  db: Db,
  teamIds: readonly string[]
): Promise<Record<string, string>> {
  if (teamIds.length === 0) return {}
  const rows = await db
    .selectFrom('memberships')
    .innerJoin('gumbo_ids', 'gumbo_ids.user_id', 'memberships.user_id')
    .innerJoin('users', 'users.id', 'memberships.user_id')
    .select([
      'memberships.team_id as teamId',
      'memberships.user_id as userId',
      'gumbo_ids.gumbo_id as gumboId',
      'users.display_name as displayName',
      'users.first_name as firstName',
      'users.last_name as lastName'
    ])
    .where('memberships.team_id', 'in', [...teamIds])
    .where('memberships.is_player', '=', true)
    .where('users.merged_into', 'is', null)
    .execute()
  // Somebody a team holds only by an open add reads as their own teams say.
  const open = await openAddsOf(db, teamIds)
  const held = rows.filter(
    row => open.get(row.teamId)?.has(row.userId) === true
  )
  const own = await currentFormats(
    db,
    held.map(row => row.userId)
  )
  return Object.fromEntries(
    rows.map(row => {
      const name = modelLabel(
        { ...row, id: row.gumboId },
        (open.get(row.teamId)?.has(row.userId) === true
          ? own.get(row.userId)
          : undefined) ?? DEFAULT_PLAYER_NAME_PRIVACY
      )
      return [
        String(row.gumboId),
        // `Alex L` as a scorer says it: `Alex L.`.
        / \S$/.test(name)
          ? `${name.slice(0, -1)}${name.slice(-1).toUpperCase()}.`
          : name
      ]
    })
  )
}

/** A person's name in two halves, as a correction is typed. */
export interface NameHalves {
  firstName: string
  lastName: string
}

/**
 * Each gumbo id's first and last names, for a caller who may correct them:
 * never on a general read. An account with no halves splits its display
 * name at the first space.
 */
export async function nameHalves(
  db: Db,
  gumboIds: Iterable<number>
): Promise<Map<number, NameHalves>> {
  const people = await peopleOf(db, gumboIds)
  return new Map(
    [...people].map(([id, person]) => {
      const first = (person.firstName ?? '').trim()
      const last = (person.lastName ?? '').trim()
      if (first !== '' || last !== '')
        return [id, { firstName: first, lastName: last }] as const
      const [given = '', ...rest] = person.displayName.trim().split(/\s+/)
      return [id, { firstName: given, lastName: rest.join(' ') }] as const
    })
  )
}

/**
 * Each user's `display_name`, merged accounts read as their survivor: the
 * name a notification gives its sender or actor.
 */
export async function userNames(
  db: Db,
  userIds: Iterable<string>
): Promise<Map<string, string>> {
  const wanted = [...new Set(userIds)]
  if (wanted.length === 0) return new Map()
  const survivors = await survivorsOf(db, wanted)
  const rows = await db
    .selectFrom('users')
    .select(['id', 'display_name'])
    .where('id', 'in', [...new Set(survivors.values())])
    .execute()
  const names = new Map(rows.map(row => [row.id, row.display_name]))
  return new Map(
    wanted.map(id => [id, names.get(survivors.get(id)!) ?? ''] as const)
  )
}

/**
 * Each user's public name, merged accounts read as their survivor: the name
 * a notice gives the player it is about, who is shown with no single team.
 * Those `options.reader` may read in full are named in full: with
 * `readsFull`, those of them the caller found already (`fullNamesFor`), or a
 * rule asked about their open accounts, which leaves it to the reader's own
 * grants by answering undefined.
 */
export async function shortNamesOf(
  db: Db,
  userIds: Iterable<string>,
  options: {
    reader?: Reader
    readsFull?:
      Iterable<string> | ((userIds: string[]) => Iterable<string> | undefined)
  } = {}
): Promise<Map<string, string>> {
  const wanted = [...new Set(userIds)]
  if (wanted.length === 0) return new Map()
  const survivors = await survivorsOf(db, wanted)
  const rows = await db
    .selectFrom('users')
    .select([
      'id',
      'first_name as firstName',
      'last_name as lastName',
      'display_name as displayName'
    ])
    .where('id', 'in', [...new Set(survivors.values())])
    .execute()
  const formats = await currentFormats(
    db,
    rows.map(row => row.id)
  )
  const ids = rows.map(row => row.id)
  const known =
    typeof options.readsFull === 'function'
      ? options.readsFull(ids)
      : options.readsFull
  const full = await fullNamesFor(
    db,
    options.reader,
    ids,
    known == null ? {} : { known }
  )
  const names = formatForReader(
    rows.map(person => ({
      person,
      format: full.has(person.id) ? 'full' : formats.get(person.id)!
    }))
  )
  return new Map(
    wanted.map(id => [id, names.get(survivors.get(id)!) ?? ''] as const)
  )
}
