import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'

import { type Kysely, type Selectable, sql, type Transaction } from 'kysely'

import {
  columnSpecsSteps,
  MAX_RUN_COLUMNS,
  totalColumns
} from '../../common/autoScheduler/groups'
import {
  gameSolverLimitMs,
  gamesToPlace
} from '../../common/autoScheduler/solverLimit'
import type {
  EngineBooking,
  EngineInput,
  EngineResult,
  PlannedGame,
  ScheduleOption
} from '../../common/autoScheduler/types'
import { asTimedBlackouts } from '../../common/blackouts'
import { badRequest, conflict, forbidden, notFound } from '../../common/errors'
import { makeId } from '../../common/ids'
import {
  type AddedGame,
  editedGames,
  type LatestPreview,
  type PreparedPreview,
  type PreviewEdits,
  type PreviewRequest,
  type PreviewRun,
  type SchedulePreview
} from '../../common/schedulePreviews'
import { adminScopes } from '../access'
import type { Actor } from '../auth/sessions'
import { lockKeys } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database, SchedulePreviewsTable } from '../db/database'
import type { Clock } from '../groups/requests'
import { requireGroupAdmin } from '../groups/rights'
import { runCooperatively } from '../location/places'
import { chosenDivisionIds, divisionRows, settingsOf } from '../scheduler/setup'
import { occupancy, teamEventHolds } from '../venues/occupancy'
import { datesOf } from '../venues/venues'
import { blackoutBookings } from './blackoutBookings'
import type { Tallies } from './cancel'
import {
  holdingOf,
  refreshPlacementFields,
  requireKeepsRules
} from './placementChecks'
import { proposePlanned, requireScheduleSendSupport } from './propose'
import {
  gamesToReschedule,
  publishedStates,
  rejectPublished
} from './reschedule'
import { type Holding, managerConflict } from './rules'
import { markSchedulesChanged } from './scheduleChanges'
import {
  deviceInput,
  headCoachesOf,
  type RescheduleRef,
  runGames,
  type Snapshot,
  snapshot,
  upcoming
} from './snapshot'
import { type RunRole, teamEventBookings } from './teamEventBookings'

export { holdingOf, requireKeepsRules }

type Db = Kysely<Database>
export type PreviewRow = Selectable<SchedulePreviewsTable>

/** A preview's row, for an admin of its league. */
export async function previewFor(
  db: Db,
  actor: Actor,
  previewId: string,
  options: { forUpdate?: boolean } = {}
): Promise<PreviewRow> {
  let query = db
    .selectFrom('schedule_previews')
    .selectAll()
    .where('id', '=', previewId)
  // Serialize preview writers without blocking a game that references this preview.
  if (options.forUpdate === true) query = query.forNoKeyUpdate()
  const row = await query.executeTakeFirst()
  if (row == null) throw notFound()
  await requireGroupAdmin(db, actor, { kind: 'league', id: row.league_id })
  return row
}

/**
 * The league's most recent open or published preview, so an admin can go
 * back to a build made earlier; null when it has none. For an admin of the
 * league.
 */
export async function latestPreview(
  db: Db,
  actor: Actor,
  leagueId: string
): Promise<LatestPreview | null> {
  await requireGroupAdmin(db, actor, { kind: 'league', id: leagueId })
  // Only the division ids of the snapshot, which can be megabytes.
  const row = await db
    .selectFrom('schedule_previews')
    .select([
      'id',
      'status',
      'created_at',
      'published_at',
      sql<
        string[]
      >`jsonb_path_query_array(input, '$.engine.divisions[*].id')`.as(
        'division_ids'
      )
    ])
    .where('league_id', '=', leagueId)
    .where('status', 'in', ['open', 'published'])
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .limit(1)
    .executeTakeFirst()
  if (row == null) return null
  return {
    id: row.id,
    status: row.status === 'published' ? 'published' : 'open',
    createdAt: row.created_at.toISOString(),
    divisionIds: row.division_ids,
    publishedAt: row.published_at?.toISOString() ?? null
  }
}

/**
 * Requires the person to administer every league of a run, from one read of
 * what they administer. The refusal names the first league they do not.
 */
