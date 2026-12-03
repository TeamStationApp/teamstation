/**
 * The watched time a video-watch scenario can expect, from the play it
 * measured itself. Pure, but for `timed`, which reads the runner's clock.
 *
 * The app counts watched time on its own clock while the video plays in
 * front (`src/common/observability/watch.ts`). How long that is depends on
 * how long each step of the scenario took, and a phone in the cloud takes
 * seconds over a step while the video plays on, so no fixed window can hold
 * it. What the scenario knows is when each step was sent and answered, on
 * the runner's clock, and where the playhead stood when it read it: a
 * stretch of play is bounded by both, and the watched time by the sum of
 * its stretches.
 *
 * Every time is ms since 1970 on the runner's clock; a playhead is seconds
 * into the take.
 */

/** A step or a read: it took effect after `after` and by `by`. */
export interface Moment {
  after: number
  by: number
}

/**
 * A point of a stretch of play: the step that began or ended it, or a read
 * inside it. `playhead` is where the playhead can have stood there, lowest
 * and highest, when it is known.
 */
export interface PlayPoint extends Moment {
  playhead?: [number, number]
}

/** The least and most watched ms. */
export interface Bounds {
  min: number
  max: number
}

/**
 * How long after the driver answers a step the app may still act on it: its
 * JavaScript thread and the player's callbacks run after the touch.
 */
export const REACT_MS = 1000

/** Runs one step and says when, on the runner's clock. */
export async function timed<T>(
  step: () => Promise<T>,
  now: () => number = Date.now
): Promise<{ value: T } & Moment> {
  const after = now()
  const value = await step()
  return { value, after, by: now() }
}

/** A transport's clock, `m:ss` or `h:mm:ss`, in seconds; null if `text` is not one. */
export function clockSeconds(text: string): number | null {
  const match = /^(?:(\d+):)?(\d{1,2}):(\d{2})$/.exec(text.trim())
  if (match == null) return null
  const [, hours, minutes, seconds] = match
  return Number(hours ?? 0) * 3600 + Number(minutes) * 60 + Number(seconds)
}

/**
 * Where the playhead can stand when the transport shows `shown` seconds:
 * the clock rounds to the second (`barParts.ts` `clock`) and is drawn a
 * little after the player moves, so half a second behind it to one ahead.
 */
export function shownPlayhead(shown: number): [number, number] {
  return [shown - 0.5, shown + 1]
}

/**
 * The watched ms of one stretch of uninterrupted play, from its points in
 * order: the step that began it, the reads made during it, the step (or the
 * read) that ended it. No seek may fall inside it.
 *
 * At least: the most the playhead surely moved between two of its points,
 * since it moves only while the video plays. At most: the runner's time from
 * the first step being sent to the last being answered, or less where reads
 * of the playhead say so — the time to a read, the playhead's move from it to
 * a later point, and the time from that point on — and then the app's
 * reaction to the last step.
 */
export function stretchBounds(points: PlayPoint[], reactMs = REACT_MS): Bounds {
  if (points.length < 2) throw new Error('A stretch has a start and an end')
  const first = points[0]
  const last = points[points.length - 1]
  let min = 0
  let max = last.by - first.after
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      const from = points[i].playhead
      const to = points[j].playhead
      if (from == null || to == null) continue
      min = Math.max(min, (to[0] - from[1]) * 1000)
      const before = i === 0 ? 0 : points[i].by - first.after
      const after = j === points.length - 1 ? 0 : last.by - points[j].after
      max = Math.min(max, before + (to[1] - from[0]) * 1000 + after)
    }
  }
  return { min, max: Math.max(min, max) + reactMs }
}

/** The watched ms of the stretches together. */
export function watchWindow(stretches: Bounds[]): Bounds {
  return stretches.reduce(
    (sum, one) => ({ min: sum.min + one.min, max: sum.max + one.max }),
    { min: 0, max: 0 }
  )
}

/**
 * Whether time the app must not count, `ms` of it, would show in the
 * watched ms: only when it is longer than the window is wide.
 */
export function tells(window: Bounds, ms: number): boolean {
  return ms > window.max - window.min
}

/**
 * How long to hold a pause, or stay away, after the stretches `before` of
 * `stretches` in all: a quarter of the play surely watched so far, and long
 * enough that counting it would show in the whole window, taking each
 * stretch to come to be twice as uncertain as the widest so far (on a cloud
 * Android the later stretches, with more steps in them, came out about
 * twice as wide as the first: 3.0 s, then a window 18.4 s wide over four),
 * and the app to act on the steps around it up to `reactMs` late.
 */
export function holdMs(
  before: Bounds[],
  stretches: number,
  reactMs = REACT_MS
): number {
  if (before.length === 0) throw new Error('Hold after some play')
  const window = watchWindow(before)
  const widest = Math.max(...before.map(one => one.max - one.min))
  return Math.max(window.min / 4, widest * 2 * stretches + reactMs)
}

/**
 * The reads after a seek from where its playhead stood at `before`, from the
 * first that shows it landed: past anywhere play alone could have taken it
 * by then. Earlier reads may still show the old place, and the jump between
 * them is no play.
 */
export function landedReads<T extends PlayPoint>(
  reads: T[],
  before: PlayPoint
): T[] {
  if (before.playhead == null) return []
  const from = before.playhead[1]
  const first = reads.findIndex(
    read =>
      read.playhead != null &&
      read.playhead[0] > from + (read.by - before.after) / 1000
  )
  return first < 0 ? [] : reads.slice(first)
}

/**
 * How far a position the app reports on its own events (`pos`, the player's
 * `currentTime`) may be from the playhead at that moment: some events carry
 * the position of the player's last progress callback rather than a fresh
 * read (`watch.ts` `close`).
 */
