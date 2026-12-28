import type { Kysely, Transaction } from 'kysely'

import { notFound } from '../../common/errors'
import {
  type GameStatistics,
  type StatisticsQuery,
  statisticsWindow
} from '../../common/gameStatistics'
import type { CurrentPlay, GumboPlay } from '../../common/gumboPlay'
import type { ReplayGame } from '../../common/replay/replaySource'
import { withReaderNames } from '../../common/scoring/readerNames'
import { teamsOfRow } from '../../common/teamLists'
import type { Database } from '../db/database'
import { readSnapshot } from '../db/readSnapshot'
import { atBatOf } from '../events/atBatInProgress'
import { pregameFold } from '../events/currentPlay'
import { playForWire } from '../events/wireRecords'
import { gameRulesState } from '../gameRules/loadGameRules'
import { loopTurn } from '../loopTurn'
import {
  heldBoardTimeline,
  readBoardTimeline,
  replayBoardTimeline,
  versionOf,
  versionParts
} from '../scoreboard/boardTimeline'
import type { GameScope } from '../users/nameBook'
import type { Reader } from '../users/readerNames'
import { historicalStatistics } from './historicalStatistics'
import { keptReplays, type Replay } from './keptReplays'
import {
  heldLineTimeline,
  readLineTimeline,
  replayLineTimeline
} from './lineTimeline'
import { namedScoringGame, type ReaderNaming, readerNaming } from './openRow'
import {
  type Boxes,
  type NameReach,
  nameReachOf,
  namesToWrite,
  readerBoxes
} from './readerBoxes'

/**
 * A game's playback answer, built once in this process for everybody who asks
 * for it as it stands. What is kept is what the public reads, and no other
 * name: each reader's own names are read from the database for each request
 * and put on a copy, so an access that ends, ends at the next read.
 */

// ---- One build for everybody who asks ----

/** What a build leaves to be kept. */
export interface SharedBuild {
  /** The digest of the names it was built with (`NameBook.digest`). */
  digest: string
  /** What it weighs against the bound: the length of its JSON. */
  size: number
}

/** A game as one request's snapshot of the database holds it. */
export interface Moment<
  Build extends SharedBuild,
  Named extends { digest: string }
> {
  /** What the game's rows and rules are at: the same for the same build. */
  basis: () => Promise<string>
  /** The names over a build of this basis, as they are now, for the reader. */
  names: (build: Build) => Promise<Named>
  /**
   * Reads all a build is made from, and the reader's names with it. The
   * function it answers makes the build once the snapshot has ended, and
   * asks the database nothing.
   */
  read: () => Promise<() => Promise<Shared<Build, Named>>>
}

/** Takes a snapshot, for as long as `read` runs. */
export type Look<
  Build extends SharedBuild,
  Named extends { digest: string }
> = <T>(read: (moment: Moment<Build, Named>) => Promise<T>) => Promise<T>

/** A build, and one reader's names over it. */
export interface Shared<Build, Named> {
  build: Build
  named: Named
}

export interface SharedBuilds<
  Build extends SharedBuild,
  Named extends { digest: string }
> {
  /** The build for the game as it stands when asked for: kept, joined or made. */
  get: (
    gameId: string,
    look: Look<Build, Named>
  ) => Promise<Shared<Build, Named>>
  /** The build kept for a game, whatever has been written since. */
  kept: (gameId: string) => Build | undefined
}

/** How many builds that failed a request waits for before one fails it. */
const FAILED_WAITS = 2

/**
 * The builds one process keeps, one a game and `bound` of them by size, and
 * those under way, one for each basis. Whoever asks at a basis being built
 * waits for it with no snapshot open, so a crowd holds one connection.
 */
export function makeSharedBuilds<
  Build extends SharedBuild,
  Named extends { digest: string }
