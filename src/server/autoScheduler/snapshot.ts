import { type Kysely, sql } from 'kysely'

import {
  effectiveRanks,
  type FieldRanks,
  rankTenths,
  usableFields
} from '../../common/autoScheduler/fieldRanks'
import type {
  EngineBooking,
  EngineGroup,
  EngineInput,
  FixedGame,
  PlannedGame
} from '../../common/autoScheduler/types'
import {
  boundedDivisionWindows,
  keepGroupDivisions,
  type ScheduleSettings
} from '../../common/divisionScheduling'
import { badRequest, conflict } from '../../common/errors'
import { DEFAULT_EVENT_DURATION_MS } from '../../common/eventTime'
import type { Availability } from '../../common/fieldAvailability'
import type { GameRequestTerms } from '../../common/gameApprovals'
import { gameCalendarDay } from '../../common/gameTime'
import { calendarDateText } from '../../common/groupCreation'
import {
  leagueAvailability,
  type LeagueFieldWindows
} from '../../common/leagueFieldWindows'
import { hasPracticeDates } from '../../common/practiceSettings'
import {
  type ExistingGames,
  playingGroups,
  type PreviewRun
} from '../../common/schedulePreviews'
import { asFieldSize, type FieldSize } from '../../common/venues'
import { asWindowPeriods } from '../../common/windowPeriods'
import type { Database } from '../db/database'
import type { Clock } from '../groups/requests'
import type { CrossoverFiling } from '../schedule/gameApprovals'
import { practiceSettingsOfAll } from '../scheduler/practiceSettings'
import { divisionRows, scheduleSetup, settingsOf } from '../scheduler/setup'
import { rowsOfPeople, survivors } from '../teams/teamStaff'
import { fieldFacts } from '../venues/fieldWarnings'
import {
  leagueFieldWindowsOf,
  leagueRowsOf,
  rowKey
} from '../venues/leagueFieldWindows'
import { occupancy, teamEventHolds } from '../venues/occupancy'
import { venueRoles } from '../venues/ownership'
import { datesOf } from '../venues/venues'
import { blackoutBookings } from './blackoutBookings'
import {
  checkedOf,
  holdingOf,
  ruleContext,
  withClosedDays
} from './placementChecks'
import { type DivisionDays, ruleProblem } from './rules'
import {
  runHold,
  runHolds,
  type RunRole,
  teamEventBookings
} from './teamEventBookings'

export { ruleContext } from './placementChecks'

type Db = Kysely<Database>

/** A game a published preview proposed that is listed for rescheduling. */
export interface RescheduleRef {
  previewId: string
  gameKey: string
}

/** A division's days as a preview stores them; without dates, every day. */
export type FiledDivision = Omit<DivisionDays, 'blackouts'> & {
  name: string
  blackouts?: string[]
}

/** What a build makes for a division: its games, its practices, or both. */
export interface DivisionKind {
  playsGames: boolean
  practices: boolean
  /** The first day of a division that plays no games. */
  startsOn?: string
}

/** What a build that makes practices too stores of each of its divisions. */
export interface RunDivision {
  leagueId: string
  playsGames: boolean
  /** Whether the build makes its practices. */
  practices: boolean
  teams: string[]
  startsOn: string
  gameMinutes: number
  bufferMinutes: number
  fieldIds: string[]
}

/**
 * What each division of a build has to schedule, by id. One with neither
 * games nor practices blocks the build, as it does on the screen.
 */
export async function divisionKinds(
  db: Db,
  divisionIds: string[],
  clock: Clock
): Promise<Map<string, DivisionKind>> {
  const rows = await divisionRows(db, divisionIds)
  const settings = await settingsOf(db, rows)
  const practices = await practiceSettingsOfAll(db, divisionIds)
  const now = clock.now().toISOString()
  return new Map(
    rows.map(({ id, name, timezone }): [string, DivisionKind] => {
      const today = gameCalendarDay(now, timezone)
      const playsGames = settings.get(id)!.settings.regularGames > 0
      const practice = practices.get(id)!
      const practiced = hasPracticeDates(practice, today)
      if (!playsGames && !practiced)
        throw badRequest(`${name} has no games or practices to schedule.`)
      return [
        id,
        {
          playsGames,
          practices: practiced,
          ...(!playsGames && {
            startsOn: practice.blocks
              .filter(block =>
                hasPracticeDates({ ...practice, blocks: [block] }, today)
              )
              .map(block => block.from)
              .sort()[0]
          })
        }
      ]
    })
  )
}

/** What a preview stores beside the engine's input. */
export interface Snapshot {
  preparation?: {
    keep?: PlannedGame[]
    earlier?: { id: string; edits: unknown }
  }

