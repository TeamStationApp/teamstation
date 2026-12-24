import { type Kysely, type RawBuilder, sql } from 'kysely'

import { conflict, HttpError } from '../../common/errors'
import { storedGuests } from '../../common/guests'
import type { CurrentPlay, GumboPlay } from '../../common/gumboPlay'
import { applyAction } from '../../common/scoring/apply'
import { replayPlays, storedRecordOf } from '../../common/scoring/gumbo'
import { nextDecision } from '../../common/scoring/rules'
import type { SessionContext, StoredGame } from '../../common/scoring/session'
import type { GameState } from '../../common/scoring/state'
import { teamsOfRow } from '../../common/teamLists'
import { storedUnrostered } from '../../common/unroster'
import { anyOf } from '../db/anyOf'
import type { Database } from '../db/database'
import { atBatInProgress } from '../events/atBatInProgress'
import { resolveGumboIds } from './gumboIds'
import {
  projectScoringGame,
  resolveScoringGame,
  scoringIdsIn,
  ScoringProjectionConflict
} from './openRow'
import { contextOf } from './replayContext'

/** Imported documents do not carry enough information to replay every role. */
function assertAffectedHistoryRecorded(
  stored: StoredGame,
  gameId: string,
  affected: ReadonlySet<number>
): void {
  for (const document of [...stored.plays, stored.currentPlay]) {
    if (document == null || storedRecordOf(document) != null) continue
    const ids = scoringIdsIn({
      plays: [],
      currentPlay: document
    }).filter(id => affected.has(id))
    if (ids.length === 0) continue
    throw conflict(
      `Cannot verify saved scoring history in game ${gameId}, ` +
        `plate appearance ${document.about.atBatIndex + 1}: scoring actions are unavailable`,
      {
        gameId,
        atBatIndex: document.about.atBatIndex,
        inning: document.about.inning ?? null,
        halfInning: document.about.halfInning ?? null,
        gumboIds: ids
      }
    )
  }
}

/** Physical roles must remain distinct even when their account names change. */
export function assertDistinctScoringRoles(
  stored: StoredGame,
  context: SessionContext,
  resolve: ReadonlyMap<number, number>,
  fallback?: StoredGame
): void {
  const aliases = new Map<number, number[]>()
  for (const [source, target] of resolve)
    aliases.set(target, [...(aliases.get(target) ?? []), source])
  const inspect = (
    state: GameState,
    atBatIndex: number,
    canonical: boolean
  ): void => {
    const line = state.liveData.linescore
    const roles = ['batter', 'first', 'second', 'third'] as const
    const occupants = roles.flatMap(role => {
      // Canonical replay leaves the next appearance unopened when its batter
      // is on base. That is still a conflicting due-batter role.
      const due = role === 'batter' ? state.awaitingBatter?.duePlayerId : null
      const player =
        due == null ? line.offense[role] : state.gameData.players[due]
      return player == null
        ? []
        : [{ role, gumboId: player.id, name: player.fullName }]
    })
    if (state.awaitingBatter != null)
      atBatIndex = state.liveData.plays.allPlays.length
    for (const [index, person] of occupants.entries()) {
      const other = occupants.slice(index + 1).find(other =>
        canonical
          ? other.gumboId === person.gumboId &&
            (aliases.get(person.gumboId)?.length ?? 0) > 1 &&
            // A batter who just reached base is still the play's batter.
            !(person.role === 'batter' && state.pending != null)
          : other.gumboId !== person.gumboId &&
            resolve.get(other.gumboId) === resolve.get(person.gumboId)
      )
      if (other == null) continue
      const half = line.isTopInning ? 'top' : 'bottom'
      throw conflict(
        `These accounts occupy different roles in game ${context.gamePk}, ` +
          `${half} of inning ${line.currentInning}, plate appearance ${atBatIndex + 1}`,
        {
          gameId: context.gamePk,
          atBatIndex,
          inning: line.currentInning,
          halfInning: half,
          outs: line.outs,
          participants: [person, other],
          ...(canonical ? { gumboIds: aliases.get(person.gumboId) } : {})
        }
      )
    }
  }
  const check = (game: StoredGame, canonical: boolean): boolean => {
    const replayed = replayPlays(
      game,
      context,
      (state, index, _time, _action, before) => {
        inspect(before, index, canonical)
        inspect(state, index, canonical)
      }
    )
    if (replayed.problems.length > 0) return false
    // A terminal award can remain open until the next pitch. Check the next
    // appearance too, but only at the end: a later recorded endHalf may have
    // cleared the bases before the next batter was ever due.
    if (nextDecision(replayed.state) === 'close') {
      const advanced = applyAction(
        replayed.state,
        { type: 'gameFlow', kind: 'closePlay' },
        { replay: true }
      )
      if (advanced.problems.length > 0) return false
      inspect(
        advanced.state,
        advanced.state.liveData.plays.currentPlay?.about.atBatIndex ??
          advanced.state.liveData.plays.allPlays.length,
        canonical
      )
    }
    return true
  }
  // A later save may already use canonical IDs while earlier plays retain
  // aliases. Its canonical replay must pass the same role/continuation checks.
  if (!check(stored, false) && (fallback == null || !check(fallback, true)))
    throw conflict(
      `Cannot verify saved scoring history in game ${context.gamePk}`
    )
}