export async function requireRunAdmin(
  db: Db,
  actor: Actor,
  leagueIds: readonly string[]
): Promise<void> {
  const scopes = await adminScopes(db, actor.userId, actor.isAdmin)
  if (scopes.isAdmin) return
  const refused = leagueIds.find(id => !scopes.leagueIds.has(id))
  if (refused == null) return
  const league = await db
    .selectFrom('leagues')
    .select('name')
    .where('id', '=', refused)
    .executeTakeFirst()
  if (league == null) throw notFound()
  throw forbidden(`Only an administrator of ${league.name} can schedule it`)
}

/**
 * A run as it can be built for `leagueId`: each league in a season of its
 * own, with the divisions asked for that are in it.
 */
async function runOf(
  db: Db,
  leagueId: string,
  run: PreviewRun
): Promise<PreviewRun> {
  if (run.leagues[0].leagueId !== leagueId)
    throw badRequest('Build this schedule from its first league')
  const seasons = await db
    .selectFrom('seasons')
    .select(['id', 'league_id'])
    .where(
      'id',
      'in',
      run.leagues.map(league => league.seasonId)
    )
    .execute()
  const leagueOf = new Map(seasons.map(row => [row.id, row.league_id]))
  if (run.leagues.some(each => leagueOf.get(each.seasonId) !== each.leagueId))
    throw badRequest('Every league in a schedule needs a season of its own')
  const asked = run.leagues.flatMap(league => league.divisionIds)
  const divisions =
    asked.length === 0
      ? []
      : await db
          .selectFrom('divisions')
          .select(['id', 'season_id'])
          .where('id', 'in', asked)
          .execute()
  const seasonOf = new Map(divisions.map(row => [row.id, row.season_id]))
  return {
    ...run,
    leagues: run.leagues.map(league => ({
      ...league,
      divisionIds: league.divisionIds.filter(
        id => seasonOf.get(id) === league.seasonId
      )
    }))
  }
}

/**
 * Refuses a run of several leagues, or with groups, whose model would be
 * larger than the engine takes, before a device builds it. The games a
 * recalculation places again are few, whatever the run's size. The count
 * lets other requests be answered while it runs, and a run whose on-grid
 * starts alone are too many is refused with their number.
 */
async function requireFits({ run, engine }: Snapshot): Promise<void> {
  if (
    run == null ||
    (run.leagues.length === 1 && engine.groups == null) ||
    engine.required != null
  )
    return
  const specs = await runCooperatively(
    columnSpecsSteps(engine, MAX_RUN_COLUMNS)
  )
  const columns = totalColumns(specs)
  if (columns <= MAX_RUN_COLUMNS) return
  const count = (value: number): string => value.toLocaleString('en-US')
  const largest = (['group', 'division'] as const).flatMap(kind => {
    const [most] = specs
      .filter(spec => spec.kind === kind)
      .sort((a, b) => b.columns - a.columns)
    if (most == null) return []
    const { name } = [...(engine.groups ?? []), ...engine.divisions].find(
      each => each.id === most.id
    )!
    return [`${kind} ${name} (${count(most.columns)})`]
  })
  throw conflict(
    `This run is too large to build at once (${count(columns)} columns, limit ${count(MAX_RUN_COLUMNS)}). Remove a league, split a group, or narrow the fields. The largest: ${largest.join(', ')}.`
  )
}

/** Serialize calendar writes, then check the authority that still holds under the lock. */
export async function lockScheduleForWrite(
  trx: Transaction<Database>,
  actor: Actor,
  leagueId: string
): Promise<void> {
  await lockKeys(trx, ['creation:parent-graph', `schedule-league:${leagueId}`])
  await requireGroupAdmin(trx, actor, { kind: 'league', id: leagueId })
}

/** Hold the calendar settings and each game's field and venue until the proposal is written. */
export async function lockGameClosures(
  trx: Transaction<Database>,
  leagueId: string,
  games: ReadonlyArray<{ fieldId: string }>
): Promise<void> {
  if (games.length === 0) return
  await lockKeys(trx, [`schedule-setup:${leagueId}`])
  await trx
    .selectFrom('venue_fields')
    .innerJoin('venues', 'venues.id', 'venue_fields.venue_id')
    .select('venue_fields.id')
    .where('venue_fields.id', 'in', [
      ...new Set(games.map(game => game.fieldId))
    ])
    .orderBy('venue_fields.id')
    .forShare()
    .execute()
}

