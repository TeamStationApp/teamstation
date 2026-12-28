import type { StackControl } from '../../core/spec'
import type { PlaylistRow } from '../../faults/playlistRecord'

/**
 * Judges what players were answered when they reloaded a live playlist: that
 * each one that asked for a delta update got one, and that it stayed the same
 * size however old the game was (`src/server/media/skippablePlaylist.ts`).
 * The answers come from the fault server's playlist record, or from requests
 * a scenario made itself.
 */

/**
 * How long after a video's first request, or a cut camera's return, an answer
 * may still be whole. Each API worker answers in full until the playlist has
 * grown by the two-minute boundary since that worker first read it; the rest
 * is to spare.
 */
export const FULL_GRACE_MS = 150_000

/** How far a delta's size may be from the first one judged. */
export const FLAT_SHARE = 0.1

/** One answer to a reload, as the rule reads it. */
export type Reload = Pick<PlaylistRow, 'at' | 'asked' | 'form' | 'bytes'>

/** A camera's absence, in ms. */
export interface Cut {
  fromMs: number
  backMs: number
}

export interface DeltaVerdict {
  requests: number
  asked: number
  /** The answers past the grace, which must each be a delta. */
  judged: number
  /** How many answers came in each form. */
  forms: Record<PlaylistRow['form'], number>
  /** The smallest and largest answer judged, in bytes; null with none. */
  bytes: { least: number; most: number } | null
  /** What broke the rule, or null. */
  problem: string | null
}

/**
 * Judges one video's reloads. A cut camera's may also be whole from the cut
 * until the grace after its return, and its deltas are not held to one size,
 * since a reconnect adds lines of its own.
 */
export function judgeDeltas(reloads: Reload[], cut?: Cut): DeltaVerdict {
  const forms = { full: 0, plain: 0, dated: 0 }
  for (const { form } of reloads) forms[form]++
  const asked = reloads.filter(one => one.asked)
  const firstMs = Math.min(...reloads.map(one => one.at))
  const judged = asked.filter(
    one =>
      one.at >= firstMs + FULL_GRACE_MS &&
      (cut == null ||
        one.at < cut.fromMs ||
        one.at >= cut.backMs + FULL_GRACE_MS)
  )
  const sizes = judged.map(one => one.bytes)
  const whole = judged.filter(one => one.form === 'full')
  const uneven = judged.filter(
    one => Math.abs(one.bytes - sizes[0]) > sizes[0] * FLAT_SHARE
  )
  let problem: string | null = null
  if (asked.length === 0) problem = 'no delta was asked for'
  else if (judged.length === 0)
    problem = `no answer came more than ${FULL_GRACE_MS / 1000} s in`
  else if (whole.length > 0)
    problem = `${whole.length} of ${judged.length} answers were whole, the first at ${new Date(whole[0].at).toISOString()}`
  else if (cut == null && uneven.length > 0)
    problem = `${uneven.length} of ${judged.length} deltas were more than ${FLAT_SHARE * 100} % from the first's ${sizes[0]} bytes, one of ${uneven[0].bytes}`
  else if (cut != null && !judged.some(one => one.at >= cut.backMs))
    problem = 'no answer came once the cut was past the boundary'
  return {
    requests: reloads.length,
    asked: asked.length,
    judged: judged.length,
    forms,
    bytes:
      sizes.length === 0
        ? null
        : { least: Math.min(...sizes), most: Math.max(...sizes) },
    problem
  }
}

/** A verdict as a step records it. */
export function describeVerdict(verdict: DeltaVerdict): string {
  const { requests, asked, judged, forms, bytes, problem } = verdict
  return [
    `${requests} reloads, ${asked} asked for a delta`,
    `${forms.full} full, ${forms.plain} plain, ${forms.dated} dated`,
    `${judged} judged${bytes == null ? '' : `, ${bytes.least} to ${bytes.most} bytes`}`,
    ...(problem == null ? [] : [problem])
  ].join('; ')
}

/** The playlist record's rows since `sinceMs`, from the stack's fault server. */
export async function playlistRows(
  control: Pick<StackControl, 'call'>,
  sinceMs: number
): Promise<PlaylistRow[]> {
  const answer = (await control.call('GET', `playlists?since=${sinceMs}`)) as {
    playlists: PlaylistRow[]
  }
  return answer.playlists
}

