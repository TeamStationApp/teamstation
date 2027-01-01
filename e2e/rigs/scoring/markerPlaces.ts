import {
  type Box,
  GONE,
  type MotionFlag,
  type MotionSamples,
  seen,
  seriesOf
} from '../../core/motion'

/**
 * Where the empty positions' markers (Assign P, C, 1B and the rest) stand in
 * the scoring field, frame by frame: `checkMotion`'s samples, read against
 * the field that holds them, which may itself be sliding in with its page.
 */

export const HOLDER = 'scoring-field-holder'
export const MARKED = ['P', 'C', '1B', '2B', '3B', 'SS', 'LF', 'CF', 'RF']

/** The furthest a marker may be drawn from its resting place, on either axis. */
const NEAR = 1

/** A track's place in its holder, in one frame that draws both. */
export interface Place {
  frame: number
  /** Milliseconds from the action. */
  t: number
  x: number
  y: number
}

const markerOf = (position: string): string => `Assign ${position}`

const drawn = (box: Box | undefined): box is Box =>
  box !== undefined && box[4] > GONE && box[2] > 0 && box[3] > 0

/** The boxes, frame by frame, of each track labelled `label`. */
function labelled(
  samples: MotionSamples,
  label: string
): Array<Array<Box | undefined>> {
  return [...seriesOf(samples)]
    .filter(([id]) => samples.tracks[id].label === label)
    .map(([, boxes]) => boxes)
}

/** Where each track labelled `label` is drawn inside the one labelled `holder`. */
export function placesOf(
  samples: MotionSamples,
  label: string,
  holder: string
): Place[][] {
  const holders = labelled(samples, holder)
  return labelled(samples, label).map(boxes =>
    boxes.flatMap((box, frame) => {
      const within = holders.map(each => each[frame]).find(drawn)
      if (!drawn(box) || within === undefined) return []
      return [
        {
          frame,
          t: samples.frames[frame].t,
          x: box[0] - within[0],
          y: box[1] - within[1]
        }
      ]
    })
  )
}

/**
 * What is wrong with where the markers were drawn, a line each: a position
 * drawn away from where it comes to rest in the field, one never drawn or
 * gone by the last frame, and no field to hold them.
 */
export function markerProblems(samples: MotionSamples): string[] {
  const last = samples.frames.length - 1
  if (!labelled(samples, HOLDER).some(boxes => drawn(boxes[last])))
    return [`${HOLDER} is not drawn in the last frame`]
  return MARKED.flatMap(position => {
    const tracks = placesOf(samples, markerOf(position), HOLDER)
    const places = tracks.flat().sort((a, b) => a.frame - b.frame)
    if (places.length === 0) return [`${position} was never drawn`]
    const rest = places.find(place => place.frame === last)
    if (rest === undefined) return [`${position} is gone by the last frame`]
    return places.flatMap(({ t, x, y }) => {
      const across = x - rest.x
      const down = y - rest.y
      if (Math.abs(across) <= NEAR && Math.abs(down) <= NEAR) return []
      return [
        `${position} was drawn ${Math.round(Math.hypot(across, down))} px from its resting place at ${Math.round(t)} ms`
      ]
    })
  })
}

/**
 * Draws a run's proof, then judges the run, whether or not it could be drawn:
 * a failed check is reported as itself, and an error of the drawing (a browser
 * that could not be leased, no marker to draw) only when every check holds.
 * `note` is told why it could not be drawn either way, so that a failed check
 * does not hide it.
 */
export async function drawThenJudge(
  draw: () => Promise<void>,
  judge: () => void,
  note: (reason: string) => void
): Promise<void> {
  let undrawn: { error: unknown } | undefined
  try {
    await draw()
  } catch (error) {
    undrawn = { error }
    note(error instanceof Error ? error.message : String(error))
  }
  judge()
  if (undrawn !== undefined) throw undrawn.error
}

/** The first frame that draws a marker in the window, and the markers it draws there. */
export function firstShown(
  samples: MotionSamples
): { frame: number; labels: string[] } | undefined {
  const markers = MARKED.map(markerOf).map(label => ({
    label,
    tracks: labelled(samples, label)
  }))
  for (let frame = 0; frame < samples.frames.length; frame++) {
    const labels = markers
      .filter(({ tracks }) =>
        tracks.some(boxes => seen(boxes[frame], samples.viewport))
      )
      .map(({ label }) => label)
    if (labels.length > 0) return { frame, labels }
  }
  return undefined
}

/** A flag at the first frame that draws a marker, for `drawnFrames` to draw around. */
export function firstShownFlag(samples: MotionSamples): MotionFlag | undefined {
  const first = firstShown(samples)
  if (first === undefined) return undefined
  return {
    kind: 'pop-in',
    elements: first.labels,
    frames: [first.frame],
    times: [Math.round(samples.frames[first.frame].t)],
    detail: 'the first frame that draws a marker'
  }
}
