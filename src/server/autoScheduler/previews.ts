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
  gamesToPlace,
  practiceSolverLimitMs,
  practicesToPlace
} from '../../common/autoScheduler/solverLimit'
import type {
  EngineBooking,
  EngineInput,
  EngineResult,
  PlannedGame,
  ScheduleOption
} from '../../common/autoScheduler/types'
import { asTimedBlackouts } from '../../common/blackouts'
import {
  boundedDivisionWindows,
  evenInterleagueGames
} from '../../common/divisionScheduling'
import { badRequest, conflict, forbidden, notFound } from '../../common/errors'
import { calendarDateText } from '../../common/groupCreation'
import { makeId } from '../../common/ids'
import type { PracticeResult } from '../../common/practicePreviews'
import { practiceConflictSteps } from '../../common/practiceScheduler/buildPractices'
import {
  displacedBy,
  type Planned,
  withPlannedSteps
} from '../../common/practiceScheduler/planned'
import type {
  PlannedPractice,
  PracticeInput
} from '../../common/practiceScheduler/types'
import {
  type AddedGame,
  editedGames,
  editedPractices,
  type LatestPreview,
  type PreparedPreview,
  type PreviewEdits,
  type PreviewRequest,
  type PreviewResult,
  type PreviewRun,
  type SchedulePreview
} from '../../common/schedulePreviews'
import { asWindowPeriods, type WindowPeriod } from '../../common/windowPeriods'
import { adminScopes } from '../access'
import type { Actor } from '../auth/sessions'
import { lockKeys } from '../db/advisoryLocks'
import { atomic } from '../db/atomic'
import type { Database, SchedulePreviewsTable } from '../db/database'
import type { Clock } from '../groups/requests'
import { requireGroupAdmin } from '../groups/rights'
import { runCooperatively } from '../location/places'
import type { CrossoverFiling } from '../schedule/gameApprovals'
import { chosenDivisionIds, divisionRows, settingsOf } from '../scheduler/setup'
import { occupancy, teamEventHolds } from '../venues/occupancy'
import { leagueNames } from '../venues/ownership'
import { datesOf } from '../venues/venues'
import { blackoutBookings } from './blackoutBookings'
import { changedDivisions, type Tallies } from './cancel'
import {
  crossoversOf,
  holdingOf,
  refreshPlacementFields,
  requireKeepsRules,
  runLeagueIds
} from './placementChecks'
import {
  practiceDeviceInput,
  practiceInputs,
  type PracticeLeague,
  practiceTokens,
  schedulerPractices
} from './practiceInput'
import {
  type LeaguePractices,
  type StoredPractices,
  storedPractices
} from './practiceView'
import {
  proposePlanned,
  requireRunInputSupport,
  requireScheduleSendSupport
} from './propose'
import {
  gamesToReschedule,
  publishedStates,
  rejectPublished
} from './reschedule'
import { type Holding, managerConflict } from './rules'
import { markSchedulesChanged } from './scheduleChanges'
import {
  deviceInput,
  type DivisionKind,
  divisionKinds,
  filedDaysOf,
  headCoachesOf,
  type RescheduleRef,
  runDivisionOf,
  runGames,
  runGroups,
  type Snapshot,
  snapshot,
  upcoming
} from './snapshot'
import { runHolds, type RunRole, teamEventBookings } from './teamEventBookings'

export { holdingOf, requireKeepsRules }

type Db = Kysely<Database>

/**
 * A preview's row as every reader but the upload of its result takes it:
 * without what its practices were built from, which can be megabytes.
 */
export type PreviewRow = Omit<
  Selectable<SchedulePreviewsTable>,
  'practice_input'
>
export const PREVIEW_COLUMNS = [
  'id',
  'league_id',
  'created_by',
  'created_at',
  'mode',
  'input',
  'run_league_ids',
  'options',
  'blocking',
  'edits',
  'status',
  'published_option',
  'published_at',
  'removed_games',
  'result_hash',
  'proven_optimal',
  'practices',
  'removed_practices'
] as const satisfies ReadonlyArray<keyof PreviewRow>

/**
 * A preview's row, for an admin of every league it schedules: to read it as
 * to change it, since it holds the teams, fields and games of them all.
 */
export async function previewFor(
  db: Db,
  actor: Actor,
  previewId: string,
  options: { forUpdate?: boolean } = {}
): Promise<PreviewRow> {
  const row = await previewRow(db, previewId, options)
  await requireLeaguesAdmin(
    db,
    actor,
    runLeagueIds(snapshotOf(row), row.league_id)
  )
  return row
}

/** A preview's row, before any check of who asks. */
async function previewRow(
  db: Db,
  previewId: string,
  options: { forUpdate?: boolean }
): Promise<PreviewRow> {
  let query = db
    .selectFrom('schedule_previews')
    .select(PREVIEW_COLUMNS)
    .where('id', '=', previewId)
  // Serialize preview writers without blocking a game that references this preview.
  if (options.forUpdate === true) query = query.forNoKeyUpdate()
  const row = await query.executeTakeFirst()
  if (row == null) throw notFound()
  return row
}