/**
 * What a preview was built from. One stored before exhibition games left the
 * Auto-Scheduler kept its flagged teams apart; they join the participants
 * here, where every reader finds them.
 */
export function snapshotOf(row: Pick<PreviewRow, 'input'>): Snapshot {
  const snap = row.input as Snapshot
  for (const division of snap.engine.divisions as Array<
    Snapshot['engine']['divisions'][number] & { exhibitionTeams?: string[] }
  >) {
    if (division.exhibitionTeams == null) continue
    division.participants = [
      ...new Set([...division.participants, ...division.exhibitionTeams])
    ]
    delete division.exhibitionTeams
  }
  return snap
}

export function optionsOf(row: PreviewRow): ScheduleOption[] {
  return row.options as ScheduleOption[]
}

export function editsOf(row: PreviewRow): PreviewEdits {
  return row.edits as PreviewEdits
}

/** A preview as the API returns it. */
export async function previewView(
  db: Db,
  row: PreviewRow,
  clock: Clock
): Promise<SchedulePreview> {
  const snap = snapshotOf(row)
  const edits = editsOf(row)
  return {
    id: row.id,
    leagueId: row.league_id,
    mode: row.mode,
    existing: snap.existing,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    options: optionsOf(row),
    blocking: row.blocking,
    provenOptimal: row.proven_optimal !== false,
    edits: {
      option: edits.option,
      rejectedGameKeys: edits.rejectedGameKeys,
      addedGames: edits.addedGames.map(game => ({ ...game }))
    },
    replacing: snap.replaceGameIds.length,
    publishedOption: row.published_option,
    publishedAt: row.published_at?.toISOString() ?? null,
    published:
      row.status === 'published'
        ? await publishedStates(db, row.id, clock)
        : [],
    teams: snap.teams,
    divisions: snap.engine.divisions.map(division => ({
      id: division.id,
      name: division.name,
      // The division's stored zone, which no time here is read in.
      timezone:
        snap.divisions.find(each => each.id === division.id)?.timezone ?? 'UTC',
      gameMinutes: division.settings.gameMinutes,
      // Its first day, where the preview's Week 1 starts.
      startsOn: division.settings.startsOn,
      participants: division.participants,
      // The fields its games may go on, for the add-game picker.
      fieldIds: division.settings.fieldIds ?? []
    })),
    // Each field's zone, which its games' times are placed and read in.
    fields: snap.fields.map(field => ({
      ...field,
      timezone:
        snap.engine.fields.find(each => each.id === field.id)?.availability
          .timezone ?? 'UTC'
    }))
  }
}

/** How long a prepared build waits for its device's result. */
const BUILD_EXPIRY_MS = 24 * 60 * 60 * 1000

/**
 * How long a device's solver may run before it asks whether to go on: `ms`,
 * the limit for its workload, unless a test server (`testSettings`) has one
 * of the league's own.
 */
export async function solverLimitFor(
  db: Db,
  leagueId: string,
  ms: number,
  testSettings: boolean
): Promise<number> {
  if (!testSettings) return ms
  const setup = await db
    .selectFrom('league_schedule_setups')
    .select('solver_limit_ms')
    .where('league_id', '=', leagueId)
    .executeTakeFirst()
  return setup?.solver_limit_ms ?? ms
}