/** Check the roster a new scoring session would receive after this merge. */
async function assertMergeAvailabilitySafe(
  db: Kysely<Database>,
  users: string[],
  ids: number[],
  within?: readonly string[]
): Promise<void> {
  const memberships = await db
    .selectFrom('memberships')
    .innerJoin('users', 'users.id', 'memberships.user_id')
    .innerJoin('gumbo_ids', 'gumbo_ids.user_id', 'users.id')
    .select(['team_id', 'gumbo_id'])
    .where('memberships.user_id', 'in', users)
    .where('is_player', '=', true)
    .where('merged_into', 'is', null)
    .execute()
  const teams = [...new Set(memberships.map(row => row.team_id))]
  const family = new Set(ids)
  const games = await db
    .selectFrom('games')
    .select(['id', 'home_team_id', 'away_team_id', 'guests', 'unrostered'])
    .where(eb =>
      eb.or([
        sql<boolean>`jsonb_path_exists(guests, ${`$.** ? (${ids.map(id => `@ == ${id}`).join(' || ')})`}::jsonpath)`,
        ...(teams.length === 0
          ? []
          : [eb('home_team_id', 'in', teams), eb('away_team_id', 'in', teams)])
      ])
    )
    .$if(within != null, qb => qb.where('id', '=', anyOf(within ?? [])))
    .orderBy('id')
    .execute()
  for (const game of games) {
    const guests = storedGuests(game.guests, teamsOfRow(game))
    const excluded = storedUnrostered(game.unrostered, teamsOfRow(game))
    const participants = (['away', 'home'] as const).flatMap(side => {
      const teamId = game[`${side}_team_id`]
      const members = memberships.filter(row => row.team_id === teamId)
      // Membership takes precedence over a guest entry, including when the
      // member is excluded. Exclusions follow every earlier account alias.
      const available =
        members.length > 0
          ? excluded[side].some(id => family.has(id))
            ? []
            : members.map(row => row.gumbo_id)
          : guests[side].filter(id => family.has(id))
      return available.length === 0
        ? []
        : [{ side, teamId, gumboIds: available }]
    })
    if (participants.length === 2)
      throw conflict(
        `Cannot merge accounts in game ${game.id}: the player would be available for opposing teams`,
        { gameId: game.id, participants }
      )
  }
}

/** Every row of the two people a merge makes one, and their scoring ids. */
interface MergingPeople {
  users: string[]
  closing: number[]
  keeping: number[]
}

/** Undefined when either has no scoring id: then no game can name them both. */
async function mergingPeople(
  db: Kysely<Database>,
  closingUsers: readonly string[],
  keepingUsers: readonly string[]
): Promise<MergingPeople | undefined> {
  const users = [...new Set([...closingUsers, ...keepingUsers])]
  const rows = await db
    .selectFrom('gumbo_ids')
    .selectAll()
    .where('user_id', 'in', users)
    .orderBy('gumbo_id')
    .execute()
  const idsOf = (of: readonly string[]): number[] =>
    rows.filter(row => of.includes(row.user_id)).map(row => row.gumbo_id)
  const closing = idsOf(closingUsers)
  const keeping = idsOf(keepingUsers)
  return closing.length === 0 || keeping.length === 0
    ? undefined
    : { users, closing, keeping }
}

/**
 * The games a merge of these two reads, each with what tells whether it has
 * changed since: when its row was last written, how many plays it holds and
 * when the newest of them was. Each source has an index, so finding them
 * never reads the games of anybody else:
 *
 * - the games of every team either belongs to, or has a play credited on;
 * - the games either has a play credited in, as a batter, pitcher or runner;
 * - the games whose guests or left-out players name either;
 * - the games not yet final whose current play or pregame names either.
 *
 * A final game that names both only on the bench or in the field, of teams
 * neither belongs to any more, is not found. An operator's merge, which reads
 * every game, finds it.
 */
