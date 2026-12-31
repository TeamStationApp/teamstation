import {
  type MotionFlag,
  type MotionSamples,
  seriesOf
} from '../../core/motion'

/** A frame that comes later than this after the one before it was held up, in ms. */
const HELD_UP = 40
/** A frame later than this after the one before it dropped one between, in ms. */
const DROPPED = 20
/**
 * When the app's shortest fade, of 70 ms (`MOVE_OUT_MS`), has under a
 * twentieth left, in ms: one frame as long, or two that take longer between
 * them, can miss it.
 */
const FADED = 55
/** What is drawn over fewer square px than this is not seen. */
const SPECK = 1
/** How long after a change was drawn such a machine may still run its motion, in ms. */
const RUNS = 1000
/**
 * Two frames that take as long as this between them have outlasted any fade of
 * the app's, and all but the last tenth of a point of any ease of a size, in ms.
 */
const OUTLASTS = 200
/** An ease all but over has at least this far to go, in px: a snap has none. */
const STILL = 0.01
/** An ease that ran out unseen ends no further than this from its end, in px. */
const NEAR = 1

/**
 * Whether a machine too slow to draw a fade or a move is why a flag was
 * raised. A fade of 70 to 220 ms on a page that then draws a frame every 60 or
 * 100 ms is seen whole in one frame and gone in the next.
 *
 * It is one only once the change it belongs to has been drawn with the element
 * still as it was: what snaps does so in the very frame that draws the
 * change, and stays flagged however slow the machine. A jump must also be a
 * part of the way the element goes from that change on, if nearly all of it:
 * one that lands where the element stays is a snap, unless the frames were held
 * up for longer than any ease runs, and one that hops and comes back is no move
 * it made. One seen midway as it fades out for good, or with nothing left of it to
 * see, was on its way out, and never landed.
 */
export function drawnTooSlowly(
  { kind, elements, frames, times, edge }: MotionFlag,
  samples: MotionSamples
): boolean {
  const at = frames.at(-1)
  if (at == null || at < 1) return false
  const time = samples.frames.map(({ t }) => t)
  /** How long a frame was held up, if the change had been drawn before it. */
  const gap = (index: number): number =>
    index > 0 && drawnBefore(samples, index, time[at] - RUNS) != null
      ? time[index] - time[index - 1]
      : 0
  const change = drawnBefore(samples, at, time[at] - RUNS)
  if (change == null) return false
  if (kind === 'pop-in' || kind === 'pop-out' || kind === 'exit-snap')
    return (
      // What a frame shows was worked out in the one before it, so a fade's
      // last steps can go with any of the three gaps that end here.
      Math.max(gap(at), gap(at - 1), gap(at - 2)) >= FADED ||
      // Two late frames can miss a whole fade between them.
      gap(at) + gap(at - 1) > FADED ||
      // Seen midway, it is a fade: most of one is over in two frames, or in
      // one when the frame of the change was held up and it began late.
      ((gap(at) > DROPPED || time[change] - time[change - 1] > HELD_UP) &&
        [...seriesOf(samples)].some(([id, series]) => {
          const [was, now] = [series[at - 1], series[at]]
          return (
            samples.tracks[id].label === elements[0] &&
            was != null &&
            now != null &&
            was[4] !== now[4] &&
            now[4] > 0.05 &&
            now[4] < 0.95
          )
        }))
    )
  if (kind !== 'snap' || edge == null) return false
  if (times.length < 2) return false
  // Run out while no frame was drawn, it is seen only where it ends.
  const missed = gap(at) + gap(at - 1) >= OUTLASTS
  if (!missed && gap(at) <= HELD_UP && gap(at) + gap(at - 1) <= FADED)
    return false
  return [...seriesOf(samples)]
    .filter(([id]) => samples.tracks[id].label === elements[0])
    .some(([, series]) => {
      const drawn = series.filter(box => box != null)
      const [first, last] = [
        series.slice(0, change + 1).findLast(box => box != null) ?? drawn[0],
        drawn.at(-1)
      ]
      const [was, now] = [series[at - 1], series[at]]
      if (first == null || last == null || was == null || now == null)
        return false
      if (now[2] * now[3] < SPECK) return true
      if (series.at(-1) == null && now[4] < was[4]) return true
      const place = ([left, top, width, height]: typeof first): number =>
        edge === 'left'
          ? left
          : edge === 'top'
            ? top
            : edge === 'right'
              ? left + width
              : top + height
      const whole = place(last) - place(first)
      const jump = place(now) - place(was)
      const left = Math.abs(whole) - Math.abs(jump)
      return whole * jump > 0 && (left > STILL || (missed && left > -NEAR))
    })
}

