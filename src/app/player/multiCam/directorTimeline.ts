/**
 * The auto-director's timeline, as the rough preview reads it.
 *
 * The file is JSON Lines: a header line naming the game's angles, then one
 * cut per line, each with the UTC instant it happens (`at`, ISO 8601 to the
 * millisecond) and the angle's video id. A line without its newline is still
 * being written and is not read.
 *
 * Auto shows the angles in three quadrants of the grid and the angle the
 * director has on air in the fourth, the upper right, so a person can judge
 * each cut against everything the cameras saw.
 */

export interface DirectorAngle {
  videoId: string
  role: string
}

export interface DirectorCut {
  atMs: number
  at: string
  videoId: string
  rule: string
  confidence: number
}

export interface DirectorTimeline {
  gameId: string
  timelineId: string
  angles: DirectorAngle[]
  cuts: DirectorCut[]
}

const ISO_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const ROLE_ORDER = ['first', 'third', 'home']

/** The quadrant the program takes: the upper right, in reading order. */
export const PROGRAM_QUADRANT = 1

type Json = Record<string, unknown>

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function lineOf(text: string): Json | null {
  try {
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === 'object' && parsed !== null
      ? (parsed as Json)
      : null
  } catch {
    return null
  }
}

/** The timeline, or null when the text has no usable header. */
export function parseTimeline(text: string): DirectorTimeline | null {
  const complete = text.slice(0, text.lastIndexOf('\n') + 1)
  const lines = complete.split('\n').filter(line => line.trim() !== '')
  const header = lines.length > 0 ? lineOf(lines[0]) : null
  if (header?.type !== 'timeline' || !Array.isArray(header.angles)) return null
  const angles = (header.angles as Json[])
    .filter(angle => typeof angle.videoId === 'string')
    .map(angle => ({
      videoId: String(angle.videoId),
      role: textOf(angle.role)
    }))
  const known = new Set(angles.map(angle => angle.videoId))
  const cuts: DirectorCut[] = []
  for (const line of lines.slice(1)) {
    const cut = lineOf(line)
    if (cut?.type !== 'cut') continue
    const at = String(cut.at)
    const videoId = String(cut.videoId)
    if (!ISO_MS.test(at) || !known.has(videoId)) continue
    cuts.push({
      atMs: Date.parse(at),
      at,
      videoId,
      rule: textOf(cut.rule),
      confidence: typeof cut.confidence === 'number' ? cut.confidence : 0
    })
  }
  cuts.sort((a, b) => a.atMs - b.atMs)
  return {
    gameId: textOf(header.gameId),
    timelineId: textOf(header.timelineId),
    angles,
    cuts
  }
}

/** The cut on air at a wall time: the last one at or before it. */
export function cutAt(cuts: DirectorCut[], wallMs: number): DirectorCut | null {
  let low = 0
  let high = cuts.length - 1
  let found: DirectorCut | null = null
  while (low <= high) {
    const middle = (low + high) >> 1
    if (cuts[middle].atMs <= wallMs) {
      found = cuts[middle]
      low = middle + 1
    } else {
      high = middle - 1
    }
  }
  return found
}

/** The angles in the order Auto shows them: first, third, home. */
export function autoOrder(timeline: DirectorTimeline): string[] {
  const rank = (role: string): number => {
    const at = ROLE_ORDER.indexOf(role)
    return at < 0 ? ROLE_ORDER.length : at
  }
  return [...timeline.angles]
    .sort((a, b) => rank(a.role) - rank(b.role))
    .map(angle => angle.videoId)
}

/**
 * The quadrants the angles take, given the four of a full grid: every one
 * but the program's, in reading order, as many as there are angles.
 */
export function angleQuadrants<T>(quadrants: T[], angles: number): T[] {
  return quadrants
    .filter((_, index) => index !== PROGRAM_QUADRANT)
    .slice(0, angles)
}
