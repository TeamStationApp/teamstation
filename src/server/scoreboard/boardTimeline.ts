import { isDeepStrictEqual } from 'node:util'

import { type Kysely, type Selectable, sql, type Transaction } from 'kysely'

import type { CurrentPlay, GumboPlay } from '../../common/gumboPlay'
import {
  composeScoreboard,
  type DashboardOverrides,
  type ExitReading,
  type GameScoreboard,
  nextExitReading,
  NO_OVERRIDES,
  type ScoreboardState,
  type SourceState
} from '../../common/scoreboard'
import {
  finishedPlateLine,
  type PlateRules,
  playCounter
} from '../../common/scoring/credits'
import { storedRecordOf } from '../../common/scoring/gumbo'
import { forPlayback } from '../../common/scoring/playbackTimes'
import { radarPacket } from '../../common/scoring/radarSpeeds'
import { scoreboardOfGame } from '../../common/scoring/scoreboardOf'
import type { SessionContext, StoredGame } from '../../common/scoring/session'
import type { GamePlay } from '../../common/scoring/state'
import type { NameOf } from '../../common/scoring/storedNames'
import type { Database, ScoreboardLogTable } from '../db/database'
import { readSnapshot } from '../db/readSnapshot'
import { atBatOf } from '../events/atBatInProgress'
import { keptReplays, type Replay, wholeReplay } from '../scoring/keptReplays'
import { namedScoringGame } from '../scoring/openRow'
import { contextOf } from '../scoring/replayContext'
import {
  keepScope,
  keptScope,
  scopeDigest,
  scopeStampOf,
  scopeUnder
} from '../users/nameBook'
import { isSpoken } from '../users/readerNames'

/**
 * A game's board at every moment, rebuilt from what Postgres keeps: the
 * stored plays, replayed one action at a time, and the scoreboard log.
 *
 * Each step is the board as drawn, every override applied, from its `at`
 * until the next step. It is composed by the same rule the live widget uses
 * (`composeScoreboard`), from three streams:
 *
 * - the game's own scoring: the board after each action, at that action's
 *   time. The game source counts as having reported at the time of the newest
 *   action, whatever that action changed, as each live post restamps it.
 *   Plays TeamStation did not score count as the game's scoring too, at each
 *   of their events' times (`importedBoards`);
 * - the score baseline: the score of the newest stored play, of any source,
 *   that had ended by then, or 0–0. The game's final score is never used, so
 *   it cannot appear before the plays that made it;
 * - the log: the publisher's slot and the overrides as each row left them.
 */

export interface BoardStep {
  /** Milliseconds, on the server's clock. */
  at: number
  state: ScoreboardState
}

export interface BoardTimeline {
  /**
   * `"<game update>:<newest log>:exit1:<late exits and resets>:<team names>:<account merges>:<names>"`,
   * including team names and the digest of the game's
   * players' names: what changes whenever anything the timeline reads does.
   */
  version: string
  steps: BoardStep[]
}

/**
 * Every step of a game's board; undefined when there is no such game. A read
 * inside a caller's transaction, which may see what nobody else can, and one
 * whose names go to a model replay the whole game and keep nothing of it.
 */
export async function computeBoardTimeline(
  db: Kysely<Database>,
  gameId: string,
  log: (message: string) => void = () => undefined
): Promise<BoardTimeline | undefined> {
  // One snapshot: the version and everything it stands for, read together, so
  // a timeline is never cached under a version newer or older than its data.
  const read = await readSnapshot(
    db,
    async trx => await readBoardTimeline(trx, gameId)
  )
  if (read == null) return undefined
  const timeline = replayBoardTimeline(
    gameId,
    read,
    log,
    db.isTransaction || isSpoken()
      ? wholeReplay
      : keptReplays.replay(gameId, 'board')
  )
  stamps.set(timeline, read.stamp)
  return timeline
}

/**
 * The stamp of the rows each timeline was built from (`scopeStampOf`), kept
 * beside it so that no answer gains a field.
 */
const stamps = new WeakMap<BoardTimeline, string>()