>(bound: number): SharedBuilds<Build, Named> {
  // A Map keeps insertion order: each use moves a game to the end, so the
  // first key is the game asked for least recently.
  const held = new Map<string, { basis: string; build: Build }>()
  const building = new Map<string, Promise<Build>>()
  let weight = 0

  const drop = (gameId: string): void => {
    weight -= held.get(gameId)?.build.size ?? 0
    held.delete(gameId)
  }
  const keep = (gameId: string, basis: string, build: Build): void => {
    drop(gameId)
    held.set(gameId, { basis, build })
    weight += build.size
    // One larger than the bound stands alone until another game is kept.
    for (const oldest of held.keys()) {
      if (weight <= bound || oldest === gameId) break
      drop(oldest)
    }
  }

  /** The kept build, the one to wait for, or a build of the request's own. */
  const take = async (
    gameId: string,
    look: Look<Build, Named>
  ): Promise<Shared<Build, Named> | { running: Promise<Build> }> => {
    const own: { end?: (outcome: Build | { error: unknown }) => void } = {}
    try {
      const seen = await look(async moment => {
        const basis = await moment.basis()
        const before = held.get(gameId)
        const named =
          before?.basis === basis ? await moment.names(before.build) : undefined
        // Nothing is awaited from here until a build is registered, so no
        // other request comes between.
        for (const one of [before, held.get(gameId)]) {
          if (one?.basis !== basis || one.build.digest !== named?.digest)
            continue
          if (held.get(gameId) === one) {
            held.delete(gameId)
            held.set(gameId, one)
          }
          return { build: one.build, named }
        }
        const key = `${gameId} ${basis}`
        const running = building.get(key)
        if (running != null) return { running }
        const made = new Promise<Build>((resolve, reject) => {
          own.end = outcome => {
            building.delete(key)
            if ('error' in outcome) {
              reject(outcome.error)
              return
            }
            keep(gameId, basis, outcome)
            resolve(outcome)
          }
        })
        // Its own request answers the error, whether or not anyone waits.
        made.catch(() => undefined)
        building.set(key, made)
        return { make: await moment.read() }
      })
      if (seen.make == null) return seen
      const shared = await seen.make()
      own.end?.(shared.build)
      return shared
    } catch (error) {
      own.end?.({ error })
      throw error
    }
  }

  return {
    get: async (gameId, look) => {
      let failed = 0
      for (;;) {
        const taken = await take(gameId, look)
        if (!('running' in taken)) return taken
        let build: Build
        try {
          build = await taken.running
        } catch (error) {
          if (++failed > FAILED_WAITS) throw error
          continue
        }
        // The game as it stood when asked, and the names as they are after
        // the wait: an access that ended meanwhile has ended.
        const named = await look(async moment => await moment.names(build))
        if (named.digest === build.digest) return { build, named }
      }
    },
    kept: gameId => held.get(gameId)?.build
  }
}

// ---- A game's playback answer ----

/** The answer as the public reads it, with every step, and what names it. */
export interface PlaybackBuild
  extends
    SharedBuild,
    Pick<
      GameStatistics,
      'version' | 'board' | 'line' | 'initial' | 'boxes' | 'source'
    > {
  /** The scope its players are named over (`resolvedScope`). */
  scope: GameScope
  /** What a fold of `source` takes beside it. */
  game: ReplayGame & { startAt: string | null }
}

/** The JSON of the builds one process keeps: about 14 games of usual length. */
const KEPT_BYTES = 32 * 1024 * 1024

export const playbackBuilds = makeSharedBuilds<PlaybackBuild, ReaderNaming>(
  KEPT_BYTES
)

/**
 * What names can change in each build, from its first reader with any: found
 * once, however many readers wait for it.
 */
const reaches = new WeakMap<PlaybackBuild, Promise<NameReach>>()

/**
 * The playback answer for `reader`, from the build everybody at this moment
 * of the game shares: the same bytes a build of his own would give him.
 */
export async function sharedStatistics(
  db: Kysely<Database>,
  gameId: string,
  query: StatisticsQuery,
  reader: Reader | undefined
): Promise<GameStatistics> {
  const { build, named } = await playbackBuilds.get(
    gameId,
    async read =>
      await readSnapshot(
        db,
        async trx => await read(momentOf(trx, gameId, reader))
      )
  )
  const { version, board, line, source } = build
  const { readerNames } = named
  const { initial, boxes } = await boxesFor(build, query, readerNames)
  return {
    version,
    board: { ...board, steps: statisticsWindow(board.steps, query) },
    line: { ...line, steps: statisticsWindow(line.steps, query) },
    initial,
    boxes,
    source,
    ...(readerNames == null ? {} : { readerNames })
  }
}

async function boxesFor(
  build: PlaybackBuild,
  query: StatisticsQuery,
  readerNames: Record<string, string> | undefined
): Promise<Boxes> {
  const cut = ({ initial, boxes }: Boxes): Boxes => ({
    initial,
    boxes: statisticsWindow(boxes, query)
  })
  if (readerNames == null) return cut(build)
  // A fold with the reader's own names replays the whole game: what a lane
  // keeps is for everybody.
  const fold = (names: Record<string, string>, replay?: Replay): Boxes =>
    historicalStatistics(
      build.game,
      withReaderNames(build.source, names),
      replay
    )
  let found = reaches.get(build)
  if (found == null) {
    found = (async () => {
      // The build this reader may just have made ends in a fold of its own.
      await loopTurn()
      const replay = keptReplays.replay(build.game.id, 'placeholder')
      return nameReachOf(build.source, build, names => fold(names, replay))
    })()
    reaches.set(build, found)
    found.catch(() => reaches.delete(build))
  }
  const reach = await found
  const names = namesToWrite(reach, readerNames)
  return names == null
    ? cut(fold(readerNames))
    : readerBoxes(cut(build), reach, names)
}

/**
 * The game on one snapshot. Its basis moves with everything the answer is
 * made from but its people's names: the scoreboard log, the team names and
 * the account merges (`versionParts`), any write of the game's row, its plays
 * or their players (its stamp), and its rules, which move without a write to
 * the game while it has none locked.
 */
