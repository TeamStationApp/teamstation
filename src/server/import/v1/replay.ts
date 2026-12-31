import { setImmediate as nextTurn } from 'node:timers/promises'

import type { Kysely } from 'kysely'

import { liveEventsBody } from '../../../common/api'
import { badRequest, conflict, notFound } from '../../../common/errors'
import {
  asIsoTime,
  asPostEventsBody,
  type CurrentPlay,
  type GumboPlay,
  type PostEventsBody
} from '../../../common/gumboPlay'
import type { Problem, ScoringAction } from '../../../common/scoring/actions'
import { storedRecordOf } from '../../../common/scoring/gumbo'
import type {
  ImportBodyV1,
  PlayerRefV1
} from '../../../common/scoring/importBody'
import {
  type EventStore,
  ScoringSession,
  type SessionContext,
  storedChange,
  type StoredGame
} from '../../../common/scoring/session'
import { pregameRecord } from '../../../common/scoring/sideSwap'
import type { GameState } from '../../../common/scoring/state'
import type { Database } from '../../db/database'
import { atBatOf } from '../../events/atBatInProgress'
import {
  playsDigest,
  type PostedGame,
  type PostedPlays,
  postGamePlays,
  readPlays
} from '../../events/postPlays'
import { storedLineupsDigest } from '../../events/teamLineups'
import { startingContext } from '../../routes/lineups'
import { contextOf } from '../../scoring/replayContext'
import {
  actionFromV1,
  ActionProblem,
  type GamePeople,
  gamePeople,
  isRosterAction,
  refOf,
  setupFromV1
} from './actions'
import { IMPORT_MAX, IMPORT_TURN_MS } from './limits'

/**
 * Import API v1's replay: a body's plays, as TeamStation scoring actions,
 * played through `ScoringSession` on the source's clock, then written once
 * through `postGamePlays` as a TeamStation post. The routes call it, and so
 * do fixtures and tests that need a game's plays stored.
 */

/** An action the session refused, or a play that is not one. */
export class ImportRefusal extends Error {
  readonly play: number
  readonly action: number
  readonly code: Problem['code']

  constructor(
    play: number,
    action: number,
    code: Problem['code'],
    message: string
  ) {
    super(message)
    this.name = 'ImportRefusal'
    this.play = play
    this.action = action
    this.code = code
  }

  toJSON(): {
    play: number
    action: number
    code: Problem['code']
    message: string
  } {
    return {
      play: this.play,
      action: this.action,
      code: this.code,
      message: this.message
    }
  }
}

/** The game after one play, as the session leaves it. */
export interface PlayStateV1 {
  index: number
  inning: number
  half: 'top' | 'bottom'
  outs: number
  balls: number
  strikes: number
  awayScore: number
  homeScore: number
  bases: {
    first: PlayerRefV1 | null
    second: PlayerRefV1 | null
    third: PlayerRefV1 | null
  }
  final: boolean
}

export interface ImportAnswerV1 {
  gameId: string
  dryRun: boolean
  /** The state after each play of the body, in order. */
  plays: PlayStateV1[]
  /** A `PUT`'s write: every index the game held that it no longer does. */
  removed?: number[]
}

export interface ImportOptions {
  /** Replay and check, and write nothing. */
  dryRun?: boolean
  /**
   * `replace` (`PUT`, the default) replays from the body's opening `roster`
   * action and replaces every play of the game; `append` (`POST`) replays
   * after the stored plays and adds the body's.
   */
  mode?: 'replace' | 'append'
  /** The importing account: the author of every action it writes. */
  userId?: string
  /** Sees the locked game row before the write, and throws to refuse it. */
  authorize?: (trx: Kysely<Database>, game: PostedGame) => Promise<void>
}