/** What a board timeline is replayed from, as one snapshot holds it. */
export interface BoardTimelineRead {
  version: string
  /** The rows it was read from (`scopeStampOf`). */
  stamp: string
  game: { start_at: unknown; homeTeam: string; awayTeam: string }
  /** The stored plays, named. */
  plays: Array<{
    atBatIndex: number
    gumbo: unknown
    startTime: unknown
    endTime: unknown
    awayScore: number | null
    homeScore: number | null
  }>
  stored: StoredGame
  /** Null when TeamStation scored nothing of the game. */
  context: SessionContext | null
  /** The scoreboard log, in time order. */
  rows: Array<
    Pick<
      Selectable<ScoreboardLogTable>,
      'at' | 'version' | 'publisher' | 'overrides' | 'cause' | 'radar'
    >
  >
  names: NameOf
}

/**
 * Everything a board timeline reads, on the snapshot given; undefined when
 * there is no such game. The replay it is for asks the database nothing.
 */
export async function readBoardTimeline(
  trx: Transaction<Database>,
  gameId: string
): Promise<BoardTimelineRead | undefined> {
  const parts = await versionParts(trx, gameId)
  if (parts == null) return undefined
  const game = await trx
    .selectFrom('games')
    .innerJoin('teams as home', 'home.id', 'games.home_team_id')
    .innerJoin('teams as away', 'away.id', 'games.away_team_id')
    .select([
      'games.home_team_id',
      'games.away_team_id',
      'games.start_at',
      'games.currentPlay',
      'games.pregame',
      'home.name as homeTeam',
      'away.name as awayTeam'
    ])
    .where('games.id', '=', gameId)
    .executeTakeFirst()
  if (game == null) return undefined
  const plays = await trx
    .selectFrom('events')
    .select([
      'atBatIndex',
      'gumbo',
      'startTime',
      'endTime',
      'awayScore',
      'homeScore'
    ])
    .where('gameId', '=', gameId)
    .orderBy('atBatIndex')
    .execute()
  const {
    game: stored,
    names: book,
    scope
  } = await namedScoringGame(
    trx,
    {
      plays: plays.map(row => row.gumbo as GumboPlay),
      // Before the first pitch, the pregame lineups, as `gameScopes`
      // reads them: the scope kept under the stamp is the one every
      // other reader of the game keeps.
      currentPlay: atBatOf(game, plays.length > 0) as CurrentPlay | null
    },
    { gameId }
  )
  // The board's version holds the names it is named with, and the scope
  // is kept under its stamp: the next check reads no play.
  keepScope(gameId, parts.stamp, scope)
  const version = versionOf(parts.base, book.digest)
  const context =
    stored.plays.length === 0 && stored.currentPlay == null
      ? null
      : await contextOf(trx, gameId, game, stored)
  const rows = await trx
    .selectFrom('scoreboard_log')
    .select(['at', 'version', 'publisher', 'overrides', 'cause', 'radar'])
    .where('game_id', '=', gameId)
    // A late pitch alone does not change the board. An explicit exit
    // reading always participates in the batter-row timeline.
    .where(
      sql<boolean>`(radar -> 'measurementOnly' is distinct from 'true'::jsonb or radar ? 'exitVelocity')`
    )
    .orderBy('at')
    .orderBy('version')
    .execute()
  return {
    version,
    stamp: parts.stamp,
    game,
    plays: plays.map((row, index) => ({
      ...row,
      gumbo: stored.plays[index]
    })),
    stored,
    context,
    rows,
    names: book.nameOf
  }
}

