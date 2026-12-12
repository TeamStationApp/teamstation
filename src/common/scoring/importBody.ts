import { mapPlayers, type ScoringAction } from './actions'
import { recordOf } from './gumbo'
import type { GameSetup, GameSide, Position, Side } from './state'
import type { SideTeams } from './teamRecord'

/**
 * Import API v1's body (`/api/import/v1`): the plays of a game from another
 * app, as TeamStation scoring actions. Its shape is v1's promise; the server
 * maps it to the engine of the day (`src/server/import/v1/actions.ts`).
 */

/** A player, named by his TeamStation user id. */
export interface PlayerRefV1 {
  userId: string
}

/** A fielder: a player, or the position of an empty position's stand-in. */
export type FielderRefV1 = PlayerRefV1 | Position

/** One player of a setup, named by user id, and nobody's name. */
export interface SetupPlayerV1 {
  player: PlayerRefV1
  teamId: string
  jersey: string
  bats: 'left' | 'right' | 'switch'
  throws: 'left' | 'right' | null
  positions: string[]
  local: boolean
}

/** One side of a setup: its players, order, defense and pitch counts. */
export interface SetupSideV1 {
  players: PlayerRefV1[]
  battingOrder: PlayerRefV1[]
  battingIndex: number
  defense: Partial<Record<Position, PlayerRefV1 | null>>
  pitchCounts: Array<{ player: PlayerRefV1; pitches: number }>
}

/** The lineups of a game: a `lineup` action's `setup`, in v1 form. */
export interface SetupV1 {
  players: SetupPlayerV1[]
  tagOrder: PlayerRefV1[]
  sides: Record<Side, SetupSideV1>
}

/** One play: its actions, in order, and the moment of each. */
export interface ImportPlayV1 {
  index: number
  actions: Array<Record<string, unknown>>
  actionTimes: string[]
}

/** Where the game came from: the app and its id for the game. */
export interface ImportedFromV1 {
  system: string
  eventId: string
}

export interface ImportBodyV1 {
  importedFrom: ImportedFromV1
  plays: ImportPlayV1[]
}

/**
 * The fields of a setup that name a player, besides each `players` entry's
 * `player`: what `mapSetup` walks, and the import's document types as
 * `PlayerRefV1`.
 */
export const SETUP_PLAYER_FIELDS = {
  setup: ['tagOrder'],
  side: ['players', 'battingOrder', 'defense', 'pitchCounts']
} as const

/**
 * A setup in v1 form: each player named through `ref`, from the engine's
 * setup, whose players are named by session id.
 */
export function setupToV1(
  setup: GameSetup,
  ref: (id: number) => PlayerRefV1
): SetupV1 {
  const side = (held: GameSide): SetupSideV1 => ({
    players: held.players.map(ref),
    battingOrder: held.battingOrder.map(ref),
    battingIndex: held.battingIndex,
    defense: Object.fromEntries(
      Object.entries(held.defense).map(([position, id]) => [
        position,
        id == null ? null : ref(id)
      ])
    ),
    pitchCounts: Object.entries(held.pitchCounts).map(([id, pitches]) => ({
      player: ref(Number(id)),
      pitches
    }))
  })
  return {
    players: Object.values(setup.players).map(player => ({
      player: ref(player.id),
      teamId: player.teamId,
      jersey: player.jersey,
      bats: player.bats,
      throws: player.throws,
      positions: [...player.positions],
      local: player.local
    })),
    tagOrder: setup.tagOrder.map(ref),
    sides: { away: side(setup.sides.away), home: side(setup.sides.home) }
  }
}

/**
 * An action in v1 form: every player it names, in the fields `mapPlayers`
 * walks and a `lineup` action's `setup`, named through `ref`. A stand-in's
 * position stays as it is.
 */
export function actionToV1(
  action: ScoringAction,
  ref: (id: number) => PlayerRefV1
): Record<string, unknown> {
  const mapped = mapPlayers(action, value => ref(value as number), {
    keepPositions: true
  })
  if (action.type === 'lineup' && action.setup != null)
    mapped.setup = setupToV1(action.setup, ref)
  return mapped
}

/**
 * The import v1 body of a game TeamStation scored: its first play's record's
 * `setupBefore` as an opening `roster` action, then each record's actions
 * and their times, in order, every player named by user id (`userIdOf`
 * answers it for a session id). Plays are numbered from 0 with no gap, in
 * the order given. A play's record is read under the game's `teams`; a play
 * with none is left out. An action with no time of its own takes its play's
 * start, else its end.
 */
export function importBodyOf(
  plays: readonly unknown[],
  userIdOf: (id: number) => string,
  importedFrom: ImportedFromV1,
  teams: SideTeams
): ImportBodyV1 {
  const ref = (id: number): PlayerRefV1 => ({ userId: userIdOf(id) })
  const out: ImportPlayV1[] = []
  for (const play of plays) {
    const record = recordOf(play, teams)
    if (record == null) continue
    const about = (
      play as { about?: { startTime?: unknown; endTime?: unknown } }
    ).about
    const fallback =
      typeof about?.startTime === 'string'
        ? about.startTime
        : typeof about?.endTime === 'string'
          ? about.endTime
          : null
    const timeOf = (i: number): string => {
      const time = record.actionTimes?.[i] ?? fallback
      if (time == null)
        throw new Error(`Play ${out.length}: action ${i} has no time`)
      return time
    }
    const actions = record.actions.map(action => actionToV1(action, ref))
    const actionTimes = record.actions.map((_, i) => timeOf(i))
    if (out.length === 0) {
      actions.unshift({
        type: 'lineup',
        kind: 'roster',
        setup: setupToV1(record.setupBefore, ref)
      })
      const opening = actionTimes[0] ?? fallback
      if (opening == null) throw new Error('Play 0 has no time')
      actionTimes.unshift(opening)
    }
    out.push({ index: out.length, actions, actionTimes })
  }
  return { importedFrom: { ...importedFrom }, plays: out }
}
