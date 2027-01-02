import type { Picture } from '../app/pageKeyboard'

/**
 * What a phone's screen recording shows of the history over Undo while it
 * opens, stands and closes, read from two columns of each frame: the scrim
 * over the empty ground under the controls, and the panel's foot over Undo.
 */

/**
 * The columns `historyFilm` reads, as shares of the width: ground, panel. The
 * panel's is just beside the catcher's nameplate in the middle, which is nearly
 * as dark as the panel over it, and near enough to be under it from the start.
 */
export const HISTORY_COLUMNS = [0.1, 0.6]

/** A stretch of a column, in points up from the screen's foot or from Undo. */
type Stretch = readonly [from: number, to: number]

/** Ground above where a window short of Android's bars would end. */
const GROUND_HIGH: Stretch = [154, 114]
/** Ground at the screen's foot, under the bars. */
const GROUND_FOOT: Stretch = [44, 24]
/** Between Undo and the panel's foot, 4 points above it. */
const GAP: Stretch = [3.2, 0.8]
/** The panel, just above its foot. */
const PANEL_FOOT: Stretch = [9, 6]

/** The scrim is drawn from this share of the light it takes. */
const DRAWN = 0.05
/** From here the panel, which comes in with the scrim, is dark enough to see. */
const PANEL_SEEN = 0.15
/** How far two shares that should be one may lie apart in a compressed film. */
const NOISE = 0.07

export interface HistoryFilm {
  /** How many times the scrim came in. */
  openings: number
  /** Frames drawn while the scrim was on its way in or out. */
  moving: number
  /** What a frame showed wrong, with its time in the film. */
  faults: string[]
}

const median = (values: number[]): number =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]

/**
 * Reads `pictures` (`picturesOf` with `HISTORY_COLUMNS`), where Undo's top is
 * at row `undoTop` and a point is `scale` rows. In every frame with the scrim,
 * it is as dark at the screen's foot as above it, and the panel ends 4 points
 * above Undo: nothing but the scrim is in the gap, and the panel is over it.
 */
export function historyFilm(
  pictures: Picture[],
  undoTop: number,
  scale: number
): HistoryFilm {
  const light = (
    { columns }: Picture,
    column: number,
    base: number,
    [from, to]: Stretch
  ): number => {
    const rows = columns[column].subarray(
      Math.round(base - from * scale),
      Math.round(base - to * scale)
    )
    return rows.reduce((sum, value) => sum + value, 0) / rows.length
  }
  const read = pictures.map(picture => {
    const foot = picture.columns[0].length
    return {
      high: light(picture, 0, foot, GROUND_HIGH),
      foot: light(picture, 0, foot, GROUND_FOOT),
      gap: light(picture, 1, undoTop, GAP),
      panel: light(picture, 1, undoTop, PANEL_FOOT)
    }
  })
  // With no scrim the ground is at its lightest, in every such frame alike.
  const lightest = Math.max(...read.map(frame => frame.high))
  const bare = read.filter(frame => frame.high > lightest * 0.98)
  const rest = {
    high: median(bare.map(frame => frame.high)),
    foot: median(bare.map(frame => frame.foot)),
    gap: median(bare.map(frame => frame.gap)),
    panel: median(bare.map(frame => frame.panel))
  }
  const darks = read.map(frame => ({
    high: 1 - frame.high / rest.high,
    foot: 1 - frame.foot / rest.foot,
    gap: 1 - frame.gap / rest.gap,
    panel: 1 - frame.panel / rest.panel
  }))
  const settled = Math.max(...darks.map(dark => dark.high))
  const film: HistoryFilm = { openings: 0, moving: 0, faults: [] }
  let drawn = false
  darks.forEach((dark, n) => {
    const now = Math.max(dark.high, dark.foot) > DRAWN
    if (now && !drawn) film.openings++
    drawn = now
    if (!now) return
    if (dark.high < settled - NOISE) film.moving++
    const fault = (what: string): void => {
      film.faults.push(`${pictures[n].at.toFixed(2)} s: ${what}`)
    }
    if (Math.abs(dark.high - dark.foot) > NOISE)
      fault('the scrim stops short of the foot of the screen')
    if (dark.gap - dark.high > NOISE) fault('the panel reaches into the gap')
    if (dark.high > PANEL_SEEN && dark.panel - dark.high < NOISE)
      fault('the panel ends too high above Undo')
  })
  return film
}
