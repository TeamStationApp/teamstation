import { useCallback, useEffect, useRef, useState } from 'react'

import type { TeamStationClient, VideoSummary } from '../../common/api'
import type {
  GameRecap,
  RecapClip,
  RecapDocument
} from '../../common/gameRecap'
import type { GameSocket, GameSocketEvent } from '../../common/gameSocket'
import { REREAD_FIRST_MS, REREAD_MAX_MS } from '../plays/usePlays'

/** A game's recap as last read, or why there is none to show. */
export type RecapRead =
  /** The first read is out. */
  | { state: 'loading' }
  /** The first read failed: offline, or an error. */
  | { state: 'unavailable' }
  /** The game has no recap after all. */
  | { state: 'absent' }
  /** It is being written. */
  | { state: 'pending' }
  /** The server gave up writing it. */
  | { state: 'failed' }
  | { state: 'ready'; document: RecapDocument; clips: GameRecap['clips'] }

/** A play's video, open: a new one each time a sentence is tapped. */
export interface OpenClip {
  play: number
  clip: RecapClip
  /**
   * Where the viewer has it. The player keeps this as it plays, so that it
   * goes on as it was wherever it is drawn next: turning the phone draws it
   * in another place, and a new address is a new stream.
   */
  at: {
    sec: number
    /** Whether the viewer wants it playing. */
    plays: boolean
    /** Stopped at the clip's end, where play starts the clip again. */
    ended: boolean
    muted: boolean
  }
}

export interface UseGameRecapOptions {
  client: Pick<TeamStationClient, 'gameRecap'>
  gameId: string
  /**
   * On while the recap is on show to somebody who may read it. Off, nothing
   * is asked for, and the last read is let go: opened again, it is read anew.
   */
  enabled: boolean
  /** The game's videos, whose ready ones are what a play can be seen on. */
  videos: readonly RecapVideo[]
  /** The game socket, which says when the recap changes. */
  socket?: Pick<GameSocket, 'subscribe'>
}

type RecapVideo = Pick<
  VideoSummary,
  'id' | 'status' | 'startAt' | 'durationSec' | 'syncOffsetSec'
>

const LOADING: RecapRead = { state: 'loading' }

/** What a play's clip is worked out from: the ready videos and their clocks. */
function clipSources(videos: readonly RecapVideo[]): string {
  return JSON.stringify(
    videos
      .filter(video => video.status === 'ready')
      .map(video => [
        video.id,
        video.startAt,
        video.durationSec,
        video.syncOffsetSec
      ])
      .sort(([a], [b]) => (String(a) < String(b) ? -1 : 1))
  )
}

/**
 * A final game's written recap (`GET /games/:gameId/recap`), read when it is
 * opened and again when the game socket says that it changed, once the socket
 * hears the game (`subscribed`) and after a `resync`, and when the game's
 * ready videos change, which its clips are cut from. Each read overtakes the one
 * before it. One that fails with an answer already held keeps that and tries
 * again, waiting longer each time, since what asked for it may be the last
 * news of the game. `retry` starts over after a first read has failed.
 *
 * It also holds the clip a sentence opened (`openClip`). That plays on
 * through later reads while its play still has a clip and its own video is
 * still in the game, and is let go with the text otherwise.
 */
export function useGameRecap(options: UseGameRecapOptions): {
  read: RecapRead
  retry: () => void
  open: OpenClip | null
  openClip: (play: number) => void
} {
  const { client, gameId, enabled, socket } = options
  // Kept with the game it is of: another game's is never drawn, not even in
  // the render that changes the game. Let go in the render that turns it off,
  // so a tap that leaves the recap draws the screen once.
  const [held, setHeld] = useState<{
    client: UseGameRecapOptions['client']
    gameId: string
    read: RecapRead
  }>({ client, gameId, read: LOADING })
  const kept = enabled && held.client === client && held.gameId === gameId
  const read = kept ? held.read : LOADING
  if (!kept && held.read !== LOADING) setHeld({ client, gameId, read: LOADING })
  const [attempt, setAttempt] = useState(0)
  const again = useRef<() => void>(() => undefined)

  useEffect(() => {
    if (!enabled) return
    let request = 0
    let answered = false
    let failures = 0
    let wait: ReturnType<typeof setTimeout> | undefined
    const show = (read: RecapRead): void => {
      setHeld({ client, gameId, read })
    }
    const readNow = (): void => {
      clearTimeout(wait)
      const mine = ++request
      client.gameRecap(gameId).then(
        recap => {
          if (mine !== request) return
          answered = true
          failures = 0
          show(
            recap.document == null
              ? { state: recap.status === 'ready' ? 'failed' : recap.status }
              : {
                  state: 'ready',
                  document: recap.document,
                  clips: recap.clips
                }
          )
        },
        () => {
          if (mine !== request) return
          if (!answered) {
            show({ state: 'unavailable' })
            return
          }
          wait = setTimeout(
            readNow,
            Math.min(REREAD_FIRST_MS * 2 ** failures, REREAD_MAX_MS)
          )
          failures += 1
        }
      )
    }
    again.current = readNow
    readNow()
    return () => {
      // A read still out lands nowhere.
      request += 1
      clearTimeout(wait)
      again.current = () => undefined
    }
  }, [client, gameId, enabled, attempt])

  useEffect(() => {
    if (!enabled || socket == null) return
    const hear = (event: GameSocketEvent): void => {
      // A change sent before the server had this game on the socket never
      // came: a recap can be written between its first read and that.
      if (
        event.type === 'subscribed' ||
        event.type === 'resync' ||
        (event.type === 'change' && event.kind === 'recap')
      )
        again.current()
    }
    try {
      return socket.subscribe(gameId, hear)
    } catch {
      // A host without a socket transport shows the recap as last read.
      return undefined
    }
  }, [socket, gameId, enabled])

  const sources = clipSources(options.videos)
  const readWith = useRef<string | undefined>(undefined)
  useEffect(() => {
    // The read that opened it, or that started over, already has these.
    if (enabled && readWith.current != null && readWith.current !== sources)
      again.current()
    readWith.current = enabled ? sources : undefined
  }, [enabled, sources])

  const retry = useCallback(() => {
    setHeld({ client, gameId, read: LOADING })
    setAttempt(value => value + 1)
  }, [client, gameId])

  const [opened, setOpened] = useState<OpenClip | null>(null)
  const open =
    opened != null &&
    read.state === 'ready' &&
    read.clips[String(opened.play)] != null &&
    options.videos.some(({ id }) => id === opened.clip.videoId)
      ? opened
      : null
  // Closed for good: a clip that comes back does not open by itself.
  if (open !== opened) setOpened(open)
  const clips = read.state === 'ready' ? read.clips : undefined
  const openClip = useCallback(
    (play: number) => {
      const clip = clips?.[String(play)]
      if (clip == null) return
      setOpened(last => ({
        play,
        clip,
        at: {
          sec: clip.start,
          plays: true,
          ended: false,
          muted: last?.at.muted ?? false
        }
      }))
    },
    [clips]
  )
  return { read, retry, open, openClip }
}