export const POS_SLACK_S = 1

/** A playback event the app stored, with the position it reported. */
export interface ReportedEvent {
  event: string
  pos: number
}

/**
 * The stored playback events in order, `pos` as reported: the viewer's
 * turns, without `watch_progress` or the buffering the player reports
 * around them.
 */
export function playbackEvents(
  rows: Array<{ event_name: string; properties: Record<string, unknown> }>
): ReportedEvent[] {
  return rows
    .filter(
      row =>
        row.event_name !== 'watch_progress' &&
        !row.event_name.startsWith('video_buffering_')
    )
    .map(row => ({ event: row.event_name, pos: Number(row.properties.pos) }))
    .filter(one => Number.isFinite(one.pos))
}

/** The newest playback event, if any. */
export function newestEvent(
  events: ReportedEvent[]
): ReportedEvent | undefined {
  return events[events.length - 1]
}

/**
 * Where the app said the playhead stood at the phone scenario's turns: it
 * started; paused, then resumed after the hold; later paused again, sought
 * while paused and resumed after the seek; and completed. A pause and resume
 * the app makes of its own while away fall between the first resume and the
 * pause before the seek.
 */
export interface ReportedPositions {
  started: number
  paused: number
  resumed: number
  beforeSeek: number
  seeked: number
  resumedAfterSeek: number
  completed: number
}

export function reportedPositions(events: ReportedEvent[]): ReportedPositions {
  const first = (name: string, from: number): number =>
    events.findIndex((one, i) => i > from && one.event === name)
  const last = (name: string, before: number): number => {
    for (let i = before - 1; i >= 0; i--) if (events[i].event === name) return i
    return -1
  }
  const need = (index: number, what: string): number => {
    if (index < 0) throw new Error(`The stored playback has no ${what}`)
    return index
  }
  const started = need(first('video_started', -1), 'start')
  const paused = need(first('video_paused', started), 'pause after the start')
  const resumed = need(
    first('video_resumed', paused),
    'resume after the first pause'
  )
  const completed = need(first('video_completed', resumed), 'completion')
  const resumedAfterSeek = need(
    last('video_resumed', completed),
    'resume before the completion'
  )
  const seeked = need(
    last('video_seeked', resumedAfterSeek),
    'seek before the last resume'
  )
  const beforeSeek = last('video_paused', seeked)
  if (beforeSeek <= resumed)
    throw new Error(
      'The stored playback has no pause between the resume and the seek'
    )
  return {
    started: events[started].pos,
    paused: events[paused].pos,
    resumed: events[resumed].pos,
    beforeSeek: events[beforeSeek].pos,
    seeked: events[seeked].pos,
    resumedAfterSeek: events[resumedAfterSeek].pos,
    completed: events[completed].pos
  }
}

/**
 * A stretch of play bounded by app-reported positions at its ends: the
 * playhead's move between them, give or take `slackS` and less `lessMs` the
 * playhead may have moved uncounted (while away), and at most the runner's
 * `clockMs` across it; then the app's reaction to the last step.
 */
export function reportedBounds(
  from: number,
  to: number,
  clockMs: number,
  lessMs = 0,
  slackS = POS_SLACK_S,
  reactMs = REACT_MS
): Bounds {
  const min = Math.max(0, (to - from - slackS) * 1000 - lessMs)
  const max = Math.min(clockMs, (to - from + slackS) * 1000)
  return { min, max: Math.max(min, max) + reactMs }
}

/** A node of a phone's hierarchy, as far as the transport goes. */
export interface TransportNode {
  text?: string
  accessibilityText?: string
  type?: string
  bounds?: { x: number; y: number; width: number; height: number }
  children?: TransportNode[]
}

/** The native transport as read: the playhead, the take's length, its track. */
export interface Transport {
  at: number
  length: number
  track: NonNullable<TransportNode['bounds']>
}

const nodes = (node: TransportNode): TransportNode[] => [
  node,
  ...(node.children ?? []).flatMap(nodes)
]

/**
 * The full-screen player's track, "Position in the game"
 * (`MultiCamBar.native.tsx`), while the hierarchy shows it.
 */
export function trackOf(root: TransportNode): Transport['track'] | null {
  return (
    nodes(root).find(
      node =>
        node.bounds != null &&
        (node.text === 'Position in the game' ||
          node.accessibilityText === 'Position in the game' ||
          node.type === 'SeekBar' ||
          node.type?.endsWith('.SeekBar') === true)
    )?.bounds ?? null
  )
}

/**
 * The full-screen player's transport, when it shows: the track, with the
 * playhead's clock to its left and the take's length to its right, on its
 * row.
 */
export function transportOf(root: TransportNode): Transport | null {
  const all = nodes(root)
  const track = trackOf(root)
  if (track == null) return null
  const middle = track.y + track.height / 2
  const clocks = all.flatMap(node => {
    const seconds = clockSeconds(String(node.text ?? ''))
    const at = node.bounds
    if (seconds == null || at == null) return []
    const off = Math.abs(at.y + at.height / 2 - middle)
    return off <= Math.max(track.height, at.height) ? [{ seconds, at }] : []
  })
  const left = clocks
    .filter(one => one.at.x + one.at.width <= track.x + 1)
    .sort((a, b) => b.at.x - a.at.x)[0]
  const right = clocks
    .filter(one => one.at.x >= track.x + track.width - 1)
    .sort((a, b) => a.at.x - b.at.x)[0]
  if (left == null || right == null) return null
  return { at: left.seconds, length: right.seconds, track }
}