/** A row's answer, as a line of a log. */
export function answerLine(
  row: Pick<PlaylistRow, 'form' | 'skipped' | 'listed' | 'bytes'>
): string {
  return `${row.form} skipped=${row.skipped} listed=${row.listed} bytes=${row.bytes}`
}

/**
 * The record's rows as a log for a person: how they were asked for, a verdict
 * a camera, then each row. It names the cameras by label, and neither the
 * stack nor its token.
 */
export function recordLog(options: {
  sinceMs: number
  rows: PlaylistRow[]
  /** Each camera's label and video. */
  cameras: Array<{ label: string; videoId: string }>
  verdicts: Map<string, string>
}): string {
  const { sinceMs, rows, cameras, verdicts } = options
  const labels = new Map(cameras.map(one => [one.videoId, one.label]))
  return [
    `$ curl -H 'authorization: Bearer <token>' "$STACK/__e2e/playlists?since=${sinceMs}"`,
    ...[...verdicts].map(([label, verdict]) => `${label}: ${verdict}`),
    '',
    ...rows
      .filter(row => labels.has(row.video))
      .map(
        row =>
          `${new Date(row.at).toISOString()} ${labels.get(row.video)} ${row.player} ${row.asked ? 'asked' : 'plain-request'} ${answerLine(row)}`
      ),
    ''
  ].join('\n')
}

/** One listed segment, with everything a player reads of it. */
export interface ListedSegment {
  uri: string
  duration: string
  date: string | null
  discontinuity: boolean
  /** The map it plays under. */
  map: string | null
}

const SEGMENT_FIELDS = [
  'uri',
  'duration',
  'date',
  'discontinuity',
  'map'
] as const

/** A media playlist's text: what it skips, then its listed segments. */
export function readSegments(text: string): {
  skipped: number
  segments: ListedSegment[]
  ended: boolean
} {
  let skipped = 0
  let map: string | null = null
  let duration: string | null = null
  let date: string | null = null
  let discontinuity = false
  let ended = false
  const segments: ListedSegment[] = []
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (line.startsWith('#EXT-X-SKIP:')) {
      skipped = Number(/SKIPPED-SEGMENTS=(\d+)/.exec(line)?.[1])
      // The date above a skip is the playlist's first segment's.
      date = null
    } else if (line.startsWith('#EXT-X-MAP:')) map = line
    else if (line.startsWith('#EXT-X-PROGRAM-DATE-TIME:'))
      date = line.slice('#EXT-X-PROGRAM-DATE-TIME:'.length)
    else if (line === '#EXT-X-DISCONTINUITY') discontinuity = true
    else if (line === '#EXT-X-ENDLIST') ended = true
    else if (line.startsWith('#EXTINF:'))
      duration = line.slice('#EXTINF:'.length)
    else if (line !== '' && !line.startsWith('#') && duration != null) {
      segments.push({ uri: line, duration, date, discontinuity, map })
      duration = null
      date = null
      discontinuity = false
    }
  }
  return { skipped, segments, ended }
}

/**
 * Why a delta laid over the whole playlist read just before it does not give
 * that playlist, or null when it does. The stack's two API workers may be a
 * few segments apart, so either may end first; only what both hold counts.
 */
export function joinProblem(whole: string, delta: string): string | null {
  const full = readSegments(whole).segments
  const { skipped, segments } = readSegments(delta)
  if (skipped > full.length)
    return `it skips ${skipped} segments of a playlist of ${full.length}`
  const joined = [...full.slice(0, skipped), ...segments]
  const both = Math.min(full.length, joined.length)
  if (both <= skipped) return 'it lists nothing the whole playlist holds'
  for (let at = skipped; at < both; at++) {
    // Named by field, never by value: a segment's URL is a secret.
    const wrong = SEGMENT_FIELDS.filter(
      field => joined[at][field] !== full[at][field]
    )
    if (wrong.length > 0) return `segment ${at} has another ${wrong.join(', ')}`
  }
  return null
}

/** The wall time a playlist's newest footage ends at, or null when undated. */
export function newestFootageMs(text: string): number | null {
  let at: number | null = null
  for (const { date, duration } of readSegments(text).segments) {
    if (date != null) at = Date.parse(date)
    if (at != null) at += Number.parseFloat(duration) * 1000
  }
  return at
}