  avoidHeadCoachConflicts?: boolean
  /** The leagues and groups it schedules; absent for its league's own choice. */
  run?: PreviewRun
  engine: EngineInput
  /** Shared field hours before this build applied any league restriction. */
  sharedAvailability?: Record<string, Availability>
  existing: ExistingGames
  teamIds: string[] | null
  /** The upcoming games publishing replaces. */
  replaceGameIds: string[]
  /** It was built with practices, for the divisions that have them. */
  practices?: true
  /** The published practices publishing replaces, in a build with practices. */
  replacePracticeIds?: string[]
  /**
   * The run's upcoming games when it was built, and the ids its pending
   * proposals reserved, to notice new ones.
   */
  knownGameIds: string[]
  /** Listed games this build places again. */
  reschedules: RescheduleRef[]
  /**
   * How the crossovers it places again were filed, by game key. They are
   * filed so again, and kept to both divisions' days, whatever has become
   * of their group since.
   */
  crossings?: Record<string, CrossoverFiling>
  /**
   * The divisions out of the run that some of those were filed with, by id:
   * the days each plays, which hold those games alone.
   */
  filedDivisions?: Record<string, FiledDivision>
  /**
   * Every division of the run. A build with practices has the rest of each
   * here, since the engine's input holds only those that play games; in any
   * other the engine has them all.
   */
  divisions: Array<
    { id: string; name: string; timezone: string } & Partial<RunDivision>
  >
  fields: Array<{
    id: string
    name: string
    venueName: string
    byVenue: boolean
    sizes: FieldSize[]
  }>
  teams: Array<{ id: string; name: string }>
}

/** The teams these leagues have authority over: their own, and their divisions'. */
export async function leagueTeamIds(
  db: Db,
  leagueIds: string[]
): Promise<Set<string>> {
  const own = await db
    .selectFrom('teams')
    .select('id')
    .where('league_id', 'in', leagueIds)
    .execute()
  const managed = await db
    .selectFrom('division_team_parents')
    .innerJoin('divisions', 'divisions.id', 'division_team_parents.division_id')
    .select('division_team_parents.team_id as id')
    .where('divisions.league_id', 'in', leagueIds)
    .execute()
  return new Set([...own, ...managed].map(row => row.id))
}

interface GameRow {
  id: string
  home_team_id: string
  away_team_id: string
  division_id: string | null
  cross_division_id: string | null
  counts_in_both: boolean
  start_at: Date
  end_at: Date | null
  status: string
  exhibition: boolean
  field_id: string | null
  field_size: string | null
}

/**
 * The run divisions' games that are not canceled, one between two divisions
 * whichever of them it is filed in.
 */
export async function runGames(
  db: Db,
  divisionIds: string[]
): Promise<GameRow[]> {
  if (divisionIds.length === 0) return []
  return await db
    .selectFrom('games')
    .select([
      'id',
      'home_team_id',
      'away_team_id',
      'division_id',
      'cross_division_id',
      'counts_in_both',
      'start_at',
      'end_at',
      'status',
      'exhibition',
      'field_id',
      'field_size'
    ])
    .where(eb =>
      eb.or([
        eb('division_id', 'in', divisionIds),
        eb('cross_division_id', 'in', divisionIds)
      ])
    )
    .where('status', '!=', 'cancelled')
    .execute()
}

/** A game still ahead and unplayed: the kind a build may replace. */
export function upcoming(game: GameRow, now: Date): boolean {
  return game.status === 'scheduled' && game.start_at.getTime() > now.getTime()
}

function endOf(start: Date, end: Date | null): number {
  return end == null
    ? start.getTime() + DEFAULT_EVENT_DURATION_MS
    : end.getTime()
}

function sizeOf(raw: string | null | undefined): FieldSize | null {
  if (raw == null) return null
  try {
    return asFieldSize(raw)
  } catch {
    return null
  }
}

/**
 * The division of a run that a game is one of: the one it is filed in, or,
 * where that is not in the run, the other division of a game between two.
 */
export function runDivisionOf(
  inRun: { has: (divisionId: string) => boolean },
  game: { divisionId: string | null; crossDivisionId?: string | null }
): string | null {
  const { divisionId, crossDivisionId } = game
  return crossDivisionId != null &&
    inRun.has(crossDivisionId) &&
    (divisionId == null || !inRun.has(divisionId))
    ? crossDivisionId
    : divisionId
}

/**
 * Pending, unexpired proposals the Auto-Scheduler made for the run's
 * divisions, one between two divisions whichever of them it is filed in:
 * they keep their slots and count toward their teams' totals.
 */
