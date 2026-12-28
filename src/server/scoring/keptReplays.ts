import { createHash } from 'node:crypto'

import type { Problem } from '../../common/scoring/actions'
import {
  replayPlay,
  replayPlays,
  replayStart
} from '../../common/scoring/gumbo'
import type { SessionContext, StoredGame } from '../../common/scoring/session'
import type { GameState } from '../../common/scoring/state'

/**
 * The two ways the server replays a stored game to read something after each
 * action: whole, or on from what this process kept of the game's last replay.
 * Both give the same steps. After a play, the second applies that play's
 * actions alone.
 */

/** Which action a step comes after. */
export interface ActionPlace {
  atBatIndex: number
  actionIndex: number
  /** The action's time, where its record holds one. */
  time: string | undefined
}

/** A play, and the step after each action of it that applied. */
export interface PlaySteps<Step> {
  atBatIndex: number
  steps: Step[]
}

export type Replay = <Step>(
  stored: StoredGame,
  context: SessionContext,
  /** What a step reads beside the game: part of what a kept replay is for. */
  beside: unknown,
  /**
   * Makes the function that reads the game after each action, new for each
   * replay. It may read only the game, the play the action is in and
   * `beside`. Later replays share what it returns: nothing changes a step.
   */
  makeStepOf: () => (state: GameState, action: ActionPlace) => Step
) => {
  /** The game before any logged action. */
  base: GameState
  /** The plays with an action applied, in order. */
  plays: Array<PlaySteps<Step>>
  /** An action that no longer applies; it and all after it is dropped. */
  problems: Problem[]
}

/** Replays every play, and keeps nothing. */
export const wholeReplay: Replay = <Step>(
  stored: StoredGame,
  context: SessionContext,
  _beside: unknown,
  makeStepOf: () => (state: GameState, action: ActionPlace) => Step
) => {
  const stepOf = makeStepOf()
  const plays: Array<PlaySteps<Step>> = []
  const { base, problems } = replayPlays(
    stored,
    context,
    (state, atBatIndex, time) => {
      let play = plays.at(-1)
      if (play?.atBatIndex !== atBatIndex) {
        play = { atBatIndex, steps: [] }
        plays.push(play)
      }
      const actionIndex = play.steps.length
      play.steps.push(stepOf(state, { atBatIndex, actionIndex, time }))
    }
  )
  return { base, plays, problems }
}

/**
 * What a kept replay is read for: the board, the line, the box, and the box
 * with a placeholder for every name. A lane holds public names or those
 * placeholders, never a name only some readers may see.
 */
export type Lane = 'board' | 'line' | 'box' | 'placeholder'

/** A play as a lane keeps it. */
export interface KeptPlay extends PlaySteps<unknown> {
  /** The digest of the play as it was replayed. */
  digest: string
  /** The game after it, for the last few plays and some before them. */
  after?: GameState
}

/** What a lane keeps of a game. */
export interface KeptLane {
  /** The digest of all that is not a logged play. */
  basis: string
  base: GameState
  plays: KeptPlay[]
}

export interface KeptReplays {
  /**
   * A replay that goes on from what `lane` kept of the game, and keeps what
   * it makes there. Used without giving way, so two cannot mix.
   */
  replay: (gameId: string, lane: Lane) => Replay
  /** What a lane keeps of a game. */
  kept: (gameId: string, lane: Lane) => KeptLane | undefined
  /** The steps held in all lanes together. */
  steps: () => number
  /** Forgets everything, as a process just started. */
  clear: () => void
}

/** The state after each of this many last plays is kept, */
const LAST_STATES = 8
/** and after every play of this many, for a correction further back. */
const STATE_EVERY = 25

function digestOf(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('base64')
}

const stepsIn = (lane: KeptLane | undefined): number =>
  (lane?.plays ?? []).reduce((sum, play) => sum + play.steps.length, 0)