/** Prepare authorized input for the device; keep the snapshot for result validation. */
export async function preparePreview(
  db: Db,
  actor: Actor,
  leagueId: string,
  request: PreviewRequest,
  clock: Clock,
  /** A test server, whose per-league solver limit is honoured. */
  options: { testSettings?: boolean } = {}
): Promise<PreparedPreview> {
  if (request.run == null)
    await requireGroupAdmin(db, actor, { kind: 'league', id: leagueId })
  else
    await requireRunAdmin(
      db,
      actor,
      request.run.leagues.map(league => league.leagueId)
    )
  const plan = await atomic(db, async trx => {
    let run =
      request.run == null || request.fromPreviewId != null
        ? undefined
        : await runOf(trx, leagueId, request.run)
    let existing = request.existing
    let teamIds = request.teamIds ?? null
    let keep: PlannedGame[] | undefined
    let required: NonNullable<EngineInput['required']> | undefined
    let avoid: EngineBooking[] = []
    let earlier: PreviewRow | undefined
    if (request.fromPreviewId != null) {
      earlier = await previewFor(trx, actor, request.fromPreviewId)
      if (earlier.league_id !== leagueId) throw notFound()
      if (earlier.status !== 'open')
        throw conflict('This preview can no longer be recalculated')
      const option = optionsOf(earlier)[request.option ?? 0]
      if (option == null)
        throw badRequest('Choose one of the preview’s options')
      const earlierSnap = snapshotOf(earlier)
      // It places its games again in the run it was built for.
      run = earlierSnap.run
      if (request.run != null && !isDeepStrictEqual(request.run, run))
        throw badRequest('A recalculation keeps the leagues of its preview')
      if (run != null && run.leagues.length > 1)
        await requireRunAdmin(
          trx,
          actor,
          run.leagues.map(league => league.leagueId)
        )
      existing = earlierSnap.existing
      teamIds = earlierSnap.teamIds
      const edits = editsOf(earlier)
      const edited = editedGames(option, edits, request.option ?? 0)
      // A game on a field its division no longer selects can't be kept where
      // it is, or publishing would refuse it; it is placed again with the
      // rejected ones.
      const selected = await settingsOf(
        trx,
        await divisionRows(trx, [
          ...new Set(edited.map(game => game.divisionId))
        ])
      )
      const unselected = edited.filter(
        game =>
          !(selected.get(game.divisionId)?.settings.fieldIds ?? []).includes(
            game.fieldId
          )
      )
      keep = edited.filter(game => !unselected.includes(game))
      // Only the rejected games are placed again, and not where they were.
      const rejected =
        edits.option === (request.option ?? 0)
          ? option.games.filter(game =>
              edits.rejectedGameKeys.includes(game.key)
            )
          : []
      required = [...rejected, ...unselected].map(game => ({
        key: game.key,
        divisionId: game.divisionId,
        homeTeamId: game.homeTeamId,
        awayTeamId: game.awayTeamId,
        exhibition: game.exhibition
      }))
      avoid = rejected.map(game => ({
        key: `rejected:${game.key}`,
        fieldId: game.fieldId,
        size: game.size,
        teamIds: [],
        start: Date.parse(game.startAt),
        end: Date.parse(game.endAt)
      }))
    }
    if (request.mode === 'partial' && existing == null) existing = 'replace'
    if (existing == null) {
      const now = clock.now()
      const divisionIds =
        run?.leagues.flatMap(league => league.divisionIds) ??
        (await chosenDivisionIds(trx, leagueId))
      const ahead = (await runGames(trx, divisionIds)).filter(game =>
        upcoming(game, now)
      )
      if (ahead.length > 0)
        throw conflict('These divisions already have upcoming games', {
          existingGames: ahead.length
        })
      existing = 'workAround'
    }
    const listed = (await gamesToReschedule(trx, leagueId, clock)).filter(
      game =>
        teamIds == null ||
        (teamIds.includes(game.homeTeamId) && teamIds.includes(game.awayTeamId))
    )
    // A recalculation places again only its rejected games, so it carries
    // the listed games the build it recalculates was made with; one listed
    // since was placed by neither.
    const reschedules: RescheduleRef[] =
      earlier != null
        ? snapshotOf(earlier).reschedules
        : listed.map(game => ({
            previewId: game.previewId,
            gameKey: game.gameKey
          }))
    // Recalculating just some teams places each listed game again, away
    // from where it was, with the games it replaces.
    if (request.fromPreviewId == null && teamIds != null) {
      required = listed.map(game => ({
        key: rescheduleKey(game),
        divisionId: game.divisionId,
        homeTeamId: game.homeTeamId,
        awayTeamId: game.awayTeamId,
        exhibition: game.exhibition
      }))
      avoid = listed
        .filter(game => game.fieldId != null && game.startAt !== '')
        .map(game => ({
          key: `listed:${rescheduleKey(game)}`,
          fieldId: game.fieldId,
          size: null,
          teamIds: [],
          start: Date.parse(game.startAt),
          end:
            game.endAt == null
              ? Date.parse(game.startAt) + 2 * 60 * 60 * 1000
              : Date.parse(game.endAt)
        }))
    }
    const snap = await snapshot(
      trx,
      {
        leagueId,
        run,
        avoidHeadCoachConflicts:
          earlier == null
            ? undefined
            : (snapshotOf(earlier).avoidHeadCoachConflicts ?? true),
        existing,
        teamIds,
        keep,
        reschedules,
        required,
        avoid,
        requireReplaced: request.fromPreviewId == null && teamIds != null
      },
      clock
    )
    return { snap, keep, earlier }
  })
  const { snap, keep, earlier } = plan
  await requireFits(snap)
  // A build whose device never sent its result expires after a day (and
  // completing one is refused then); its row and snapshot are swept here,
  // any league's, so one that never builds again leaves none behind.
  await db
    .deleteFrom('schedule_previews')
    .where('status', '=', 'building')
    .where('created_at', '<', new Date(clock.now().getTime() - BUILD_EXPIRY_MS))
    .execute()
  const id = makeId('schedulePreview')
  snap.preparation = {
    keep,
    earlier:
      earlier == null ? undefined : { id: earlier.id, edits: earlier.edits }
  }
  await db
    .insertInto('schedule_previews')
    .values({
      id,
      league_id: leagueId,
      created_by: actor.userId,
      created_at: clock.now(),
      mode: earlier?.mode ?? request.mode,
      input: JSON.stringify(snap),
      options: '[]',
      blocking: null,
      edits: JSON.stringify({
        option: 0,
        rejectedGameKeys: [],
        addedGames: []
      }),
      status: 'building'
    })
    .execute()
  return {
    id,
    input: deviceInput(snap.engine),
    solverLimitMs: await solverLimitFor(
      db,
      leagueId,
      gameSolverLimitMs(gamesToPlace(snap.engine)),
      options.testSettings === true
    )
  }
}