/** Every step of a game's board, from what `readBoardTimeline` read. */
export function replayBoardTimeline(
  gameId: string,
  read: BoardTimelineRead,
  log: (message: string) => void = () => undefined,
  replay: Replay = wholeReplay
): BoardTimeline {
  const { game, plays, stored, context, names } = read

  const scoring: Array<{ at: number; state: GameScoreboard }> = []
  // The plays imported before TeamStation scored any, at each of their
  // events' times.
  // A pinch hitter's strikeout is charged by the game's rules (strikes for
  // an out, whether a foul-out is a K), as the stats builder charges it; a
  // game with nothing scored is Baseball's.
  const imported = importedBoards(
    plays,
    names,
    stored.currentPlay?.about.atBatIndex,
    context?.rules.rules
  )
  if (context == null && imported.length > 0)
    scoring.push(...inOrder(imported, msOf(game.start_at) ?? 0))
  if (context != null) {
    // A play without action times puts all its actions at its end, or, for
    // the at-bat in progress, at its start. Those are the row's times, which
    // the play itself need not have, so no step of the replay holds them.
    const fallback = new Map<number, number | undefined>()
    for (const row of plays)
      fallback.set(row.atBatIndex, msOf(row.endTime ?? row.startTime))
    if (stored.currentPlay != null) {
      const about = stored.currentPlay.about as { startTime?: unknown }
      fallback.set(stored.currentPlay.about.atBatIndex, msOf(about.startTime))
    }
    // Plays imported before TeamStation took over the scoring come first.
    const boards: Array<{ at: number | undefined; state: GameScoreboard }> = [
      ...imported
    ]
    const replayed = replay(
      {
        plays: stored.plays.map(forPlayback),
        currentPlay: forPlayback(stored.currentPlay)
      },
      context,
      null,
      () => {
        const count = playCounter(context.rules.rules)
        return (state, { time }) => ({
          at: msOf(time),
          state: scoreboardOfGame(state, count)
        })
      }
    )
    for (const { atBatIndex, steps } of replayed.plays)
      for (const { at, state } of steps)
        boards.push({ at: at ?? fallback.get(atBatIndex), state })
    if (replayed.problems.length > 0) {
      log(
        `scoreboard timeline: game ${gameId} replays only to ${replayed.problems[0].message}`
      )
    }
    scoring.push(...inOrder(boards, msOf(game.start_at) ?? 0))
  }

  const ended = plays
    .map(row => ({
      at: msOf(row.endTime),
      away: row.awayScore,
      home: row.homeScore,
      index: row.atBatIndex
    }))
    .filter(
      (play): play is typeof play & { at: number } => play.at !== undefined
    )
    .sort((a, b) => (a.at === b.at ? a.index - b.index : a.at - b.at))

  const logged = read.rows.map(row => ({
    at: msOf(row.at) ?? 0,
    version: row.version,
    reset: row.cause === 'reset',
    measurementOnly:
      (row.radar as { measurementOnly?: boolean } | null)?.measurementOnly ===
      true,
    exitMph: radarPacket(row.radar)?.exitVelocity,
    publisher: (row.publisher ?? undefined) as SourceState | undefined,
    overrides: (row.overrides ?? NO_OVERRIDES) as DashboardOverrides
  }))

  const moments = [
    ...new Set([
      ...scoring.map(step => step.at),
      ...ended.map(play => play.at),
      ...logged.map(row => row.at)
    ])
  ].sort((a, b) => a - b)

  const steps: BoardStep[] = []
  let nextScoring = 0
  let nextEnded = 0
  let nextLogged = 0
  let gameSource: SourceState | undefined
  let awayScore: number | null = null
  let homeScore: number | null = null
  let row: (typeof logged)[number] | undefined
  // Live ran the writes in version order, each timed by its own worker's
  // clock: the reading after each write, folded in that order.
  const readingAfter = new Map<(typeof logged)[number], ExitReading>()
  let folded: ExitReading | undefined
  for (const entry of [...logged].sort((a, b) => a.version - b.version)) {
    if (entry.reset) folded = undefined
    if (entry.exitMph != null)
      folded = nextExitReading(folded, entry.exitMph, entry.at)
    if (folded != null) readingAfter.set(entry, folded)
  }
  let newest: (typeof logged)[number] | undefined
  for (const at of moments) {
    for (; nextScoring < scoring.length; nextScoring++) {
      const step = scoring[nextScoring]
      if (step.at > at) break
      gameSource = { state: step.state, receivedAt: step.at }
    }
    // A play that carries no score, such as a stolen base written without
    // it, keeps the score before it, as the game record's score does.
    for (; nextEnded < ended.length; nextEnded++) {
      const play = ended[nextEnded]
      if (play.at > at) break
      awayScore = play.away ?? awayScore
      homeScore = play.home ?? homeScore
    }
    for (; nextLogged < logged.length; nextLogged++) {
      const entry = logged[nextLogged]
      if (entry.at > at) break
      // Rows arrive in time order, but two workers racing can log the newer
      // write (the higher version) with the earlier time. The reading and
      // the board shown are those of the newest write so far, as live
      // showed them.
      if (newest == null || entry.version > newest.version) newest = entry
      if (
        !entry.measurementOnly &&
        (row == null || entry.version > row.version)
      )
        row = entry
    }
    const { final } = composeScoreboard({
      baseline: {
        homeTeam: game.homeTeam,
        awayTeam: game.awayTeam,
        homeScore,
        awayScore
      },
      game: gameSource,
      watcher: row?.publisher,
      overrides: row?.overrides ?? NO_OVERRIDES
    })
    const exitReading = newest == null ? undefined : readingAfter.get(newest)
    if (exitReading != null) final.exitReading = exitReading
    const last = steps.at(-1)
    if (last == null || !isDeepStrictEqual(last.state, final))
      steps.push({ at, state: final })
  }
  return { version: read.version, steps }
}

