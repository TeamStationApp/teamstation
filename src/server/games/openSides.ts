import { type Kysely, type Selectable, sql } from 'kysely'

import { conflict, forbidden, updateRequired } from '../../common/errors'
import { makeId } from '../../common/ids'
import { namedTeamIds, OPEN_SIDE_NAME } from '../../common/openSides'
import { OPEN_SIDES_FEATURE } from '../../common/scoring/actions'
import type { Side } from '../../common/scoring/state'
import { canScore, type RoleScopes, roleScopes } from '../access'
import { type Actor, isHumanSession } from '../auth/sessions'
import { lockKeys } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database, TeamsTable } from '../db/database'
import { requireVisibleGame } from '../events/requireVisibleGame'
import { type Clock, realClock } from '../groups/requests'
import { supersedeGameRequests } from '../schedule/supersedeGameRequests'
import { notifyGameChange } from '../socket/gameChanges'
import { noteGameFigures } from '../socket/syncRevision'
import { type GameSideIds, isOpenSideTeam } from './namedSides'

/** The refusal of an app that cannot yet score a game with an open side. */
export const OPEN_SIDES_UPDATE =
  'Update TeamStation to score a game whose team is TBD.'

/** The refusal of a first scoring write by somebody who may not score. */
export const OPEN_SIDES_FORBIDDEN =
  'Only a scorekeeper of this game may start scoring it'

/**
 * Whether these roles may start scoring a game whose side is open, and so
 * make its TBD placeholders: whoever scores one of its named teams, a site
 * administrator, or, for a game in a division, a scorekeeper of the division.
 */
export function mayScoreOpenSide(
  roles: RoleScopes,
  game: GameSideIds & { division_id: string | null }
): boolean {
  if (roles.isAdmin) return true
  if (
    namedTeamIds(game.home_team_id, game.away_team_id).some(teamId =>
      canScore(roles, teamId)
    )
  )
    return true
  return (
    game.division_id != null &&
    roles.scorekeeper.divisionIds.has(game.division_id)
  )
}

/** Whether an app that names these scoring features handles an open side. */
export function scoresOpenSides(features: string | undefined): boolean {
  return (features ?? '')
    .split(',')
    .map(feature => feature.trim())
    .includes(OPEN_SIDES_FEATURE)
}

/** Who else a scoring write lets fill a game, beyond `mayScoreOpenSide`. */
export type MayAlsoFill = (
  roles: RoleScopes,
  game: GameSideIds & { division_id: string | null }
) => boolean

/**
 * The `MayAlsoFill` of a write to one side's own team (its lineup, its
 * guests, its players left off): whoever `may` do it on that side's team,
 * when that side is named. A write to an open side lets nobody more.
 */
export const namedSideMay =
  (side: Side, may: (roles: RoleScopes, teamId: string) => boolean) =>
  (
    roles: RoleScopes,
    game: GameSideIds & { division_id: string | null }
  ): boolean => {
    const teamId = side === 'home' ? game.home_team_id : game.away_team_id
    return teamId != null && may(roles, teamId)
  }

/**
 * Who keeps the placeholder of a game with no division, whose named team is
 * `teamId`: that team, or, when it is a placeholder itself, its own keeper.
 */
async function keeperOf(
  trx: Kysely<Database>,
  teamId: string
): Promise<Pick<Selectable<TeamsTable>, 'custodian_type' | 'custodian_id'>> {
  const team = await trx
    .selectFrom('teams')
    .select(['kind', 'custodian_type', 'custodian_id'])
    .where('id', '=', teamId)
    .executeTakeFirstOrThrow()
  return team.kind === 'external'
    ? {
        custodian_type: team.custodian_type,
        custodian_id: team.custodian_id
      }
    : { custodian_type: 'team', custodian_id: teamId }
}

/** A game's sides before and after `fillOpenSides` filled them. */
export interface FilledSides {
  before: { home: string | null; away: string | null }
  after: { home: string; away: string }
}

/**
 * The team a write means by `named`, the id its caller gives for `side`:
 * every answer names an open side `''`, so on a side this call `filled` that
 * is the side's new team. A side another write filled first keeps the `''`,
 * which is no team's id, and is refused as changed.
 */
export function filledTeamId(
  named: string,
  side: Side,
  filled: FilledSides | undefined
): string {
  return named === '' && filled != null && filled.before[side] == null
    ? filled.after[side]
    : named
}