export async function pendingSchedulerProposals(
  db: Db,
  divisionIds: string[],
  clock: Clock
): Promise<Array<FixedGame & { crossDivisionId: string | null }>> {
  if (divisionIds.length === 0) return []
  const rows = await db
    .selectFrom('group_requests')
    .select(['terms'])
    .where('kind', '=', 'game')
    .where('status', '=', 'pending')
    .where('expires_at', '>', clock.now())
    .where(sql<string>`terms->>'schedulePreviewId'`, 'is not', null)
    .where(eb =>
      eb.or([
        eb(sql<string>`terms->'game'->>'divisionId'`, 'in', divisionIds),
        eb(sql<string>`terms->>'crossDivisionId'`, 'in', divisionIds)
      ])
    )
    .execute()
  const out: Array<FixedGame & { crossDivisionId: string | null }> = []
  for (const row of rows) {
    const terms = row.terms as GameRequestTerms
    if (
      terms.schedulePreviewId == null ||
      terms.gameId != null ||
      terms.proposedGameId == null ||
      terms.game.divisionId == null
    )
      continue
    const start = new Date(terms.game.startAt)
    out.push({
      key: terms.proposedGameId,
      divisionId: terms.game.divisionId,
      crossDivisionId: terms.crossDivisionId ?? null,
      homeTeamId: terms.game.homeTeamId,
      awayTeamId: terms.game.awayTeamId,
      exhibition:
        terms.crossDivisionId == null && (terms.game.exhibition ?? false),
      fieldId: terms.game.fieldId ?? null,
      size: sizeOf(terms.game.fieldSize),
      start: start.getTime(),
      end: endOf(
        start,
        terms.game.endAt == null ? null : new Date(terms.game.endAt)
      )
    })
  }
  return out
}

/** Every team coached by the same person as a team in the run, across all leagues. */
export async function headCoachesOf(
  db: Db,
  teamIds: string[]
): Promise<Record<string, string>> {
  if (teamIds.length === 0) return {}
  const query = db
    .selectFrom('scope_roles')
    .select(['scope_id', 'user_id'])
    .where('is_head_coach', '=', true)
  const own = await query.where('scope_id', 'in', teamIds).execute()
  if (own.length === 0) return {}
  const canonical = await survivors(
    db,
    own.map(row => row.user_id)
  )
  if (canonical.size === 0) return {}
  const eligible = await db
    .selectFrom('users')
    .select('id')
    .where('id', 'in', [...new Set(canonical.values())])
    .where('merged_into', 'is', null)
    .where('disabled_at', 'is', null)
    .where('login_enabled', '=', true)
    .execute()
  const aliases = await rowsOfPeople(
    db,
    eligible.map(coach => coach.id)
  )
  if (aliases.length === 0) return {}
  const related = await query.where('user_id', 'in', aliases).execute()
  const identities = await survivors(
    db,
    related.map(row => row.user_id)
  )
  const managers: Record<string, string> = {}
  for (const row of related) {
    const id = identities.get(row.user_id)
    if (id != null) managers[row.scope_id] = id
  }
  return managers
}

/**
 * A run's division groups as they can be scheduled: without a division its
 * league does not schedule in this run, and none left with fewer than two.
 */
export function runGroups({
  leagues,
  groups
}: Pick<PreviewRun, 'leagues' | 'groups'>): PreviewRun['groups'] {
  const inRun = new Set(leagues.flatMap(league => league.divisionIds))
  return groups
    .map(group => keepGroupDivisions(group, id => inRun.has(id)))
    .filter(group => group.divisionIds.length > 1)
}

/** The days of the divisions with these ids that have saved any, by id. */
export async function filedDivisionDays(
  db: Db,
  ids: string[]
): Promise<Map<string, Omit<FiledDivision, 'name'>>> {
  if (ids.length === 0) return new Map()
  const rows = await db
    .selectFrom('division_schedule_settings')
    .select(['division_id', 'starts_on', 'ends_on', 'windows', 'blackouts'])
    .where('division_id', 'in', ids)
    .execute()
  return new Map(rows.map(row => [row.division_id, filedDaysOf(row)]))
}

/** A division's saved days as a preview stores them. */
export function filedDaysOf(row: {
  starts_on: unknown
  ends_on: unknown
  windows: unknown
  blackouts: unknown
}): Omit<FiledDivision, 'name'> {
  const startsOn = calendarDateText(row.starts_on)!
  const endsOn = calendarDateText(row.ends_on)!
  return {
    startsOn,
    endsOn,
    windows: boundedDivisionWindows(
      asWindowPeriods(row.windows),
      startsOn,
      endsOn
    ),
    blackouts: datesOf(row.blackouts)
  }
}

/**
 * These filings, but for those whose other division has been deleted, and
 * the names of the divisions they were filed with.
 */
async function standingCrossings(
  db: Db,
  crossings: Record<string, CrossoverFiling>
): Promise<{
  crossings: Record<string, CrossoverFiling>
  names: Map<string, string>
}> {
  const filings = Object.entries(crossings)
  if (filings.length === 0) return { crossings: {}, names: new Map() }
  const rows = await db
    .selectFrom('divisions')
    .select(['id', 'name'])
    .where('id', 'in', [
      ...new Set(filings.map(([, filing]) => filing.crossDivisionId))
    ])
    .execute()
  const names = new Map(rows.map(row => [row.id, row.name]))
  return {
    crossings: Object.fromEntries(
      filings.filter(([, filing]) => names.has(filing.crossDivisionId))
    ),
    names
  }
}