/**
 * What the database works out of a game's timeline version in one query:
 * the game's `updated_at`, which every play post moves (and which the game
 * source writes as its `sourceVersion`), the newest log row's version, the
 * count of resets and late exit readings, which are logged without a newer
 * version (read through `scoreboard_log_late_rows`, whose predicate this
 * repeats), and the two teams' names, which every step shows and which a rename or a
 * merge changes without touching the game, and the merge graph, which
 * invalidates cached player identities even when no new play follows a
 * merge; and, beside them, the stamp the game's scope is kept under
 * (`scopeStampOf`). Undefined for no game.
 */
export async function versionParts(
  db: Kysely<Database>,
  gameId: string
): Promise<{ base: string; stamp: string } | undefined> {
  return await db
    .selectFrom('games')
    .innerJoin('teams as home', 'home.id', 'games.home_team_id')
    .innerJoin('teams as away', 'away.id', 'games.away_team_id')
    .select([
      sql<string>`(extract(epoch from games.updated_at) * 1000000)::bigint::text || ':' || coalesce((select max(version) from scoreboard_log where game_id = games.id), 0)::text || ':exit1:' || (select count(*) from scoreboard_log where game_id = games.id and (cause = 'reset' or (radar @> '{"measurementOnly":true}'::jsonb and radar ? 'exitVelocity')))::text || ':' || left(md5(home.name || chr(10) || away.name), 16) || ':' || (select md5(coalesce(string_agg(id::text || ':' || merged_into::text, ',' order by id), '')) from users where merged_into is not null)`.as(
        'base'
      ),
      scopeStampOf('games').as('stamp')
    ])
    .where('games.id', '=', gameId)
    .executeTakeFirst()
}

/** A version from its parts and the digest of the game's names. */
export function versionOf(base: string, digest: string): string {
  return `${base}:${digest.slice(0, 16)}`
}

/**
 * The version, when the game's scope is kept under its stamp: the parts
 * and the names and formats of the kept scope, and no play. Otherwise only
 * the parts: something the board shows was written since it was built, and
 * the build reads it.
 */
async function checkedVersion(
  db: Kysely<Database>,
  gameId: string
): Promise<
  { base: string; stamp: string; version: string | undefined } | undefined
> {
  const parts = await versionParts(db, gameId)
  if (parts == null) return undefined
  const scope = keptScope(gameId, parts.stamp)
  return {
    ...parts,
    version:
      scope == null
        ? undefined
        : versionOf(parts.base, await scopeDigest(db, scope, gameId))
  }
}

/**
 * The version a game's timeline is cached under: `versionParts`, and the
 * digest of the game's names (`gameNames`), which moves with a rename or a
 * deletion of anyone the board can name, a batter before his first stored
 * play and a substitute who has not batted among them. Undefined for no
 * game.
 */
export async function timelineVersion(
  db: Kysely<Database>,
  gameId: string
): Promise<string | undefined> {
  const checked = await checkedVersion(db, gameId)
  if (checked == null) return undefined
  return (
    checked.version ??
    versionOf(
      checked.base,
      await scopeDigest(db, await scopeUnder(db, gameId, checked.stamp), gameId)
    )
  )
}

/**
 * The timelines one worker has built, under their versions, for the most
 * recently asked-for games. Many viewers of one game cost one replay per
 * change, and a recording watched long after its live board expired is
 * served from Postgres the same way.
 */
export interface BoardTimelineCache {
  get: (
    db: Kysely<Database>,
    gameId: string,
    log?: (message: string) => void
  ) => Promise<BoardTimeline | undefined>
  /** The timeline kept for a game, whatever has been written since. */
  kept: (gameId: string) => BoardTimeline | undefined
}

