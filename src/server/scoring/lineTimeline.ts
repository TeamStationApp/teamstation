import { isDeepStrictEqual } from 'node:util'

import { type Kysely, sql, type Transaction } from 'kysely'

import type { CurrentPlay, GumboPlay } from '../../common/gumboPlay'
import {
  type BoardLine,
  boardLineOf,
  boardLineOfPlays
} from '../../common/scoring/boardLine'
import { storedRecordOf } from '../../common/scoring/gumbo'
import { forPlayback } from '../../common/scoring/playbackTimes'
import type { SessionContext, StoredGame } from '../../common/scoring/session'
import type { Database } from '../db/database'
import { readSnapshot } from '../db/readSnapshot'
import { atBatInProgress } from '../events/atBatInProgress'
import { scopeStampOf } from '../users/nameBook'
import { isSpoken } from '../users/readerNames'
import { keptReplays, type Replay, wholeReplay } from './keptReplays'
import { resolveScoringGame } from './openRow'
import { contextOf } from './replayContext'

/**
 * A game's line score at every moment, from its events alone: the stored
 * plays and the play in progress, replayed one action at a time as the
 * board timeline replays them, and never the scoreboard log, the overrides
 * or the overlay settings. Each step is the line from its `at` until the
 * next. A game with no events has no steps, and so no box score.
 *
 * - Plays TeamStation scored: the line after each action, at that action's
 *   time, or its play's end (its start, for the play in progress) where the
 *   action has none.
 * - Plays imported before TeamStation scored any: the line of the plays
 *   ended so far, at each one's end, or its start where it has no end.
 */

export interface LineStep {
  /** Milliseconds, on the server's clock. */
  at: number
  line: BoardLine
}

export interface LineTimeline {
  /** `"<games.updated_at in µs>:<team names>"`: what every change moves. */
  version: string
  /** The game's team names, the rows the box score is labelled with. */
  teams: { away: string; home: string }
  steps: LineStep[]
}

/** The version a game's line timeline is cached under; undefined: no game. */
export async function lineTimelineVersion(
  db: Kysely<Database>,
  gameId: string
): Promise<string | undefined> {
  const row = await db
    .selectFrom('games')
    .innerJoin('teams as home', 'home.id', 'games.home_team_id')
    .innerJoin('teams as away', 'away.id', 'games.away_team_id')
    .select(
      sql<string>`(extract(epoch from games.updated_at) * 1000000)::bigint::text || ':' || left(md5(home.name || chr(10) || away.name), 16)`.as(
        'version'
      )
    )
    .where('games.id', '=', gameId)
    .executeTakeFirst()
  return row?.version
}

/**
 * Every step of a game's line score; undefined when there is no game. A read
 * inside a caller's transaction, which may see what nobody else can, and one
 * whose names go to a model replay the whole game and keep nothing of it.
 */
export async function computeLineTimeline(
  db: Kysely<Database>,
  gameId: string,
  log: (message: string) => void = () => undefined
): Promise<LineTimeline | undefined> {
  const read = await readSnapshot(
    db,
    async trx => await readLineTimeline(trx, gameId)
  )
  if (read == null) return undefined
  const timeline = replayLineTimeline(
    gameId,
    read,
    log,
    db.isTransaction || isSpoken()
      ? wholeReplay
      : keptReplays.replay(gameId, 'line')
  )
  stamps.set(timeline, read.stamp)
  return timeline
}

/**
 * The stamp of the rows each timeline was built from (`scopeStampOf`), kept
 * beside it so that no answer gains a field.
 */
const stamps = new WeakMap<LineTimeline, string>()

/** What a line timeline is replayed from, as one snapshot holds it. */
export interface LineTimelineRead {
  version: string
  /** The rows it was read from (`scopeStampOf`). */
  stamp: string
  game: { start_at: unknown; homeTeam: string; awayTeam: string }
  /** The stored plays, as they are stored. */
  plays: Array<{
    atBatIndex: number
    gumbo: unknown
    startTime: unknown
    endTime: unknown
  }>
  /** The same plays and the at-bat in progress, named. */
  stored: StoredGame
  /** Null when TeamStation scored nothing of the game. */
  context: SessionContext | null
}

/**
 * Everything a line timeline reads, on the snapshot given; undefined when
 * there is no such game. The replay it is for asks the database nothing.
 */
export async function readLineTimeline(
  trx: Transaction<Database>,
  gameId: string
): Promise<LineTimelineRead | undefined> {
  const version = await lineTimelineVersion(trx, gameId)
  if (version == null) return undefined
  const game = await trx
    .selectFrom('games')
    .innerJoin('teams as home', 'home.id', 'games.home_team_id')
    .innerJoin('teams as away', 'away.id', 'games.away_team_id')
    .select([
      'games.home_team_id',
      'games.away_team_id',
      atBatInProgress('games').as('currentPlay'),
      'games.start_at',
      'home.name as homeTeam',
      'away.name as awayTeam',
      scopeStampOf('games').as('stamp')
    ])
    .where('games.id', '=', gameId)
    .executeTakeFirst()
  if (game == null) return undefined
  const plays = await trx
    .selectFrom('events')
    .select(['atBatIndex', 'gumbo', 'startTime', 'endTime'])
    .where('gameId', '=', gameId)
    .orderBy('atBatIndex')
    .execute()
  const stored = await resolveScoringGame(
    trx,
    {
      plays: plays.map(row => row.gumbo as GumboPlay),
      currentPlay: game.currentPlay as CurrentPlay | null
    },
    { gameId }
  )
  const context =
    stored.plays.length === 0 && stored.currentPlay == null
      ? null
      : await contextOf(trx, gameId, game, stored)
  return { version, stamp: game.stamp, game, plays, stored, context }
}