/**
 * Reads everything a build runs on: the league's chosen divisions, or its
 * run's of every league in it, with their settings and teams, the chosen
 * fields' availability for each league, what already holds those fields and
 * teams, and the games that stay where they are and count.
 * With Replace, the upcoming games of the league's own teams are set aside
 * to be scheduled again: all of them, or in a partial build only those
 * between the listed teams. A game between two divisions is, only where the
 * run has both to place it again.
 */
export async function snapshot(
  db: Db,
  request: {
    leagueId: string
    /** The leagues to schedule together, `leagueId` first. */
    run?: PreviewRun
    existing: ExistingGames
    avoidHeadCoachConflicts?: boolean
    teamIds: string[] | null
    /** Games of an earlier preview's option to keep where they are. */
    keep?: PlannedGame[]
    reschedules: RescheduleRef[]
    /**
     * The matchups to place, and only these: a recalculation's rejected
     * games, or the games listed for rescheduling. A partial build adds the
     * games it replaces.
     */
    required?: NonNullable<EngineInput['required']>
    /** How the crossovers among those were filed, by game key. */
    crossings?: Record<string, CrossoverFiling>
    /** Slots to leave alone: where rejected or listed games were. */
    avoid?: EngineBooking[]
    /**
     * Whether the games Replace takes away join `required`: for Recalculate
     * just these teams, which places them again. A recalculation keeps the
     * option's games that already replaced them, so it doesn't.
     */
    requireReplaced?: boolean
    /**
     * What each division has made for it, in a build that makes practices
     * too: only those that play games go to the engine. Left out, all do.
     */
    kinds?: ReadonlyMap<string, DivisionKind>
    /** The published practices the build replaces, which hold nothing. */
    replacePracticeIds?: string[]
  },
  clock: Clock
): Promise<Snapshot> {
  const now = clock.now()
  // Each league's divisions, in its season of the run, one league after
  // another on the one connection.
  const setups: Array<Awaited<ReturnType<typeof scheduleSetup>>> = []
  for (const { leagueId, seasonId } of request.run?.leagues ?? [
    { leagueId: request.leagueId, seasonId: undefined }
  ])
    setups.push(await scheduleSetup(db, leagueId, { seasonId }, clock))
  const every = setups.flatMap((setup, league) => {
    const chosen = new Set(
      request.run?.leagues[league].divisionIds ?? setup.divisionIds
    )
    return setup.divisions
      .filter(division => chosen.has(division.id))
      .map(division => ({ ...division, league }))
  })
  const leagueIds = request.run?.leagues.map(league => league.leagueId) ?? [
    request.leagueId
  ]
  const run =
    request.run == null
      ? undefined
      : {
          ...request.run,
          // What the setups hold, whatever was asked for.
          leagues: request.run.leagues.map((league, index) => ({
            ...league,
            divisionIds: every
              .filter(division => division.league === index)
              .map(division => division.id)
          }))
        }
  if (run != null) run.groups = runGroups(run)
  // A division built for practices alone is none of the engine's.
  const playsGames = (id: string): boolean =>
    request.kinds?.get(id)?.playsGames !== false
  const divisions = every.filter(division => playsGames(division.id))
  const groups = playingGroups(run?.groups ?? [], playsGames).filter(group =>
    Object.values(group.interleagueGames).some(games => games > 0)
  )
  // A build that places only its required games uses none of these numbers.
  for (const { name, divisionIds, interleagueGames } of request.required == null
    ? groups
    : [])
    for (const { id, name: division, league, settings } of divisions)
      if (
        divisionIds.includes(id) &&
        interleagueGames[id] > settings.regularGames
      ) {
        // Several leagues may have a division of this name.
        const its =
          leagueIds.length === 1
            ? undefined
            : await db
                .selectFrom('leagues')
                .select('name')
                .where('id', '=', leagueIds[league])
                .executeTakeFirst()
        throw badRequest(
          `${division}${its == null ? '' : ` · ${its.name}`} plays ${settings.regularGames} games in all, fewer than the ${interleagueGames[id]} interleague games of ${name}.`
        )
      }
  /** Each field's leagues in the run, by the divisions that chose it. */
  const usersOf = new Map<string, Set<number>>()
  for (const { league, settings } of divisions)
    for (const fieldId of settings.fieldIds ?? [])
      usersOf.set(fieldId, (usersOf.get(fieldId) ?? new Set()).add(league))
  const selectedFieldIds = [...usersOf.keys()]
  const facts = await fieldFacts(db, selectedFieldIds)
  const several = leagueIds.length > 1
  const rows = several
    ? await leagueRowsOf(
        db,
        selectedFieldIds.flatMap(fieldId =>
          [...new Set([0, ...usersOf.get(fieldId)!])].map(league => ({
            leagueId: leagueIds[league],
            fieldId
          }))
        )
      )
    : await leagueFieldWindowsOf(db, request.leagueId, selectedFieldIds)
  /** A league's own times on a field, if it keeps any. */
  const restrictionOf = (
    league: number,
    fieldId: string
  ): LeagueFieldWindows | null =>
    rows.get(several ? rowKey(leagueIds[league], fieldId) : fieldId) ?? null
  const fields = selectedFieldIds
    .map(id => facts.get(id))
    .filter(
      (field): field is NonNullable<typeof field> =>
        field != null && !field.deleted
    )
  if (every.length === 0 || (divisions.length > 0 && fields.length === 0))
    throw conflict('Choose the divisions and fields to schedule first')
  // Who owns each field's venue: an owner's run passes over the bookings
  // of leagues that do not own it, and any other league's run may book
  // over another league's bookings where no free time is left.
  const roles = await venueRoles(
    db,
    fields.map(field => field.venueId),
    clock
  )
  const role: RunRole = {
    leagueId: request.leagueId,
    owners: new Map(
      fields.map(field => [field.id, roles.get(field.venueId)?.owners ?? []])
    ),
    ...(several && {
      users: new Map(
        fields.map(field => [
          field.id,
          [...usersOf.get(field.id)!].map(league => leagueIds[league])
        ])
      )
    }),
    ...runHolds(leagueIds, request.kinds != null)
  }
  const divisionIds = divisions.map(division => division.id)
  const inRun = new Set(divisionIds)
  const runTeams = new Set(
    divisions.flatMap(division => division.teams.map(team => team.id))
  )
  const ownTeams = await leagueTeamIds(db, leagueIds)
  // A build with practices replaces the games of every division of the run,
  // of one now set up for practices alone too, and counts only the others'.
  const replacesIn = new Set(
    request.kinds == null ? divisionIds : every.map(division => division.id)
  )
  const everyGame = await runGames(db, [...replacesIn])
  const games = everyGame.filter(
    game =>
      inRun.has(game.division_id ?? '') ||
      inRun.has(game.cross_division_id ?? '')
  )
  const listed = new Set(request.teamIds ?? [])
  const replaceGameIds =
    request.existing === 'replace'
      ? everyGame
          .filter(
            game =>
              upcoming(game, now) &&
              (game.cross_division_id == null ||
                (replacesIn.has(game.division_id ?? '') &&
                  replacesIn.has(game.cross_division_id))) &&
              ownTeams.has(game.home_team_id) &&
              ownTeams.has(game.away_team_id) &&
              (request.teamIds == null ||
                (listed.has(game.home_team_id) &&
                  listed.has(game.away_team_id)))
          )
          .map(game => game.id)
      : []
  const replaced = new Set(replaceGameIds)
  // A team's crossovers count toward its games though its group makes them
  // exhibitions: a game published as one, or between two divisions of a group.
  const groupOfTeam = new Map(
    groups.flatMap(group =>
      divisions
        .filter(division => group.divisionIds.includes(division.id))
        .flatMap(division =>
          division.teams.map(
            team =>
              [team.id, { group: group.id, division: division.id }] as const
          )
        )
    )
  )
  const counts = (game: GameRow): boolean => {
    const home = groupOfTeam.get(game.home_team_id)
    const away = groupOfTeam.get(game.away_team_id)
    return (
      !game.exhibition ||
      game.cross_division_id != null ||
      (home != null &&
        home.group === away?.group &&
        home.division !== away.division)
    )
  }
  const groupIn = new Map(
    groups.flatMap(group => group.divisionIds.map(id => [id, group] as const))
  )
  const teamsIn = new Map(
    divisions.map(
      ({ id, teams }) => [id, new Set(teams.map(team => team.id))] as const
    )
  )
  /**
   * A game under each division of the run that counts it: both of a game
   * between two, but for one of a group, which the engine reads as both's
   * while its two teams still play in the group, each in a division of its own.
   */
  const counted = (
    game: FixedGame,
    crossDivisionId: string | null
  ): FixedGame[] => {
    const divisionId = runDivisionOf(inRun, { ...game, crossDivisionId })!
    const group = groupIn.get(divisionId)
    const playsIn = (team: string): string | undefined =>
      [divisionId, ...(group?.divisionIds ?? [])].find(
        id => teamsIn.get(id)?.has(team) === true
      )
    const home = playsIn(game.homeTeamId)
    const away = playsIn(game.awayTeamId)
    return crossDivisionId == null ||
      crossDivisionId === divisionId ||
      !inRun.has(crossDivisionId) ||
      (group != null &&
        group === groupIn.get(crossDivisionId) &&
        home != null &&
        away != null &&
        home !== away)
      ? [{ ...game, divisionId }]
      : [game, { ...game, divisionId: crossDivisionId }]
  }
  const pending = await pendingSchedulerProposals(db, divisionIds, clock)
  const fixed: FixedGame[] = [
    ...games
      .filter(game => !replaced.has(game.id))
      .flatMap(game =>
        counted(
          {
            key: game.id,
            divisionId: game.division_id!,
            homeTeamId: game.home_team_id,
            awayTeamId: game.away_team_id,
            exhibition: !counts(game),
            fieldId: game.field_id,
            size: sizeOf(game.field_size),
            start: game.start_at.getTime(),
            end: endOf(game.start_at, game.end_at)
          },
          game.cross_division_id
        )
      ),
    ...pending.flatMap(({ crossDivisionId, ...game }) =>
      counted(game, crossDivisionId)
    ),
    ...(request.keep ?? []).map(game => ({
      key: `kept:${game.key}`,
      divisionId: game.divisionId,
      homeTeamId: game.homeTeamId,
      awayTeamId: game.awayTeamId,
      exhibition: game.exhibition,
      fieldId: game.fieldId,
      size: game.size,
      start: Date.parse(game.startAt),
      end: Date.parse(game.endAt)
    }))
  ]
  const fixedKeys = new Set(fixed.map(game => game.key))
  const fixedGameIds = new Set(
    games.filter(game => !replaced.has(game.id)).map(game => game.id)
  )
  const fieldIds = fields.map(field => field.id)
  const runFields = new Set(fieldIds)
  const required =
    request.required == null
      ? undefined
      : [
          ...request.required,
          ...games
            .filter(
              game => request.requireReplaced === true && replaced.has(game.id)
            )
            .map(game => ({
              key: `replaced:${game.id}`,
              divisionId: game.division_id!,
              homeTeamId: game.home_team_id,
              awayTeamId: game.away_team_id,
              exhibition: game.exhibition
            }))
        ]
  const { crossings, names } = await standingCrossings(db, {
    ...request.crossings,
    ...(request.requireReplaced === true &&
      Object.fromEntries(
        games.flatMap((game): Array<[string, CrossoverFiling]> => {
          const crossDivisionId = game.cross_division_id
          return crossDivisionId == null || !replaced.has(game.id)
            ? []
            : [
                [
                  `replaced:${game.id}`,
                  { crossDivisionId, countsInBoth: game.counts_in_both }
                ]
              ]
        })
      ))
  })
  const outside = [...names.keys()].filter(id => !inRun.has(id))
  const days = await filedDivisionDays(db, outside)
  const filedDivisions = Object.fromEntries(
    outside.map((id): [string, FiledDivision] => [
      id,
      { name: names.get(id)!, ...days.get(id) }
    ])
  )
  const teamIds = [
    ...new Set([
      ...runTeams,
      ...fixed.flatMap(game => [game.homeTeamId, game.awayTeamId]),
      ...(required ?? []).flatMap(game => [game.homeTeamId, game.awayTeamId])
    ])
  ]
  const avoidHeadCoachConflicts =
    request.avoidHeadCoachConflicts ??
    setups.every(setup => setup.avoidHeadCoachConflicts ?? true)
  const headCoaches = avoidHeadCoachConflicts
    ? await headCoachesOf(db, teamIds)
    : {}
  const busyTeams = new Set([...teamIds, ...Object.keys(headCoaches)])
  const query = {
    fieldIds,
    teamIds: [...busyTeams],
    from: new Date(now.getTime() - 8 * 86400000),
    keepScheduledFor: Object.keys(headCoaches)
  }
  const liveBookings = await occupancy(db, query, clock)
  const teamCalendar = await teamEventHolds(db, {
    ...query,
    ...(request.replacePracticeIds != null && {
      leaveOut: request.replacePracticeIds
    })
  })
  const weeklyGames = [
    ...liveBookings
      .filter(
        booking =>
          booking.managerOnly !== true &&
          booking.divisionId != null &&
          !replaced.has(booking.key)
      )
      .map(booking => ({
        divisionId: runDivisionOf(inRun, booking)!,
        fieldId: booking.fieldId,
        teamIds: [booking.homeTeamId, booking.awayTeamId],
        start: booking.start
      })),
    ...(request.keep ?? []).map(game => ({
      divisionId: game.divisionId,
      fieldId: game.fieldId,
      teamIds: [game.homeTeamId, game.awayTeamId],
      start: Date.parse(game.startAt)
    }))
  ]
  /** The division's number on each run field it can use, in tenths. */
  const ranksOf = (settings: ScheduleSettings): FieldRanks =>
    Object.fromEntries(
      Object.entries(
        effectiveRanks(
          settings.fieldRanks,
          usableFields(
            { settings },
            fields.map(field => ({
              id: field.id,
              sizes: field.sizes.map(asFieldSize),
              deleted: false
            })),
            'games'
          )
        )
      ).map(([fieldId, rank]) => [fieldId, rankTenths(rank)])
    )
  // Every active team of a division is a participant, flagged or not: the
  // Auto-Scheduler schedules no exhibition games, so it sends none to place.
  const engineDivisions = divisions.map(division => {
    const { exhibitionGames: _unsent, ...settings } = division.settings
    return {
      id: division.id,
      name: division.name,
      ...(several && { league: division.league }),
      settings: { ...settings, fieldRanks: ranksOf(division.settings) },
      participants: division.teams.map(team => team.id)
    }
  })
  const sharedAvailability: Record<string, Availability> = {}
  const engineFields = fields.map(field => {
    /** The field's times as a league of the run may schedule on it. */
    const timesOf = (league: number): Availability =>
      leagueAvailability(field.availability, restrictionOf(league, field.id), {
        owner: roles.get(field.venueId)?.keepers.has(leagueIds[league]) === true
      })
    if (restrictionOf(0, field.id) != null)
      sharedAvailability[field.id] = field.availability
    return {
      id: field.id,
      name: field.name,
      venueName: field.venueName,
      byVenue: field.byVenue,
      sizes: field.sizes.map(asFieldSize),
      availability: timesOf(0),
      ...(several && {
        availabilityByLeague: leagueIds.map((_id, league) =>
          usersOf.get(field.id)!.has(league) ? timesOf(league) : null
        )
      }),
      switchMinutes: field.switchMs / 60000
    }
  })
  const bookings: EngineBooking[] = liveBookings
    // A pending change to a counted game holds the time it proposes as
    // well as the game's own; the game itself is already counted.
    .filter(
      booking =>
        !replaced.has(booking.key) &&
        (!fixedKeys.has(booking.key) ||
          (booking.pending && fixedGameIds.has(booking.key)))
    )
    .map(booking => {
      const onField = booking.fieldId != null && runFields.has(booking.fieldId)
      const hold = onField
        ? runHold(role, booking.fieldId!, booking.leagueId)
        : 'hard'
      return {
        managerOnly: booking.managerOnly,
        key: fixedKeys.has(booking.key)
          ? `pending:${booking.key}`
          : booking.key,
        // An owner's run leaves another league's field hold out; its teams
        // and head coach stay held.
        fieldId: onField && hold !== 'none' ? booking.fieldId : null,
        ...(hold === 'soft' && { soft: true }),
        ...(booking.leagueId != null && { leagueId: booking.leagueId }),
        size: sizeOf(booking.size),
        teamIds: [booking.homeTeamId, booking.awayTeamId].filter(id =>
          busyTeams.has(id)
        ),
        start: booking.start,
        end: booking.end
      }
    })
    .filter(booking => booking.fieldId != null || booking.teamIds.length > 0)
  const practiceBookings = teamEventBookings(teamCalendar, runTeams, role)
  bookings.push(...practiceBookings)
  bookings.push(
    ...blackoutBookings(engineFields, engineDivisions),
    ...(request.avoid ?? [])
  )
  const engineTeams = new Set(teamIds)
  const named = [
    ...new Set([
      ...teamIds,
      ...every.flatMap(division => division.teams.map(team => team.id))
    ])
  ]
  const teams = await db
    .selectFrom('teams')
    .select(['id', 'name'])
    .where('id', 'in', named.length === 0 ? [''] : named)
    .orderBy('name')
    .orderBy('id')
    .execute()
  const snap: Snapshot = {
    avoidHeadCoachConflicts,
    ...(run != null && { run }),
    sharedAvailability,
    engine: {
      ...(several && { leagues: leagueIds }),
      ...(groups.length > 0 && {
        groups: groups.map(
          ({ id, name, divisionIds, interleagueGames }): EngineGroup => ({
            id,
            name,
            divisionIds,
            interleagueGames
          })
        )
      }),
      ...(Object.keys(headCoaches).length === 0 ? {} : { headCoaches }),
      divisions: engineDivisions,
      fields: engineFields,
      bookings,
      fixed,
      weeklyGames,
      teamNames: Object.fromEntries(
        teams
          .filter(team => engineTeams.has(team.id))
          .map(team => [team.id, team.name])
      ),
      ...(request.teamIds == null ? {} : { teamIds: request.teamIds }),
      ...(required == null ? {} : { required }),
      notBefore: now.getTime(),
      seed: 1
    },
    existing: request.existing,
    teamIds: request.teamIds,
    replaceGameIds,
    ...(request.kinds != null && {
      practices: true as const,
      replacePracticeIds: request.replacePracticeIds ?? []
    }),
    // A pending proposal's game takes the id it reserved once accepted.
    knownGameIds: [
      ...games.filter(game => upcoming(game, now)).map(game => game.id),
      ...pending.map(game => game.key)
    ],
    reschedules: request.reschedules,
    ...(Object.keys(crossings).length > 0 && { crossings }),
    ...(outside.length > 0 && { filedDivisions }),
    divisions: every.map(({ id, name, timezone, league, teams, settings }) => {
      const kind = request.kinds?.get(id)
      return {
        id,
        name,
        timezone,
        ...(request.kinds != null && {
          leagueId: leagueIds[league],
          playsGames: playsGames(id),
          practices: kind?.practices === true,
          teams: teams.map(team => team.id),
          startsOn: kind?.startsOn ?? settings.startsOn,
          gameMinutes: settings.gameMinutes,
          bufferMinutes: settings.bufferMinutes,
          fieldIds: settings.fieldIds ?? []
        })
      }
    }),
    fields: engineFields.map(field => ({
      id: field.id,
      name: field.name,
      venueName: field.venueName,
      byVenue: field.byVenue,
      sizes: field.sizes
    })),
    teams
  }
  Object.assign(snap.engine, withClosedDays(snap))
  if (request.keep != null && request.keep.length > 0) {
    const others = [
      ...liveBookings
        .filter(b => !replaced.has(b.key))
        .map(b => ({
          ...b,
          divisionId: runDivisionOf(inRun, b),
          leagueId: b.leagueId ?? null,
          teamIds: [b.homeTeamId, b.awayTeamId]
        })),
      ...practiceBookings.map(b => ({ ...b, divisionId: null })),
      ...request.keep.map(holdingOf)
    ]
    const context = ruleContext(snap, others, headCoaches, role)
    const checked = checkedOf(snap)
    const stale: Array<{ gameKey: string; problem: string }> = []
    for (const kept of request.keep) {
      const game = checked(kept)
      const zone =
        context.fields.get(game.fieldId)?.availability.timezone ?? 'UTC'
      const date = gameCalendarDay(kept.startAt, zone)
      const problem =
        game.start <= now.getTime()
          ? 'This game’s time has passed.'
          : ruleProblem(game, context)
      if (problem != null) {
        const home = snap.engine.teamNames[kept.homeTeamId] ?? kept.homeTeamId
        const away = snap.engine.teamNames[kept.awayTeamId] ?? kept.awayTeamId
        stale.push({
          gameKey: kept.key,
          problem: `${away} at ${home} on ${date}: ${problem}`
        })
      }
    }
    if (stale.length > 0)
      throw conflict(
        `${stale[0].problem} Reject the affected game and recalculate.`,
        { stale }
      )
  }
  return snap
}