/**
 * Discards a preview still waiting for its device's result, as when the
 * admin cancels the build, so nothing of it is left behind. One already
 * built is kept.
 */
export async function discardPreparation(
  db: Db,
  actor: Actor,
  previewId: string
): Promise<void> {
  await atomic(db, async trx => {
    const row = await previewFor(trx, actor, previewId, { forUpdate: true })
    if (row.status !== 'building')
      throw conflict('This schedule was already built')
    await trx.deleteFrom('schedule_previews').where('id', '=', row.id).execute()
  })
}

/** A device result's fingerprint, to recognise a retry of the same result. */
function resultHash(result: EngineResult): string {
  return createHash('sha256').update(JSON.stringify(result)).digest('hex')
}

/**
 * A device's games under keys the server makes. Storage needs each key once
 * in its option, and the server acts on its own key prefixes, so only a game
 * the run asked for by its key keeps it (once); every other game gets a
 * fresh one, whatever the device called it.
 */
function serverKeyed(engine: EngineInput, result: EngineResult): EngineResult {
  const required = new Set((engine.required ?? []).map(game => game.key))
  return {
    ...result,
    options: result.options.map(option => {
      const kept = new Set<string>()
      return {
        ...option,
        games: option.games.map(game => {
          if (required.has(game.key)) {
            if (kept.has(game.key))
              throw badRequest('Place each requested game once')
            kept.add(game.key)
            return game
          }
          return { ...game, key: `placed:${makeId('game')}` }
        })
      }
    })
  }
}

/**
 * Complete a prepared preview with a device result `asPreviewResult` has
 * cleaned; a retry of the same result is idempotent.
 *
 * The device built the result by the rules it was given, and it is stored
 * as it came: if the device broke a rule, that is its league's own schedule
 * it got wrong. What other leagues hold, fields, teams and Managers/Head
 * Coaches, is checked against live bookings when the preview is published.
 */