/** Every step of a game's line score, from what `readLineTimeline` read. */
export function replayLineTimeline(
  gameId: string,
  read: LineTimelineRead,
  log: (message: string) => void = () => undefined,
  replay: Replay = wholeReplay
): LineTimeline {
  const { version, game, plays, stored, context } = read

  const lines: Array<{ at: number | undefined; line: BoardLine }> = []
  // The plays imported before TeamStation scored any.
  const firstScored = plays.findIndex(row => storedRecordOf(row.gumbo) != null)
  const imported = firstScored < 0 ? plays.length : firstScored
  for (let i = 0; i < imported; i++) {
    if (plays[i].atBatIndex === stored.currentPlay?.about.atBatIndex) continue
    lines.push({
      at: msOf(plays[i].endTime) ?? msOf(plays[i].startTime),
      line: boardLineOfPlays(stored.plays.slice(0, i + 1))
    })
  }
  const importedLine = lines.at(-1)?.line
  if (context != null) {
    const fallback = new Map<number, number | undefined>()
    for (const row of plays)
      fallback.set(row.atBatIndex, msOf(row.endTime ?? row.startTime))
    if (stored.currentPlay != null) {
      const about = stored.currentPlay.about as { startTime?: unknown }
      fallback.set(stored.currentPlay.about.atBatIndex, msOf(about.startTime))
    }
    // The row's own times are added here: no step of the replay holds them.
    const replayed = replay(
      {
        plays: stored.plays.map(forPlayback),
        currentPlay: forPlayback(stored.currentPlay)
      },
      context,
      importedLine,
      () =>
        (state, { time }) => ({
          at: msOf(time),
          line: boardLineOf(state, importedLine)
        })
    )
    for (const { atBatIndex, steps } of replayed.plays)
      for (const { at, line } of steps)
        lines.push({ at: at ?? fallback.get(atBatIndex), line })
    if (replayed.problems.length > 0)
      log(
        `line timeline: game ${gameId} replays only to ${replayed.problems[0].message}`
      )
  }

  // In the order applied, each at a time no earlier than the one before
  // (lines with no time of their own take their predecessor's, and those
  // before the first known time take it; a game with none takes its start),
  // and a step only where the line changes. Of lines at one instant, the
  // last stands.
  const steps: LineStep[] = []
  let previous =
    lines.find(one => one.at !== undefined)?.at ?? msOf(game.start_at) ?? 0
  for (const one of lines) {
    previous = Math.max(previous, one.at ?? previous)
    if (steps.at(-1)?.at === previous) steps.pop()
    if (isDeepStrictEqual(steps.at(-1)?.line, one.line)) continue
    steps.push({ at: previous, line: one.line })
  }
  return {
    version,
    teams: { away: game.awayTeam, home: game.homeTeam },
    steps
  }
}

/**
 * The steps a query asks for: the one in effect `at` an instant (none before
 * the first), or those in a window with the one already in effect at its
 * start, or all of them.
 */
export function lineStepsFor(
  steps: LineStep[],
  query: { at?: number; from?: number; to?: number }
): LineStep[] {
  if (query.at != null) {
    let found: LineStep | undefined
    for (const step of steps) {
      if (step.at > query.at) break
      found = step
    }
    return found == null ? [] : [found]
  }
  let first = 0
  if (query.from != null) {
    while (first < steps.length && steps[first].at <= query.from) first++
    first = Math.max(0, first - 1)
  }
  const shown: LineStep[] = []
  for (let i = first; i < steps.length; i++) {
    if (query.to != null && steps[i].at > query.to) break
    shown.push(steps[i])
  }
  return shown
}

/** The line timelines this worker has built, by game, under their versions. */
export function makeLineTimelineCache(
  size = 20,
  compute: typeof computeLineTimeline = computeLineTimeline
): {
  get: (
    db: Kysely<Database>,
    gameId: string,
    log?: (message: string) => void
  ) => Promise<LineTimeline | undefined>
  /** The timeline kept for a game, whatever has been written since. */
  kept: (gameId: string) => LineTimeline | undefined
} {
  const held = new Map<string, LineTimeline>()
  const building = new Map<string, Promise<LineTimeline | undefined>>()
  return {
    get: async (db, gameId, log) => {
      const version = await lineTimelineVersion(db, gameId)
      if (version == null) {
        held.delete(gameId)
        return undefined
      }
      let timeline = held.get(gameId)
      if (timeline?.version !== version) {
        const key = `${gameId} ${version}`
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

const workerCache = makeLineTimelineCache()

/** A game's line timeline, from this worker's cache when it is current. */
export async function lineTimeline(
  db: Kysely<Database>,
  gameId: string,
  log?: (message: string) => void
): Promise<LineTimeline | undefined> {
  return await workerCache.get(db, gameId, log)
}

/**
 * The line timeline this worker holds for a game, when it is the one the
 * snapshot `trx` gives: built from the rows of `stamp`, the snapshot's own
 * (`scopeStampOf`), and at its version. Neither moves with rules that are
 * not locked, so ask only for a game whose rules are.
 */
export async function heldLineTimeline(
  trx: Transaction<Database>,
  gameId: string,
  stamp: string
): Promise<LineTimeline | undefined> {
  const timeline = workerCache.kept(gameId)
  if (timeline == null || stamps.get(timeline) !== stamp) return undefined
  return timeline.version === (await lineTimelineVersion(trx, gameId))
    ? timeline
    : undefined
}

function msOf(value: unknown): number | undefined {
  if (value instanceof Date) return value.getTime()
  if (typeof value !== 'string') return undefined
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? undefined : ms
}