/** The refusal of a save whose open sides somebody settled meanwhile. */
export const SIDES_SETTLED =
  "This game's teams changed on another device. Check them, then try again."

/**
 * Refuses a save sent to fill the sides `read`, as its caller read them open,
 * unless this call `filled` exactly those: it holds the game's row, so nobody
 * else filled or named one, and no lineup set meanwhile is replaced. The
 * refusal takes what this call filled back with it.
 */
export function requireFilled(
  read: readonly Side[],
  filled: FilledSides | undefined
): void {
  const open = (['home', 'away'] as const).filter(
    side => filled != null && filled.before[side] == null
  )
  if (
    open.length === 0 ||
    open.length !== new Set(read).size ||
    !open.every(side => read.includes(side))
  )
    throw conflict(SIDES_SETTLED, { sidesSettled: true })
}

/**
 * Gives each open side of the game a new placeholder team named TBD, before
 * the first scoring write on it: a lineup, a guest, the players left off, a
 * play or a swap. Answers `undefined`, and changes nothing, when no side is
 * open. Every route fills through `withOpenSidesFilled`, which runs this only
 * once it read the game open, in the transaction of the write that follows,
 * so the two commit or roll back together; given the database, it fills in a
 * transaction of its own. The game's row is read under its lock.
 *
 * A person's app that does not name `OPEN_SIDES_FEATURE` in its scoring
 * features reads the open side as a team `''`, so its write is refused as
 * needing an update; an API key, a machine token or Tess writes as it
 * would. Then only somebody who `mayScoreOpenSide` fills it.
 *
 * Each placeholder is an `external` team kept by the game's division, or by
 * its named team when it has no division; when that team is itself a
 * placeholder, by whoever keeps that one, as a placeholder keeps no other
 * (`canAdminister`). A division's placeholder is under the division
 * (`division_team_parents`) so the division's scorekeepers score it, but is no
 * participant of it (no `division_teams` row) and names no league. It is
 * stored as made for an open side (`created_from`), by which every list of
 * teams leaves it out (`isOpenSideTeam`, `isTbdPlaceholder`), and with the game
 * it was made for (`open_side_game_id`), whose teams it settles
 * (`sideWasFilled`) and with which it moves (`movePlaceholders`). The game's
 * teams' lists and screens are told, as for any change of a side, and the
 * changes of the game that still waited for approval are closed, as an
 * accepted change closes them (`supersedeGameRequests`).
 */
export async function fillOpenSides(
  db: Kysely<Database>,
  gameId: string,
  actor: Actor,
  clock: Clock = realClock,
  features: string | undefined = undefined,
  /**
   * Who else the write lets fill the game, beyond `mayScoreOpenSide`: a
   * write to the named side's own team lets whoever may make it there
   * (`namedSideMay`).
   */
  mayAlsoFill?: MayAlsoFill
): Promise<FilledSides | undefined> {
  return await atomic(db, async trx => {
    // `creation:parent-graph`, as every team creation takes it, is held to
    // the commit of the write the fill comes with (`withOpenSidesFilled`):
    // an advisory lock is the transaction's until it ends, and the fill and
    // its write must be one transaction, so that the placeholder's team and
    // `division_team_parents` rows roll back with a refused write. Creations
    // elsewhere wait out one scoring write on a TBD game, its first only.
    await lockKeys(trx, ['creation:parent-graph', `game:${gameId}`])
    const game = await trx
      .selectFrom('games')
      .select([
        'home_team_id',
        'away_team_id',
        'division_id',
        'cross_division_id',
        'counts_in_both'
      ])
      .where('id', '=', gameId)
      .forUpdate()
      .executeTakeFirst()
    // Another write filled it while this one waited, or it is gone, which
    // the write that follows answers.
    if (
      game == null ||
      (game.home_team_id != null && game.away_team_id != null)
    )
      return undefined
    if (isHumanSession(actor) && !scoresOpenSides(features))
      throw updateRequired(OPEN_SIDES_UPDATE)
    const roles = await roleScopes(trx, actor.userId, actor.isAdmin)
    if (!mayScoreOpenSide(roles, game) && mayAlsoFill?.(roles, game) !== true)
      throw forbidden(OPEN_SIDES_FORBIDDEN)
    const named = namedTeamIds(game.home_team_id, game.away_team_id)
    const divisionId = game.division_id
    const custodian =
      divisionId == null
        ? await keeperOf(trx, named[0])
        : { custodian_type: 'division' as const, custodian_id: divisionId }
    const placeholder = async (): Promise<string> => {
      const id = makeId('team')
      await trx
        .insertInto('teams')
        .values({
          id,
          name: OPEN_SIDE_NAME,
          kind: 'external',
          created_from: 'openSide',
          open_side_game_id: gameId,
          ...custodian
        })
        .execute()
      if (divisionId != null)
        await trx
          .insertInto('division_team_parents')
          .values({ team_id: id, division_id: divisionId })
          .execute()
      return id
    }
    const after = {
      home: game.home_team_id ?? (await placeholder()),
      away: game.away_team_id ?? (await placeholder())
    }
    await trx
      .updateTable('games')
      .set({
        home_team_id: after.home,
        away_team_id: after.away,
        updated_at: clock.now()
      })
      .where('id', '=', gameId)
      .execute()
    // A change of the game still waiting for approval, another team asked to
    // take the side just filled among them, can no longer be accepted.
    await supersedeGameRequests(trx, gameId, clock)
    // The named team's lists and the new teams' show the game, and every
    // screen holding it reads its sides again.
    await notifyGameChange(trx, { game: gameId, kind: 'game' })
    await noteGameFigures(trx, gameId, game)
    return {
      before: { home: game.home_team_id, away: game.away_team_id },
      after
    }
  })
}