export async function completePreview(
  db: Db,
  actor: Actor,
  previewId: string,
  result: EngineResult,
  clock: Clock
): Promise<SchedulePreview> {
  const hash = resultHash(result)
  const done = await atomic(
    db,
    async (trx): Promise<SchedulePreview | { blocked: string }> => {
      const row = await previewFor(trx, actor, previewId, { forUpdate: true })
      const snap = snapshotOf(row)
      const preparation = snap.preparation
      if (row.status !== 'building') {
        if (row.result_hash === hash) {
          // A retry of a result already taken answers as the first did.
          if (row.status !== 'discarded')
            return await previewView(trx, row, clock)
          if (row.blocking != null) return { blocked: row.blocking }
        }
        throw conflict('This preview is no longer waiting for a device result')
      }
      if (preparation == null) throw conflict('Prepare the schedule again')
      // A device that waited past the sweep's day is too late to complete.
      if (row.created_at.getTime() < clock.now().getTime() - BUILD_EXPIRY_MS)
        throw conflict('Prepare the schedule again')
      const placed = serverKeyed(snap.engine, result)
      if (preparation.earlier != null) {
        const earlier = await previewFor(trx, actor, preparation.earlier.id, {
          forUpdate: true
        })
        if (
          earlier.status !== 'open' ||
          !isDeepStrictEqual(earlier.edits, preparation.earlier.edits)
        )
          throw conflict(
            'This preview changed while it was recalculated. Recalculate it again.'
          )
      }
      const options =
        preparation.keep == null
          ? placed.options
          : placed.options.map(option => ({
              ...option,
              games: withKept(preparation.keep!, option.games)
            }))
      // A recalculation that places nothing again leaves the preview it
      // recalculated as it was, edits and all, and says why.
      if (preparation.earlier != null && options.length === 0) {
        const blocked = result.blocking ?? ''
        await trx
          .updateTable('schedule_previews')
          .set({ status: 'discarded', result_hash: hash, blocking: blocked })
          .where('id', '=', row.id)
          .execute()
        return { blocked }
      }
      await trx
        .updateTable('schedule_previews')
        .set({
          status: 'open',
          result_hash: hash,
          options: JSON.stringify(options),
          blocking: result.blocking,
          proven_optimal: result.provenOptimal !== false
        })
        .where('id', '=', row.id)
        .execute()
      if (preparation.earlier != null)
        await trx
          .updateTable('schedule_previews')
          .set({ status: 'discarded' })
          .where('id', '=', preparation.earlier.id)
          .execute()
      const updated = await trx
        .selectFrom('schedule_previews')
        .selectAll()
        .where('id', '=', row.id)
        .executeTakeFirstOrThrow()
      return await previewView(trx, updated, clock)
    }
  )
  if ('blocked' in done)
    throw conflict(
      `None of the rejected games could be placed again (${done.blocked.replace(/\.$/, '')}). The preview is as it was.`
    )
  return done
}

/**
 * The kept games of a recalculated option, then the games placed again,
 * in start order. A placed game whose key a kept game already has gets a
 * key of its own.
 */
export function withKept(
  kept: PlannedGame[],
  placed: PlannedGame[]
): PlannedGame[] {
  const keys = new Set(kept.map(game => game.key))
  const fresh = placed.map(game => {
    let key = game.key
    for (let n = 2; keys.has(key); n++) key = `${game.key}:${n}`
    keys.add(key)
    return { ...game, key }
  })
  return [...kept, ...fresh].sort((a, b) =>
    a.startAt === b.startAt
      ? a.key.localeCompare(b.key)
      : a.startAt.localeCompare(b.startAt)
  )
}

/** The key a listed game's matchup is placed under. */
export function rescheduleKey(game: {
  previewId: string
  gameKey: string
}): string {
  return `listed:${game.previewId}:${game.gameKey}`
}

/** An added game as an option holds it. */
function planned(game: AddedGame, key: string): PlannedGame {
  return { key, ...game }
}