function momentOf(
  trx: Transaction<Database>,
  gameId: string,
  reader: Reader | undefined
): Moment<PlaybackBuild, ReaderNaming> {
  let known: Known | undefined
  const know = async (): Promise<Known> => {
    if (known != null) return known
    const parts = await versionParts(trx, gameId)
    if (parts == null) throw notFound()
    known = { ...parts, ...(await gameRulesState(trx, gameId)) }
    return known
  }
  return {
    basis: async () => {
      const { base, stamp, rules } = await know()
      return JSON.stringify([base, stamp, rules])
    },
    names: async build => await readerNaming(trx, gameId, build.scope, reader),
    read: async () => await readPlayback(trx, gameId, reader, await know())
  }
}

/** What a snapshot's basis is made of, and whether its rules are locked. */
type Known = { base: string; stamp: string } & Awaited<
  ReturnType<typeof gameRulesState>
>

/**
 * Reads all a build needs; what it answers replays and folds it. The board
 * and the line come from the timelines this process holds for their own
 * views when those are this snapshot's. Locked rules are in the game's row,
 * which the stamp covers; the timelines say nothing of any others, so a game
 * whose rules are not locked has both read and replayed here.
 *
 * Each replay and the fold goes on from what this process kept of the game's
 * last one. With nothing kept it holds the event loop for a while, so the loop
 * has a turn after each: other requests wait for one of them at most.
 */
async function readPlayback(
  trx: Transaction<Database>,
  gameId: string,
  reader: Reader | undefined,
  { base, stamp, locked, rules }: Known
): Promise<() => Promise<Shared<PlaybackBuild, ReaderNaming>>> {
  const game = await trx
    .selectFrom('games')
    .innerJoin('teams as away', 'away.id', 'games.away_team_id')
    .innerJoin('teams as home', 'home.id', 'games.home_team_id')
    .select([
      'games.home_team_id',
      'games.away_team_id',
      'games.currentPlay',
      'games.pregame',
      'games.play_generation',
      'games.start_at',
      'away.name as awayTeamName',
      'home.name as homeTeamName'
    ])
    .where('games.id', '=', gameId)
    .executeTakeFirstOrThrow(() => notFound())
  const rows = await trx
    .selectFrom('events')
    .select(['gumbo'])
    .where('gameId', '=', gameId)
    .orderBy('atBatIndex')
    .execute()
  const {
    game: resolved,
    names,
    resolvedScope,
    readerNames
  } = await namedScoringGame(
    trx,
    {
      plays: rows.map(row => row.gumbo as GumboPlay),
      currentPlay: atBatOf(game, rows.length > 0) as CurrentPlay | null
    },
    { gameId, listFullNamesFor: reader }
  )
  const atBat = await pregameFold(trx, gameId, game, resolved)
  const heldBoard = locked
    ? heldBoardTimeline(gameId, versionOf(base, names.digest), stamp)
    : undefined
  const boardRead =
    heldBoard == null ? await readBoardTimeline(trx, gameId) : undefined
  const heldLine = locked
    ? await heldLineTimeline(trx, gameId, stamp)
    : undefined
  const lineRead =
    heldLine == null ? await readLineTimeline(trx, gameId) : undefined
  const facts: PlaybackBuild['game'] = {
    id: gameId,
    awayTeamId: game.away_team_id,
    homeTeamId: game.home_team_id,
    awayTeamName: game.awayTeamName,
    homeTeamName: game.homeTeamName,
    startAt:
      game.start_at instanceof Date
        ? game.start_at.toISOString()
        : game.start_at,
    rules
  }
  return async () => {
    const teams = teamsOfRow(game)
    const source = {
      plays: resolved.plays.map(play => playForWire(play, teams)),
      currentPlay: playForWire(await atBat(), teams),
      generation: game.play_generation
    }
    let board = heldBoard
    if (boardRead != null) {
      board = replayBoardTimeline(
        gameId,
        boardRead,
        undefined,
        keptReplays.replay(gameId, 'board')
      )
      await loopTurn()
    }
    let line = heldLine
    if (lineRead != null) {
      line = replayLineTimeline(
        gameId,
        lineRead,
        undefined,
        keptReplays.replay(gameId, 'line')
      )
      await loopTurn()
    }
    if (board == null || line == null) throw notFound()
    const answer = {
      version: `${board.version}:${line.version}:${game.play_generation}`,
      board,
      line,
      ...historicalStatistics(facts, source, keptReplays.replay(gameId, 'box')),
      source
    }
    await loopTurn()
    return {
      build: {
        ...answer,
        digest: names.digest,
        size: JSON.stringify(answer).length,
        scope: resolvedScope,
        game: facts
      },
      named: {
        digest: names.digest,
        ...(readerNames == null ? {} : { readerNames })
      }
    }
  }
}
