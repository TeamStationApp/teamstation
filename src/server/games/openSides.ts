import type { Kysely } from 'kysely'

import { conflict, forbidden, updateRequired } from '../../common/errors'
import { makeId } from '../../common/ids'
import { namedTeamIds, OPEN_SIDE_NAME } from '../../common/openSides'
import type { Side } from '../../common/scoring/state'
import { OPEN_SIDES_FEATURE } from '../../common/scoring/teamRecord'
import { canScore, type RoleScopes, roleScopes } from '../access'
import { type Actor, isHumanSession } from '../auth/sessions'
import { lockKeys } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import { requireVisibleGame } from '../events/requireVisibleGame'
import { type Clock, realClock } from '../groups/requests'
import { supersedeGameRequests } from '../schedule/supersedeGameRequests'
import { notifyGameChange } from '../socket/gameChanges'
import { noteGameFigures } from '../socket/syncRevision'
import type { GameSideIds } from './namedSides'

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
 * open.
 *
 * A person's app that does not name `OPEN_SIDES_FEATURE` in its scoring
 * features reads the open side as a team `''`, so its write is refused as
 * needing an update; an API key, a machine token or Tess writes as it
 * would. Then only somebody who `mayScoreOpenSide` fills it.
 *
 * Each placeholder is an `external` team kept by the game's division, or by
 * its named team when it has no division. A division's placeholder is under the
 * division (`division_team_parents`) so the division's scorekeepers score it, but
 * is no participant of it (no `division_teams` row): it is in no standings and
 * asks no consent. The game's teams' lists and screens are told, as for any
 * change of a side, and the changes of the game that still waited for approval
 * are closed, as an accepted change closes them (`supersedeGameRequests`).
 *
 * Given a transaction, it fills in it, so the write that follows commits or
 * rolls back with the fill (`withOpenSidesFilled`); given the database, in
 * one of its own.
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
  if (!(await seenOpen(db, gameId))) return undefined
  return await fillSeenOpenSides(
    db,
    gameId,
    actor,
    clock,
    features,
    mayAlsoFill
  )
}

/**
 * `fillOpenSides` for a game `seenOpen` already read open: its row is read
 * again only under its lock (`withOpenSidesFilled`'s `fill`).
 */
export async function fillSeenOpenSides(
  db: Kysely<Database>,
  gameId: string,
  actor: Actor,
  clock: Clock = realClock,
  features: string | undefined = undefined,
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
    const division =
      game.division_id == null
        ? undefined
        : await trx
            .selectFrom('divisions')
            .select(['id', 'league_id'])
            .where('id', '=', game.division_id)
            .executeTakeFirstOrThrow()
    const placeholder = async (): Promise<string> => {
      const id = makeId('team')
      await trx
        .insertInto('teams')
        .values({
          id,
          name: OPEN_SIDE_NAME,
          kind: 'external',
          created_from: 'manual',
          league_id: division?.league_id ?? null,
          custodian_type: division == null ? 'team' : 'division',
          custodian_id: division?.id ?? named[0]
        })
        .execute()
      if (division != null)
        await trx
          .insertInto('division_team_parents')
          .values({ team_id: id, division_id: division.id })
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
 * Runs a scoring write on its game with every open side filled first, the
 * fill and the write as one transaction: a write refused after the fill (an
 * incomplete lineup, a stale base) rolls the fill back with it, so the game
 * keeps its open side and no placeholder is left behind. `fill` and `write`
 * are given that transaction as the database to work in, and `write` the
 * sides `fill` filled. `fill` runs only once `seenOpen` read the game open,
 * so it is `fillSeenOpenSides`, which reads the row again only under its
 * lock. A game read with both sides named, which never has
 * an open side again, is written on `db` with nothing filled and no
 * transaction around it, as before; so is one another write filled while
 * this one waited for it, which `fill` answers `undefined`.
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
    return { answer: await write(trx, filled) }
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
      return await fillSeenOpenSides(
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
