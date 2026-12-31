import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Text, View } from 'react-native'

import type { GameChangeData, GameSocketEvent } from '../../common/gameSocket'
import { lstrings } from '../locales/strings'
import { useTheme } from '../theme/ThemeContext'

/** The part of the app's `GameSocket` a screen hears one game's changes on. */
export interface GameChanges {
  subscribe: (
    gameId: string,
    listener: (event: GameSocketEvent) => void
  ) => () => void
}

/**
 * Hears one game's changes, or nothing where the socket cannot be had (a
 * platform with no WebSocket, or an API address it cannot be found from):
 * the screen then works as it did without one. Returns the way to stop.
 */
export function listen(
  socket: GameChanges,
  gameId: string,
  listener: (event: GameSocketEvent) => void
): () => void {
  try {
    return socket.subscribe(gameId, listener)
  } catch {
    return () => undefined
  }
}

/** Both sides' lineups with their digest, as a read and a change give them. */
export type RosterLineups = GameChangeData['lineups']

/** Another device's lineups, and those the server held before them. */
export interface HeardLineups {
  /** Before the first change not read in yet. None when they were never read. */
  was?: RosterLineups
  now: RosterLineups
}

/**
 * The lineups digests a roster screen has seen, to tell another device's
 * change from its own.
 *
 * It keeps the last digest it read or saved. While a read or the screen's own
 * save is out, all lineups heard are held. When a read answers, held lineups
 * whose digest is the answer's are already in what was read and are dropped,
 * and any others are heard then. When the screen's own save answers, all that
 * are held are dropped: the save replayed the game as stored, so it was
 * written over whatever was heard before it answered. Otherwise lineups whose
 * digest differs from the kept one are somebody else's change: the digest is
 * kept, and `foreign` is told of them.
 */
export class LineupDigests {
  private kept: string | undefined
  private waiting = 0
  private held: RosterLineups[] = []

  constructor(private readonly foreign: (lineups: RosterLineups) => void) {}

  /** A read or a save is out: hold what is heard until it answers. */
  hold(): void {
    this.waiting++
  }

  /**
   * The read or save answered with the server's digest, or failed (no
   * digest), which leaves the kept one, and what was held, as they were.
   * A save that answers (`saved`) drops everything held.
   */
  answered(digest: string | undefined, saved = false): void {
    this.waiting = Math.max(0, this.waiting - 1)
    if (digest != null) {
      this.kept = digest
      this.held = saved ? [] : this.held.filter(each => each.digest !== digest)
    }
    if (this.waiting > 0) return
    const held = this.held
    this.held = []
    for (const each of held) this.heard(each)
  }

  /** A `lineups` change arrived with these. */
  heard(lineups: RosterLineups): void {
    if (this.waiting > 0) {
      this.held.push(lineups)
      return
    }
    if (lineups.digest === this.kept) return
    this.kept = lineups.digest
    this.foreign(lineups)
  }
}

export interface RosterLiveOptions {
  /** The app's game socket; without one nothing is followed. */
  socket?: GameChanges
  gameId: string
  /** Whether the draft holds changes not saved. */
  dirty: boolean
  /** Reads the lineups as the server holds them now. */
  read: () => Promise<RosterLineups>
  /**
   * Whether another device's lineups, heard over unsaved changes, are to be
   * warned about. Asked for each it hears, and for those `undrawn`; without
   * it, all are.
   */
  concerns?: (lineups: RosterLineups) => boolean
  /**
   * Lineups the screen knows of and has not drawn its editor from: put off
   * while the editor holds a sheet or a change, or not read in. Over unsaved
   * changes, or as soon as there are any, they are judged as lineups heard.
   */
  undrawn?: RosterLineups
  /**
   * Whether the screen has read the game in since these were heard. With it,
   * `RosterLive.heard` keeps what was heard.
   */
  readIn?: (lineups: RosterLineups) => boolean
  /**
   * Another device changed the lineups under a clean draft, to these: read
   * the game again and start the draft over from it.
   */
  onReload: (lineups: RosterLineups) => void
}

export interface RosterLive {
  /**
   * Somebody else changed the lineups under unsaved changes, and it concerns
   * them: the screen shows `RosterConflictBanner` while the draft stays dirty.
   */
  conflict: boolean
  /** What another device has changed since `start`, for a screen's `readIn`. */
  heard?: HeardLineups
  /**
   * Starts following: holds what is heard while the digest is read. A screen
   * calls it as it opens, before it reads the game, so a change that lands
   * in between is heard.
   */
  start: () => void
  /** Stops following, as the screen closes. */
  stop: () => void
  /**
   * The screen's own save is out, answering with the digest it stored. What
   * is heard meanwhile waits for it: a success was written over it, and
   * clears the warning, as the last save wins; a failure hears it then.
   * `replaces` is false for a save that leaves the lineups others changed as
   * they are (who may play): the warning of those stays.
   */
  saving: (answer: Promise<string>, replaces?: boolean) => void
  /** Drops the warning: the screen has gone back to the server's copy. */
  clear: () => void
}

