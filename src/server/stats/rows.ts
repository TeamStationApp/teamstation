import { type Kysely, type RawBuilder, sql, type SqlBool } from 'kysely'

import { isPresetId, PRESETS } from '../../common/gameRules/presets'
import { asStatExtras } from '../../common/statExtras'
import {
  BASEBALL_STAT_FLAGS,
  type StatFlags,
  statFlagsOf,
  unionStatFlags
} from '../../common/statFlags'
import {
  crossDivisionScope,
  visibleGamesWhere,
  type VisibleScopes
} from '../access'
import { survivorsOf } from '../admin/people'
import { anyOf } from '../db/anyOf'
import type { Database } from '../db/database'
import { exhibitionSql } from '../games/officialResult'
import { withdrawnKey, withdrawnPlayers } from '../games/withdrawn'
import {
  countedDivision,
  elsewhereDivisions,
  listedInDivision,
  ofCounted,
  statDivisionJoin,
  statDivisionOn
} from '../seasons/crossDivision'
import { DEFAULT_ERA_INNINGS, type GameStatRule, type StatRow } from '../stats'

/**
 * The stored stat lines, for whatever a screen is asking about.
 *
 * Every figure the app shows is a sum of these rows, so this is the one place
 * that fetches them and every screen asks the same question with a different
 * filter: one game for a box score, a team and a division for a team's table, a
 * player for their own page.
 */
export interface StatRowFilter {
  gameId?: string
  /** Bound historical aggregates to the caller’s currently visible games. */
  visibleGames?: VisibleScopes
  userId?: string
  /** Every id one person has had — see `admin/people.ts`. */
  userIds?: string[]
  teamId?: string
  /**
   * The lines that count in this division (`statDivision`). With `teamId`,
   * also that team's lines from games filed in it.
   */
  divisionId?: string
  /** The calendar year the game was played in. */
  year?: number
  /** False leaves out exhibition games; omitted keeps them. */
  includeExhibitions?: boolean
  /** Games played by this moment, for a division-to-date average. */
  playedBy?: Date
  /** Any game either of these teams played, for a one-off with no division. */
  teamIds?: string[]
  /**
   * The caller reads no row's division (a sum by person): each row then names
   * its game's division, and the divisions lines count in are not read. Not
   * with `divisionId`, which filters by them.
   */
  noCountedDivision?: boolean
  /** Games against a team of this division, as the game was locked. */
  opponentDivisionId?: string
  /** Games against a team of a division of this class, as locked. */
  opponentDivisionClass?: string
}

/** What a player's page narrows its figures and highlights to. */
export interface PlayerFilter {
  divisionId?: string
  teamId?: string
  /** The calendar year the game was played in. */
  year?: number
  opponentDivisionId?: string
  opponentDivisionClass?: string
}

/**
 * The division, team and year a player's page asked for, read from the query
 * the same way for their stats and their highlights. An empty value, and a
 * year that is not four digits, is not a filter.
 */
export function playerFilterOf(query: Record<string, unknown>): PlayerFilter {
  const {
    divisionId,
    teamId,
    year,
    opponentDivisionId,
    opponentDivisionClass
  } = query
  return {
    ...(typeof divisionId === 'string' && divisionId !== ''
      ? { divisionId }
      : {}),
    ...(typeof teamId === 'string' && teamId !== '' ? { teamId } : {}),
    ...(typeof year === 'string' && /^\d{4}$/.test(year)
      ? { year: Number(year) }
      : {}),
    ...(typeof opponentDivisionId === 'string' && opponentDivisionId !== ''
      ? { opponentDivisionId }
      : {}),
    ...(typeof opponentDivisionClass === 'string' &&
    opponentDivisionClass !== ''
      ? { opponentDivisionClass }
      : {})
  }
}

