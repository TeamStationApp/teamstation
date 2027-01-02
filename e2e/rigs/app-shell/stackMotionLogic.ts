/**
 * What the navigation specs (`app-shell/navigation/*`) make of what they
 * read, as values: the transforms a page sampled frame by frame, a phone's
 * hierarchy, a recording's frames and a screenshot's pixels. No browser or
 * device here; `stackWeb.ts` and `stackPhone.ts` drive them.
 */

/** One scene or page wrapper's offset on one animation frame. */
export interface Sample {
  t: number
  key: string
  role: string
  x: number
  y: number
}

/** The samples of wrappers in `role` (`incoming`, `outgoing`, …). */
export function of(samples: Sample[], role: string): Sample[] {
  return samples.filter(sample => sample.role === role)
}

/** Never rising from one value to the next. */
export function falling(values: number[]): boolean {
  return values.every(
    (value, index) => index === 0 || value <= values[index - 1]
  )
}

/** Never falling from one value to the next. */
export function rising(values: number[]): boolean {
  return values.every(
    (value, index) => index === 0 || value >= values[index - 1]
  )
}

/**
 * What a check made on the held frame says went wrong: its words hold
 * `false` or `missing` where something was not as it must be.
 */
export function heldCheckFailed(extra: string | undefined): boolean {
  return extra != null && /false|missing/.test(extra)
}

/**
 * The push of a player over his team, as a 402-wide phone draws it: the
 * player comes in from the right edge and slides left, and the team goes
 * left by a parallax of 110 to 125 points. Each problem in words.
 */
export function pushProblems(samples: Sample[]): string[] {
  const incoming = of(samples, 'incoming').map(sample => sample.x)
  const outgoing = of(samples, 'outgoing').map(sample => sample.x)
  const problems: string[] = []
  if (!(incoming.length > 2 && falling(incoming)))
    problems.push(`incoming does not slide left: ${incoming.join(',')}`)
  if (!(incoming[0] > 300)) problems.push(`incoming starts at ${incoming[0]}`)
  const deepest = Math.min(...outgoing)
  if (!(deepest <= -110 && deepest >= -125))
    problems.push(`outgoing reaches ${deepest}`)
  return problems
}

/**
 * A game's section change on or off Videos: the two layouts (`watch` and
 * `sections`) stay where they are, and what is under the pills slides.
 */
export function layoutProblems(samples: Sample[]): string[] {
  const layouts = samples.filter(
    sample => sample.key === 'watch' || sample.key === 'sections'
  )
  const problems: string[] = []
  if (!(layouts.length > 0 && layouts.every(sample => sample.x === 0)))
    problems.push('the layouts stay where they are')
  if (
    !samples.some(
      sample => sample.key === '' && sample.role !== '' && sample.x !== 0
    )
  )
    problems.push('what is under the pills slides')
  return problems
}

/** A box's top, from the strip's `x,y wxh` reading. */
export function stripTop(strip: string): number {
  return Number(strip.split(' ')[0].split(',')[1])
}

/** A node of maestro-d's `hierarchy()`. */
export interface ViewNode {
  id?: string
  text?: string
  bounds?: { x: number; y: number; width: number; height: number }
  children?: ViewNode[]
}

/** Every node of a tree, the root first. */
export function flatten(node: ViewNode): ViewNode[] {
  return [node, ...(node.children ?? []).flatMap(flatten)]
}

/** The top of the first node reading `text` that has a box, if any. */
export function topOf(nodes: ViewNode[], text: string): number | undefined {
  return nodes.find(node => node.text === text && node.bounds != null)?.bounds
    ?.y
}

/**
 * Whether the app is still in front: a node id in its own namespace
 * (`<appId>:id/…`), or a node reading what only the app shows.
 */
export function appInFront(
  nodes: ViewNode[],
  appId: string,
  shows: string
): boolean {
  return nodes.some(
    node => node.id?.startsWith(`${appId}:id/`) === true || node.text === shows
  )
}

/**
 * The Android back gesture that cancels: out from the left edge and back
 * to it, one stroke, as maestro-d's `dragPath` points, half way down the
 * screen (the legacy's raw touches at 2, 60 … 360 … 5 pixels of a
 * 1080-wide phone, at y 1200).
 */
export const EDGE_OUT_AND_BACK = [
  0.2, 5.5, 15, 24, 33, 28, 18.5, 9, 3, 0.5
].map(x => `${x}%, 50%`)

/** One grayscale strip of a frame, row by row. */
export interface Strip {
  data: Uint8Array
}

/** The mean difference of two strips' pixels, 0 to 255. */
export function stripDifference(a: Strip, b: Strip): number {
  const length = Math.min(a.data.length, b.data.length)
  if (length === 0) return 0
  let sum = 0
  for (let at = 0; at < length; at++) sum += Math.abs(a.data[at] - b.data[at])
  return sum / length
}

/**
 * How far apart, in seconds, two frames of one move can be: six display
 * frames at 60 a second. A phone films a frame only when its screen changes,
 * so a longer gap is a screen that stood still, and what changes after it is
 * another change. An Android phone films a page's slide about every 67 ms.
 */
const MOVE_GAP_SEC = 0.1

/**
 * The longest run of frames each different from the one before by more than
 * `threshold`, none further than `MOVE_GAP_SEC` from the last: a move drawn
 * over frames, where a cut is one. `times` are the frames' own, in seconds
 * (`frameTimes`).
 */
export function longestMotion(
  frames: Strip[],
  times: number[],
  threshold = 1
): number {
  if (frames.length !== times.length)
    throw new Error(`${frames.length} frames read at ${times.length} times`)
  let longest = 0
  let run = 0
  for (let index = 1; index < frames.length; index++) {
    if (times[index] - times[index - 1] > MOVE_GAP_SEC) run = 0
    if (stripDifference(frames[index - 1], frames[index]) > threshold) {
      run++
      longest = Math.max(longest, run)
    } else run = 0
  }
  return longest
}

/**
 * Whether the pixel at `fx`, `fy` (shares of the width and height) of an
 * RGB picture `width` wide is dark: its channels sum to 240 or less.
 */
export function darkAt(
  rgb: Uint8Array,
  width: number,
  height: number,
  fx: number,
  fy: number
): boolean {
  const x = Math.min(width - 1, Math.floor(width * fx))
  const y = Math.min(height - 1, Math.floor(height * fy))
  const at = (y * width + x) * 3
  return rgb[at] + rgb[at + 1] + rgb[at + 2] <= 240
}