export function makeBoardTimelineCache(
  size = 20,
  compute: typeof computeBoardTimeline = computeBoardTimeline
): BoardTimelineCache {
  // A Map keeps insertion order: each use moves a game to the end, so the
  // first key is the game asked for least recently.
  const held = new Map<string, BoardTimeline>()
  // The builds under way, by game and the version they were started for. One
  // change notice reaches every viewer of a game at once, and they all ask
  // within the same moment: each waits on the one build rather than starting
  // its own. A build that fails is dropped, so the next ask tries again.
  const building = new Map<string, Promise<BoardTimeline | undefined>>()
  return {
    get: async (db, gameId, log) => {
      // A viewer's ask on a cached board reads the version and the names:
      // a game written since reads its plays once, in the build.
      const checked = await checkedVersion(db, gameId)
      if (checked == null) {
        held.delete(gameId)
        return undefined
      }
      const { version } = checked
      let timeline = held.get(gameId)
      if (version == null || timeline?.version !== version) {
        // A reader whose names go to a model never shares a public build.
        const key = `${gameId} ${version ?? `${checked.base} ${checked.stamp} ${isSpoken()}`}`
        let build = building.get(key)
        if (build == null) {
          build = compute(db, gameId, log).finally(() => {
            building.delete(key)
          })
          building.set(key, build)
        }
        timeline = await build
        if (timeline == null) {
          held.delete(gameId)
          return undefined
        }
      }
      held.delete(gameId)
      held.set(gameId, timeline)
      while (held.size > size) held.delete(held.keys().next().value!)
      return timeline
    },
    kept: gameId => held.get(gameId)
  }
}

const workerCache = makeBoardTimelineCache()

/** A game's board timeline, from this worker's cache when it is current. */
export async function boardTimeline(
  db: Kysely<Database>,
  gameId: string,
  log?: (message: string) => void
): Promise<BoardTimeline | undefined> {
  return await workerCache.get(db, gameId, log)
}

/**
 * The board timeline this worker holds for a game, when it is the one a
 * snapshot gives: at the snapshot's version, and built from the same rows
 * (`versionParts`' stamp). Neither moves with rules that are not locked, so
 * ask only for a game whose rules are.
 */
export function heldBoardTimeline(
  gameId: string,
  version: string,
  stamp: string
): BoardTimeline | undefined {
  const timeline = workerCache.kept(gameId)
  return timeline?.version === version && stamps.get(timeline) === stamp
    ? timeline
    : undefined
}

/**
 * The steps a window shows: every step inside it, and the one already in
 * effect at its start. Either end may be left open.
 */
export function stepsInWindow(
  steps: BoardStep[],
  from?: number,
  to?: number
): BoardStep[] {
  let first = 0
  if (from != null) {
    while (first < steps.length && steps[first].at <= from) first++
    first = Math.max(0, first - 1)
  }
  const shown: BoardStep[] = []
  for (let i = first; i < steps.length; i++) {
    if (to != null && steps[i].at > to) break
    shown.push(steps[i])
  }
  return shown
}

/**
 * The scoring boards in the order they were applied, each at a time no
 * earlier than the one before: an action whose time is unknown, or earlier
 * than its predecessor's, takes its predecessor's. Actions before the first
 * known time take that time, and a game with no time at all takes its start.
 */
function inOrder(
  boards: Array<{ at: number | undefined; state: GameScoreboard }>,
  startAt: number
): Array<{ at: number; state: GameScoreboard }> {
  let previous = boards.find(board => board.at !== undefined)?.at ?? startAt
  return boards.map(board => {
    previous = Math.max(previous, board.at ?? previous)
    return { at: previous, state: board.state }
  })
}

/** One of an imported play's events, as much of it as the board reads. */
interface ImportedEvent {
  startTime?: unknown
  isPitch?: unknown
  /** Who threw a pitch; who a pitching change brings in. */
  player?: unknown
  details?: { eventType?: unknown; awayScore?: unknown; homeScore?: unknown }
  count?: { balls?: unknown; strikes?: unknown; outs?: unknown }
  offense?: { first?: unknown; second?: unknown; third?: unknown }
}

/** What `finishedPlateLine` reads of a play's `source`. */
type PlateSource = Parameters<typeof finishedPlateLine>[0]['source']

