import { type Kysely, sql, type Transaction } from 'kysely'

import { HttpError } from '../../common/errors'
import { type GameIntent, systemCancelled } from '../../common/gameApprovals'
import { makeId } from '../../common/ids'
import {
  asScheduleGameRow,
  type GameStatus,
  type ScheduleErrorCode,
  type ScheduleGameResult,
  type ScheduleGameRow,
  type ScheduleGamesResponse
} from '../../common/scheduleGames'
import { adminScopes, hierarchyReady } from '../access'
import { lockPlayerEdits } from '../admin/people'
import type { Actor } from '../auth/sessions'
import { gameNeedsAttention } from '../autoScheduler/attention'
import { lockKeys } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database } from '../db/database'
import {
  type ExternalIdKey,
  externalIdLockKey,
  recordExternalId
} from '../db/externalIds'
import { gameHasPlays } from '../games/fenceDistance'
import { settlePlaceholders } from '../games/openSides'
import { scoredInTeamStation } from '../games/opponentFixed'
import { retargetGameTeams } from '../games/retargetTeams'
import { maySwapSides, swapGameSides } from '../games/swapSides'
import { realClock } from '../groups/requests'
import { currentActor, requireGroupAdmin } from '../groups/rights'
import { teamDivisionForGame } from '../seasons/teamDivision'
import { notifyGameChange, notifyPlaysChanged } from '../socket/gameChanges'
import { noteGameFigures, noteScopeChange } from '../socket/syncRevision'
import { requestGameStats } from '../statsBuilder/request'
import { followMerges } from '../teams/followMerges'
import { resolveOpponent } from '../teams/resolveOpponent'
import { isUndeterminedName, teamNameKey } from '../teams/teamNames'
import { recheckUmpireAssignments } from '../umpires/assignments'
import { refreshFieldWarnings } from '../venues/fieldWarnings'
import { materialGame, requireImmediateGameConsent } from './gameApprovals'
import { supersedeGameRequests } from './supersedeGameRequests'

/**
 * Who may write a team's schedule, and into which divisions.
 *
 * `teamAdminIds` are the teams this person administers: in their own right
 * (a `scope_roles` team row, or owning or managing it), and after the
 * ownership cutover also through a management parent. Before it a team's
 * parents are its competition divisions, whose rights are judged division by
 * division instead. `divisionIds` also permits scheduling in an administered
 * division when the team itself is not administered by this person.
 */
export interface ScheduleRights {
  siteAdmin: boolean
  teamAdminIds: Set<string>
  divisionIds: Set<string>
}

export async function scheduleRights(
  db: Kysely<Database>,
  userId: string,
  isAdmin: boolean
): Promise<ScheduleRights> {
  const scopes = await adminScopes(db, userId, isAdmin)
  if (await hierarchyReady(db))
    return {
      siteAdmin: isAdmin,
      teamAdminIds: scopes.teamIds,
      divisionIds: scopes.divisionIds
    }
  const teamRoles = await db
    .selectFrom('scope_roles')
    .select(['scope_id'])
    .where('user_id', '=', userId)
    .where('scope_type', '=', 'team')
    // A flag row is a coach or a scorekeeper, never the right to schedule.
    .where('role', '=', 'admin')
    .execute()
  const owned = await db
    .selectFrom('memberships')
    .select(['team_id'])
    .where('user_id', '=', userId)
    .where('role', 'in', ['owner', 'manager'])
    .execute()
  return {
    siteAdmin: isAdmin,
    teamAdminIds: new Set([
      ...teamRoles.map(row => row.scope_id),
      ...owned.map(row => row.team_id)
    ]),
    divisionIds: scopes.divisionIds
  }
}

/** Whether these rights may schedule `teamId`'s games in `divisionId`. */
export function mayScheduleIn(
  rights: ScheduleRights,
  /** Null for an open side, which only its division or a site admin speaks for. */
  teamId: string | null,
  divisionId: string | null
): boolean {
  if (rights.siteAdmin || (teamId != null && rights.teamAdminIds.has(teamId)))
    return true
  return divisionId != null && rights.divisionIds.has(divisionId)
}

/** A division a team plays in, with its dates as `YYYY-MM-DD`. */
interface TeamDivision {
  id: string
  name: string
  year: number
  startsOn: string | null
  endsOn: string | null
}

/** A row refused: rolled back, and answered with this code and message. */
class RowError extends Error {
  constructor(
    readonly code: ScheduleErrorCode,
    message: string
  ) {
    super(message)
  }
}

interface HeldGame {
  id: string
  /** Null for an open side, whose team is not known yet. */
  home_team_id: string | null
  away_team_id: string | null
  division_id: string | null
  start_at: Date
  venue: string | null
  status: GameStatus
  fence_distance_ft: number | null
  exhibition: boolean
  timezone: string
}

interface Context {
  teamId: string
  teamName: string
  divisions: TeamDivision[]
  rights: ScheduleRights
  actor: Actor
  previous?: GameIntent
  /** The other division of `previous`, when it was a crossover. */
  previousCross?: string | null
  withdrawn?: boolean
}

type Applied = { result: 'created' | 'updated' | 'unchanged' } & {
  gameId: string
  status: GameStatus
}

/**
 * Schedules games for one team, a row at a time.
 *
 * Each row runs in its own transaction and gets its own answer, in input
 * order, so one refused row neither stops the others nor half-applies. The
 * caller has already settled that `rights` may write this team's schedule at
 * all; each row is judged again against the division it lands in.
 */
