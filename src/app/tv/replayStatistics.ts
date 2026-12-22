import type { TeamStationClient } from '../../common/api'
import type { ReplayBoxScore } from '../../common/replay/replayBoxScore'
import type { BoardLine } from '../../common/scoring/boardLineTypes'
import { boardAt } from '../player/scoreboardOverlay/boardAt'

export { startingBox } from '../../common/replay/startingBox'

export interface ReplayStatistics {
  boxes: Array<{
    at: number
    box: ReplayBoxScore | null
    message?: string | null
  }>
  message: string | null
  /** The read did not arrive, and asking again may help: not a 401 or 403. */
  failed: boolean
}

/** Missing early records are a playhead state, not a failed data request. */
export function statisticsAt(
  statistics: Pick<ReplayStatistics, 'boxes' | 'message'>,
  wall: number | null
): { box: ReplayBoxScore | undefined; message: string | null } {
  const step = boardAt(statistics.boxes, wall)
  const box = step?.box ?? undefined
  return {
    box,
    message:
      box !== undefined
        ? null
        : (step?.message ??
          statistics.message ??
          (statistics.boxes.length > 0
            ? 'Statistics begin with the first recorded play.'
            : null))
  }
}

/** The server refused this viewer: the same question gets the same answer. */
export function isDenied(error: unknown): boolean {
  const status = (error as { status?: number } | null)?.status
  return status === 401 || status === 403
}

/**
 * The box score at every moment of a game. The board, the line score and the
 * teams' names are the player's own hooks' to read.
 */
export async function readTvStatistics(
  client: TeamStationClient,
  gameId: string
): Promise<ReplayStatistics> {
  try {
    const data = await client.gameStatistics(gameId)
    return {
      boxes: [
        ...(data.initial === null
          ? []
          : [{ at: -Infinity, box: data.initial }]),
        ...data.boxes
      ],
      message:
        data.boxes.length === 0 && data.initial === null
          ? 'Statistics are not available in the recorded plays.'
          : null,
      failed: false
    }
  } catch (error) {
    const denied = isDenied(error)
    return {
      boxes: [],
      message: denied
        ? 'You do not have access to these statistics.'
        : 'Statistics could not load. Retry statistics.',
      failed: !denied
    }
  }
}

/** Both static and slide-up scores are projections of the very same replay box. */
export function lineOf(box: ReplayBoxScore): BoardLine {
  const side = (which: 'away' | 'home'): BoardLine['away'] => ({
    innings: box[which].innings,
    r: box[which].runs,
    h: box[which].hits,
    e: box[which].errors
  })
  return { away: side('away'), home: side('home') }
}