export interface StatRowWithGame extends StatRow {
  gameId: string
  /**
   * The division the line counts in (`statDivision`): its team's, which is
   * not always the one its game is filed in.
   */
  divisionId: string | null
  /** The division the game is filed in. */
  gameDivisionId: string | null
  /** The visitors' division, of a game that counts in both. */
  crossDivisionId: string | null
  startAt: Date | string | null
  /** The name and year of the division the line counts in. */
  divisionName: string | null
  divisionYear: number | null
  teamName: string | null
  /** The caller shortens these; a whole name never leaves a route. */
  firstName: string | null
  lastName: string | null
  displayName: string
  /** The game's id for the person whose line it is. */
  gumboId: number
  opponentDivisionId: string | null
  opponentDivisionClass: string | null
  opponentDivisionName: string | null
}

/** The other side's division as the game was locked (M6's snapshot). */
const opponentDivisionId = sql<string | null>`case
  when game_player_stats.team_id = games.home_team_id
    then games.away_division_id
  else games.home_division_id
end`

const opponentDivisionClass = sql<string | null>`case
  when game_player_stats.team_id = games.home_team_id
    then games.away_division_class
  else games.home_division_class
end`

export async function statRows(
  db: Kysely<Database>,
  filter: StatRowFilter
): Promise<StatRowWithGame[]> {
  const lineTeam = sql.ref('game_player_stats.team_id')
  const lineDivision = countedDivision('line_member', lineTeam)
  // Not null wherever there is a row: the division the line counts in.
  const ofLine = <T>(column: 'name' | 'year'): RawBuilder<T | null> => {
    const filed = sql.ref(`divisions.${column}`)
    return ofCounted<T | null>(lineTeam, {
      filed,
      cross: sql.ref(`line_cross.${column}`),
      own: sql`coalesce(${sql.ref(`line_member.${column}`)}, ${filed})`
    })
  }
  const people =
    filter.userIds ?? (filter.userId == null ? null : [filter.userId])
  // The set is narrowed to the teams the read can meet: a person's read the
  // teams they have lines for; a read of some teams' games (`teamIds`, any
  // game either played) every team of those games; one game's read its two
  // teams.
  const teamIds = filter.teamIds
  const gameId = filter.gameId
  const elsewhere =
    filter.noCountedDivision === true
      ? []
      : await elsewhereDivisions(db, {
          divisionId: filter.divisionId,
          gameId,
          teamId: filter.teamId,
          teamsOf:
            people != null
              ? sql`select distinct person_line.team_id from game_player_stats person_line
            join gumbo_ids person_gumbo on person_gumbo.gumbo_id = person_line.gumbo_id
           where person_gumbo.user_id = any(${people}::text[])
             and person_line.team_id is not null`
              : teamIds != null
                ? sql`select team_game.home_team_id from games team_game
               where team_game.home_team_id = any(${teamIds}::text[])
                  or team_game.away_team_id = any(${teamIds}::text[])
              union
              select team_game.away_team_id from games team_game
               where team_game.home_team_id = any(${teamIds}::text[])
                  or team_game.away_team_id = any(${teamIds}::text[])`
                : gameId != null
                  ? sql`select unnest(array[one_game.home_team_id, one_game.away_team_id])
                from games one_game where one_game.id = ${gameId}`
                  : null
        })
  let query = db
    .selectFrom('game_player_stats')
    .innerJoin('games', 'games.id', 'game_player_stats.game_id')
    .innerJoin('gumbo_ids', 'gumbo_ids.gumbo_id', 'game_player_stats.gumbo_id')
    .innerJoin('users', 'users.id', 'gumbo_ids.user_id')
    // The game's own division and league, for the innings its ERA divides
    // by: the game was played under them.
    .leftJoin('divisions', 'divisions.id', 'games.division_id')
    .leftJoin('leagues', 'leagues.id', 'divisions.league_id')
    // The division the line counts in (`statDivisionJoin`), worked out once
    // for the read.
    .leftJoin(statDivisionJoin(elsewhere, 'line_member'), join =>
      join.on(statDivisionOn('line_member', lineTeam))
    )
    .leftJoin(
      'divisions as line_cross',
      'line_cross.id',
      'games.cross_division_id'
    )
    .leftJoin('teams', 'teams.id', 'game_player_stats.team_id')
    .leftJoin('divisions as opponent_divisions', join =>
      join.on('opponent_divisions.id', '=', opponentDivisionId)
    )
    .select([
      'game_player_stats.extra as extra',
      'game_player_stats.game_id as gameId',
      'game_player_stats.gumbo_id as gumboId',
      'gumbo_ids.user_id as userId',
      'game_player_stats.team_id as teamId',
      'game_player_stats.pa as pa',
      'game_player_stats.ab as ab',
      'game_player_stats.h as h',
      'game_player_stats.singles as singles',
      'game_player_stats.doubles as doubles',
      'game_player_stats.triples as triples',
      'game_player_stats.hr as hr',
      'game_player_stats.bb as bb',
      'game_player_stats.k as k',
      'game_player_stats.r as r',
      'game_player_stats.rbi as rbi',
      'game_player_stats.hbp as hbp',
      'game_player_stats.ci as ci',
      'game_player_stats.sf as sf',
      'game_player_stats.sh as sh',
      'game_player_stats.sb as sb',
      'game_player_stats.cs as cs',
      'game_player_stats.pitch_bf as pitchBf',
      'game_player_stats.pitch_outs as pitchOuts',
      'game_player_stats.pitch_h as pitchH',
      'game_player_stats.pitch_hr as pitchHr',
      'game_player_stats.pitch_bb as pitchBb',
      'game_player_stats.pitch_hbp as pitchHbp',
      'game_player_stats.pitch_k as pitchK',
      'game_player_stats.pitch_r as pitchR',
      'game_player_stats.pitch_er as pitchEr',
      lineDivision.as('divisionId'),
      'games.division_id as gameDivisionId',
      crossDivisionScope.as('crossDivisionId'),
      'games.start_at as startAt',
      ofLine<string>('name').as('divisionName'),
      ofLine<number>('year').as('divisionYear'),
      'teams.name as teamName',
      'users.first_name as firstName',
      'users.last_name as lastName',
      'users.display_name as displayName',
      sql<number>`coalesce(divisions.era_innings, leagues.era_innings, ${DEFAULT_ERA_INNINGS})`.as(
        'eraInnings'
      ),
      opponentDivisionId.as('opponentDivisionId'),
      opponentDivisionClass.as('opponentDivisionClass'),
      'opponent_divisions.name as opponentDivisionName'
    ])

  if (filter.visibleGames != null) {
    const allowed = visibleGamesWhere(filter.visibleGames)
    if (allowed != null) query = query.where(allowed)
  }
  if (filter.includeExhibitions === false)
    // An exhibition is one flagged so or locked under rules that say so.
    query = query.where(sql<SqlBool>`not (${exhibitionSql})`)
  if (filter.gameId != null) {
    query = query.where('game_player_stats.game_id', '=', filter.gameId)
  }
  if (filter.userId != null) {
    query = query.where('gumbo_ids.user_id', '=', filter.userId)
  }
  if (filter.userIds != null) {
    // An empty list is nobody, and `in ()` is not valid SQL.
    if (filter.userIds.length === 0) return []
    query = query.where('gumbo_ids.user_id', 'in', filter.userIds)
  }
  if (filter.teamId != null) {
    query = query.where('game_player_stats.team_id', '=', filter.teamId)
  }
  if (filter.divisionId != null) {
    const divisionId = filter.divisionId
    // The games the division can count, by indexed columns; then the lines
    // that count in it. A filter that also names a team keeps that team's
    // lines from games filed in the division, as it did before a game
    // counted in each team's own division: a box score hands its game's
    // division to a player's page with the team.
    query = query
      .where(await listedInDivision(db, divisionId))
      .where(
        filter.teamId == null
          ? sql<SqlBool>`${lineDivision} = ${divisionId}`
          : sql<SqlBool>`(${lineDivision} = ${divisionId} or games.division_id = ${divisionId})`
      )
  }
  if (filter.year != null) {
    query = query
      .where('games.start_at', '>=', new Date(Date.UTC(filter.year, 0, 1)))
      .where('games.start_at', '<', new Date(Date.UTC(filter.year + 1, 0, 1)))
  }
  if (filter.opponentDivisionId != null) {
    query = query.where(opponentDivisionId, '=', filter.opponentDivisionId)
  }
  if (filter.opponentDivisionClass != null) {
    query = query.where(
      opponentDivisionClass,
      '=',
      filter.opponentDivisionClass
    )
  }
  if (filter.playedBy != null) {
    query = query.where('games.start_at', '<=', filter.playedBy)
  }
  if (filter.teamIds != null) {
    const teamIds = filter.teamIds
    query = query.where(eb =>
      eb.or([
        eb('games.home_team_id', 'in', teamIds),
        eb('games.away_team_id', 'in', teamIds)
      ])
    )
  }

  const rows = await query.execute()

  // Whoever each row's id has since become. A person merged from two rows is
  // one line in a team's table and one average in a box score, not two, and
  // this is the one place that has to know it.
  const survivors = await survivorsOf(
    db,
    rows.map(row => row.userId)
  )
  // And their name with it. A row written under a row that has since closed
  // still joins the closed row's name, and a screen names a person by
  // whichever of their rows it reads first, so a child once imported as
  // `Unknown player`, and later merged into their own row, was listed under
  // that name.
  const merged = [
    ...new Set(
      rows
        .map(row => survivors.get(row.userId) ?? row.userId)
        .filter((id, at) => id !== rows[at].userId)
    )
  ]
  const names = new Map(
    merged.length === 0
      ? []
      : (
          await db
            .selectFrom('users')
            .select([
              'id',
              'first_name as firstName',
              'last_name as lastName',
              'display_name as displayName'
            ])
            .where('id', '=', anyOf(merged))
            .execute()
        ).map(user => [user.id, user])
  )
  // A person whose part in a game was withdrawn: the game keeps the line,
  // under the placeholder name and a key of its own, and their own record
  // (asked by `userId` or `userIds`) leaves it out.
  const gone = await withdrawnPlayers(
    db,
    rows.map(row => row.gameId)
  )
  // As they were rejected, and as they are now: they may have merged since.
  const current = await survivorsOf(
    db,
    gone.map(row => row.userId)
  )
  const withdrawn = new Map(
    gone.flatMap(row => [
      [`${row.gameId} ${row.userId}`, row],
      [`${row.gameId} ${current.get(row.userId)}`, row]
    ])
  )
  const own = filter.userId != null || filter.userIds != null
  return rows.flatMap(row => {
    const userId = survivors.get(row.userId) ?? row.userId
    const held =
      withdrawn.get(`${row.gameId} ${userId}`) ??
      withdrawn.get(`${row.gameId} ${row.userId}`)
    // Only the line for the team the add was to: a part they played for the
    // other team in the same game stays theirs.
    const line = held?.teamId === row.teamId ? held : undefined
    if (line != null) {
      if (own) return []
      return [
        {
          ...row,
          extra: row.extra == null ? null : asStatExtras(row.extra),
          userId: withdrawnKey(line.requestId, row.gameId),
          firstName: line.label,
          lastName: '',
          displayName: line.label
        }
      ]
    }
    const name = names.get(userId)
    return [
      {
        ...row,
        ...(name == null
          ? {}
          : {
              firstName: name.firstName,
              lastName: name.lastName,
              displayName: name.displayName
            }),
        extra: row.extra == null ? null : asStatExtras(row.extra),
        userId
      }
    ]
  })
}