/** What holds the run's fields and teams now, from the database. */
export async function currentHoldings(
  db: Db,
  leagueId: string,
  snap: Snapshot,
  clock: Clock,
  leaveOut: string[]
): Promise<{
  holdings: Holding[]
  headCoaches: Record<string, string>
  role: RunRole
}> {
  const settings = await db
    .selectFrom('division_schedule_settings')
    .select([
      'division_id',
      'max_games_on_weekdays',
      'max_games_on_weekend',
      'blackouts',
      'timed_blackouts'
    ])
    .where(
      'division_id',
      'in',
      snap.engine.divisions.map(division => division.id)
    )
    .execute()
  for (const division of snap.engine.divisions) {
    const current = settings.find(row => row.division_id === division.id)
    division.settings = {
      ...division.settings,
      blackouts: datesOf(current?.blackouts),
      timedBlackouts: asTimedBlackouts(current?.timed_blackouts ?? []),
      maxGamesOnWeekdays: current?.max_games_on_weekdays ?? 1,
      maxGamesOnWeekend: current?.max_games_on_weekend ?? 1
    }
  }
  // Who owns each field now: a claim decided since the build counts here.
  const role: RunRole = {
    leagueId,
    owners: await refreshPlacementFields(db, leagueId, snap, clock)
  }
  snap.engine.bookings = [
    ...snap.engine.bookings.filter(
      booking =>
        !booking.key.startsWith('blackout:') &&
        !booking.key.startsWith('practice-field:') &&
        !booking.key.startsWith('team-event:') &&
        !booking.key.startsWith('practice-day:')
    ),
    ...blackoutBookings(snap.engine.fields, snap.engine.divisions)
  ]
  const teamIds = [
    ...new Set([
      ...snap.engine.divisions.flatMap(division => division.participants),
      ...snap.engine.fixed.flatMap(game => [game.homeTeamId, game.awayTeamId]),
      ...(snap.engine.required ?? []).flatMap(game => [
        game.homeTeamId,
        game.awayTeamId
      ])
    ])
  ]
  const headCoaches =
    snap.avoidHeadCoachConflicts === false
      ? {}
      : await headCoachesOf(db, teamIds)
  const query = {
    fieldIds: snap.engine.fields.map(field => field.id),
    teamIds: [...new Set([...teamIds, ...Object.keys(headCoaches)])],
    keepScheduledFor: Object.keys(headCoaches),
    from: new Date(clock.now().getTime() - 8 * 86400000)
  }
  const holdings: Holding[] = (await occupancy(db, query, clock))
    .filter(booking => !leaveOut.includes(booking.key))
    .map(booking => ({
      managerOnly: booking.managerOnly,
      key: booking.key,
      fieldId: booking.fieldId,
      size: booking.size,
      teamIds: [booking.homeTeamId, booking.awayTeamId],
      divisionId: booking.divisionId,
      leagueId: booking.leagueId ?? null,
      start: booking.start,
      end: booking.end
    }))
  const participants = new Set(
    snap.engine.divisions.flatMap(division => division.participants)
  )
  const liveEvents = teamEventBookings(
    await teamEventHolds(db, query),
    participants,
    role
  )
  snap.engine.bookings.push(...liveEvents)
  holdings.push(
    ...liveEvents.map(booking => ({ ...booking, divisionId: null }))
  )
  return { headCoaches, holdings, role }
}

/**
 * Edits one option of a preview. On an open preview the rejected games are
 * left out of it and the added games, each checked against the hard rules,
 * join it; the edits apply when it is published or recalculated. On a
 * published preview both act at once: rejected games come off the
 * schedules, and added games are proposed the way publishing proposes.
 */
