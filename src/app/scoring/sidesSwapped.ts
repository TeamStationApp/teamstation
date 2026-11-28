import { useEffect, useRef } from 'react'

import { type GameChanges, listen } from './rosterLive'

/** A game's two teams, by side. */
export interface GameSides {
  homeTeamId: string
  awayTeamId: string
}

/** The teams a screen opened a game on, and the play generation. */
export interface OpenedGame extends GameSides {
  /** Absent when the server named none. */
  generation?: number
}

/**
 * A game's sides and generation as a read or a notice names them: a side may
 * be open (null), which no screen that scores is opened on.
 */
export interface GameSidesRead {
  homeTeamId?: string | null
  awayTeamId?: string | null
  generation?: number
}

/** What changed under the open game. */
export interface GameReplaced {
  /** Home and away were swapped. */
  swapped: boolean
  /** Its plays were reset: the generation moved on. */
  reset: boolean
}

/**
 * Calls `onReplace` once the game is no longer the one `opened` names: when
 * a `game` notice names other teams or another play generation, or when
 * `read` finds them changed. `read` is asked as soon as the screen listens
 * (a swap or reset that committed while it was opening, its notice sent
 * before anybody here listened) and on every `resync` (one made while the
 * socket was down, whose notice was never sent). A notice naming the same
 * teams and generation, or none (an older server), changes nothing.
 */
export function useGameReplaced(
  socket: GameChanges | undefined,
  gameId: string,
  opened: OpenedGame | undefined,
  read: () => Promise<GameSidesRead>,
  onReplace: (change: GameReplaced) => void
): void {
  const latest = useRef({ read, onReplace })
  latest.current = { read, onReplace }
  const home = opened?.homeTeamId
  const away = opened?.awayTeamId
  const generation = opened?.generation
  useEffect(() => {
    if (home == null || away == null) return
    let live = true
    let fired = false
    const check = (game: GameSidesRead): void => {
      if (!live || fired) return
      if (game.homeTeamId == null || game.awayTeamId == null) return
      const swapped = game.homeTeamId !== home || game.awayTeamId !== away
      const reset =
        generation != null &&
        game.generation != null &&
        game.generation !== generation
      if (!swapped && !reset) return
      fired = true
      latest.current.onReplace({ swapped, reset })
    }
    const readAgain = (): void => {
      latest.current
        .read()
        .then(check)
        .catch(() => undefined)
    }
    const stop =
      socket == null
        ? () => undefined
        : listen(socket, gameId, event => {
            if (event.type === 'change' && event.kind === 'game')
              check(event.data)
            else if (event.type === 'resync') readAgain()
          })
    readAgain()
    return () => {
      live = false
      stop()
    }
  }, [socket, gameId, home, away, generation])
}

/**
 * What the scorer is told once the game opens again. `lost` counts the
 * changes it had not saved, which are not kept; each save a phone's queue
 * gave up counts as one. `unsure` counts those sent with no answer that the
 * server's copy does not tell of: they may or may not have been kept, and
 * the scorer is not told they were lost, to score them again.
 */
export function replacedNotice(
  change: GameReplaced,
  lost: number,
  unsure = 0
): string {
  if (!change.reset)
    return lost > 0
      ? unsure > 0
        ? 'Home and away were swapped, so changes not yet saved before the swap were not kept, and others may not have been.'
        : 'Home and away were swapped, so changes not yet saved before the swap were not kept.'
      : unsure > 0
        ? 'Home and away were swapped, so changes not yet saved before the swap may not have been kept.'
        : 'Home and away were swapped.'
  const what = change.swapped
    ? 'Home and away were swapped and the game was reset'
    : 'This game was reset'
  const changes = (count: number): string =>
    count === 1 ? '1 change' : `${count} changes`
  if (lost === 0)
    return unsure === 0
      ? `${what}.`
      : `${what}, so ${changes(unsure)} not yet saved before the reset may not have been kept.`
  const kept = `${what}, so ${changes(lost)} not yet saved before the reset ${lost === 1 ? 'was' : 'were'} not kept`
  return unsure === 0
    ? `${kept}.`
    : `${kept}, and ${unsure} more may not have been.`
}

/** The full announcement and its two-line presentation on a narrow phone. */
export function replacedReport(
  change: GameReplaced,
  lost: number,
  unsure = 0
): {
  text: string
  compact?: string
} {
  const text = replacedNotice(change, lost, unsure)
  if (lost === 0 && unsure === 0) return { text }
  const result = change.reset
    ? change.swapped
      ? 'Reset and swapped.'
      : 'Game reset.'
    : 'Home and away swapped.'
  return {
    text,
    compact: [
      result,
      lost > 0 && `${lost} ${lost === 1 ? 'edit' : 'edits'} lost.`,
      unsure > 0 && `${unsure} unconfirmed.`
    ]
      .filter(Boolean)
      .join(' ')
  }
}