/** The last frame before `at`, no earlier than `since`, in which something first came into the page. */
function drawnBefore(
  { frames }: MotionSamples,
  at: number,
  since: number
): number | undefined {
  const known = new Set(Object.keys(frames[0]?.boxes ?? {}))
  let last: number | undefined
  for (let index = 1; index < at; index++) {
    const come = Object.keys(frames[index].boxes ?? {}).filter(
      id => !known.has(id)
    )
    if (come.length > 0 && frames[index].t >= since) last = index
    for (const id of come) known.add(id)
  }
  return last
}

/** A figure of a stats table, by its spoken label: `Freddie F, AB, 3`. */
const FIGURE = /, [A-Z0-9/+-]+, \S+$/

/**
 * Whether a flag says that a figure of a stats table left at full opacity, or
 * a name of one of its lines beside figures that did: a tall table closes fast
 * enough that its edge passes over a whole line in one frame.
 */
export function tableLineLeft(
  flag: MotionFlag,
  all: readonly MotionFlag[]
): boolean {
  const figures = all.filter(
    ({ kind, elements }) => kind === 'pop-out' && elements.every(isFigure)
  )
  return (
    flag.kind === 'pop-out' &&
    flag.elements.every(
      label =>
        isFigure(label) ||
        figures.some(({ elements: [figure], times }) =>
          // What scrolls a long name along has no name of its own.
          /^ticker-text(-content)?$/.test(label)
            ? times.at(-1) === flag.times.at(-1)
            : figure.startsWith(`${label}, `)
        )
    )
  )
}

/** What is no more opaque than this is not made out beside what stands over it. */
const FAINT = 0.25

/**
 * Whether a flag says that a strip's pill took its width while it had barely
 * begun to fade in, under the one it takes the place of.
 */
export function faintPillSized(
  { kind, elements, frames, edge }: MotionFlag,
  samples: MotionSamples
): boolean {
  const at = frames.at(-1)
  if (kind !== 'snap' || edge !== 'right' || at == null || at < 1) return false
  if (elements.some(label => label !== 'glass-tab-pill')) return false
  const sized = [...seriesOf(samples)].filter(([id, series]) => {
    const [was, now] = [series[at - 1], series[at]]
    return (
      samples.tracks[id].label === 'glass-tab-pill' &&
      was != null &&
      now != null &&
      was[0] + was[2] !== now[0] + now[2]
    )
  })
  return (
    sized.length > 0 && sized.every(([, series]) => series[at]![4] <= FAINT)
  )
}

/**
 * Whether a flag says that the selected label of a strip was drawn idle for
 * one frame and then as it was, as another tab joined the strip. The label
 * reads where its tab is a frame before the pill is put there (#794), which
 * is too short to be seen. One that stays idle for longer is a fault.
 */
export function labelBlinked(
  { kind, elements, frames }: MotionFlag,
  samples: MotionSamples
): boolean {
  const at = frames.at(-1)
  if ((kind !== 'pop-in' && kind !== 'pop-out') || at == null) return false
  const all = [...seriesOf(samples)].map(([id, series]) => ({
    label: samples.tracks[id].label,
    series
  }))
  return [at - 1, at].some(blink => {
    if (blink < 1) return false
    /** Drawn, or not, in that frame alone. */
    const alone = all.filter(({ series }) => {
      const [was, now, next] = [-1, 0, 1].map(by => series[blink + by]?.[4])
      return (
        was != null &&
        now != null &&
        next != null &&
        Math.abs(was - next) <= 0.05 &&
        Math.abs(was - now) >= 0.95
      )
    })
    const face = alone.find(
      ({ label, series }) =>
        label === 'glass-tab-face-active' && series[blink]![4] <= 0.05
    )?.series[blink]
    const joined = all.some(
      ({ label, series }) =>
        label === 'glass-tab-label' &&
        series[blink] != null &&
        series[Math.max(0, blink - 3)] == null
    )
    return (
      face != null &&
      joined &&
      elements.every(element =>
        alone.some(({ label, series }) => {
          const [left, , width] = series[blink]!
          return (
            label === element &&
            left >= face[0] - 1 &&
            left + width <= face[0] + face[2] + 1
          )
        })
      )
    )
  })
}

/** How far a label's colour may be from the share of it on the pill. */
const COVER_SLACK = 0.1

/**
 * Whether a flag says that a strip's label took the colour it has on the
 * pill, or lost it, as the pill came over it or left it: a tab and the pill
 * that pass each other, as a strip changes its order, can do so between two
 * frames. A label is as active as the pill covers it, so that it can be read
 * (`faceActive`). One that is not, in either frame, is a fault.
 */