/** Adds one finished play to the running hits and at-bats. */
function noteFinishedPlay(
  lines: Map<number, { hits: number; atBats: number }>,
  play: GumboPlay,
  rules: PlateRules | undefined
): void {
  const eventType = play.result?.eventType
  const batterId = play.matchup?.batter?.id
  if (typeof eventType !== 'string' || typeof batterId !== 'number') return
  const source = (play as { source?: PlateSource }).source
  const playEvents = (play as { playEvents?: GamePlay['playEvents'] })
    .playEvents
  const tallied = finishedPlateLine(
    {
      result: { eventType },
      source,
      matchup: { batter: { id: batterId } },
      playEvents
    },
    rules
  )
  if (tallied == null) return
  const line = lines.get(tallied.id) ?? { hits: 0, atBats: 0 }
  line.hits += tallied.hits
  line.atBats += tallied.atBats
  lines.set(tallied.id, line)
}

/** A play's `playEvents`, or none. */
function eventsOf(play: unknown): ImportedEvent[] {
  const events = (play as { playEvents?: unknown } | null)?.playEvents
  return Array.isArray(events) ? (events as ImportedEvent[]) : []
}

/**
 * The board after every event of the plays imported before TeamStation
 * scored any — the plays `replayPlays` rebuilds from their documents — each
 * at the time it was tapped: every pitch, steal, pickoff and ball in play
 * the play's `playEvents` carry, with the count, outs, runners and score
 * after it. A play with no events steps once, at its end, or at its start
 * when that is all it has, with the score and outs it left, and nobody on:
 * such a play lists only the runners who scored, not where the others stood.
 * Something with no time of its own has no board of its own: an untimed
 * event inside a play is left to the next one that has a time, and only a
 * play's last event falls back to the play's own time.
 *
 * Each pitch counts for the pitcher who threw it, and the pitcher on the
 * mound follows each pitch and each pitching change. After a play's last
 * event the next play's batter is up at 0–0. When the next play is in
 * another half — a third out, or a half ended short of one — the board
 * turns to that half with nobody on, its first batter and the pitcher that
 * side last had. The game's last play keeps its own half, and a play in no
 * inning, such as a score correction, moves only the score.
 *
 * A batter's hits and at-bats count a pinch hitter's strikeout by the
 * game's `rules` (Baseball's when not given) as the box score does: one
 * strike short of `strikesForOut`, and only when it counts as a K, so a
 * foul-out the rules count as no strikeout stays the pinch hitter's.
 */