export async function scheduleGames(
  db: Kysely<Database>,
  options: {
    teamId: string
    rows: unknown[]
    actor?: Actor
    rights?: ScheduleRights
  }
): Promise<ScheduleGamesResponse> {
  const { teamId } = options
  const team = await db
    .selectFrom('teams')
    .select(['id', 'name'])
    .where('id', '=', teamId)
    .executeTakeFirstOrThrow()
  const context: Omit<Context, 'actor'> = {
    teamId,
    teamName: team.name,
    divisions: [],
    rights: {
      siteAdmin: false,
      teamAdminIds: new Set(),
      divisionIds: new Set()
    }
  }

  // Opponent name key to team id, for the whole call. A team a row
  // makes joins it only once that row has committed.
  const known = new Map<string, string>()
  const results: ScheduleGameResult[] = []
  const counts = { created: 0, updated: 0, unchanged: 0, error: 0 }

  for (const [index, raw] of options.rows.entries()) {
    let row: ScheduleGameRow
    try {
      row = asScheduleGameRow(raw)
    } catch (error) {
      results.push(errorResult(index, 'invalid', messageOf(error)))
      counts.error += 1
      continue
    }

    const rowKnown = new Map(known)
    try {
      // The row's game, and a renamed opponent, are announced as this
      // transaction's last statements.
      const applied = await atomic(db, async trx => {
        // This is also the service boundary for importers. Precomputed rights
        // cannot authorize publication or outlive an unlink or role revocation.
        await lockKeys(trx, ['creation:parent-graph'])
        // Before any game row: a side flip rewrites the game's lineups.
        await lockPlayerEdits(trx)
        if (options.actor == null)
          throw new RowError('forbidden', 'Sign in to schedule games')
        const actor = await currentActor(trx, options.actor)
        await requireGroupAdmin(trx, actor, { kind: 'team', id: teamId })
        const scopes = await adminScopes(trx, actor.userId, actor.isAdmin)
        const fresh: Context = {
          ...context,
          actor,
          divisions: await trx
            .selectFrom('division_teams')
            .innerJoin(
              'divisions',
              'divisions.id',
              'division_teams.division_id'
            )
            .select([
              'divisions.id as id',
              'divisions.name as name',
              'divisions.year as year',
              sql<string | null>`to_char(divisions.starts_on, 'YYYY-MM-DD')`.as(
                'startsOn'
              ),
              sql<string | null>`to_char(divisions.ends_on, 'YYYY-MM-DD')`.as(
                'endsOn'
              )
            ])
            .where('division_teams.team_id', '=', teamId)
            .where('division_teams.active', '=', true)
            .execute(),
          rights: {
            siteAdmin: scopes.isAdmin,
            teamAdminIds: scopes.teamIds,
            divisionIds: scopes.divisionIds
          }
        }
        if (
          row.divisionId != null &&
          !fresh.divisions.some(s => s.id === row.divisionId)
        ) {
          const named = await trx
            .selectFrom('divisions')
            .select([
              'id',
              'name',
              'year',
              sql<string | null>`to_char(starts_on, 'YYYY-MM-DD')`.as(
                'startsOn'
              ),
              sql<string | null>`to_char(ends_on, 'YYYY-MM-DD')`.as('endsOn')
            ])
            .where('id', '=', row.divisionId)
            .executeTakeFirst()
          if (named != null) fresh.divisions = [...fresh.divisions, named]
        }
        const applied = await applyRow(trx, fresh, row, rowKnown)
        if (applied.result !== 'unchanged') {
          await requirePublicationReady(trx)
          if (fresh.withdrawn === true)
            throw new RowError('conflict', 'A withdrawn game cannot be revised')
          const game = await trx
            .selectFrom('games')
            .selectAll()
            .where('id', '=', applied.gameId)
            .executeTakeFirstOrThrow()
          const revised = {
            ...materialGame(game),
            crossDivisionId: game.cross_division_id
          }
          await requireImmediateGameConsent(
            trx,
            actor,
            fresh.previous == null
              ? [revised]
              : [
                  { ...fresh.previous, crossDivisionId: fresh.previousCross },
                  revised
                ]
          )
          // Cancelled, or given another opponent: a change of the game still
          // waiting for approval can no longer be accepted, and holds no
          // team. After the consent, which asks whoever kept the opponent as
          // the row found it.
          const previous = fresh.previous
          if (previous != null) {
            const had = [previous.homeTeamId, previous.awayTeamId]
            const letsGo =
              (game.status === 'cancelled' &&
                previous.status !== 'cancelled') ||
              had.some(
                id =>
                  id != null &&
                  id !== game.home_team_id &&
                  id !== game.away_team_id
              )
            if (letsGo)
              await settlePlaceholders(trx, [
                ...had,
                ...(await supersedeGameRequests(trx, [game.id], realClock))
              ])
          }
          await recheckUmpireAssignments(trx, applied.gameId)
          await trx
            .insertInto('audit_log')
            .values({
              id: makeId('audit'),
              actor_user_id: actor.userId,
              api_token_id: null,
              method: 'BATCH',
              path: '/teams/:teamId/games',
              entity_type: 'game',
              entity_id: game.id,
              before: fresh.previous == null ? null : { ...fresh.previous },
              after: {
                ...materialGame(game),
                approval: 'Both participants approved by current administrator'
              }
            })
            .execute()
        }
        return applied
      })
      for (const [name, id] of rowKnown) known.set(name, id)
      results.push({ index, ...applied })
      counts[applied.result] += 1
    } catch (error) {
      results.push(
        error instanceof RowError
          ? errorResult(index, error.code, error.message)
          : error instanceof HttpError
            ? errorResult(
                index,
                error.code === 'forbidden' || error.code === 'unauthorized'
                  ? 'forbidden'
                  : error.code === 'conflict'
                    ? 'conflict'
                    : 'invalid',
                error.message
              )
            : errorResult(index, 'invalid', messageOf(error))
      )
      counts.error += 1
    }
  }
  return { results, counts }
}