/** A v1 body, checked for its size and shape: what its plays must be to replay. */
export function asImportBodyV1(raw: unknown): ImportBodyV1 {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw))
    throw badRequest('The body must be an object')
  const body = raw as Record<string, unknown>
  const from = body.importedFrom as Record<string, unknown> | undefined
  if (
    from == null ||
    typeof from !== 'object' ||
    typeof from.system !== 'string' ||
    !/^[a-z][a-zA-Z0-9]{0,31}$/.test(from.system) ||
    typeof from.eventId !== 'string' ||
    from.eventId === '' ||
    from.eventId.length > 256
  )
    throw badRequest(
      'importedFrom must name the system and its eventId for the game'
    )
  if (!Array.isArray(body.plays)) throw badRequest('plays must be a list')
  if (body.plays.length > IMPORT_MAX.plays)
    throw badRequest(`An import takes at most ${IMPORT_MAX.plays} plays`)
  let actionCount = 0
  const plays = body.plays.map((raw: unknown, i: number) => {
    const play = raw as Record<string, unknown> | null
    if (play == null || typeof play !== 'object')
      throw new ImportRefusal(i, 0, 'malformed', `Play ${i} is not a play`)
    if (typeof play.index !== 'number' || !Number.isSafeInteger(play.index))
      throw new ImportRefusal(i, 0, 'malformed', `Play ${i} has no index`)
    if (!Array.isArray(play.actions) || !Array.isArray(play.actionTimes))
      throw new ImportRefusal(
        i,
        0,
        'malformed',
        `Play ${i} needs actions and actionTimes`
      )
    if (play.actions.length > IMPORT_MAX.playActions)
      throw new ImportRefusal(
        i,
        IMPORT_MAX.playActions,
        'malformed',
        `Play ${i}: a play takes at most ${IMPORT_MAX.playActions} actions`
      )
    actionCount += play.actions.length
    if (actionCount > IMPORT_MAX.actions)
      throw new ImportRefusal(
        i,
        0,
        'malformed',
        `An import takes at most ${IMPORT_MAX.actions} actions`
      )
    if (play.actions.length !== play.actionTimes.length)
      throw new ImportRefusal(
        i,
        0,
        'malformed',
        `Play ${i}: one time for each action`
      )
    const large = play.actions.findIndex(
      action => sizeOf(action) > IMPORT_MAX.actionBytes
    )
    if (large >= 0)
      throw new ImportRefusal(
        i,
        large,
        'malformed',
        `Play ${i}: an action takes at most ${IMPORT_MAX.actionBytes / 1000} KB`
      )
    const actionTimes = play.actionTimes.map((time: unknown, j: number) => {
      try {
        return asIsoTime(time)
      } catch {
        throw new ImportRefusal(
          i,
          j,
          'malformed',
          `Play ${i}: action ${j}'s time is not an ISO 8601 date-time`
        )
      }
    })
    return {
      index: play.index,
      actions: play.actions as Array<Record<string, unknown>>,
      actionTimes
    }
  })
  plays.forEach((play, i) => {
    if (i > 0 && play.index !== plays[i - 1].index + 1)
      throw new ImportRefusal(
        i,
        0,
        'malformed',
        `Play ${i}: indexes run on with no gap`
      )
  })
  return {
    importedFrom: { system: from.system, eventId: from.eventId },
    plays
  }
}

/** Refuses a `POST` that would leave the game longer than an import may. */
function refuseLongGame(held: StoredGame, body: ImportBodyV1): void {
  const actionsOf = (play: GumboPlay | CurrentPlay | null): number =>
    storedRecordOf(play)?.actions.length ?? 0
  const plays = held.plays.length + body.plays.length
  const actions =
    actionsOf(held.currentPlay) +
    held.plays.reduce((sum, play) => sum + actionsOf(play), 0) +
    body.plays.reduce((sum, play) => sum + play.actions.length, 0)
  if (plays > IMPORT_MAX.gamePlays || actions > IMPORT_MAX.gameActions)
    throw new ImportRefusal(
      0,
      0,
      'malformed',
      `A game that a POST adds to holds at most ${IMPORT_MAX.gamePlays} plays and ${IMPORT_MAX.gameActions} actions`
    )
}