/**
 * A roster screen following the game socket's `lineups` changes while it is
 * open: a clean draft is read again (`onReload`), and a dirty one is left
 * alone, under a warning if the change `concerns` it. A dirty draft that a
 * change was heard over is read again once it becomes clean, warned or not.
 * The scorekeeper's roster sheet and the coach's screen each follow this way.
 */
export function useRosterLive(options: RosterLiveOptions): RosterLive {
  const { socket, gameId, dirty, undrawn } = options
  const [conflict, setConflict] = useState(false)
  const latest = useRef(options)
  latest.current = options
  const digests = useRef<LineupDigests | undefined>(undefined)
  // The last change judged over the unsaved changes, warned of or not.
  const over = useRef<RosterLineups | undefined>(undefined)
  const judge = useCallback((lineups: RosterLineups): void => {
    over.current = lineups
    if (latest.current.concerns?.(lineups) ?? true) setConflict(true)
  }, [])
  const [heard, setHeard] = useState<HeardLineups>()
  const lastHeard = useRef<HeardLineups | undefined>(undefined)
  const keepHeard = useCallback((next: HeardLineups | undefined): void => {
    lastHeard.current = next
    setHeard(next)
  }, [])
  useEffect(() => {
    if (socket == null) return
    let live = true
    const stop = listen(socket, gameId, event => {
      const following = digests.current
      if (following == null) return
      if (event.type === 'change' && event.kind === 'lineups') {
        following.heard(event.data)
        return
      }
      // Changes may have been missed while the socket was down.
      if (event.type !== 'resync') return
      latest.current
        .read()
        .then(lineups => {
          if (live && digests.current === following) following.heard(lineups)
        })
        .catch(() => undefined)
    })
    return () => {
      live = false
      stop()
    }
  }, [socket, gameId])
  const start = useCallback(() => {
    if (latest.current.socket == null) return
    /** The lineups as this opening first read them. */
    let opened: RosterLineups | undefined
    const following = new LineupDigests(lineups => {
      if (digests.current !== following) return
      const { dirty, onReload, readIn } = latest.current
      if (readIn != null) {
        const last = lastHeard.current
        const was =
          last == null ? opened : readIn(last.now) ? last.now : last.was
        keepHeard({ was, now: lineups })
      }
      if (dirty) judge(lineups)
      else onReload(lineups)
    })
    digests.current = following
    over.current = undefined
    setConflict(false)
    keepHeard(undefined)
    following.hold()
    latest.current.read().then(
      lineups => {
        opened = lineups
        following.answered(lineups.digest)
      },
      () => {
        following.answered(undefined)
      }
    )
  }, [judge, keepHeard])
  const stop = useCallback(() => {
    digests.current = undefined
    over.current = undefined
    setConflict(false)
    keepHeard(undefined)
  }, [keepHeard])
  const saving = useCallback((answer: Promise<string>, replaces = true) => {
    const following = digests.current
    if (following == null) {
      answer.catch(() => undefined)
      return
    }
    following.hold()
    answer.then(
      digest => {
        if (replaces && digests.current === following) {
          over.current = undefined
          setConflict(false)
        }
        following.answered(digest, true)
      },
      () => {
        following.answered(undefined)
      }
    )
  }, [])
  const clear = useCallback(() => {
    over.current = undefined
    setConflict(false)
  }, [])
  useEffect(() => {
    if (dirty && undrawn != null) judge(undrawn)
  }, [dirty, undrawn, judge])
  // Changes undone by hand leave nothing to protect: take theirs.
  useEffect(() => {
    const theirs = over.current
    if (dirty || theirs == null) return
    over.current = undefined
    setConflict(false)
    latest.current.onReload(theirs)
  }, [conflict, dirty])
  return { conflict: conflict && dirty, heard, start, stop, saving, clear }
}

/**
 * The warning at the top of a roster screen whose unsaved changes another
 * device's change has arrived under, in the yellow outline of the scoring
 * instructions.
 */
export function RosterConflictBanner(): React.ReactElement {
  const theme = useTheme()
  return (
    <View
      testID="Roster conflict"
      accessibilityRole="alert"
      style={{
        borderRadius: theme.rem(theme.radiusRem),
        borderWidth: 2,
        borderColor: theme.scoringInstructionBorder,
        backgroundColor: theme.scoringInstructionBackground,
        paddingHorizontal: 8,
        paddingVertical: 6
      }}
    >
      <Text
        style={{
          color: theme.scoringCountdownColor,
          fontFamily: theme.semiBoldTextFont,
          fontSize: 14,
          lineHeight: 18
        }}
      >
        {lstrings.scoring_roster_conflict}
      </Text>
    </View>
  )
}