/**
 * The input a device searches: the server's copy, with what the league's
 * admins may not read swapped for tokens that hold only within this
 * snapshot. Those are the run's league ids, other games' ids, teams outside the run's divisions and
 * games, other leagues' divisions, the user ids of Managers/Head Coaches, and
 * fields outside the run, which go, as does each booking's league. The
 * search needs only to tell them apart, and which bookings it may place
 * over (`soft`); validation and summaries use the server's copy.
 */
export function deviceInput(engine: EngineInput): EngineInput {
  const own = new Set<string>([
    ...engine.divisions.flatMap(division => division.participants),
    ...engine.fixed.flatMap(game => [game.homeTeamId, game.awayTeamId]),
    ...(engine.required ?? []).flatMap(game => [
      game.homeTeamId,
      game.awayTeamId
    ]),
    ...Object.keys(engine.teamNames)
  ])
  const tokens = (prefix: string): ((value: string) => string) => {
    const seen = new Map<string, string>()
    return value => {
      let token = seen.get(value)
      if (token == null) {
        token = `${prefix}${seen.size + 1}`
        seen.set(value, token)
      }
      return token
    }
  }
  const outside = tokens('team:')
  const team = (id: string): string => (own.has(id) ? id : outside(id))
  const coach = tokens('coach:')
  const busy = tokens('busy:')
  // Another league's divisions and fields appear only on its weekly games.
  const divisions = new Set(engine.divisions.map(each => each.id))
  const fields = new Set(engine.fields.map(each => each.id))
  const division = tokens('division:')
  const league = tokens('league:')
  const timesOf = (availability: Availability): Availability => {
    const times = { ...availability }
    delete times.timedBlackouts
    return times
  }
  return {
    ...engine,
    ...(engine.leagues != null && { leagues: engine.leagues.map(league) }),
    fields: engine.fields.map(field => ({
      ...field,
      availability: timesOf(field.availability),
      ...(field.availabilityByLeague != null && {
        availabilityByLeague: field.availabilityByLeague.map(times =>
          times == null ? null : timesOf(times)
        )
      })
    })),
    divisions: engine.divisions.map(division => {
      const settings = { ...division.settings }
      delete settings.timedBlackouts
      // Only the run's fields: the device knows no other.
      if (settings.fieldRanks != null)
        settings.fieldRanks = Object.fromEntries(
          Object.entries(settings.fieldRanks).filter(([id]) => fields.has(id))
        )
      return { ...division, settings }
    }),
    ...(engine.headCoaches == null
      ? {}
      : {
          headCoaches: Object.fromEntries(
            Object.entries(engine.headCoaches).map(([id, user]) => [
              team(id),
              coach(user)
            ])
          )
        }),
    // Whose booking it is stays here; the device needs only `soft`.
    bookings: engine.bookings.map(({ leagueId: _league, ...booking }) => ({
      ...booking,
      key: busy(booking.key),
      teamIds: booking.teamIds.map(team)
    })),
    ...(engine.weeklyGames == null
      ? {}
      : {
          weeklyGames: engine.weeklyGames.map(game => ({
            ...game,
            divisionId: divisions.has(game.divisionId)
              ? game.divisionId
              : division(game.divisionId),
            fieldId:
              game.fieldId != null && fields.has(game.fieldId)
                ? game.fieldId
                : null,
            teamIds: game.teamIds.map(team)
          }))
        })
  }
}