/** An action's size as JSON: past every limit when it nests too deep to say. */
function sizeOf(action: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(action) ?? '')
  } catch {
    return Infinity
  }
}

/** The game as `state` leaves it after a play. */
function stateOf(
  index: number,
  state: GameState,
  people: GamePeople
): PlayStateV1 {
  const line = state.liveData.linescore
  const base = (
    runner: { id: number } | null | undefined
  ): PlayerRefV1 | null => (runner == null ? null : refOf(runner.id, people))
  return {
    index,
    inning: line.currentInning,
    half: line.isTopInning ? 'top' : 'bottom',
    outs: line.outs,
    balls: line.balls,
    strikes: line.strikes,
    awayScore: line.teams.away.runs,
    homeScore: line.teams.home.runs,
    bases: {
      first: base(line.offense.first),
      second: base(line.offense.second),
      third: base(line.offense.third)
    },
    final: state.final
  }
}

/** The game as a scorer opening it reads it, for an append. */
async function storedGame(
  db: Kysely<Database>,
  gameId: string
): Promise<StoredGame> {
  const game = await db
    .selectFrom('games')
    .select([
      'id',
      'home_team_id',
      'away_team_id',
      'currentPlay',
      'pregame',
      'lineups_digest',
      'play_generation',
      'scoring_mutation',
      'scoring_authorship'
    ])
    .where('id', '=', gameId)
    .executeTakeFirstOrThrow()
  const rows = await readPlays(db, gameId)
  const currentPlay = atBatOf(game, rows.length > 0) as CurrentPlay | null
  return {
    plays: rows.map(row => row.gumbo as GumboPlay),
    currentPlay,
    ...(game.scoring_mutation == null
      ? {}
      : { scoringMutation: game.scoring_mutation as never }),
    ...(await storedLineupsDigest(db, game).then(
      digest => ({ lineupsDigest: digest }),
      () => ({})
    )),
    playsDigest: playsDigest(rows, currentPlay),
    generation: game.play_generation
  }
}

/** What the replay reads and writes, given so a test can hold it in memory. */
export interface ImportDeps {
  /** The game's row, or none. */
  game: (
    db: Kysely<Database>,
    gameId: string
  ) => Promise<
    | { id: string; home_team_id: string; away_team_id: string; status: string }
    | undefined
  >
  /** The game's people, by user id. */
  people: (db: Kysely<Database>, gameId: string) => Promise<GamePeople>
  /** The game's teams and fence, on a context whose lineups a `PUT` replaces. */
  starting: (
    db: Kysely<Database>,
    gameId: string,
    game: { home_team_id: string; away_team_id: string }
  ) => Promise<SessionContext>
  /** The stored game, and the context its records open with, if any. */
  stored: (
    db: Kysely<Database>,
    gameId: string,
    game: { home_team_id: string; away_team_id: string }
  ) => Promise<{ loaded: StoredGame; context: SessionContext | null }>
  /** The write: every play of a request goes through it, once. */
  post: typeof postGamePlays
}

/** The database's reads, and `postGamePlays`. */
export const DATABASE_DEPS: ImportDeps = {
  game: async (db, gameId) =>
    await db
      .selectFrom('games')
      .select(['id', 'home_team_id', 'away_team_id', 'status'])
      .where('id', '=', gameId)
      .executeTakeFirst(),
  people: gamePeople,
  starting: async (db, gameId, game) =>
    await startingContext(db, gameId, game, () => false),
  stored: async (db, gameId, game) => {
    const loaded = await storedGame(db, gameId)
    return { loaded, context: await contextOf(db, gameId, game, loaded) }
  },
  post: postGamePlays
}

/**
 * Plays a v1 body's actions through `ScoringSession`, its clock set to each
 * action's time before the action is applied with that time, so every record
 * keeps the source's moments. Answers each play's state; a dry run stops
 * there. Otherwise one `postGamePlays` call writes the replay as a
 * TeamStation post, with `importedFrom`: a `PUT` the whole game
 * (`importReplace`), from an empty store whose `save` is never called, and a
 * `POST` the session's one save of what it added, on the stored game's
 * scoring base. A refused action throws `ImportRefusal`, and nothing is
 * written.
 */