/** What `gameStatRules` reads about the games a stats answer covers. */
export interface GameStatRules {
  byGame: Map<string, GameStatRule>
  /** The union over every game asked about. */
  statFlags: StatFlags
  /** The union over the rule sets that hold one of `ids`; Baseball's for none. */
  flagsOf: (ids: Iterable<string>) => StatFlags
}

const lockedEraInnings = (raw: unknown): number | null =>
  typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 ? raw : null

/**
 * The locked rules a stats answer needs, for its games: each game's ERA
 * basis, MBA and classification, and the stat flags. Two queries on the
 * games' key, run together, whatever the count; the flags are read once per distinct rule
 * set, never once a game or a row. A game never locked reads as Baseball.
 */
export async function gameStatRules(
  db: Kysely<Database>,
  gameIds: Iterable<string>
): Promise<GameStatRules> {
  const ids = [...new Set(gameIds)]
  if (ids.length === 0)
    return {
      byGame: new Map(),
      statFlags: { ...BASEBALL_STAT_FLAGS },
      flagsOf: () => ({ ...BASEBALL_STAT_FLAGS })
    }
  // The two reads need nothing of each other's, so they go out together.
  const [games, sets] = await Promise.all([
    db
      .selectFrom('games')
      .select([
        'id',
        sql`games.locked_rules->'rules'->'eraInnings'`.as('eraInnings'),
        sql`games.locked_rules->'rules'->'mba'`.as('mba'),
        sql<string | null>`games.locked_rules->>'presetId'`.as('presetId')
      ])
      .where('id', '=', anyOf(ids))
      .execute(),
    db
      .selectFrom('games')
      .select([
        sql`games.locked_rules->'rules'`.as('rules'),
        sql`games.locked_rules->'homeRunLimit'`.as('limits'),
        sql<string[]>`array_agg(games.id)`.as('gameIds')
      ])
      .where('id', '=', anyOf(ids))
      .groupBy(sql`1, 2`)
      .execute()
  ])
  const byGame = new Map<string, GameStatRule>(
    games.map(game => [
      game.id,
      {
        eraInnings: lockedEraInnings(game.eraInnings),
        mba: game.mba === true,
        classed:
          isPresetId(game.presetId) &&
          PRESETS[game.presetId].classification != null
      }
    ])
  )
  const flagged = sets.map(set => ({
    flags:
      set.rules == null
        ? { ...BASEBALL_STAT_FLAGS }
        : statFlagsOf(set.rules, set.limits ?? undefined),
    gameIds: set.gameIds
  }))
  return {
    byGame,
    statFlags: unionStatFlags(flagged.map(set => set.flags)),
    flagsOf: (asked: Iterable<string>) => {
      const wanted = new Set(asked)
      return unionStatFlags(
        flagged
          .filter(set => set.gameIds.some(id => wanted.has(id)))
          .map(set => set.flags)
      )
    }
  }
}