async function mergeGames(
  db: Kysely<Database>,
  { users, closing, keeping }: MergingPeople
): Promise<Map<string, string>> {
  const ids = [...closing, ...keeping]
  const theirs = sql`any(${ids}::bigint[])`
  const any = ids.map(id => `@ == ${id}`).join(' || ')
  const listed = sql.lit(`$.*[*] ? (${any})`)
  const anywhere = sql.lit(`$.** ? (${any})`)
  // Three statements, not one: a planner that sees the teams and the games
  // themselves, not a subquery it must guess the size of, uses the indexes.
  const teams = await sql<{ team_id: string }>`
    select team_id from memberships where user_id = ${anyOf(users)}
    union
    select team_id from event_players
    where gumbo_id = ${theirs} and team_id is not null`.execute(db)
  const theirTeams = anyOf(teams.rows.map(row => row.team_id))
  const games = await sql<{ id: string }>`
    select id from games where home_team_id = ${theirTeams}
    union
    select id from games where away_team_id = ${theirTeams}
    union
    select events."gameId" from event_players
    join events on events.id = event_players.event_id
    where event_players.gumbo_id = ${theirs}
    union
    select id from games where guests @? ${listed}::jsonpath
    union
    select id from games where unrostered @? ${listed}::jsonpath
    union
    select id from games where status <> 'final' and (
      jsonb_path_exists("currentPlay", ${anywhere}::jsonpath)
      or jsonb_path_exists(pregame, ${anywhere}::jsonpath))`.execute(db)
  const found = await sql<{ id: string; stamp: string }>`
    select games.id, concat_ws('/', games.updated_at, plays.held, plays.newest) as stamp
    from games
    cross join lateral (
      select count(*) as held, max("updatedAt") as newest
      from events where "gameId" = games.id
    ) plays
    where games.id = ${anyOf(games.rows.map(row => row.id))}`.execute(db)
  return new Map(found.rows.map(row => [row.id, row.stamp]))
}

/** What a bounded merge found safe before it held the merge lock. */
export interface MergeLook {
  /** Whose games were read. */
  people: string
  /** The games read, and how each stood. */
  games: ReadonlyMap<string, string>
}

/**
 * Checks a merge before the merge lock, over the games the two people can be
 * in: `assertMergeScoringSafe` of those alone. Throws what it would. With the
 * lock held, `assertMergeStillSafe` then reads again only what changed.
 */
export async function lookAtMerge(
  db: Kysely<Database>,
  closingUsers: string[],
  keepingUsers: string[]
): Promise<MergeLook> {
  const people = await mergingPeople(db, closingUsers, keepingUsers)
  // Read first, so a play saved during the check counts as a change.
  const games =
    people == null ? new Map<string, string>() : await mergeGames(db, people)
  await assertMergeScoringSafe(db, closingUsers, keepingUsers, [
    ...games.keys()
  ])
  return { people: JSON.stringify(people), games }
}

/**
 * The same check with the merge lock held, given what `lookAtMerge` found:
 * the plays of a game are read only if it is new or changed since. Who may
 * play for whom is asked of every one of the games again, since a roster
 * changes with no change to its games.
 */
export async function assertMergeStillSafe(
  db: Kysely<Database>,
  closingUsers: string[],
  keepingUsers: string[],
  look: MergeLook
): Promise<void> {
  const people = await mergingPeople(db, closingUsers, keepingUsers)
  if (people == null) return
  const games = await mergeGames(db, people)
  // Another merge in between made one of them more people than was read.
  const same = JSON.stringify(people) === look.people
  const changed = [...games].flatMap(([id, stamp]) =>
    same && look.games.get(id) === stamp ? [] : [id]
  )
  await assertMergeAvailabilitySafe(
    db,
    people.users,
    [...people.closing, ...people.keeping],
    [...games.keys()]
  )
  await assertMergeHistorySafe(db, people, changed)
}

/**
 * Called with the merge lock held, before the first account mutation. Reads
 * every game, or only those of `within`.
 */
export async function assertMergeScoringSafe(
  db: Kysely<Database>,
  closingUsers: string[],
  keepingUsers: string[],
  within?: readonly string[]
): Promise<void> {
  const people = await mergingPeople(db, closingUsers, keepingUsers)
  if (people == null) return
  await assertMergeAvailabilitySafe(
    db,
    people.users,
    [...people.closing, ...people.keeping],
    within
  )
  await assertMergeHistorySafe(db, people, within)
}