/**
 * Moves the placeholders of a game that has just left the division `from`, its
 * row already moved: the roles that score a placeholder come from the division
 * its game is in. Each goes to the division of the game a first scoring write
 * made it for (`open_side_game_id`), whichever of its games moved: this one,
 * or one it was renamed and chosen for. It stays while any game of `from` that
 * is not cancelled has it as a side, as that division's scorekeepers score the
 * game through it: the last to leave takes it along, so the order they move in
 * decides nothing. It also stays while its own game counts in `from`, and once
 * that game is deleted.
 */
export async function movePlaceholders(
  trx: Kysely<Database>,
  game: GameSideIds,
  from: string | null
): Promise<void> {
  const sides = namedTeamIds(game.home_team_id, game.away_team_id)
  if (from == null || sides.length === 0) return
  const moved = await trx
    .updateTable('teams')
    .from('games as own')
    .set(eb => ({ custodian_id: eb.ref('own.division_id') }))
    .whereRef('own.id', '=', 'teams.open_side_game_id')
    .where('own.division_id', '!=', from)
    .where('teams.id', 'in', sides)
    .where(isOpenSideTeam())
    .where('teams.custodian_type', '=', 'division')
    .where('teams.custodian_id', '=', from)
    .where(eb =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('games')
            .select('games.id')
            .where('games.division_id', '=', from)
            .where('games.status', '!=', 'cancelled')
            .where(game =>
              game.or([
                game('games.home_team_id', '=', game.ref('teams.id')),
                game('games.away_team_id', '=', game.ref('teams.id'))
              ])
            )
        )
      )
    )
    .returning('teams.id')
    .execute()
  if (moved.length === 0) return
  await trx
    .updateTable('division_team_parents')
    .from('teams')
    .set(eb => ({ division_id: eb.ref('teams.custodian_id').$notNull() }))
    .whereRef('teams.id', '=', 'division_team_parents.team_id')
    .where(
      'division_team_parents.team_id',
      'in',
      moved.map(row => row.id)
    )
    .where('division_team_parents.division_id', '=', from)
    .execute()
}

/** How many games `seenOpen` remembers as named, the oldest let go first. */
export const NAMED_GAMES_KEPT = 20_000

/** Games read with both sides named, which they stay: never read again. */
const namedGames = new Set<string>()

/** Forgets every game `seenOpen` read named: for a test that counts reads. */
export function forgetNamedGames(): void {
  namedGames.clear()
}

/**
 * Whether the game, read without a lock, has an open side. A side, once
 * named, is never open again: a game read with both named needs no lock,
 * which every write to every named game would otherwise take, and is
 * remembered, so the next scoring write on it (each pitch, each lineup
 * save) reads nothing here at all.
 */