/** A game's Team lines, as the stats builder stored them. */
export interface TeamStatRow {
  teamId: string
  r: number
  er: number
  autoOuts: number
}

export async function teamStatRows(
  db: Kysely<Database>,
  gameId: string
): Promise<TeamStatRow[]> {
  const rows = await db
    .selectFrom('game_team_stats')
    .select(['team_id', 'pitch_r', 'pitch_er', 'extra'])
    .where('game_id', '=', gameId)
    .orderBy('team_id')
    .execute()
  return rows.map(row => {
    const extra = row.extra as { autoOuts?: unknown } | null
    const autoOuts = extra?.autoOuts
    return {
      teamId: row.team_id,
      r: row.pitch_r,
      er: row.pitch_er,
      autoOuts:
        typeof autoOuts === 'number' && Number.isSafeInteger(autoOuts)
          ? autoOuts
          : 0
    }
  })
}

/**
 * What a game's box score reads of its stats, all at once, since none waits
 * on another: its stat rows, its rules and its Team lines.
 */
export async function boxScoreStatReads(
  db: Kysely<Database>,
  gameId: string
): Promise<[StatRowWithGame[], GameStatRules, TeamStatRow[]]> {
  return await Promise.all([
    statRows(db, { gameId }),
    gameStatRules(db, [gameId]),
    teamStatRows(db, gameId)
  ])
}