export function importedBoards(
  plays: Array<{
    atBatIndex: number
    gumbo: unknown
    startTime: unknown
    endTime: unknown
  }>,
  names: NameOf | ReadonlyMap<number, string>,
  reopened: number | undefined,
  rules?: PlateRules
): Array<{ at: number | undefined; state: GameScoreboard }> {
  const boards: Array<{ at: number | undefined; state: GameScoreboard }> = []
  /** Completed hits and at-bats in this game, by batter. */
  const lines = new Map<number, { hits: number; atBats: number }>()
  const plateOf = (
    id: number | null
  ): { batterNumHits: number; batterAtBats: number } => {
    const line = id == null ? undefined : lines.get(id)
    return {
      batterNumHits: line?.hits ?? 0,
      batterAtBats: line?.atBats ?? 0
    }
  }
  const firstLogged = plays.findIndex(row => storedRecordOf(row.gumbo) != null)
  const last = firstLogged < 0 ? plays.length : firstLogged
  const pitches = new Map<number, number>()
  /** The pitcher each side last had on the mound. */
  const mounds = new Map<'top' | 'bottom', number | null>()
  const name = (id: number | null): string =>
    id == null
      ? ''
      : ((typeof names === 'function' ? names(id) : names.get(id)) ?? '')
  let away = 0
  let home = 0
  let outs = 0
  let halfKey = ''
  for (let i = 0; i < last; i++) {
    const row = plays[i]
    if (row.atBatIndex === reopened) continue
    const play = row.gumbo as GumboPlay
    if (play.about.inning == null) {
      // A play in no inning, such as a score correction, moves the score
      // and nothing else.
      away = countOf(play.result.awayScore) ?? away
      home = countOf(play.result.homeScore) ?? home
      const at = msOf(row.endTime) ?? msOf(row.startTime)
      const previous = boards.at(-1)
      if (at != null && previous != null)
        boards.push({
          at,
          state: { ...previous.state, awayScore: away, homeScore: home }
        })
      continue
    }
    const inning = play.about.inning
    const half = halfOf(play)
    // The next play in an inning, if any: the one the board turns to.
    const next = plays
      .slice(i + 1)
      .map(item => item.gumbo as GumboPlay)
      .find(item => item.about.inning != null)
    const turns =
      next != null &&
      `${next.about.inning ?? 1} ${halfOf(next)}` !== `${inning} ${half}`
    const batterId = refId(play.matchup?.batter)
    let mound = mounds.get(half) ?? refId(play.matchup?.pitcher)
    const tapped = msOf(row.endTime) ?? msOf(row.startTime)
    if (`${inning} ${half}` !== halfKey) outs = 0
    halfKey = `${inning} ${half}`
    const board = (
      at: number | undefined,
      situation: { balls: number; strikes: number; outs: number },
      bases: [boolean, boolean, boolean],
      ended: boolean
    ): void => {
      // A board with no time is not placed at a neighbour's: what it left
      // carries on to the next board that has one. A finished plate
      // appearance counts before that, so the board after the last event
      // shows it.
      if (ended) noteFinishedPlay(lines, play, rules)
      if (at == null) return
      if (next != null && ((ended && turns) || situation.outs >= 3)) {
        const nextHalf = halfOf(next)
        const pitcher = mounds.get(nextHalf) ?? refId(next.matchup?.pitcher)
        const up = refId(next.matchup?.batter)
        boards.push({
          at,
          state: {
            inGame: true,
            balls: 0,
            strikes: 0,
            outs: 0,
            base1: false,
            base2: false,
            base3: false,
            inning: next.about.inning ?? inning,
            half: nextHalf,
            awayScore: away,
            homeScore: home,
            batterName: name(up),
            ...plateOf(up),
            pitcherName: name(pitcher),
            numPitches: pitcher == null ? 0 : (pitches.get(pitcher) ?? 0)
          }
        })
        return
      }
      const batter =
        ended && next != null ? refId(next.matchup?.batter) : batterId
      boards.push({
        at,
        state: {
          inGame: true,
          balls: ended ? 0 : situation.balls,
          strikes: ended ? 0 : situation.strikes,
          outs: situation.outs,
          base1: bases[0],
          base2: bases[1],
          base3: bases[2],
          inning,
          half,
          awayScore: away,
          homeScore: home,
          batterName: name(batter),
          ...plateOf(batter),
          pitcherName: name(mound),
          numPitches: mound == null ? 0 : (pitches.get(mound) ?? 0)
        }
      })
    }
    const events = eventsOf(play)
    events.forEach((event, j) => {
      const ended = j === events.length - 1
      const who = refId(event.player)
      if (event.details?.eventType === 'pitching_substitution' && who != null)
        mound = who
      if (event.isPitch === true) {
        const thrower = who ?? mound
        if (thrower != null) {
          pitches.set(thrower, (pitches.get(thrower) ?? 0) + 1)
          mound = thrower
        }
      }
      away =
        countOf(event.details?.awayScore) ??
        (ended ? countOf(play.result.awayScore) : undefined) ??
        away
      home =
        countOf(event.details?.homeScore) ??
        (ended ? countOf(play.result.homeScore) : undefined) ??
        home
      outs = countOf(event.count?.outs) ?? outs
      board(
        ended ? (msOf(event.startTime) ?? tapped) : msOf(event.startTime),
        {
          balls: countOf(event.count?.balls) ?? 0,
          strikes: countOf(event.count?.strikes) ?? 0,
          outs
        },
        [
          event.offense?.first != null,
          event.offense?.second != null,
          event.offense?.third != null
        ],
        ended
      )
    })
    if (events.length === 0) {
      away = countOf(play.result.awayScore) ?? away
      home = countOf(play.result.homeScore) ?? home
      outs = countOf(play.count?.outs) ?? outs
      board(tapped, { balls: 0, strikes: 0, outs }, [false, false, false], true)
    }
    mounds.set(half, mound)
  }
  return boards
}

/** A play's half: top unless it says bottom. */
function halfOf(play: GumboPlay): 'top' | 'bottom' {
  return play.about.halfInning === 'bottom' ? 'bottom' : 'top'
}

/** A whole number of balls, strikes, outs or runs, or undefined. */
function countOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
    ? value
    : undefined
}

/** The user id a play names somebody by, or null. */
function refId(ref: unknown): number | null {
  const id = (ref as { id?: unknown } | null | undefined)?.id
  return typeof id === 'number' ? id : null
}

function msOf(value: unknown): number | undefined {
  if (value instanceof Date) return value.getTime()
  if (typeof value !== 'string') return undefined
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? undefined : ms
}