export async function seenOpen(
  db: Kysely<Database>,
  gameId: string
): Promise<boolean> {
  if (namedGames.has(gameId)) return false
  const seen = await db
    .selectFrom('games')
    .select(['home_team_id', 'away_team_id'])
    .where('id', '=', gameId)
    .executeTakeFirst()
  if (seen == null) return false
  if (seen.home_team_id == null || seen.away_team_id == null) return true
  if (namedGames.size >= NAMED_GAMES_KEPT)
    namedGames.delete(namedGames.values().next().value!)
  namedGames.add(gameId)
  return false
}

/**
 * What the transaction `trx` has stored so far: the game's row, but for the
 * time of its last write, and how many rows of every other table it has
 * written. A request's key (`sync_idempotency`) is no part of what the
 * request stores.
 */
async function storedBy(
  trx: Kysely<Database>,
  gameId: string
): Promise<{ game: string; rows: number }> {
  const { rows } = await sql<{ game: string; rows: string }>`
    select md5((to_jsonb(games) - 'updated_at')::text) as game,
      (
        select coalesce(sum(n_tup_ins + n_tup_upd + n_tup_del), 0)
        from pg_stat_xact_user_tables
        where relid not in (
          'games'::regclass, 'sync_idempotency'::regclass)
      ) as rows
    from games where id = ${gameId}`.execute(trx)
  return { game: rows[0].game, rows: Number(rows[0].rows) }
}

/** Carries the answer of a write that stored nothing out of its rollback. */
class NothingStored extends Error {
  constructor(readonly answer: unknown) {
    super('The write stored nothing')
  }
}

/**
 * Runs a scoring write on its game with every open side filled first, the
 * fill and the write as one transaction: a write refused after the fill (an
 * incomplete lineup, a stale base) rolls the fill back with it, so the game
 * keeps its open side and no placeholder is left behind. So does a write
 * that goes through and stores nothing (no guest named, a player already as
 * asked), which is still answered as it answered. `fill` and `write` are
 * given that transaction as the database to work in, and `write` the sides
 * `fill` filled. `fill` (`fillOpenSides`) runs only once `seenOpen` read the
 * game open. A game read with both sides named, which never has an open side
 * again, is written on `db` with nothing filled and no transaction around
 * it; so is one another write filled while this one waited for it, which
 * `fill` answers `undefined`.
 */
export async function withOpenSidesFilled<T>(
  db: Kysely<Database>,
  gameId: string,
  fill: (trx: Kysely<Database>) => Promise<FilledSides | undefined>,
  write: (db: Kysely<Database>, filled: FilledSides | undefined) => Promise<T>
): Promise<T> {
  if (!(await seenOpen(db, gameId))) return await write(db, undefined)
  const done = await atomic(db, async trx => {
    const filled = await fill(trx)
    if (filled == null) return undefined
    const before = await storedBy(trx, gameId)
    const answer = await write(trx, filled)
    const after = await storedBy(trx, gameId)
    // The fill wrote rows: a count of none means that the database counts
    // none (`track_counts` off), and then the write is taken to have stored.
    if (
      before.rows > 0 &&
      after.rows === before.rows &&
      after.game === before.game
    )
      throw new NothingStored(answer)
    return { answer }
  }).catch((error: unknown) => {
    if (error instanceof NothingStored) return { answer: error.answer as T }
    throw error
  })
  return done == null ? await write(db, undefined) : done.answer
}

/**
 * `withOpenSidesFilled` for a scoring route that settles who may see the
 * game in its own write, with the scoring features its request names: a
 * game with an open side is filled only once its caller may see it (404
 * otherwise), and a named game is left to the write, which is given the sides
 * filled, as `withOpenSidesFilled` gives them. `mayAlsoFill` names
 * who else the write lets fill it, as `fillOpenSides` takes it.
 */
export async function withVisibleOpenSidesFilled<T>(
  db: Kysely<Database>,
  actor: Actor,
  gameId: string,
  features: string | undefined,
  write: (db: Kysely<Database>, filled: FilledSides | undefined) => Promise<T>,
  mayAlsoFill?: MayAlsoFill
): Promise<T> {
  return await withOpenSidesFilled(
    db,
    gameId,
    async trx => {
      await requireVisibleGame(trx, actor.userId, actor.isAdmin, gameId)
      return await fillOpenSides(
        trx,
        gameId,
        actor,
        realClock,
        features,
        mayAlsoFill
      )
    },
    write
  )
}