export async function editPreview(
  db: Db,
  actor: Actor,
  previewId: string,
  body: { option: number; rejectedGameKeys: string[]; addedGames: AddedGame[] },
  clock: Clock,
  supportsScheduleSend = true
): Promise<SchedulePreview> {
  return await atomic(db, async trx => {
    const row = await previewFor(trx, actor, previewId, { forUpdate: true })
    const snap = snapshotOf(row)
    const options = optionsOf(row)
    if (row.status === 'building')
      throw conflict('The device has not finished this schedule')
    if (row.status === 'discarded')
      throw conflict('This preview was replaced by a newer one')
    if (row.status === 'open') {
      const option = options[body.option]
      if (option == null)
        throw badRequest('Choose one of the preview’s options')
      const before = editsOf(row)
      const edits: PreviewEdits =
        before.option === body.option
          ? before
          : { option: body.option, rejectedGameKeys: [], addedGames: [] }
      const keys = new Set([
        ...option.games.map(game => game.key),
        ...edits.addedGames.map(game => game.key)
      ])
      for (const key of body.rejectedGameKeys)
        if (!keys.has(key)) throw badRequest('Reject games of this option')
      const rejected = new Set([
        ...edits.rejectedGameKeys,
        ...body.rejectedGameKeys
      ])
      let added = edits.addedGames.filter(game => !rejected.has(game.key))
      const kept = (): PlannedGame[] => [
        ...option.games.filter(game => !rejected.has(game.key)),
        ...added
      ]
      const live =
        body.addedGames.length === 0
          ? undefined
          : await currentHoldings(
              trx,
              row.league_id,
              snap,
              clock,
              snap.replaceGameIds
            )
      for (const game of body.addedGames) {
        const next = planned(game, `added:${makeId('game')}`)
        const optionHoldings = kept().map(holdingOf)
        const candidate = holdingOf(next)
        // A manager's calendar can change across leagues while a preview is open.
        if (
          live != null &&
          [...live.holdings, ...optionHoldings].some(other =>
            managerConflict(candidate, other, live.headCoaches)
          )
        )
          throw badRequest(
            'A Manager/Head Coach already has a game at this time.'
          )
        requireKeepsRules(
          snap,
          next,
          [
            // The build's own markers of slots to avoid hold nothing.
            ...snap.engine.bookings
              .filter(
                booking =>
                  !booking.key.startsWith('blackout:') &&
                  !booking.key.startsWith('rejected:') &&
                  !booking.key.startsWith('listed:')
              )
              .map(booking => ({
                ...booking,
                divisionId: null
              })),
            // A recalculation's kept games are the option's own, below.
            ...snap.engine.fixed
              .filter(fixed => !fixed.key.startsWith('kept:'))
              .map(fixed => ({
                key: fixed.key,
                fieldId: fixed.fieldId,
                size: fixed.size,
                teamIds: [fixed.homeTeamId, fixed.awayTeamId],
                divisionId: fixed.divisionId,
                start: fixed.start,
                end: fixed.end
              })),
            ...optionHoldings
          ],
          clock.now(),
          undefined,
          [...(live?.holdings ?? []), ...optionHoldings],
          live?.role
        )
        added = [...added, next]
      }
      await trx
        .updateTable('schedule_previews')
        .set({
          edits: JSON.stringify({
            option: body.option,
            rejectedGameKeys: [...rejected].filter(key =>
              option.games.some(game => game.key === key)
            ),
            addedGames: added
          })
        })
        .where('id', '=', row.id)
        .execute()
    } else {
      if (body.addedGames.length > 0 || body.rejectedGameKeys.length > 0)
        requireScheduleSendSupport(supportsScheduleSend)
      // Proposing at once, it waits for the league's other publications.
      await lockScheduleForWrite(trx, actor, row.league_id)
      await lockGameClosures(trx, row.league_id, body.addedGames)
      await rejectPublished(trx, actor, row, body.rejectedGameKeys, clock)
      const games: PlannedGame[] = []
      const live =
        body.addedGames.length === 0
          ? { holdings: [], headCoaches: {}, role: undefined }
          : await currentHoldings(trx, row.league_id, snap, clock, [])
      for (const game of body.addedGames) {
        const next = planned(game, `added:${makeId('game')}`)
        requireKeepsRules(
          snap,
          next,
          [...live.holdings, ...games.map(holdingOf)],
          clock.now(),
          live.headCoaches,
          undefined,
          live.role
        )
        games.push(next)
      }
      const tallies: Tallies = new Map()
      await proposePlanned(trx, actor, row.id, snap, games, clock, tallies)
      await markSchedulesChanged(
        trx,
        games.map(game => game.divisionId),
        clock.now()
      )
      // The published option lists them with its own games, where they can
      // be rejected like any other.
      if (games.length > 0) {
        const publishedOption = row.published_option ?? 0
        const before = editsOf(row)
        const edits: PreviewEdits =
          before.option === publishedOption
            ? before
            : { option: publishedOption, rejectedGameKeys: [], addedGames: [] }
        await trx
          .updateTable('schedule_previews')
          .set({
            edits: JSON.stringify({
              ...edits,
              addedGames: [...edits.addedGames, ...games]
            })
          })
          .where('id', '=', row.id)
          .execute()
      }
    }
    const updated = await trx
      .selectFrom('schedule_previews')
      .selectAll()
      .where('id', '=', row.id)
      .executeTakeFirstOrThrow()
    return await previewView(trx, updated, clock)
  })
}