/** The saved plays of a game that names both must replay as one person's. */
async function assertMergeHistorySafe(
  db: Kysely<Database>,
  { closing, keeping }: MergingPeople,
  within?: readonly string[]
): Promise<void> {
  if (within?.length === 0) return
  const path = (ids: number[]): string =>
    `$.** ? (${ids.map(id => `@ == ${id}`).join(' || ')})`
  const matches = (column: string, ids: number[]): RawBuilder<boolean> =>
    sql<boolean>`jsonb_path_exists(${sql.ref(column)}, ${path(ids)}::jsonpath)`
  // Candidate selection includes benched aliases and action-only references.
  // Read full games only when both account families appear in their history.
  const games = await db
    .selectFrom('games')
    .select([
      'id',
      'home_team_id',
      'away_team_id',
      atBatInProgress('games').as('currentPlay')
    ])
    .where(eb =>
      eb.or([
        matches('games.currentPlay', closing),
        matches('games.pregame', closing),
        eb.exists(
          eb
            .selectFrom('events')
            .select('id')
            .whereRef('events.gameId', '=', 'games.id')
            .where(matches('events.gumbo', closing))
        )
      ])
    )
    .where(eb =>
      eb.or([
        matches('games.currentPlay', keeping),
        matches('games.pregame', keeping),
        eb.exists(
          eb
            .selectFrom('events')
            .select('id')
            .whereRef('events.gameId', '=', 'games.id')
            .where(matches('events.gumbo', keeping))
        )
      ])
    )
    .$if(within != null, qb => qb.where('id', '=', anyOf(within ?? [])))
    .orderBy('id')
    .execute()
  for (const game of games) {
    const plays = await db
      .selectFrom('events')
      .select('gumbo')
      .where('gameId', '=', game.id)
      .orderBy('atBatIndex')
      .execute()
    const stored: StoredGame = {
      plays: plays.map(row => row.gumbo as GumboPlay),
      currentPlay: game.currentPlay as CurrentPlay | null
    }
    const resolved = await resolveGumboIds(db, scoringIdsIn(stored))
    const family = new Set(
      [...closing, ...keeping].map(id => resolved.get(id) ?? id)
    )
    const projected = await resolveScoringGame(db, stored, { gameId: game.id })
    const affected = new Set(
      scoringIdsIn(projected).filter(id => family.has(id))
    )
    // The JSON candidate query also matches non-identity numbers.
    if (affected.size < 2) continue
    assertAffectedHistoryRecorded(projected, game.id, affected)
    const context = await contextOf(db, game.id, game, projected)
    if (context == null)
      throw conflict(`Cannot verify saved scoring history in game ${game.id}`)
    const prospective = new Map(
      scoringIdsIn(projected).map(id => [id, family.has(id) ? keeping[0] : id])
    )
    assertDistinctScoringRoles(projected, context, prospective)
    // Validate exactly what subsequent reads and replay would receive, before
    // any merge mutation. This also checks saved roster and guest additions.
    try {
      const merged = projectScoringGame(projected, id => prospective.get(id)!)
      if (replayPlays(merged, context).problems.length > 0)
        throw conflict('The merged scoring history cannot be replayed')
    } catch (error) {
      if (
        !(error instanceof ScoringProjectionConflict) &&
        (!(error instanceof HttpError) || error.code !== 'conflict')
      )
        throw error
      throw conflict(
        `Cannot merge accounts in game ${game.id}: ${error.message}`,
        {
          ...(error.details as object),
          gameId: game.id
        }
      )
    }
  }
}

/** A stale scoring writer must not introduce an overlap after a merge committed. */
export async function assertStoredScoringRoles(
  db: Kysely<Database>,
  game: { id: string; home_team_id: string; away_team_id: string },
  stored: StoredGame,
  projected?: StoredGame
): Promise<void> {
  const ids = scoringIdsIn(stored)
  if (ids.length === 0) return
  // External writers retain the existing database error for an unknown ID.
  // Check all known aliases even if that invalid post also names unknown IDs.
  const known =
    projected == null
      ? (
          await db
            .selectFrom('gumbo_ids')
            .select('gumbo_id')
            .where('gumbo_id', 'in', ids)
            .execute()
        ).map(row => row.gumbo_id)
      : ids
  const resolved = await resolveGumboIds(db, known)
  if (new Set(resolved.values()).size === resolved.size) return
  const counts = new Map<number, number>()
  for (const id of resolved.values()) counts.set(id, (counts.get(id) ?? 0) + 1)
  const affected = new Set(
    [...resolved]
      .filter(([, target]) => counts.get(target)! > 1)
      .map(([id]) => id)
  )
  assertAffectedHistoryRecorded(stored, game.id, affected)
  const context = await contextOf(db, game.id, game, stored)
  if (context != null)
    assertDistinctScoringRoles(stored, context, resolved, projected)
}