export async function importPlays(
  db: Kysely<Database>,
  gameId: string,
  rawBody: unknown,
  options: ImportOptions = {},
  deps: ImportDeps = DATABASE_DEPS
): Promise<ImportAnswerV1> {
  const body = asImportBodyV1(rawBody)
  const append = options.mode === 'append'
  const game = await deps.game(db, gameId)
  if (game == null) throw notFound()
  if (append && game.status === 'final') throw conflict('This game is final')
  const people = await deps.people(db, gameId)
  const refuse = (play: number, action: number, error: unknown): never => {
    if (error instanceof ActionProblem)
      throw new ImportRefusal(play, action, error.code, error.message)
    throw error
  }

  // Where the replay starts: a `PUT` from the lineups its opening `roster`
  // action gives, never from the stored plays; a `POST` from the stored
  // plays' records. A game with none takes its first plays by `PUT`: lineups
  // saved before the game may leave a side in roster order, a guess.
  let context: SessionContext
  let loaded: StoredGame
  let skip = 0
  const opening = body.plays[0]?.actions[0]
  if (!append) {
    if (!isRosterAction(opening))
      throw new ImportRefusal(
        0,
        0,
        'malformed',
        "A PUT's first action is a lineup roster action with the starting setup"
      )
    const starting = await deps.starting(db, gameId, game)
    let setup: SessionContext['setup']
    try {
      setup = setupFromV1(opening.setup, people)
    } catch (error) {
      return refuse(0, 0, error)
    }
    context = { ...starting, setup }
    loaded = { plays: [], currentPlay: null }
    skip = 1
  } else {
    const stored = await deps.stored(db, gameId, game)
    loaded = stored.loaded
    const begun = loaded.plays.length > 0 || !pregameRecord(loaded.currentPlay)
    if (!begun)
      throw new ImportRefusal(
        0,
        0,
        'malformed',
        'This game has no scored plays to follow: a PUT sends its first ones, with the lineups it starts from'
      )
    if (stored.context == null)
      throw new ImportRefusal(
        0,
        0,
        'malformed',
        "This game's plays were not scored in TeamStation: a POST cannot follow them"
      )
    refuseLongGame(loaded, body)
    context = stored.context
  }

  // The worker answers others between a long replay's actions.
  let turn = performance.now()
  const pause = async (): Promise<void> => {
    if (performance.now() - turn <= IMPORT_TURN_MS) return
    await nextTurn()
    turn = performance.now()
  }

  // The replay's clock is the source's: each action's time.
  let clock = new Date(
    body.plays[0]?.actionTimes[skip] ??
      body.plays[0]?.actionTimes[0] ??
      Date.now()
  )
  // What the session's one save met, which it keeps to itself.
  const failed: { error?: Error } = {}
  const overtaken = (): Error =>
    conflict('Somebody else changed the scoring since this game was read', {
      stale: true
    })
  // The request's read is the session's to open on, once. A rebase reopens
  // through `load` after a write overtook the request; the snapshot would
  // send the same refused base again, so the request ends there instead.
  let opened = false
  const store: EventStore = {
    load: async () => {
      if (!opened) return loaded
      failed.error ??= overtaken()
      throw failed.error
    },
    save: async (_id, change) => {
      if (!append || options.dryRun === true)
        throw new Error("The import's replay writes through postGamePlays")
      try {
        const saved: PostedPlays = await deps.post(
          db,
          gameId,
          asPostEventsBody(liveEventsBody(change)),
          options.authorize,
          undefined,
          {
            scoringAuthor: true,
            ...(options.userId == null
              ? {}
              : { scoringUserId: options.userId }),
            importedFrom: body.importedFrom,
            answer: 'all'
          }
        )
        // Another write moved the scoring first: nothing was written.
        if (saved.superseded === true) throw overtaken()
        // The game as it is now, on the scoring this post wrote: a write
        // landing after it is not this save's to rebase onto.
        return {
          ...(await deps.stored(db, gameId, game)).loaded,
          ...(saved.scoringMutation == null
            ? {}
            : { scoringMutation: saved.scoringMutation })
        }
      } catch (error) {
        failed.error =
          error instanceof Error ? error : new Error('The save failed')
        throw failed.error
      }
    }
  }
  const session = await ScoringSession.open(store, gameId, context, {
    now: () => clock,
    pause,
    setTimer: () => null,
    clearTimer: () => undefined
  })
  opened = true
  try {
    if (append) {
      // A play sent before stays open until its close comes first in the
      // next one, so an at-bat in progress with a record of its own is a
      // play the game holds: the next follows it. A record that holds only
      // the close of the play before (a body that ends each play with its
      // close) is not, and nor is none: the next is the at-bat's own. Nor
      // is one that holds besides only a half ended by hand after that
      // close (`endHalf`, as a scorer's end of a half recorded before the
      // ball in play had its result is sent): it completes no play.
      const current = session.picture().current
      const actions = storedRecordOf(current)?.actions ?? []
      const own = actions.filter(
        (action, i) =>
          !(
            action.type === 'gameFlow' &&
            ((i === 0 && action.kind === 'closePlay') ||
              action.kind === 'endHalf')
          )
      )
      const next =
        current != null && own.length > 0
          ? current.about.atBatIndex + 1
          : session.state.liveData.plays.allPlays.length
      if (body.plays.length > 0 && body.plays[0].index !== next)
        throw new ImportRefusal(
          0,
          0,
          'malformed',
          `Play 0: the game's next play is ${next}, not ${body.plays[0].index}`
        )
    } else if (body.plays.length > 0 && body.plays[0].index !== 0)
      throw new ImportRefusal(0, 0, 'malformed', 'Plays are indexed from 0')
    const states: PlayStateV1[] = []
    for (const [i, play] of body.plays.entries()) {
      for (const [j, raw] of play.actions.entries()) {
        if (i === 0 && j < skip) continue
        await pause()
        const action = ((): ScoringAction => {
          try {
            return actionFromV1(raw, people)
          } catch (error) {
            return refuse(i, j, error)
          }
        })()
        const time = play.actionTimes[j]
        clock = new Date(time)
        const problems = session.apply(action, { time }).problems
        if (problems.length > 0)
          throw new ImportRefusal(i, j, problems[0].code, problems[0].message)
      }
      states.push(stateOf(play.index, session.state, people))
    }
    if (options.dryRun === true) return { gameId, dryRun: true, plays: states }

    if (append) {
      await session.flush()
      if (failed.error != null) throw failed.error
      if (session.problem != null) throw conflict(session.problem)
      return { gameId, dryRun: false, plays: states }
    }

    // The whole game as the replay leaves it, in its stored form.
    const posted = await deps.post(
      db,
      gameId,
      replaceBodyOf(session),
      options.authorize,
      undefined,
      {
        importReplace: true,
        importedFrom: body.importedFrom,
        ...(options.userId == null ? {} : { scoringUserId: options.userId }),
        answer: 'all'
      }
    )
    return {
      gameId,
      dryRun: false,
      plays: states,
      removed: posted.removed ?? []
    }
  } finally {
    session.close()
  }
}

/**
 * The whole game as a session leaves it, in its stored form: every play and
 * the at-bat in progress, as a live TeamStation post.
 */
export function replaceBodyOf(session: ScoringSession): PostEventsBody {
  const picture = session.picture()
  const change = storedChange({
    plays: [...picture.plays.values()],
    remove: [],
    currentPlay: picture.current
  })
  return asPostEventsBody({
    mode: 'live',
    source: { system: 'teamstation' },
    plays: change.plays,
    currentPlay: change.currentPlay ?? null
  })
}
