import type { MotionVerdict } from './motion'

/**
 * How soon after a filmed grid tile's first change a stand still shows that
 * change was not its start.
 *
 * Filmed, a tile's start is the first change of its pixels that keeps on
 * changing, and the app's own UI moves them before the video does: the
 * controls fading out over a tile still saying "Camera loading…", the
 * grid's notice sliding in over it, a landing frame fading in from dim. The
 * tile then holds that frame until the grid plays every tile together, and
 * the hold reads as a freeze. A tile that stands still this soon after its
 * first change, and no later than this after the last of the other tiles
 * started, never played — unless every tile stands still with it
 * (`fromGridStart`).
 */
export const FALSE_START_SLACK_MS = 1500

/** One tile's start, moved from a false one to where it played. */
export interface Redate {
  tile: string
  /** The false start, in ms after the release. */
  fromMs: number
  /** Where it played, in ms after the release. */
  toMs: number
}

/**
 * A filmed grid step's tiles judged from the grid's start.
 *
 * The grid holds every tile until all of them can play, then plays them
 * together, so a tile standing still before that is the hold, never a
 * stall. First each tile's false starts are dropped: a freeze that begins
 * within `FALSE_START_SLACK_MS` of the tile's start, and no later than that
 * slack after the other tiles' latest start, moves the start to the first
 * change after it, and the freeze goes. Not a freeze every tile stands
 * still in once all of them have started: that is the grid stopping them
 * together, a stall. A UI change that dates every tile at once, as the
 * controls fading out over all of them do, followed by every tile holding a
 * landing frame until the grid plays, reads the same, and is judged a stall
 * too: on film a grid that played for a fade's length and stopped (a stall
 * 200 ms after the start was filmed) cannot be told from one that never
 * played. It errs to a failure the film then shows, never to a missed
 * stall. The filmed openings never held every tile: a tile still saying
 * "Camera loading…" keeps changing as that fades. The grid's start is then
 * the latest of the starts, and is judged against the start budget as any
 * start is. Every freeze, or the part of one, after the
 * grid's start counts: a tile that stalls after the grid played still
 * fails.
 *
 * Left as they are when any tile never started (the step fails on that), or
 * when there is only one tile.
 */
export function fromGridStart<
  T extends { tile: string; motion: MotionVerdict }
>(
  tiles: T[],
  releaseAtMs: number,
  freezeMs: number
): { tiles: T[]; redates: Redate[]; gridStartMs: number | null } {
  if (tiles.length < 2 || tiles.some(tile => tile.motion.startMs == null)) {
    return { tiles, redates: [], gridStartMs: null }
  }
  const redates: Redate[] = []
  const started = tiles.map((tile, index) => {
    const others = tiles
      .filter((_, other) => other !== index)
      .map(other => other.motion.startMs!)
    const lastOther = Math.max(...others)
    const lastStart = Math.max(lastOther, tile.motion.startMs!)
    let startMs = tile.motion.startMs!
    let freezes = [...tile.motion.freezes]
    for (;;) {
      const first = freezes[0]
      if (first == null) break
      const fromMs = first.fromMs - releaseAtMs
      if (
        fromMs - startMs > FALSE_START_SLACK_MS ||
        fromMs > lastOther + FALSE_START_SLACK_MS
      ) {
        break
      }
      // The grid stopped every tile together after they had all started.
      const together =
        fromMs >= lastStart &&
        tiles.every(
          (other, at) =>
            at === index ||
            other.motion.freezes.some(
              freeze => freeze.fromMs < first.toMs && freeze.toMs > first.fromMs
            )
        )
      if (together) break
      const stillUntilMs = first.toMs - releaseAtMs
      const playedMs =
        tile.motion.coverage?.movedMs?.find(atMs => atMs > stillUntilMs) ??
        stillUntilMs
      redates.push({ tile: tile.tile, fromMs: startMs, toMs: playedMs })
      startMs = playedMs
      freezes = freezes.slice(1)
    }
    return { tile, startMs, freezes }
  })
  const gridStartMs = Math.max(...started.map(one => one.startMs))
  const gridStartAt = releaseAtMs + gridStartMs
  return {
    tiles: started.map(({ tile, startMs, freezes }) => {
      const after = freezes
        .map(freeze => ({
          fromMs: Math.max(freeze.fromMs, gridStartAt),
          toMs: freeze.toMs
        }))
        .filter(freeze => freeze.toMs - freeze.fromMs > freezeMs)
      return {
        ...tile,
        motion: {
          ...tile.motion,
          startMs,
          freezes: after,
          longestFreezeMs: after.reduce(
            (most, freeze) => Math.max(most, freeze.toMs - freeze.fromMs),
            0
          )
        }
      }
    }),
    redates,
    gridStartMs
  }
}
