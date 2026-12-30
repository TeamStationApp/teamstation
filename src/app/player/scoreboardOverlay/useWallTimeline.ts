import { useEffect, useRef, useState } from 'react'

import type { TeamStationClient } from '../../../common/api'
import type { WallTimeline } from '../../../common/wallTimeline'
import { realSchedule, type Schedule } from '../../scoreboard/scoreboardSocket'
import { retryable, retryDelayMs, WALL_POLL_MS } from '../readRetry'
import { appendPoll, pollAfter } from './wallTimeline'

export { WALL_POLL_MS }

/** One video whose timeline is wanted, and whether it is streaming now. */
export interface TimelineWanted {
  id: string
  live: boolean
}

/** Who holds a video's timeline, to read it again (`rereadWallTimeline`). */
const holders = new Set<(videoId: string) => void>()

/**
 * Reads a video's timeline whole again, wherever one is held: the game clock
 * has just read a finished stream's own points, which replace the live ones
 * some time after the stream ends. Held on, the live points would place its
 * pictures against spans they no longer agree with.
 */
export function rereadWallTimeline(videoId: string): void {
  for (const holder of [...holders]) holder(videoId)
}

/**
 * The wall-clock timelines of a set of videos, by id: each fetched whole,
 * then, while the server says it is live, asked every `WALL_POLL_MS` for the
 * points after the last one held, which are appended. While it holds only
 * the video's start, because no point had been stored yet, it asks for the
 * whole timeline again instead (`pollAfter`, `appendPoll`).
 *
 * When a poll says the stream has ended, the whole timeline is fetched again:
 * the recording's own points replace the live ones (`finishVideo`). A video
 * whose `live` changes is fetched again whole as well, which is the other
 * way a player learns the stream ended. The points may still be the live
 * ones then: it is fetched once more as the game clock says they are the
 * recording's own (`rereadWallTimeline`), and asked again until it answers:
 * nothing else would replace them while the viewer stays.
 *
 * A video's timeline is missing until it has been fetched, and stays missing
 * when it cannot be: no board is drawn over a picture nobody can place.
 */
export function useWallTimelines(
  client: TeamStationClient,
  videos: readonly TimelineWanted[],
  schedule: Schedule = realSchedule
): Record<string, WallTimeline> {
  const [timelines, setTimelines] = useState<Record<string, WallTimeline>>({})
  const key = videos.map(video => `${video.id}:${String(video.live)}`).join(',')
  const wanted = useRef(videos)
  wanted.current = videos
  const shown = useRef(timelines)
  shown.current = timelines

  useEffect(() => {
    let done = false
    const cancels: Array<() => void> = []
    const held: Record<string, WallTimeline> = {}
    const put = (id: string, timeline: WallTimeline): void => {
      held[id] = timeline
      setTimelines(current => ({ ...current, [id]: timeline }))
    }

    const rereads = new Map<string, () => void>()
    for (const { id, live } of wanted.current) {
      /** A read is out or due: it sees whatever has changed by then. */
      let due = false
      /** The points changed while a whole read was out: read once more. */
      let owed = false
      /** The points held are out of date until a whole read answers. */
      let stale = shown.current[id] != null
      /** Such reads failed in a row. */
      let failures = 0
      let asking = false
      /** Calls off the whole read due after a failed one. */
      let callOff: (() => void) | null = null
      /** A failed read's wait can be a minute: the points are in now. */
      const waitNoMore = (): void => {
        if (callOff == null) return
        callOff()
        callOff = null
        due = false
      }
      const later = (
        run: () => Promise<void>,
        ms = WALL_POLL_MS
      ): (() => void) => {
        due = true
        const cancel = schedule(() => {
          due = false
          callOff = null
          run().catch(() => undefined)
        }, ms)
        cancels.push(cancel)
        return cancel
      }
      const whole = async (): Promise<void> => {
        asking = true
        await readWhole()
        asking = false
        if (done || !owed) return
        owed = false
        waitNoMore()
        if (!due) await whole()
      }
      const readWhole = async (): Promise<void> => {
        try {
          const timeline = await client.wallTimeline(id)
          if (done) return
          // Changed while this was out: the read owed after it answers that.
          if (!owed) stale = false
          failures = 0
          put(id, timeline)
          if (timeline.live) later(poll)
        } catch (error) {
          if (done) return
          // A stream that is meant to be live is worth asking again, and so
          // are points that have been replaced; a recording that cannot be
          // placed is not going to change.
          if (live) callOff = later(whole)
          else if (stale && retryable(error)) {
            failures += 1
            callOff = later(whole, retryDelayMs(failures, error))
          }
        }
      }
      const poll = async (): Promise<void> => {
        due = true
        const before = held[id]
        try {
          const polled = await client.wallTimeline(id, pollAfter(before))
          if (done) return
          if (!polled.live) {
            due = false
            stale = true
            await whole()
            return
          }
          put(id, appendPoll(before, polled))
        } catch {
          // Missed one: the next poll asks from the same point.
        }
        if (!done) later(poll)
      }
      rereads.set(id, () => {
        stale = true
        if (asking) {
          owed = true
          return
        }
        waitNoMore()
        if (!due) whole().catch(() => undefined)
      })
      whole().catch(() => undefined)
    }
    const reread = (id: string): void => {
      rereads.get(id)?.()
    }
    holders.add(reread)
    return () => {
      done = true
      holders.delete(reread)
      for (const cancel of cancels) cancel()
    }
  }, [client, key, schedule])

  return timelines
}

/** One video's wall-clock timeline (`useWallTimelines`), or null. */
export function useWallTimeline(
  client: TeamStationClient,
  videoId: string | null | undefined,
  live: boolean,
  schedule?: Schedule
): WallTimeline | null {
  const timelines = useWallTimelines(
    client,
    videoId == null ? NONE : [{ id: videoId, live }],
    schedule
  )
  return videoId == null ? null : (timelines[videoId] ?? null)
}

const NONE: readonly TimelineWanted[] = []
