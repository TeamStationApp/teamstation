import { useEffect, useRef, useState } from 'react'

import type { TeamStationClient } from '../../../common/api'
import type { WallTimeline } from '../../../common/wallTimeline'
import { realSchedule, type Schedule } from '../../scoreboard/scoreboardSocket'
import { appendPoll, pollAfter } from './wallTimeline'

/** How often a live video's timeline is asked for the points it has gained. */
export const WALL_POLL_MS = 4000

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
 * recording's own (`rereadWallTimeline`).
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
      let asking = false
      const later = (run: () => Promise<void>): void => {
        due = true
        cancels.push(
          schedule(() => {
            due = false
            run().catch(() => undefined)
          }, WALL_POLL_MS)
        )
      }
      const whole = async (): Promise<void> => {
        asking = true
        await readWhole()
        asking = false
        if (done || !owed) return
        owed = false
        if (!due) await whole()
      }
      const readWhole = async (): Promise<void> => {
        try {
          const timeline = await client.wallTimeline(id)
          if (done) return
          put(id, timeline)
          if (timeline.live) later(poll)
        } catch {
          // A stream that is meant to be live is worth asking again; a
          // recording that cannot be placed is not going to change.
          if (!done && live) later(whole)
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
        if (asking) owed = true
        else if (!due) whole().catch(() => undefined)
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