function errorResult(
  index: number,
  code: ScheduleErrorCode,
  message: string
): ScheduleGameResult {
  return { index, result: 'error', error: { code, message } }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function requirePublicationReady(db: Kysely<Database>): Promise<void> {
  if (!(await hierarchyReady(db)))
    throw new RowError(
      'forbidden',
      'Finish organization setup before publishing schedule changes'
    )
}

async function applyRow(
  trx: Transaction<Database>,
  context: Context,
  row: ScheduleGameRow,
  known: Map<string, string>
): Promise<Applied> {
  const { teamId } = context
  const startAt = new Date(row.startAt)
  const externalId = row.externalId
  const opponentKey = opponentExternalId(row)

  // Two posts of one new id at once make one game, not two; two rows naming
  // one opponent's id at once record it once, on one team.
  const keys: string[] = []
  if (externalId != null) {
    keys.push(`schedule:${externalId.system}:${externalId.id}`)
  }
  if (opponentKey != null) keys.push(externalIdLockKey(opponentKey))
  await lockKeys(trx, keys)

  if (externalId != null) {
    const held = await trx
      .selectFrom('external_ids')
      .innerJoin('games', 'games.id', 'external_ids.entity_id')
      .select([
        'games.id',
        'games.home_team_id',
        'games.away_team_id',
        'games.division_id',
        'games.start_at',
        'games.venue',
        'games.status',
        'games.fence_distance_ft'
      ])
      .select([
        'games.outside_tournament',
        'games.cancellation_reason',
        'games.exhibition',
        'games.timezone',
        'games.cross_division_id'
      ])
      .where('external_ids.entity_type', '=', 'game')
      .where('external_ids.system', '=', externalId.system)
      .where('external_ids.external_id', '=', externalId.id)
      .executeTakeFirst()
    if (held != null) {
      context.withdrawn = systemCancelled(held.cancellation_reason)
      context.previousCross = held.cross_division_id
      context.previous = {
        // `null` for an open side, as `materialGame` carries it.
        homeTeamId: held.home_team_id,
        awayTeamId: held.away_team_id,
        divisionId: held.division_id,
        startAt: held.start_at.toISOString(),
        venue: held.venue,
        outsideTournament: held.outside_tournament,
        exhibition: held.exhibition,
        timezone: held.timezone,
        status: held.status === 'cancelled' ? 'cancelled' : 'scheduled'
      }
      if (held.home_team_id !== teamId && held.away_team_id !== teamId) {
        throw new RowError(
          'conflict',
          `${externalId.system} ${externalId.id} is on a game ${context.teamName} does not play in`
        )
      }
      mustMaySchedule(context, held.division_id)
      // A game whose opponent is not known yet keeps its open side: the row
      // is answered by its other fields, as a row naming an undecided
      // opponent is.
      const heldOpponent =
        held.home_team_id === teamId ? held.away_team_id : held.home_team_id
      if (
        heldOpponent != null &&
        opponentKey != null &&
        row.opponent != null &&
        !('name' in row.opponent && isUndeterminedName(row.opponent.name))
      ) {
        // Only when the row finds the game's own opponent — by its id, or by
        // a name that finds it: a game held against a placeholder or a
        // since-corrected opponent must not hand that team the real
        // opponent's id. Asked before the opponent can change, so a game
        // TeamStation scored records it too.
        const holder = await idHolder(trx, opponentKey)
        const opponent = await followMerges(trx, heldOpponent)
        if (
          holder.free &&
          (await isExternal(trx, opponent)) &&
          ('name' in row.opponent
            ? await nameFinds(
                trx,
                row.opponent.name,
                held.division_id,
                opponent
              )
            : row.opponent.teamId === opponent &&
              !(await isPlaceholderTeam(trx, opponent)))
        ) {
          // Opponent ID enrichment can leave the game itself unchanged, but
          // still writes identity data and cannot use pre-cutover authority.
          await requirePublicationReady(trx)
          await requireImmediateGameConsent(trx, context.actor, [
            { ...context.previous, crossDivisionId: context.previousCross }
          ])
          await takeId(trx, opponent, opponentKey, holder, context.actor)
        }
      }
      // Whatever its status: a game imported against a placeholder gets its
      // real opponent once the schedule knows it, plays and score and all.
      const opponentChanged = await changeOpponent(
        trx,
        context,
        held,
        row,
        startAt,
        known
      )
      if (held.status === 'inProgress' || held.status === 'final') {
        return {
          result: opponentChanged ? 'updated' : 'unchanged',
          gameId: held.id,
          status: held.status
        }
      }
      const idWritten = await recordExternalId(trx, 'game', held.id, externalId)
      return await updateHeld(
        trx,
        held,
        row,
        startAt,
        idWritten || opponentChanged,
        teamId
      )
    }
  }

  const resolved = resolveDivision(context, row, startAt)
  mustMaySchedule(context, resolved.id, resolved.name)
  const opponentId =
    row.opponent == null
      ? undefined
      : ((externalId == null
          ? undefined
          : await crossoverOpponent(trx, teamId, resolved.id, row)) ??
        (await resolveRowOpponent(trx, context, resolved.id, row, known)))
  // The opponent's division in the same season. Every row with an id looks
  // there for its twin whatever the caller's rights: Counts in may have moved
  // the game there. A row that names no division also files a new away game
  // there when the caller administers it; a row that names one files a new
  // game in it.
  const found =
    opponentId == null ||
    (externalId == null && (row.side !== 'away' || row.divisionId != null))
      ? null
      : await teamDivisionForGame(trx, resolved.id, opponentId)
  const otherDivision = found != null && found !== resolved.id ? found : null
  const divisionId =
    row.divisionId == null &&
    row.side === 'away' &&
    otherDivision != null &&
    (context.rights.siteAdmin || context.rights.divisionIds.has(otherDivision))
      ? otherDivision
      : resolved.id

  if (externalId != null && opponentId != null) {
    // The other team of the game may have scheduled it already, under its
    // own id: the same two teams, the same moment, in either team's division,
    // the only two Counts in may put it in; or a crossover the Auto-Scheduler
    // filed in the opponent's, of whatever season and league, beside the
    // row's.
    const twin = await trx
      .selectFrom('games')
      .select([
        'id',
        'home_team_id',
        'away_team_id',
        'division_id',
        'start_at',
        'venue',
        'status',
        'fence_distance_ft',
        'exhibition',
        'timezone',
        'cross_division_id',
        'counts_in_both'
      ])
      .where(eb =>
        eb.or([
          eb('division_id', 'in', [
            resolved.id,
            ...(otherDivision == null ? [] : [otherDivision])
          ]),
          eb('cross_division_id', '=', resolved.id)
        ])
      )
      .where('start_at', '=', startAt)
      .where(eb =>
        eb.or([
          eb.and([
            eb('home_team_id', '=', teamId),
            eb('away_team_id', '=', opponentId)
          ]),
          eb.and([
            eb('home_team_id', '=', opponentId),
            eb('away_team_id', '=', teamId)
          ])
        ])
      )
      // The row's own division's game first: before Counts in, an import
      // filed a game between two divisions' teams in each, and the row's own
      // copy is the one its feed has kept.
      .orderBy(sql`division_id = ${resolved.id}`, 'desc')
      // Of two there, one that stands before one canceled.
      .orderBy(sql`status = 'cancelled'`)
      .orderBy('created_at')
      .executeTakeFirst()
    // A twin outside the row's division takes the row's id, as one in it
    // does, when the caller administers the twin's division and the row
    // changes nothing in it, so the game's next reschedule finds it by that
    // id. For a caller who does not administer it, the game is theirs
    // already when the row would change nothing: it matches, unchanged, and
    // keeps no id of theirs. A row naming its division that would change the
    // twin is refused: the game counts elsewhere. Otherwise the row goes on,
    // and the hosting division's consent decides; none makes a second game.
    // A crossover, wherever it is filed, takes an administrator of both its
    // divisions, and one that counts in both counts in the row's too.
    // The answer names only the game's id and status, which the caller sees
    // already: whoever may schedule this team sees its games.
    const administersTwin =
      context.rights.siteAdmin ||
      [twin?.division_id ?? '', twin?.cross_division_id]
        .filter(id => id != null)
        .every(id => context.rights.divisionIds.has(id))
    if (
      twin != null &&
      (twin.division_id !== resolved.id || twin.cross_division_id != null) &&
      (row.divisionId != null || !administersTwin)
    ) {
      const changes = await rowChangesGame(trx, twin, row)
      if (!changes && !administersTwin)
        return { result: 'unchanged', gameId: twin.id, status: twin.status }
      const countsHere =
        twin.division_id === resolved.id ||
        (twin.cross_division_id === resolved.id && twin.counts_in_both)
      if (changes && row.divisionId != null && !countsHere) {
        const name =
          (
            await trx
              .selectFrom('divisions')
              .select('name')
              .where('id', '=', twin.division_id ?? '')
              .executeTakeFirst()
          )?.name ?? 'another division'
        throw new RowError(
          'conflict',
          `This game counts in ${name}: name ${name}, or leave the division out`
        )
      }
    }
    if (twin != null) {
      const original = await trx
        .selectFrom('games')
        .selectAll()
        .where('id', '=', twin.id)
        .executeTakeFirstOrThrow()
      context.previous = materialGame(original)
      context.previousCross = original.cross_division_id
      context.withdrawn = systemCancelled(original.cancellation_reason)
      await recordExternalId(trx, 'game', twin.id, externalId)
      if (twin.status === 'inProgress' || twin.status === 'final') {
        return { result: 'updated', gameId: twin.id, status: twin.status }
      }
      return await updateHeld(trx, twin, row, startAt, true)
    }
  }

  if (opponentId == null || row.side == null) {
    throw new RowError(
      'invalid',
      'opponent and side are needed to create a game'
    )
  }
  const gameId = makeId('game')
  const status = row.status ?? 'scheduled'
  await trx
    .insertInto('games')
    .values({
      id: gameId,
      home_team_id: row.side === 'home' ? teamId : opponentId,
      away_team_id: row.side === 'home' ? opponentId : teamId,
      division_id: divisionId,
      start_at: startAt,
      venue: row.venue ?? null,
      status,
      fence_distance_ft: row.fenceDistanceFt ?? null,
      exhibition: row.exhibition ?? false,
      timezone:
        row.timezone ??
        (
          await trx
            .selectFrom('divisions')
            .select('timezone')
            .where('id', '=', divisionId)
            .executeTakeFirst()
        )?.timezone ??
        'UTC'
    })
    .execute()
  if (externalId != null)
    await recordExternalId(trx, 'game', gameId, externalId)
  // A new game on its division's row and its teams' lists.
  await noteGameFigures(trx, gameId)
  return { result: 'created', gameId, status }
}

/**
 * Whether a row would change anything `updateHeld` writes on a twin: nothing
 * in a begun game, and no fence on a game with plays.
 */
async function rowChangesGame(
  trx: Transaction<Database>,
  game: {
    id: string
    venue: string | null
    status: string
    fence_distance_ft: number | null
    exhibition: boolean
    timezone: string | null
  },
  row: ScheduleGameRow
): Promise<boolean> {
  if (game.status === 'inProgress' || game.status === 'final') return false
  if (
    (row.venue != null && row.venue !== game.venue) ||
    (row.exhibition != null && row.exhibition !== game.exhibition) ||
    (row.timezone != null && row.timezone !== game.timezone) ||
    (row.status != null && row.status !== game.status)
  )
    return true
  return (
    row.fenceDistanceFt != null &&
    row.fenceDistanceFt !== game.fence_distance_ft &&
    !(await gameHasPlays(trx, game.id))
  )
}

function mustMaySchedule(
  context: Context,
  divisionId: string | null,
  divisionName?: string
): void {
  if (
    context.rights.siteAdmin ||
    context.rights.teamAdminIds.has(context.teamId)
  )
    return
  const name =
    divisionName ??
    context.divisions.find(division => division.id === divisionId)?.name ??
    'its division'
  throw new RowError(
    'forbidden',
    `Only an admin of ${name} may add games to its schedule`
  )
}

/**
 * Moves, cancels or restores a scheduled or cancelled game, or resizes its
 * field while it has no plays. A venue or fence the row does not give is
 * kept, and its division never changes.
 *
 * `sidesFor` is the team whose row the game's own id matched: when the row
 * puts that team on the other side, the other team is external and the game
 * is before its first pitch, its home and away teams swap, with everything
 * that names a side (`swapGameSides`). Between two full teams each schedules the game
 * under its own id and may claim the same side, so neither row moves it.
 * Otherwise its teams and scores are never touched.
 */
async function updateHeld(
  trx: Transaction<Database>,
  held: HeldGame,
  row: ScheduleGameRow,
  startAt: Date,
  alreadyWritten: boolean,
  sidesFor?: string
): Promise<Applied> {
  // A post may be storing the game's first plays: wait for it, read the game
  // as it left it, then its plays in a statement of their own.
  const locked = await trx
    .selectFrom('games')
    .select([
      'home_team_id',
      'away_team_id',
      'currentPlay',
      'start_at',
      'end_at',
      'venue',
      'status',
      'cancellation_reason',
      'fence_distance_ft',
      'exhibition',
      'timezone',
      'field_id'
    ])
    .where('id', '=', held.id)
    .forUpdate()
    .executeTakeFirstOrThrow()
  const game = { ...held, ...locked }
  if (systemCancelled(game.cancellation_reason) && row.status === 'scheduled')
    throw new RowError('conflict', 'A withdrawn game cannot be restored')
  if (game.status === 'inProgress' || game.status === 'final') {
    return {
      result: alreadyWritten ? 'updated' : 'unchanged',
      gameId: held.id,
      status: game.status
    }
  }
  const played = await gameHasPlays(trx, held.id)
  let swapped = false
  const changes: {
    start_at?: Date
    end_at?: Date
    venue?: string
    status?: 'scheduled' | 'cancelled'
    fence_distance_ft?: number
    exhibition?: boolean
    timezone?: string
  } = {}
  const otherSide =
    game.home_team_id === sidesFor ? game.away_team_id : game.home_team_id
  if (
    sidesFor != null &&
    row.side != null &&
    // An open side is left where it is, as its opponent is.
    otherSide != null &&
    (game.home_team_id === sidesFor) !== (row.side === 'home') &&
    (await maySwapSides(trx, {
      id: held.id,
      currentPlay: game.currentPlay,
      status: game.status
    })) &&
    (await isExternal(trx, otherSide))
  ) {
    await swapGameSides(trx, held.id)
    swapped = true
  }
  if (new Date(game.start_at).getTime() !== startAt.getTime()) {
    changes.start_at = startAt
    if (game.end_at != null)
      changes.end_at = new Date(
        game.end_at.getTime() + startAt.getTime() - game.start_at.getTime()
      )
  }
  if (row.venue != null && row.venue !== game.venue) {
    // A game on a registry field takes its venue from the field.
    if (game.field_id != null)
      throw new RowError(
        'conflict',
        "Clear the field in the game's settings to change the venue"
      )
    changes.venue = row.venue
  }
  if (row.exhibition != null && row.exhibition !== game.exhibition)
    changes.exhibition = row.exhibition
  if (row.timezone != null && row.timezone !== game.timezone)
    changes.timezone = row.timezone
  if (row.status != null && row.status !== game.status) {
    changes.status = row.status
  }
  if (
    row.fenceDistanceFt != null &&
    row.fenceDistanceFt !== game.fence_distance_ft &&
    !played
  ) {
    changes.fence_distance_ft = row.fenceDistanceFt
  }
  if (Object.keys(changes).length > 0) {
    await trx
      .updateTable('games')
      .set({ ...changes, updated_at: new Date() })
      .where('id', '=', held.id)
      .execute()
    if (
      game.field_id != null &&
      (changes.start_at != null || changes.status != null)
    )
      await refreshFieldWarnings(trx, [game.field_id], undefined, [held.id])
    // A screen holding the game open, a scorer's among them, learns of it
    // when this commits.
    await notifyGameChange(trx, { game: held.id, kind: 'game' })
    // A status changed moves its teams' records.
    await noteGameFigures(trx, held.id)
    if (changes.status === 'cancelled')
      await gameNeedsAttention(trx, held.id, 'cancelled', null)
  }
  const written = alreadyWritten || swapped || Object.keys(changes).length > 0
  return {
    result: written ? 'updated' : 'unchanged',
    gameId: held.id,
    status: changes.status ?? game.status
  }
}

/**
 * The division a row lands in: the one it names, else the team's division whose
 * dates hold the game's day, else its division of that year. Inference requires
 * exactly one eligible division; an overlap is resolved explicitly by the caller.
 */
function resolveDivision(
  context: Context,
  row: ScheduleGameRow,
  startAt: Date
): TeamDivision {
  if (row.divisionId != null) {
    const named = context.divisions.find(
      division => division.id === row.divisionId
    )
    if (named == null) {
      throw new RowError(
        'notFound',
        `${context.teamName} plays in no division ${row.divisionId}`
      )
    }
    return named
  }
  // Wall-clock calendar day from the request (`YYYY-MM-DD…`), not UTC — an
  // evening game on 2026-08-31 in -07:00 must still match a division ending that day.
  const day = row.startAt.slice(0, 10)
  const holding = context.divisions
    .filter(
      division =>
        division.startsOn != null &&
        division.endsOn != null &&
        division.startsOn <= day &&
        day <= division.endsOn
    )
    .filter(
      division =>
        context.rights.siteAdmin ||
        context.rights.teamAdminIds.has(context.teamId)
    )
  if (holding.length === 1) return holding[0]
  if (holding.length > 1)
    throw new RowError(
      'noDivision',
      'Several divisions match this date: send divisionId'
    )

  const year = Number(day.slice(0, 4))
  const ofYear = context.divisions.filter(
    division =>
      division.year === year &&
      (context.rights.siteAdmin ||
        context.rights.teamAdminIds.has(context.teamId))
  )
  if (ofYear.length === 1) return ofYear[0]
  if (ofYear.length > 1)
    throw new RowError(
      'noDivision',
      'Several divisions match this year: send divisionId'
    )
  throw new RowError(
    'noDivision',
    `${context.teamName} has no division in ${year}: send divisionId`
  )
}

/**
 * Gives a held game the opponent its row now names, and says whether it
 * wrote anything. Only an external opponent changes: a full team's game
 * belongs to an organisation, and the row is answered by its other fields.
 * So is a row whose name says the opponent is not known yet
 * (`isUndeterminedName`): it never moves or renames the game's opponent.
 *
 * The row's opponent is found by its id, then by its name, exactly
 * (`resolveRowOpponent`). When that is the game's own opponent nothing
 * moves, except that an id the opponent holds renames it to a name that
 * reads differently: the same team under its real name, in every game it
 * plays. It is not renamed when its
 * id does not stand for the row's name (`idStandsForName`); the game moves
 * to the team the name finds instead. A name that is the scheduling team's
 * own leaves the opponent as it is, and so does a game TeamStation scored,
 * whose plays replay against the teams they were scored between: the row
 * is answered by its other fields. Any other team takes the game's place
 * for the opponent (`repointOpponent`), unless it is a full team that
 * already has the game; a team found by the row's id also takes its name.
 */
async function changeOpponent(
  trx: Transaction<Database>,
  context: Context,
  held: HeldGame,
  row: ScheduleGameRow,
  startAt: Date,
  known: Map<string, string>
): Promise<boolean> {
  const { teamId } = context
  const opponent = row.opponent
  if (opponent == null) return false
  if ('name' in opponent && isUndeterminedName(opponent.name)) return false
  if (
    'name' in opponent &&
    teamNameKey(opponent.name) === teamNameKey(context.teamName)
  ) {
    return false
  }
  // A play being posted, a swap or a merge waits for this row, and this
  // row for them; the game's teams are read as they leave them.
  const game = await trx
    .selectFrom('games')
    .select(['id', 'home_team_id', 'away_team_id', 'start_at'])
    .where('id', '=', held.id)
    .forUpdate()
    .executeTakeFirstOrThrow()
  const storedOpponent =
    game.home_team_id === teamId ? game.away_team_id : game.home_team_id
  // An open side stays open: the schedule importer never names its team.
  if (storedOpponent == null) return false
  const opponentId = await followMerges(trx, storedOpponent)
  const current = await trx
    .selectFrom('teams')
    .select(['name', 'kind'])
    .where('id', '=', opponentId)
    .executeTakeFirstOrThrow()
  if (current.kind !== 'external') return false

  let byName = false
  let holderTeam: string | undefined
  if ('name' in opponent) {
    const key = opponent.externalId
    const holder = key == null ? undefined : await idHolder(trx, key)
    holderTeam =
      holder?.free === false && holder.teamId != null
        ? await followMerges(trx, holder.teamId)
        : undefined
    const sameName = teamNameKey(opponent.name) === teamNameKey(current.name)
    if (holderTeam === opponentId) {
      if (sameName) return false
      if (
        await idStandsForName(trx, opponentId, opponent.name, {
          teamId,
          divisionId: held.division_id
        })
      ) {
        await renameExternal(trx, opponentId, opponent.name, context.actor)
        return true
      }
      byName = true
    } else if (sameName) {
      // The same name is the same opponent, whichever team of that name a
      // search would come to first, and whichever team holds the row's id:
      // a game moved off a shared team keeps the team its name found.
      return false
    }
  }

  // Its plays replay against the teams they were scored between: the
  // opponent stays, and the row is answered by its other fields. Asked
  // before the row's opponent is found, so no team is made for nothing.
  if ((await scoredInTeamStation(trx, [game.id])).has(game.id)) return false
  const named =
    (await crossoverOpponent(trx, teamId, held.division_id, row)) ??
    (await resolveRowOpponent(trx, context, held.division_id, row, known, {
      byName
    }))
  if (named === opponentId) return false
  // This legacy identity correction is atomic and audited by the batch
  // bridge only when the actor represents every old/new team and host.
  if (!(await isExternal(trx, named))) {
    await mustHaveNoTwin(trx, context, held.division_id, named, game.id, [
      new Date(game.start_at),
      startAt
    ])
  }
  await repointOpponent(trx, game, storedOpponent, named)
  // The team holding the row's id stood for its name: it takes the name now,
  // as it would have had the game been on it already.
  if (
    'name' in opponent &&
    named === holderTeam &&
    !(await isNamed(trx, named, opponent.name))
  ) {
    await renameExternal(trx, named, opponent.name, context.actor)
  }
  return true
}

/** Whether a team's name is this one, by `teamNameKey`. */
async function isNamed(
  trx: Transaction<Database>,
  teamId: string,
  name: string
): Promise<boolean> {
  const team = await trx
    .selectFrom('teams')
    .select('name')
    .where('id', '=', teamId)
    .executeTakeFirstOrThrow()
  return teamNameKey(team.name) === teamNameKey(name)
}

/**
 * Whether a team plays any game the scheduling team does not, a game whose
 * other side is still open (null) included: then other schedules share it,
 * and one schedule's name for it is not everybody's.
 */
async function playsOthers(
  trx: Transaction<Database>,
  externalTeamId: string,
  teamId: string
): Promise<boolean> {
  const other = await trx
    .selectFrom('games')
    .select('id')
    .where(eb =>
      eb.and([
        eb.or([
          eb('home_team_id', '=', externalTeamId),
          eb('away_team_id', '=', externalTeamId)
        ]),
        eb('home_team_id', 'is distinct from', teamId),
        eb('away_team_id', 'is distinct from', teamId)
      ])
    )
    .limit(1)
    .executeTakeFirst()
  return other != null
}

/**
 * Whether the external team holding a row's opponent id is the opponent the
 * row names. A full team always is, and so is any team of the same name. Otherwise not a placeholder, which an id should never
 * have been given, nor a team other teams' games share, for which one
 * schedule's id and name are not everybody's, nor one whose new name
 * already finds another team: it takes that name, in every game it plays,
 * only when no second team of that name would follow. A held game and a
 * new one ask the same, so a row lands where a second press leaves it.
 */
async function idStandsForName(
  trx: Transaction<Database>,
  holderId: string,
  name: string,
  scheduling: { teamId: string; divisionId: string | null }
): Promise<boolean> {
  const holder = await trx
    .selectFrom('teams')
    .select(['name', 'kind'])
    .where('id', '=', holderId)
    .executeTakeFirstOrThrow()
  if (holder.kind !== 'external') return true
  if (teamNameKey(holder.name) === teamNameKey(name)) return true
  if (isUndeterminedName(holder.name)) return false
  if (await playsOthers(trx, holderId, scheduling.teamId)) return false
  return !(await nameFindsATeam(trx, name, scheduling.divisionId))
}

/**
 * Whether a name finds a team already — a team of the division, or an external
 * team: then a team renamed to it would be a second team of one name.
 */
async function nameFindsATeam(
  trx: Transaction<Database>,
  name: string,
  divisionId: string | null
): Promise<boolean> {
  const resolved = await resolveOpponent(trx, name, {
    divisionTeams: await divisionTeamsOf(trx, divisionId),
    createdFrom: 'api',
    dryRun: true
  })
  return resolved.found !== 'created'
}

/**
 * Renames an external team, and tells every screen holding one of its games,
 * when this commits.
 */
async function renameExternal(
  trx: Transaction<Database>,
  externalTeamId: string,
  name: string,
  actor: Actor
): Promise<void> {
  if (!(await isExternal(trx, externalTeamId))) return
  await requireGroupAdmin(trx, actor, { kind: 'team', id: externalTeamId })
  await trx
    .updateTable('teams')
    .set({ name, updated_at: new Date() })
    .where('id', '=', externalTeamId)
    .execute()
  const games = await trx
    .selectFrom('games')
    .select('id')
    .where(eb =>
      eb.or([
        eb('home_team_id', '=', externalTeamId),
        eb('away_team_id', '=', externalTeamId)
      ])
    )
    .orderBy('id')
    .execute()
  noteScopeChange(trx, { teamId: externalTeamId })
  for (const { id } of games) {
    await notifyGameChange(trx, { game: id, kind: 'game' })
    noteScopeChange(trx, { gameId: id })
  }
}

/**
 * Refuses to move a game onto a full team that already plays the scheduling
 * team in the same division, a crossover filed in the other team's included,
 * at either moment the game has — its own, or the row's — as the twin a new
 * game would land on: two rows of one game would both count, and a full
 * team's game never moves back.
 */
async function mustHaveNoTwin(
  trx: Transaction<Database>,
  context: Context,
  divisionId: string | null,
  fullTeamId: string,
  gameId: string,
  moments: Date[]
): Promise<void> {
  const { teamId } = context
  const twin = await trx
    .selectFrom('games')
    .select('id')
    .where('id', '!=', gameId)
    .where(eb =>
      divisionId == null
        ? eb('division_id', 'is', null)
        : eb.or([
            eb('division_id', '=', divisionId),
            eb('cross_division_id', '=', divisionId)
          ])
    )
    .where('start_at', 'in', moments)
    .where(eb =>
      eb.or([
        eb.and([
          eb('home_team_id', '=', teamId),
          eb('away_team_id', '=', fullTeamId)
        ]),
        eb.and([
          eb('home_team_id', '=', fullTeamId),
          eb('away_team_id', '=', teamId)
        ])
      ])
    )
    .limit(1)
    .executeTakeFirst()
  if (twin == null) return
  const team = await trx
    .selectFrom('teams')
    .select('name')
    .where('id', '=', fullTeamId)
    .executeTakeFirstOrThrow()
  throw new RowError('conflict', `${team.name} already has this game`)
}

/**
 * Moves a game from one opponent to another, with everything of that game
 * that names the old one, in the order a team merge moves them: the game
 * first, so the `events` trigger rebuilds each play's batter, runner and
 * pitcher rows against the new teams; then the batting side, the fielder,
 * catcher and scorer rows the trigger leaves alone, the credits in each
 * play's document (and through the trigger `eventCredits`), and a camera
 * key filming that side. The stats builder is asked to rebuild the game's
 * lines, and every screen holding it hears of the change on commit.
 *
 * Scores, sides and the linescore are the game's, keyed by home and away,
 * and stay. A team's record is counted from its games on each read. A
 * video's title keeps the name it was given, and the old team stays, games
 * or none. The caller holds the game row's lock.
 */
async function repointOpponent(
  trx: Transaction<Database>,
  game: {
    id: string
    home_team_id: string | null
    away_team_id: string | null
  },
  oldTeamId: string,
  newTeamId: string
): Promise<void> {
  await trx
    .updateTable('games')
    .set(
      game.home_team_id === oldTeamId
        ? { home_team_id: newTeamId, updated_at: new Date() }
        : { away_team_id: newTeamId, updated_at: new Date() }
    )
    .where('id', '=', game.id)
    .execute()
  await retargetGameTeams(trx, [game.id], oldTeamId, newTeamId)
  await trx
    .updateTable('events')
    .set({ battingTeamId: newTeamId })
    .where('gameId', '=', game.id)
    .where('battingTeamId', '=', oldTeamId)
    .execute()
  await trx
    .updateTable('event_players')
    .set({ team_id: newTeamId })
    .where('team_id', '=', oldTeamId)
    .where('event_id', 'in', eb =>
      eb.selectFrom('events').select('id').where('gameId', '=', game.id)
    )
    .execute()
  await sql`
    update events
    set gumbo = jsonb_set(gumbo, '{credits}', (
      select jsonb_agg(
        case when credit ->> 'teamId' = ${oldTeamId}
          then jsonb_set(credit, '{teamId}', to_jsonb(${newTeamId}::text))
          else credit
        end
        order by position
      )
      from jsonb_array_elements(gumbo -> 'credits')
        with ordinality as listed (credit, position)
    ))
    where "gameId" = ${game.id}
      and jsonb_typeof(gumbo -> 'credits') = 'array'
      and exists (
        select 1 from jsonb_array_elements(gumbo -> 'credits') as listed (credit)
        where credit ->> 'teamId' = ${oldTeamId}
      )
  `.execute(trx)
  await trx
    .updateTable('live_streams')
    .set({ team_id: newTeamId })
    .where('game_id', '=', game.id)
    .where('team_id', '=', oldTeamId)
    .execute()
  await requestGameStats(trx, game.id)
  for (const kind of ['game', 'lineups'] as const)
    await notifyGameChange(trx, { game: game.id, kind })
  await notifyPlaysChanged(trx, game.id)
  // The game leaves one team for another: both teams' records move.
  noteScopeChange(trx, { teamId: oldTeamId })
  await noteGameFigures(trx, game.id)
}

/**
 * How a held game's row is resolved. `byName`: the row's id is set aside
 * and the row is found by its name alone.
 */
interface ResolveOptions {
  byName?: boolean
}

/**
 * The opponent a row names, when it is the other team of a crossover the
 * scheduling team plays at the row's moment, one of whose divisions is
 * `divisionId`. That team may play in another league, where a name alone
 * finds nobody, and the row would file the game again against a new team. A
 * canceled crossover is the row's only where none that stands is, and no
 * other team of `divisionId` has the name: a reinstated one is found again,
 * and takes no row of the division's own game.
 */
async function crossoverOpponent(
  trx: Transaction<Database>,
  teamId: string,
  divisionId: string | null,
  row: ScheduleGameRow
): Promise<string | undefined> {
  const { opponent } = row
  if (divisionId == null || opponent == null || !('name' in opponent))
    return undefined
  const others = await trx
    .selectFrom('games')
    .innerJoin('teams', join =>
      join.on(eb =>
        eb.and([
          eb.or([
            eb('teams.id', '=', eb.ref('games.home_team_id')),
            eb('teams.id', '=', eb.ref('games.away_team_id'))
          ]),
          eb('teams.id', '!=', teamId)
        ])
      )
    )
    .select(['teams.id', 'teams.name', 'games.status'])
    .where('games.start_at', '=', new Date(row.startAt))
    .where(eb =>
      eb.or([
        eb('games.home_team_id', '=', teamId),
        eb('games.away_team_id', '=', teamId)
      ])
    )
    .where('games.cross_division_id', 'is not', null)
    .where(eb =>
      eb.or([
        eb('games.division_id', '=', divisionId),
        eb('games.cross_division_id', '=', divisionId)
      ])
    )
    .execute()
  const wanted = teamNameKey(opponent.name)
  const named = others.filter(team => teamNameKey(team.name) === wanted)
  const standing = named.find(team => team.status !== 'cancelled')
  if (standing != null || named.length === 0) return standing?.id
  const own = await divisionTeamsOf(trx, divisionId)
  return own.some(
    team => team.id !== teamId && teamNameKey(team.name) === wanted
  )
    ? undefined
    : named[0].id
}

async function resolveRowOpponent(
  trx: Transaction<Database>,
  context: Context,
  divisionId: string | null,
  row: ScheduleGameRow,
  known: Map<string, string>,
  options: ResolveOptions = {}
): Promise<string> {
  const opponent = row.opponent
  if (opponent == null) throw new Error('unreachable: no opponent')
  const { teamId } = context

  if ('teamId' in opponent) {
    const found = await trx
      .selectFrom('teams')
      .select(['id', 'merged_into'])
      .where('id', '=', opponent.teamId)
      .executeTakeFirst()
    if (found == null) {
      throw new RowError('notFound', `No team ${opponent.teamId}`)
    }
    if (found.id === teamId) {
      throw new RowError('conflict', 'A team cannot play itself')
    }
    if (found.merged_into != null) {
      throw new RowError(
        'conflict',
        `Team ${found.id} was merged into ${found.merged_into}`
      )
    }
    // The opponent's id goes on the team the row names, when nothing holds
    // it; a held id stays where it is.
    // A placeholder names no team, so it takes no team's id.
    const key = opponent.externalId
    if (key != null && !(await isPlaceholderTeam(trx, found.id))) {
      const holder = await idHolder(trx, key)
      if (holder.free)
        await recordOnExternalTeam(trx, found.id, key, holder, context.actor)
    }
    return found.id
  }

  // A team holding the opponent's id is that opponent, whatever the row
  // calls it, unless the id does not stand for the row's name: then the
  // row is found by its name. An id held by anything else is left where
  // it is.
  const key = options.byName === true ? undefined : opponent.externalId
  const holder = key == null ? undefined : await idHolder(trx, key)
  if (key != null && holder?.free === false && holder.teamId != null) {
    const id = await followMerges(trx, holder.teamId)
    if (id === teamId) {
      throw new RowError(
        'conflict',
        `${key.system} ${key.id} is ${context.teamName} itself`
      )
    }
    if (await idStandsForName(trx, id, opponent.name, { teamId, divisionId })) {
      return id
    }
  }

  const resolved = await resolveOpponent(trx, opponent.name, {
    divisionTeams: await divisionTeamsOf(trx, divisionId),
    known,
    createdFrom: 'api'
  })
  const id = await followMerges(trx, resolved.id)
  if (resolved.found === 'created') {
    await trx
      .updateTable('teams')
      .set({
        custodian_type: divisionId == null ? 'team' : 'division',
        custodian_id: divisionId ?? teamId
      })
      .where('id', '=', id)
      .execute()
  }
  if (id === teamId) {
    throw new RowError(
      'conflict',
      `${opponent.name} is ${context.teamName} itself`
    )
  }
  // A placeholder names no team, so it takes no team's id.
  if (
    key != null &&
    holder?.free === true &&
    !isUndeterminedName(opponent.name)
  ) {
    await recordOnExternalTeam(trx, id, key, holder, context.actor)
  }
  return id
}

/** The teams of a division, by id and stored name. */
async function divisionTeamsOf(
  trx: Transaction<Database>,
  divisionId: string | null
): Promise<Array<{ id: string; name: string }>> {
  if (divisionId == null) return []
  return await trx
    .selectFrom('division_teams')
    .innerJoin('teams', 'teams.id', 'division_teams.team_id')
    .select(['teams.id as id', 'teams.name as name'])
    .where('division_teams.division_id', '=', divisionId)
    .where('division_teams.active', '=', true)
    .execute()
}

/**
 * Whether `name` finds `teamId` by the rule a new game's opponent is found
 * by — a team of the division, else an external team, by name — without
 * making a team when it finds none.
 */
async function nameFinds(
  trx: Transaction<Database>,
  name: string,
  divisionId: string | null,
  teamId: string
): Promise<boolean> {
  const resolved = await resolveOpponent(trx, name, {
    divisionTeams: await divisionTeamsOf(trx, divisionId),
    createdFrom: 'api',
    dryRun: true
  })
  if (resolved.found === 'created') return false
  return (await followMerges(trx, resolved.id)) === teamId
}

/** The id a row gives for its opponent, whether it names it or its team. */
function opponentExternalId(row: ScheduleGameRow): ExternalIdKey | undefined {
  return row.opponent?.externalId
}

/**
 * What holds an external id. `free` when nothing does, or when only an
 * orphan does: a row naming a team that no longer exists, which names
 * nothing and so is taken over, as `createTeam` takes one over. Otherwise
 * the team holding it, or, held by something other than a team, nothing
 * more.
 */
type IdHolder =
  { free: true; orphanId?: string } | { free: false; teamId?: string }

async function idHolder(
  trx: Transaction<Database>,
  key: ExternalIdKey
): Promise<IdHolder> {
  const held = await trx
    .selectFrom('external_ids')
    .leftJoin('teams', join =>
      join
        .onRef('teams.id', '=', 'external_ids.entity_id')
        .on('external_ids.entity_type', '=', 'team')
    )
    .select([
      'external_ids.id as rowId',
      'external_ids.entity_type as entityType',
      'teams.id as teamId'
    ])
    .where('external_ids.system', '=', key.system)
    .where('external_ids.kind', '=', key.kind)
    .where('external_ids.external_id', '=', key.id)
    .executeTakeFirst()
  if (held == null) return { free: true }
  if (held.teamId != null) return { free: false, teamId: held.teamId }
  if (held.entityType === 'team') return { free: true, orphanId: held.rowId }
  return { free: false }
}

/**
 * Records an opponent's id on its team when that team is external, taking
 * over an orphaned row of it rather than adding one. A full team's ids are
 * its own admins' to give, never a schedule's. The caller has locked the id
 * and found it free.
 */
async function recordOnExternalTeam(
  trx: Transaction<Database>,
  teamId: string,
  key: ExternalIdKey,
  holder: { orphanId?: string },
  actor: Actor
): Promise<void> {
  if (await isExternal(trx, teamId))
    await takeId(trx, teamId, key, holder, actor)
}

/** Whether a team's name says the opponent is not known yet. */
async function isPlaceholderTeam(
  trx: Transaction<Database>,
  teamId: string
): Promise<boolean> {
  const team = await trx
    .selectFrom('teams')
    .select('name')
    .where('id', '=', teamId)
    .executeTakeFirstOrThrow()
  return isUndeterminedName(team.name)
}

/** Whether a team is an external one, from outside every division. */
async function isExternal(
  trx: Transaction<Database>,
  teamId: string
): Promise<boolean> {
  const team = await trx
    .selectFrom('teams')
    .select(['kind'])
    .where('id', '=', teamId)
    .executeTakeFirst()
  return team?.kind === 'external'
}

/**
 * Records a free id on a team the caller has found external, taking over
 * the orphaned row of it when there is one.
 */
async function takeId(
  trx: Transaction<Database>,
  teamId: string,
  key: ExternalIdKey,
  holder: { orphanId?: string },
  actor: Actor
): Promise<void> {
  await requireGroupAdmin(trx, actor, { kind: 'team', id: teamId })
  if (holder.orphanId == null) {
    await recordExternalId(trx, 'team', teamId, key)
    return
  }
  await trx
    .updateTable('external_ids')
    .set({ entity_id: teamId })
    .where('id', '=', holder.orphanId)
    .execute()
}
