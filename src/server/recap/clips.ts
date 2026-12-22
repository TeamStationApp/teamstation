import type { RecapClip } from '../../common/gameRecap'
import { GAME_OVER_TYPE } from '../games/scoringActivity'
import { leadFor, toOffset } from '../highlights'
import type { HighlightSettings } from '../settings'

/** What a play's clip is worked out from: columns alone, never its document. */
export interface RecapClipEvent {
  atBatIndex: number
  startTime: Date | string | null
  /** The scorekeeper's tap. The play itself happened before it. */
  endTime: Date | string | null
  eventType: string | null
  timeNudgeSec: number
  isScoringPlay: boolean | null
  hidden: boolean
}

/** One ready, visible recording of the game. */
export interface RecapClipVideo {
  id: string
  kind: string
  start_at: Date | string | null
  sync_offset_sec: number
  /** Null for a length nobody has read yet: nothing then cuts a clip off. */
  duration_sec: number | null
}

/** How long before the next scoring play a clip stops. */
const BEFORE_NEXT_SEC = 5
/** How long after its play a clip stops, with no scoring play to stop at. */
const TAIL_SEC = 12

/** The program file first, then by kind, then by id, as a player's page. */
function byPreference(a: RecapClipVideo, b: RecapClipVideo): number {
  const program = Number(b.kind === 'program') - Number(a.kind === 'program')
  if (program !== 0) return program
  const [left, right] = a.kind === b.kind ? [a.id, b.id] : [a.kind, b.kind]
  return left < right ? -1 : left > right ? 1 : 0
}

/**
 * Where each play is on video, by its number, for the plays that are. A clip
 * starts where the play's highlight does and runs to just before the next
 * scoring play, so a sentence shows what followed from its play. Two scoring
 * plays close together would leave the first no time at all, so a scoring
 * play is stopped at only when that leaves time after this one. A play held
 * by several recordings takes the first of them, so a recap stays on one
 * camera and every read answers alike.
 */
export function recapClips(
  events: readonly RecapClipEvent[],
  videos: readonly RecapClipVideo[],
  settings: HighlightSettings
): Record<string, RecapClip> {
  const plays = events
    .filter(event => event.eventType !== GAME_OVER_TYPE)
    .flatMap(event => {
      const tap = event.endTime ?? event.startTime
      if (tap == null) return []
      // As a highlight finds it: the tap, corrected, less the node's lag.
      const at =
        new Date(tap).getTime() + (event.timeNudgeSec - settings.lagSec) * 1000
      return [{ event, at }]
    })
    .sort((a, b) => a.event.atBatIndex - b.event.atBatIndex)
  const ordered = [...videos].sort(byPreference)

  const clips: Record<string, RecapClip> = {}
  // Walked from the last play back, so each finds the scoring plays after it
  // already gathered, the nearest at the end.
  const cutoffs: number[] = []
  for (const { event, at } of plays.reverse()) {
    if (!event.hidden) {
      const end =
        cutoffs.findLast(cutoff => cutoff > at) ?? at + TAIL_SEC * 1000
      const start = at - leadFor(event.eventType, settings) * 1000
      const clip = clipIn(ordered, { start, at, end })
      if (clip != null) clips[String(event.atBatIndex)] = clip
    }
    if (event.isScoringPlay === true) cutoffs.push(at - BEFORE_NEXT_SEC * 1000)
  }
  return clips
}

/** The first of these recordings that holds the play, cut to its length. */
function clipIn(
  videos: readonly RecapClipVideo[],
  moments: { start: number; at: number; end: number }
): RecapClip | undefined {
  for (const video of videos) {
    if (video.start_at == null) continue
    const startedAt = new Date(video.start_at).getTime()
    const offset = (moment: number): number =>
      toOffset(moment, startedAt, video.sync_offset_sec)
    const length = video.duration_sec ?? Infinity
    const at = offset(moments.at)
    const start = Math.max(0, offset(moments.start))
    const end = Math.min(length, offset(moments.end))
    if (at >= 0 && at <= length && end > start)
      return { videoId: video.id, start, end }
  }
  return undefined
}