/**
 * The replays one process keeps, `limit` steps of them.
 *
 * Nothing says what changed in a game. Each replay makes a digest of every
 * play it is given and of all else it reads, and goes on from before the
 * first that differs from what was kept: an undo, a correction, a rename or
 * other rules change a digest like any new pitch does.
 */
export function makeKeptReplays(limit: number): KeptReplays {
  // A Map keeps insertion order: each use moves a game to the end, so the
  // first key is the game replayed least recently.
  const games = new Map<string, Map<Lane, KeptLane>>()
  let held = 0

  const keep = (gameId: string, lane: Lane, next: KeptLane): void => {
    const lanes = games.get(gameId) ?? new Map<Lane, KeptLane>()
    held += stepsIn(next) - stepsIn(lanes.get(lane))
    lanes.set(lane, next)
    games.delete(gameId)
    games.set(gameId, lanes)
    // One larger than the limit stands alone until another game is kept.
    for (const [oldest, dropped] of games) {
      if (held <= limit || oldest === gameId) break
      for (const one of dropped.values()) held -= stepsIn(one)
      games.delete(oldest)
    }
  }

  const replay =
    (gameId: string, lane: Lane): Replay =>
    <Step>(
      stored: StoredGame,
      context: SessionContext,
      beside: unknown,
      makeStepOf: () => (state: GameState, action: ActionPlace) => Step
    ) => {
      const { base, imported, logged } = replayStart(stored, context)
      const basis = digestOf([context, beside, imported])
      const digests = logged.map(({ play }) => digestOf(play))

      const before = games.get(gameId)?.get(lane)
      const old = before?.basis === basis ? before : undefined
      // The plays that are as they were, then back to the last of them with
      // the game after it. With none, the replay starts at the first play.
      let same = 0
      while (same < logged.length && old?.plays[same]?.digest === digests[same])
        same++
      let from = same
      if (same < logged.length)
        while (from > 0 && old?.plays[from - 1].after === undefined) from--

      const plays: KeptPlay[] = old?.plays.slice(0, from) ?? []
      // The first scored play's record is where the lineups start, so a base
      // is good for as long as that play is.
      const start = from > 0 && old !== undefined ? old.base : base
      let state = plays.at(-1)?.after ?? start
      let ended: PlaySteps<unknown> | undefined
      let problems: Problem[] = []
      const stepOf = makeStepOf()
      for (let i = from; i < logged.length; i++) {
        const { atBatIndex } = logged[i]
        const steps: Step[] = []
        const replayed = replayPlay(state, logged[i], (after, _index, time) => {
          const actionIndex = steps.length
          steps.push(stepOf(after, { atBatIndex, actionIndex, time }))
        })
        // A play that stops at a problem is not kept, nor any after it.
        if (replayed.problems.length > 0) {
          ended = { atBatIndex, steps }
          problems = replayed.problems
          break
        }
        state = replayed.state
        plays.push({ atBatIndex, digest: digests[i], steps, after: state })
      }
      keep(gameId, lane, {
        basis,
        base: start,
        plays: plays.map((play, i) =>
          i >= plays.length - LAST_STATES || (i + 1) % STATE_EVERY === 0
            ? play
            : { ...play, after: undefined }
        )
      })
      return {
        base: start,
        // A lane is read by one caller, which makes the same kind of step.
        plays: [...plays, ...(ended === undefined ? [] : [ended])]
          .filter(play => play.steps.length > 0)
          .map(({ atBatIndex, steps }) => ({
            atBatIndex,
            steps: steps as Step[]
          })),
        problems
      }
    }

  return {
    replay,
    kept: (gameId, lane) => games.get(gameId)?.get(lane),
    steps: () => held,
    clear: () => {
      games.clear()
      held = 0
    }
  }
}

/**
 * The replays this process keeps: about 45 MB of them, two games of 300 plate
 * appearances in every lane or eight of 75.
 */
export const keptReplays = makeKeptReplays(16_000)