export function pillPassed(
  { kind, elements, frames }: MotionFlag,
  samples: MotionSamples
): boolean {
  const at = frames.at(-1)
  if ((kind !== 'pop-in' && kind !== 'pop-out') || at == null || at < 1)
    return false
  const all = [...seriesOf(samples)].flatMap(([id, series]) => {
    const [was, now] = [series[at - 1], series[at]]
    const { label } = samples.tracks[id]
    return was == null || now == null ? [] : [{ label, was, now }]
  })
  const pills = all.filter(({ label }) => label === 'glass-tab-pill')
  const passed = all.filter(
    ({ label, was, now }) =>
      label === 'glass-tab-face-active' &&
      pills.some(pill =>
        (['was', 'now'] as const).every(when => {
          const [face, under] = [{ was, now }[when], pill[when]]
          const across =
            Math.min(face[0] + face[2], under[0] + under[2]) -
            Math.max(face[0], under[0])
          const level = Math.abs(face[1] - under[1]) <= 1
          const covered = level ? Math.max(0, across / face[2]) * under[4] : 0
          return Math.abs(face[4] - covered) <= COVER_SLACK
        })
      )
  )
  return elements.every(element =>
    all.some(
      ({ label, was, now }) =>
        label === element &&
        Math.abs(now[4] - was[4]) >= 0.5 &&
        passed.some(
          ({ now: face }) =>
            now[0] >= face[0] - 1 &&
            now[0] + now[2] <= face[0] + face[2] + 1 &&
            now[1] >= face[1] - 1 &&
            now[1] + now[3] <= face[1] + face[3] + 1
        )
    )
  )
}

/** How fast `TickerText` pans a name too long for its place, in px a ms. */
const PANS = 24 / 1000
/** How far off that a frame may draw it, in px. */
const PAN_SLACK = 1

/**
 * Whether a flag says that a long name was on its way back along its pan as
 * the page was watched, and then went out again. It pans on its own, whatever
 * the page does. A name that went faster than its pan in any frame is a fault.
 */
export function namePanned(
  { kind, elements, edge, from, to, frames }: MotionFlag,
  samples: MotionSamples
): boolean {
  const at = frames.at(-1)
  if (kind !== 'backwards' || edge !== 'left' || at == null) return false
  if (elements.some(label => label !== 'ticker-text-content')) return false
  const near = (left: number | undefined, value?: number): boolean =>
    left != null && value != null && Math.abs(left - value) <= 0.06
  const named = [...seriesOf(samples)].filter(
    ([id, series]) =>
      samples.tracks[id].label === 'ticker-text-content' &&
      near(series[at]?.[0], to) &&
      near(series.find(box => box != null)?.[0], from)
  )
  return (
    named.length > 0 &&
    named.every(([, series]) =>
      series.every((box, index) => {
        const was = series[index - 1]
        if (box == null || was == null) return true
        const { t } = samples.frames[index]
        const most = (t - samples.frames[index - 1].t) * PANS + PAN_SLACK
        return Math.abs(box[0] - was[0]) <= most
      })
    )
  )
}

const isFigure = (label: string): boolean => FIGURE.test(label)

/** What `watchNames` saw of one side's name, mark and star, in px. */
export interface NameSeen {
  /** Whether its star was drawn at any time. */
  starred: boolean
  /** Whether its star came or went. */
  changed: boolean
  /** The furthest the star's baseline was from the name's. */
  apart: number
  /** The furthest the name went from where it first stood in its column. */
  moved: number
  /** The furthest the name went from where it first stood against its mark. */
  parted: number
  /** The furthest the name or the mark went from its first place in its row. */
  travelled: number
}

/** How far what should stand still may be drawn from its place, in px. */
const STANDS = 1

/**
 * What is wrong with where the names of a hero stood. A name keeps its place
 * against its mark in every frame, and in its row as a star comes or goes. On
 * a side whose star did neither nothing moves the name in its column.
 */
export function nameFaults(sides: readonly NameSeen[]): string[] {
  return sides.flatMap(({ changed, apart, moved, parted, travelled }, index) =>
    [
      { by: apart, most: STANDS, what: "a star off its name's baseline" },
      { by: parted, most: STANDS, what: 'a name moved against its mark' },
      changed
        ? { by: travelled, most: STANDS, what: 'a star moved its row' }
        : { by: moved, most: STANDS, what: 'a name moved in its column' }
    ]
      .filter(({ by, most }) => by > most)
      .map(
        ({ by, most, what }) =>
          `${index === 0 ? 'away' : 'home'}: ${what} by ${by} px, over ${most}`
      )
  )
}