/**
 * The league's most recent open or published preview that the person can
 * open, so an admin can go back to a build made earlier; null when there is
 * none. For an admin of the league; one of several leagues is offered to an
 * admin of them all.
 */
export async function latestPreview(
  db: Db,
  actor: Actor,
  leagueId: string
): Promise<LatestPreview | null> {
  await requireGroupAdmin(db, actor, { kind: 'league', id: leagueId })
  const scopes = await adminScopes(db, actor.userId, actor.isAdmin)
  let newest = db
    .selectFrom('schedule_previews')
    .select('id')
    .where('league_id', '=', leagueId)
    .where('status', 'in', ['open', 'published'])
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .limit(1)
  if (!scopes.isAdmin)
    newest = newest.where(
      sql<boolean>`(run_league_ids is null or run_league_ids <@ ${[...scopes.leagueIds]}::text[])`
    )
  // A snapshot can be megabytes: only the one preview found has its own read,
  // and of it only the division ids.
  const row = await db
    .selectFrom('schedule_previews')
    .select([
      'id',
      'status',
      'created_at',
      'published_at',
      sql<string[]>`jsonb_path_query_array(input, '$.divisions[*].id')`.as(
        'division_ids'
      )
    ])
    .where('id', '=', newest)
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

/** Requires the person to administer the league, or every one of several. */
async function requireLeaguesAdmin(
  db: Db,
  actor: Actor,
  leagueIds: readonly string[]
): Promise<void> {
  if (leagueIds.length === 1)
    await requireGroupAdmin(db, actor, { kind: 'league', id: leagueIds[0] })
  else await requireRunAdmin(db, actor, leagueIds)
}

const NEEDS_SEASON = 'Every league in a schedule needs a season of its own'

/** Refuses to schedule a league that has no season. */
export async function requireSeason(db: Db, leagueId: string): Promise<void> {
  const season = await db
    .selectFrom('seasons')
    .select('id')
    .where('league_id', '=', leagueId)
    .limit(1)
    .executeTakeFirst()
  if (season == null) throw badRequest(NEEDS_SEASON)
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
    throw badRequest(NEEDS_SEASON)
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
 * Refuses a recalculation of another run than its preview's. What the
 * preview left out of the run it was asked for, a division outside its
 * league's season or a group that left too small, is left out here too.
 */
async function requireSameRun(
  db: Db,
  leagueId: string,
  asked: PreviewRun,
  stored: PreviewRun | undefined
): Promise<void> {
  if (stored != null) {
    if (isDeepStrictEqual(asked, stored)) return
    const run = await runOf(db, leagueId, asked)
    const inOrder = (each: PreviewRun): PreviewRun => ({
      ...each,
      leagues: each.leagues.map(league => ({
        ...league,
        divisionIds: league.divisionIds.toSorted()
      }))
    })
    if (
      isDeepStrictEqual(
        inOrder({ ...run, groups: runGroups(run) }),
        inOrder(stored)
      )
    )
      return
  }
  throw badRequest('A recalculation keeps the leagues of its preview')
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
    engine.divisions.length === 0 ||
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

/**
 * Serialize the calendar writes of every league a write reaches, in one
 * order whichever it starts from, then check the authority that still holds
 * under the lock.
 */
export async function lockLeaguesForWrite(
  trx: Transaction<Database>,
  actor: Actor,
  leagueIds: readonly string[]
): Promise<void> {
  await lockKeys(trx, [
    'creation:parent-graph',
    ...leagueIds.map(id => `schedule-league:${id}`)
  ])
  await requireLeaguesAdmin(trx, actor, leagueIds)
}

/** A field a write holds, with the place it gives a practice. */
export interface LockedField {
  name: string
  address: string | null
  timezone: string
  latitude: number | null
  longitude: number | null
  field_lat: number | null
  field_lng: number | null
}

/**
 * Hold every run league's calendar settings and the field and venue of each
 * game and practice until they are written. Answers those fields that have not
 * been deleted, by id, in id order.
 */
export async function lockGameClosures(
  trx: Transaction<Database>,
  leagueIds: readonly string[],
  events: ReadonlyArray<{ fieldId: string }>
): Promise<Map<string, LockedField>> {
  if (events.length === 0) return new Map()
  await lockKeys(
    trx,
    leagueIds.map(id => `schedule-setup:${id}`)
  )
  const rows = await trx
    .selectFrom('venue_fields')
    .innerJoin('venues', 'venues.id', 'venue_fields.venue_id')
    .select([
      'venue_fields.id',
      'venue_fields.deleted_at',
      'venues.name',
      'venues.address',
      'venues.timezone',
      'venues.latitude',
      'venues.longitude',
      'venue_fields.pin_latitude as field_lat',
      'venue_fields.pin_longitude as field_lng'
    ])
    .where('venue_fields.id', 'in', [
      ...new Set(events.map(event => event.fieldId))
    ])
    .orderBy('venue_fields.id')
    .forShare()
    .execute()
  return new Map(
    rows.flatMap(({ id, deleted_at: deletedAt, ...field }) =>
      deletedAt == null ? [[id, field] as const] : []
    )
  )
}

/**
 * What a preview was built from. One stored before exhibition games left the
 * Auto-Scheduler kept its flagged teams apart; they join the participants
 * here, where every reader finds them. One stored before a group's divisions
 * had their own number of interleague games holds one a group, which is each
 * division's.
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
  for (const group of [
    ...(snap.run?.groups ?? []),
    ...(snap.engine.groups ?? [])
  ]) {
    const games: Record<string, number> | number = group.interleagueGames
    if (typeof games === 'number')
      group.interleagueGames = evenInterleagueGames(group.divisionIds, games)
  }
  return snap
}

export function optionsOf(row: PreviewRow): ScheduleOption[] {
  return row.options as ScheduleOption[]
}

/** What a preview stores of its options' practices; null for games alone. */
export function practicesOf(row: PreviewRow): StoredPractices | null {
  return row.practices as StoredPractices | null
}

export function editsOf(row: PreviewRow): PreviewEdits {
  return row.edits as PreviewEdits
}

/**
 * The leagues a preview schedules together, by name, and its groups; both
 * left out of a preview of one league's divisions with no group.
 */
async function runView(
  db: Db,
  { engine, run }: Snapshot
): Promise<Pick<SchedulePreview, 'leagues' | 'groups'>> {
  const groups = (run?.groups ?? []).map(({ id, name, divisionIds }) => ({
    id,
    name,
    divisionIds
  }))
  const leagueIds = engine.leagues ?? []
  const names =
    leagueIds.length === 0
      ? []
      : await db
          .selectFrom('leagues')
          .select(['id', 'name'])
          .where('id', 'in', leagueIds)
          .execute()
  const nameOf = new Map(names.map(row => [row.id, row.name]))
  return {
    ...(leagueIds.length > 0 && {
      leagues: leagueIds.map(id => ({ id, name: nameOf.get(id) ?? 'League' }))
    }),
    ...(groups.length > 0 && { groups })
  }
}

/**
 * The preview's divisions: every one of the run, as a build with practices
 * stored them, or the engine's, which one of games alone holds them all in.
 */
function divisionsView({
  engine,
  divisions
}: Snapshot): SchedulePreview['divisions'] {
  if (divisions.some(division => division.playsGames !== undefined))
    return divisions.map(division => ({
      id: division.id,
      name: division.name,
      ...(engine.leagues != null && { leagueId: division.leagueId! }),
      timezone: division.timezone,
      gameMinutes: division.gameMinutes!,
      bufferMinutes: division.bufferMinutes!,
      startsOn: division.startsOn,
      participants: division.teams!,
      fieldIds: division.fieldIds!,
      playsGames: division.playsGames!
    }))
  return engine.divisions.map(division => ({
    id: division.id,
    name: division.name,
    ...(engine.leagues != null && {
      leagueId: engine.leagues[division.league ?? 0]
    }),
    // The division's stored zone, which no time here is read in.
    timezone:
      divisions.find(each => each.id === division.id)?.timezone ?? 'UTC',
    gameMinutes: division.settings.gameMinutes,
    bufferMinutes: division.settings.bufferMinutes,
    // Its first day, where the preview's Week 1 starts.
    startsOn: division.settings.startsOn,
    participants: division.participants,
    // The fields its games may go on, for the add-game picker.
    fieldIds: division.settings.fieldIds ?? [],
    playsGames: true
  }))
}

/**
 * A row as it was read, for the answer to a write. Checking games brings the
 * divisions and fields of the snapshot in hand up to date
 * (`currentHoldings`), which the stored one, and so its view, never is.
 */
export function asRead(row: PreviewRow): PreviewRow {
  const snap = snapshotOf(row)
  const { divisions, fields } = snap.engine
  const input: Snapshot = {
    ...snap,
    engine: {
      ...snap.engine,
      divisions: divisions.map(division => ({ ...division })),
      fields: fields.map(field => ({ ...field }))
    }
  }
  return { ...row, input }
}

/** Whether a build made practices, for one of its divisions at least. */
export function buildsPractices(snap: Snapshot): boolean {
  return snap.divisions.some(division => division.practices === true)
}

/**
 * A preview as the API returns it. The answer to a write that changes no
 * practice leaves out each option's (`practices: false`), which the page has
 * and which may be thousands.
 */
export async function previewView(
  db: Db,
  row: PreviewRow,
  clock: Clock,
  { practices: withPractices = true }: { practices?: boolean } = {}
): Promise<SchedulePreview> {
  const snap = snapshotOf(row)
  const edits = editsOf(row)
  const run = await runView(db, snap)
  // Stored as they are shown: nothing of the practices is worked out here.
  const { options: practices = [], ...practiceView } = practicesOf(row) ?? {}
  return {
    id: row.id,
    leagueId: row.league_id,
    mode: row.mode,
    existing: snap.existing,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    options: optionsOf(row).map((option, index) => ({
      ...option,
      ...(withPractices
        ? practices[index]
        : practices[index]?.practicesFailed === true && {
            practicesFailed: true as const
          })
    })),
    blocking: row.blocking,
    provenOptimal: row.proven_optimal !== false,
    edits: {
      option: edits.option,
      rejectedGameKeys: edits.rejectedGameKeys,
      addedGames: edits.addedGames.map(game => ({ ...game })),
      ...(edits.displacedPracticeKeys != null && {
        displacedPracticeKeys: edits.displacedPracticeKeys
      })
    },
    replacing: snap.replaceGameIds.length,
    ...(snap.practices === true && {
      replacingPractices: snap.replacePracticeIds?.length ?? 0
    }),
    publishedOption: row.published_option,
    publishedAt: row.published_at?.toISOString() ?? null,
    published:
      row.status === 'published'
        ? await publishedStates(db, row.id, clock)
        : [],
    teams: snap.teams,
    ...run,
    ...practiceView,
    divisions: divisionsView(snap),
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

/** The divisions a build makes practices for, by league, in the run's order. */
export function practiceLeaguesOf(snap: Snapshot): PracticeLeague[] {
  const byLeague = new Map<string, string[]>()
  for (const { id, leagueId, practices } of snap.divisions) {
    if (practices !== true || leagueId == null) continue
    const own = byLeague.get(leagueId)
    if (own === undefined) byLeague.set(leagueId, [id])
    else own.push(id)
  }
  return [...byLeague].map(([leagueId, divisionIds]) => ({
    leagueId,
    divisionIds
  }))
}

/**
 * A build's practices, made with its games: each league that has any, in the
 * run's order, from one read of the calendars. What the build replaces, games
 * and practices alike, holds nothing for them.
 */
async function preparePractices(
  db: Db,
  actor: Actor,
  leagueId: string,
  snap: Snapshot,
  clock: Clock
): Promise<{ leagues: LeaguePractices[]; names: Map<string, string> }> {
  const leagues = practiceLeaguesOf(snap)
  const inputs = await practiceInputs(db, actor, leagues, clock, {
    purpose: 'prepare',
    leaveOut: [...snap.replaceGameIds, ...(snap.replacePracticeIds ?? [])],
    runLeagueIds: runLeagueIds(snap, leagueId)
  })
  const names = await leagueNames(
    db,
    leagues.map(league => league.leagueId)
  )
  return {
    leagues: inputs.map((input, index) => ({
      leagueId: leagues[index].leagueId,
      ...input
    })),
    names: new Map(names.map(({ id, name }) => [id, name]))
  }
}

/** The most options a build can have, when it has games to place. */
const MOST_OPTIONS = 3

/**
 * How long all of a build's practices may take before the device asks: for
 * those of every league, in each option the build can have. With no game to
 * place there is one option.
 */
function practiceLimitMs(
  engine: EngineInput,
  leagues: readonly LeaguePractices[]
): number {
  const games = engine.required?.length ?? gamesToPlace(engine)
  const practices = leagues.reduce(
    (sum, { input }) => sum + practicesToPlace(input),
    0
  )
  return practiceSolverLimitMs(practices * (games > 0 ? MOST_OPTIONS : 1))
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
    /** The practices the device keeps where they still fit. */
    let keepPractices: PlannedPractice[] | undefined
    let required: NonNullable<EngineInput['required']> | undefined
    let crossings: Snapshot['crossings']
    let avoid: EngineBooking[] = []
    let earlier: PreviewRow | undefined
    /** What each division has made for it, where the build makes practices. */
    let kinds: Map<string, DivisionKind> | undefined
    if (request.fromPreviewId != null) {
      earlier = await previewFor(trx, actor, request.fromPreviewId)
      if (earlier.league_id !== leagueId) throw notFound()
      if (earlier.status !== 'open')
        throw conflict('This preview can no longer be recalculated')
      const option = optionsOf(earlier)[request.option ?? 0]
      if (option == null)
        throw badRequest('Choose one of the preview’s options')
      const earlierSnap = snapshotOf(earlier)
      // An app that places no practices would lose the ones it has.
      if (buildsPractices(earlierSnap))
        requireRunInputSupport(request.practices === true)
      // It places its games again in the run it was built for.
      run = earlierSnap.run
      if (request.run != null)
        await requireSameRun(trx, leagueId, request.run, run)
      existing = earlierSnap.existing
      teamIds = earlierSnap.teamIds
      // It makes what its preview was built with, whatever has been set since.
      if (earlierSnap.practices === true && request.practices === true)
        kinds = new Map(
          earlierSnap.divisions.map(division => [
            division.id,
            {
              playsGames: division.playsGames === true,
              practices: division.practices === true,
              ...(division.playsGames !== true && {
                startsOn: division.startsOn
              })
            }
          ])
        )
      const edits = editsOf(earlier)
      if (kinds != null)
        keepPractices = editedPractices(
          practicesOf(earlier)?.options[request.option ?? 0] ?? {},
          edits,
          request.option ?? 0
        )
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
      const crossoverOf = crossoversOf(earlierSnap)
      crossings = {
        ...Object.fromEntries(
          [...rejected, ...unselected].flatMap(
            (game): Array<[string, CrossoverFiling]> => {
              const crossover = crossoverOf(game)
              return crossover == null
                ? []
                : [
                    [
                      game.key,
                      {
                        crossDivisionId: crossover.divisionId,
                        countsInBoth: run?.countInBoth === true
                      }
                    ]
                  ]
            }
          )
        ),
        // The kept games' too: they are proposed with the ones placed again.
        ...earlierSnap.crossings
      }
      avoid = rejected.map(game => ({
        key: `rejected:${game.key}`,
        fieldId: game.fieldId,
        size: game.size,
        teamIds: [],
        start: Date.parse(game.startAt),
        end: Date.parse(game.endAt)
      }))
    }
    // `runOf` has checked every league of a run.
    if (run == null) await requireSeason(trx, leagueId)
    if (request.mode === 'partial' && existing == null) existing = 'replace'
    const divisionIds =
      earlier != null
        ? []
        : (run?.leagues.flatMap(league => league.divisionIds) ??
          (await chosenDivisionIds(trx, leagueId)))
    // Placing just some teams' games again works around the practices.
    if (earlier == null && request.practices === true && teamIds == null)
      kinds = await divisionKinds(trx, divisionIds, clock)
    const playingIds = divisionIds.filter(
      id => kinds?.get(id)?.playsGames !== false
    )
    const now = clock.now()
    // The practices the build may replace, of every division of the run, also
    // of one it makes none for.
    const practicesAhead =
      kinds == null || existing === 'workAround'
        ? []
        : await schedulerPractices(
            trx,
            run?.leagues.map(league => league.leagueId) ?? [leagueId],
            [...kinds.keys()],
            now
          )
    if (existing == null) {
      const ahead = (await runGames(trx, divisionIds)).filter(game =>
        upcoming(game, now)
      )
      if (ahead.length > 0 || practicesAhead.length > 0)
        throw conflict(
          `These divisions already have upcoming ${[
            ...(ahead.length > 0 ? ['games'] : []),
            ...(practicesAhead.length > 0 ? ['practices'] : [])
          ].join(' and ')}`,
          {
            existingGames: ahead.length,
            ...(kinds != null && { existingPractices: practicesAhead.length })
          }
        )
      existing = 'workAround'
    }
    // A recalculation places again only its rejected games, so it carries
    // the listed games the build it recalculates was made with; one listed
    // since was placed by neither. A build carries those of its divisions:
    // it could place no other league's, division's or season's.
    const listed =
      earlier != null
        ? []
        : (
            await gamesToReschedule(
              trx,
              run?.leagues.map(league => league.leagueId) ?? [leagueId],
              clock,
              { divisionIds: playingIds }
            )
          ).filter(
            game =>
              teamIds == null ||
              (teamIds.includes(game.homeTeamId) &&
                teamIds.includes(game.awayTeamId))
          )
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
      crossings = Object.fromEntries(
        listed.flatMap((game): Array<[string, CrossoverFiling]> =>
          game.crossover == null ? [] : [[rescheduleKey(game), game.crossover]]
        )
      )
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
        crossings,
        avoid,
        requireReplaced: request.fromPreviewId == null && teamIds != null,
        ...(kinds != null && {
          kinds,
          replacePracticeIds: existing === 'replace' ? practicesAhead : []
        })
      },
      clock
    )
    const practices =
      kinds == null
        ? undefined
        : await preparePractices(trx, actor, leagueId, snap, clock)
    return { snap, keep, keepPractices, earlier, practices }
  })
  const { snap, keep, keepPractices, earlier, practices } = plan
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
      run_league_ids: snap.engine.leagues ?? null,
      ...(practices != null && {
        practice_input: JSON.stringify(practices.leagues)
      }),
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
  const limitFor = async (ms: number): Promise<number> =>
    await solverLimitFor(db, leagueId, ms, options.testSettings === true)
  const prepared: PreparedPreview = {
    id,
    input: deviceInput(snap.engine),
    solverLimitMs: await limitFor(gameSolverLimitMs(gamesToPlace(snap.engine)))
  }
  if (practices == null) return prepared
  const limitMs = await limitFor(
    practiceLimitMs(snap.engine, practices.leagues)
  )
  // One pair of maps for the run: a team or coach has one token in it, and
  // the run's own teams keep their ids, as do those of the games it keeps or
  // places again. One of these may have left its division since, and the
  // device finds its head coach by the id the game names.
  const tokens = practiceTokens([
    ...runTeamsOf(snap),
    ...[...(keep ?? []), ...(snap.engine.required ?? [])].flatMap(game => [
      game.homeTeamId,
      game.awayTeamId
    ])
  ])
  return {
    ...prepared,
    practices: practices.leagues.map(({ leagueId: id, input }) => ({
      leagueId: id,
      name: practices.names.get(id) ?? 'League',
      input: practiceDeviceInput(input, limitMs, tokens)
    })),
    practiceLimitMs: limitMs,
    ...(keepPractices != null && {
      keep: { games: keep ?? [], practices: keepPractices }
    })
  }
}

/** The teams of every division of a build with practices. */
const runTeamsOf = (snap: Snapshot): Set<string> =>
  new Set(snap.divisions.flatMap(division => division.teams ?? []))

/**
 * Discards a preview still waiting for its device's result, as when the
 * admin cancels the build, so nothing of it is left behind. One already
 * built is kept. The person who prepared it can always discard it, also when
 * they have since stopped administering a league of its run.
 */
export async function discardPreparation(
  db: Db,
  actor: Actor,
  previewId: string
): Promise<void> {
  await atomic(db, async trx => {
    const row = await previewRow(trx, previewId, { forUpdate: true })
    if (row.created_by !== actor.userId)
      await requireLeaguesAdmin(
        trx,
        actor,
        runLeagueIds(snapshotOf(row), row.league_id)
      )
    if (row.status !== 'building')
      throw conflict('This schedule was already built')
    await trx.deleteFrom('schedule_previews').where('id', '=', row.id).execute()
  })
}

/** A device result's fingerprint, to recognise a retry of the same result. */
function resultHash(result: PreviewResult): string {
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

/** Refuses an option's practices that are not of the build or do not fit. */
async function requirePracticesFit(
  leagues: readonly LeaguePractices[],
  { practices, shortfalls }: PracticeResult,
  planned: Omit<Planned, 'practices'>
): Promise<void> {
  const refused = (): Error =>
    badRequest('Choose practices for the teams, weeks and fields in this build')
  const divisions = new Map(
    leagues.flatMap(({ input }) =>
      input.divisions.map(
        division =>
          [
            division.id,
            {
              teams: new Set(division.teamIds),
              fields: new Set(division.settings.fieldIds)
            }
          ] as const
      )
    )
  )
  if (
    shortfalls.some(
      line => divisions.get(line.divisionId)?.teams.has(line.teamId) !== true
    )
  )
    throw refused()
  for (const practice of practices) {
    const division = divisions.get(practice.divisionId)
    if (
      division?.teams.has(practice.teamId) !== true ||
      !division.fields.has(practice.fieldId)
    )
      throw refused()
  }
  if ((await unfitPractices(leagues, practices, planned)).length > 0)
    throw refused()
}

/**
 * The keys of an option's practices that do not fit: league by league, each
 * league's against its own input with the option's games and the earlier
 * leagues' practices entered in it, in short turns, so that other requests are
 * answered.
 */
export async function unfitPractices(
  leagues: ReadonlyArray<{ input: PracticeInput }>,
  practices: readonly PlannedPractice[],
  planned: Omit<Planned, 'practices'>
): Promise<string[]> {
  const leagueOf = new Map(
    leagues.flatMap(({ input }) =>
      input.divisions.map(({ id }) => [id, input] as const)
    )
  )
  const byLeague = new Map<PracticeInput, PlannedPractice[]>()
  const unfit: string[] = []
  for (const practice of practices) {
    const input = leagueOf.get(practice.divisionId)
    const own = input === undefined ? undefined : byLeague.get(input)
    if (input === undefined) unfit.push(practice.key)
    else if (own === undefined) byLeague.set(input, [practice])
    else own.push(practice)
  }
  const placed: PlannedPractice[] = []
  for (const { input } of leagues) {
    const own = byLeague.get(input)
    if (own === undefined) continue
    unfit.push(
      ...(await runCooperatively(
        plannedConflictSteps(input, { ...planned, practices: placed }, own)
      ))
    )
    placed.push(...own)
  }
  return unfit
}

/** What a run's games and practices hold beside their times (`Planned`). */
export const heldBy = (snap: Snapshot): Pick<Planned, 'buffers' | 'zones'> => ({
  buffers: Object.fromEntries(
    snap.engine.divisions.map(({ id, settings }) => [
      id,
      settings.bufferMinutes
    ])
  ),
  zones: Object.fromEntries(
    snap.divisions.map(({ id, timezone }) => [id, timezone])
  )
})

/** The practices that no longer fit once these games and practices stand. */
function* plannedConflictSteps(
  input: PracticeInput,
  planned: Planned,
  practices: readonly PlannedPractice[]
): Generator<void, string[]> {
  return yield* practiceConflictSteps(
    yield* withPlannedSteps(input, planned),
    practices
  )
}

/**
 * A device's practices as its preview stores them, checked before the write's
 * transaction begins, so the long check holds no lock: what they are checked
 * against never changes while the preview is being built. Undefined for a
 * preview no longer being built, also one another upload finished between the
 * two reads here, which the write then answers for.
 */
async function checkedPractices(
  db: Db,
  actor: Actor,
  previewId: string,
  result: PreviewResult
): Promise<StoredPractices | undefined> {
  const row = await previewFor(db, actor, previewId)
  if (row.status !== 'building') return undefined
  const snap = snapshotOf(row)
  if (snap.practices !== true)
    throw badRequest('This schedule was prepared without practices')
  const stored = await db
    .selectFrom('schedule_previews')
    .select('practice_input')
    .where('id', '=', row.id)
    .executeTakeFirst()
  if (stored?.practice_input == null) return undefined
  const leagues = stored.practice_input as LeaguePractices[]
  const kept = snap.preparation?.keep ?? []
  const options = result.practices ?? []
  for (const [index, option] of options.entries())
    if (!('failed' in option))
      await requirePracticesFit(leagues, option, {
        games: [...kept, ...result.options[index].games],
        ...heldBy(snap)
      })
  return storedPractices(leagues, options, {
    runTeams: runTeamsOf(snap),
    keyOf: () => `practice:${makeId('teamEvent')}`
  })
}

/**
 * Complete a prepared preview with a device result `asPreviewResult` has
 * cleaned; a retry of the same result is idempotent.
 *
 * The device built the result by the rules it was given, and it is stored
 * as it came: if the device broke a rule, that is its league's own schedule
 * it got wrong. What other leagues hold, fields, teams and Managers/Head
 * Coaches, is checked against live bookings when the preview is published.
 * Its practices are checked here too, against the option's games and the
 * calendars they were built from: nobody can correct one in the preview.
 */
export async function completePreview(
  db: Db,
  actor: Actor,
  previewId: string,
  result: PreviewResult,
  clock: Clock
): Promise<SchedulePreview> {
  const hash = resultHash(result)
  const practices =
    result.practices == null
      ? undefined
      : await checkedPractices(db, actor, previewId, result)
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
      if (
        practices == null &&
        result.options.length > 0 &&
        snap.divisions.some(division => division.practices === true)
      )
        throw badRequest('Submit the practices of each schedule option')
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
          .set({
            status: 'discarded',
            result_hash: hash,
            blocking: blocked,
            practice_input: null
          })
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
          proven_optimal: result.provenOptimal !== false,
          ...(practices != null && { practices: JSON.stringify(practices) }),
          // Only the upload is checked against it: it has served.
          practice_input: null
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
        .select(PREVIEW_COLUMNS)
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

/** An added game as an option holds it, in its group when it is a crossover. */
function planned(snap: Snapshot, game: AddedGame, key: string): PlannedGame {
  const crossover = crossoversOf(snap)(game)
  return {
    key,
    ...game,
    ...(crossover != null && { groupId: crossover.group.id })
  }
}

/**
 * What holds the fields and teams of every league of the run now, read from
 * the database once for them all, passing over the games and practices in
 * `leaveOut`.
 */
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
  const divisionIds = [
    ...snap.engine.divisions.map(division => division.id),
    ...Object.keys(snap.filedDivisions ?? {})
  ]
  // A preview of practices alone has no division that plays games.
  const settings =
    divisionIds.length === 0
      ? []
      : await db
          .selectFrom('division_schedule_settings')
          .select([
            'division_id',
            'max_games_on_weekdays',
            'max_games_on_weekend',
            'starts_on',
            'ends_on',
            'windows',
            'blackouts',
            'timed_blackouts'
          ])
          .where('division_id', 'in', divisionIds)
          .execute()
  const settingsNow = new Map(settings.map(row => [row.division_id, row]))
  for (const [id, filed] of Object.entries(snap.filedDivisions ?? {})) {
    const current = settingsNow.get(id)
    if (current != null) Object.assign(filed, filedDaysOf(current))
  }
  const leagueIds = runLeagueIds(snap, leagueId)
  const users = new Map<string, Set<string>>()
  for (const division of snap.engine.divisions) {
    const league = leagueIds[division.league ?? 0]
    for (const fieldId of division.settings.fieldIds ?? [])
      users.set(fieldId, (users.get(fieldId) ?? new Set()).add(league))
    const current = settingsNow.get(division.id)
    const startsOn =
      calendarDateText(current?.starts_on) ?? division.settings.startsOn
    const endsOn =
      calendarDateText(current?.ends_on) ?? division.settings.endsOn
    // A preview stored without windows is held to its first and last dates.
    const built = division.settings.windows as WindowPeriod[] | undefined
    division.settings = {
      ...division.settings,
      startsOn,
      endsOn,
      ...(built != null &&
        current?.windows != null && {
          windows: boundedDivisionWindows(
            asWindowPeriods(current.windows),
            startsOn,
            endsOn
          )
        }),
      blackouts: datesOf(current?.blackouts),
      timedBlackouts: asTimedBlackouts(current?.timed_blackouts ?? []),
      maxGamesOnWeekdays: current?.max_games_on_weekdays ?? 1,
      maxGamesOnWeekend: current?.max_games_on_weekend ?? 1
    }
  }
  // Who owns each field now: a claim decided since the build counts here.
  const role: RunRole = {
    leagueId,
    owners: await refreshPlacementFields(db, leagueIds, snap, clock),
    ...(leagueIds.length > 1 && {
      users: new Map([...users].map(([fieldId, ids]) => [fieldId, [...ids]]))
    }),
    ...runHolds(leagueIds, snap.practices === true)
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
  const left = new Set(leaveOut)
  const inRun = new Set(snap.engine.divisions.map(division => division.id))
  const holdings: Holding[] = (await occupancy(db, query, clock))
    .filter(booking => !left.has(booking.key))
    .map(booking => ({
      managerOnly: booking.managerOnly,
      key: booking.key,
      fieldId: booking.fieldId,
      size: booking.size,
      teamIds: [booking.homeTeamId, booking.awayTeamId],
      // A game with a division outside the run is one of the run's own.
      divisionId: runDivisionOf(inRun, booking),
      leagueId: booking.leagueId ?? null,
      start: booking.start,
      end: booking.end
    }))
  const participants = new Set(
    snap.engine.divisions.flatMap(division => division.participants)
  )
  const liveEvents = teamEventBookings(
    await teamEventHolds(db, { ...query, leaveOut }),
    participants,
    role
  )
  snap.engine.bookings.push(...liveEvents)
  holdings.push(
    ...liveEvents.map(booking => ({ ...booking, divisionId: null }))
  )
  return { headCoaches, holdings, role }
}

/** The keys of the practices that these games take the place of. */
function displacedKeys(
  games: readonly PlannedGame[],
  practices: readonly PlannedPractice[],
  snap: Snapshot,
  { practiceFields = [], sharedCoaches = [] }: StoredPractices
): string[] {
  const context = {
    buffers: heldBy(snap).buffers,
    fieldZones: Object.fromEntries(
      practiceFields.map(({ id, timezone }) => [id, timezone])
    ),
    sharedCoaches
  }
  return [
    ...new Set(
      games.flatMap(game =>
        displacedBy(game, practices, context).map(
          ({ practice }) => practice.key
        )
      )
    )
  ]
}

/**
 * Edits one option of a preview. On an open preview the rejected games are
 * left out of it and the added games, each checked against the hard rules,
 * join it, each taking the place of the option's practices it meets; the
 * edits apply when it is published or recalculated. On a
 * published preview both act at once: rejected games come off the
 * schedules, and added games are proposed the way publishing proposes. The
 * answer leaves out every option's practices, which an edit never changes.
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
    // The answer is made from it: a row's practices can be megabytes, and it
    // is held until the write ends.
    const read = asRead(row)
    let editsNow = editsOf(row)
    const snap = snapshotOf(row)
    const leagueIds = runLeagueIds(snap, row.league_id)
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
          : await currentHoldings(trx, row.league_id, snap, clock, [
              ...snap.replaceGameIds,
              ...(snap.replacePracticeIds ?? [])
            ])
      for (const game of body.addedGames) {
        const next = planned(snap, game, `added:${makeId('game')}`)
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
            // The build's own markers of slots and days to avoid hold
            // nothing.
            ...snap.engine.bookings
              .filter(
                booking =>
                  !booking.key.startsWith('blackout:') &&
                  !booking.key.startsWith('closed:') &&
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
      // The option's own games fit its practices since the upload.
      const stored = practicesOf(row)
      const displaced =
        added.length === 0 || stored == null
          ? []
          : displacedKeys(
              added,
              stored.options[body.option]?.practices ?? [],
              snap,
              stored
            )
      editsNow = {
        option: body.option,
        rejectedGameKeys: [...rejected].filter(key =>
          option.games.some(game => game.key === key)
        ),
        addedGames: added,
        ...(displaced.length > 0 && { displacedPracticeKeys: displaced })
      }
      await trx
        .updateTable('schedule_previews')
        .set({ edits: JSON.stringify(editsNow) })
        .where('id', '=', row.id)
        .execute()
    } else {
      if (body.addedGames.length > 0 || body.rejectedGameKeys.length > 0)
        requireScheduleSendSupport(supportsScheduleSend)
      // Proposing at once, it waits for its leagues' other publications.
      await lockLeaguesForWrite(trx, actor, leagueIds)
      await lockGameClosures(trx, leagueIds, body.addedGames)
      await rejectPublished(trx, actor, row, body.rejectedGameKeys, clock)
      const games: PlannedGame[] = []
      const live =
        body.addedGames.length === 0
          ? { holdings: [], headCoaches: {}, role: undefined }
          : await currentHoldings(trx, row.league_id, snap, clock, [])
      for (const game of body.addedGames) {
        const next = planned(snap, game, `added:${makeId('game')}`)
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
        new Set([
          ...games.map(game => game.divisionId),
          ...changedDivisions(tallies)
        ]),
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
        editsNow = { ...edits, addedGames: [...edits.addedGames, ...games] }
        await trx
          .updateTable('schedule_previews')
          .set({ edits: JSON.stringify(editsNow) })
          .where('id', '=', row.id)
          .execute()
      }
    }
    return await previewView(trx, { ...read, edits: editsNow }, clock, {
      practices: false
    })
  })
}
