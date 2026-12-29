import {
  analyzeMotion,
  type Box,
  type MotionFlag,
  type MotionSamples,
  seriesOf
} from '../../core/motion'

/**
 * What `schedule/seasons/season-players` accepts of the motion check's flags,
 * each one exact case: which elements, in which frame, and what the samples
 * must show around it. A flag any part of which falls outside its case
 * stands, so a real jump, pop or swap of the same elements still fails.
 */

/** Whether a flag is the case an allowance names, by its change's samples. */
export type Allowance = (flag: MotionFlag, all: Sampled) => boolean

/** A change's samples as the allowances read them. */
export interface Sampled {
  samples: MotionSamples
  series: Map<string, Array<Box | undefined>>
  flags: MotionFlag[]
}

/** The list of the Players screen: only that screen has it. */
const LIST = 'pool-search-list'
const ROW = 'search-result-row'
/** The view behind the last rows, as high as those not drawn: it draws nothing. */
const GAP = 'list-gap'
const HEADER_BOTTOM = 56
/** The line under a name (`WordTicker`): what it moves, and the room it has. */
const TICKER = 'search-result-associations'
const TICKER_ROOM = `${TICKER}-viewport`
const GONE = 0.02
const WHOLE = 0.95
/** The app's fades (`src/app/components/stateMotion.ts`), in milliseconds. */
const ENTER_MS = 220
const EXIT_MS = 160
const REDUCED_MS = 120
/** How long a `WordTicker` rests at its end (`undoTickerTiming`). */
const END_PAUSE_MS = 2000
/** What a sample's time can be off by: the frame it was taken in. */
const FRAME_MS = 17

export function sampled(samples: MotionSamples, flags: MotionFlag[]): Sampled {
  return { samples, series: seriesOf(samples), flags }
}

/** The flags none of `allowances` takes, and those one does. */
export function judged(
  all: Sampled,
  allowances: Allowance[]
): { stands: MotionFlag[]; allowed: MotionFlag[] } {
  const allowed = all.flags.filter(flag =>
    allowances.some(allows => allows(flag, all))
  )
  return { stands: all.flags.filter(f => !allowed.includes(f)), allowed }
}

const drawn = (b: Box | undefined): b is Box =>
  b !== undefined && b[4] > GONE && b[5] > 0

const near = (a: number, b: number, by = 1): boolean => Math.abs(a - b) <= by

const samePlace = (a: Box, b: Box): boolean =>
  [0, 1, 2, 3].every(k => near(a[k], b[k], 0.5))

function edgeOf(b: Box, edge: string | undefined): number {
  if (edge === 'left') return b[0]
  if (edge === 'top') return b[1]
  if (edge === 'right') return b[0] + b[2]
  return b[1] + b[3]
}

type Track = Array<Box | undefined>

/** The tracks labelled `label`. */
function labelled({ samples, series }: Sampled, label: string): Track[] {
  return [...series]
    .filter(([id]) => samples.tracks[id].label === label)
    .map(([, track]) => track)
}

/**
 * Whether every track that made `flag` is as `fits` says. The flag names
 * labels, which several elements can share: each one that did what the flag
 * reports is judged, and there must be one for each label.
 */
function everyTrack(
  flag: MotionFlag,
  all: Sampled,
  fits: (track: Track) => boolean
): boolean {
  const [i, j] = flag.frames
  if (i === undefined || j === undefined) return false
  const did = (track: Track): boolean => {
    const a = track[i]
    const b = track[j]
    if (flag.kind === 'pop-out') return drawn(a) && !drawn(b)
    if (flag.kind === 'pop-in') return !drawn(a) && drawn(b)
    if (a === undefined || b === undefined) return false
    const moved = Math.abs(edgeOf(b, flag.edge) - edgeOf(a, flag.edge))
    return near(moved, flag.px ?? NaN, 2)
  }
  return flag.elements.every(label => {
    const tracks = labelled(all, label).filter(did)
    return tracks.length > 0 && tracks.every(fits)
  })
}

const isPop = (flag: MotionFlag): boolean =>
  flag.kind === 'pop-in' || flag.kind === 'pop-out'

/** How far the app's fade of `ms` has come `t` after it began (`easeOutCubic`). */
function eased(t: number, ms: number): number {
  const left = 1 - Math.min(1, Math.max(0, t / ms))
  return 1 - left ** 3
}

/**
 * Whether `track` goes from nothing at frame `at` to whole as the app's fade
 * of `ms` does. However few of its frames a slow machine paints, one part way
 * must be among them, it never goes back, and none is further on than the
 * fade is by then: what snaps, or comes sooner than it eases, is.
 */
function fadesIn(all: Sampled, track: Track, at: number, ms: number): boolean {
  if (drawn(track[at])) return false
  const { frames } = all.samples
  const whole = track.findIndex(
    (b, k) => k > at && b !== undefined && b[4] >= WHOLE
  )
  if (whole < 0) return false
  const steps = track.slice(at, whole + 1).map((b, k) => ({
    opacity: b?.[4] ?? 0,
    by: eased(frames[at + k].t - frames[at].t + FRAME_MS, ms)
  }))
  return (
    steps.some(({ opacity }) => opacity > GONE && opacity < WHOLE) &&
    steps.every(
      ({ opacity, by }, k) =>
        opacity <= by + 0.01 && (k === 0 || opacity >= steps[k - 1].opacity)
    )
  )
}

/**
 * Whether `track` was easing to nothing up to frame `i`, and its fade of `ms`
 * was over by frame `j`: painted part way, never back, and never at rest for
 * three frames.
 */
function fadedOutBy(
  all: Sampled,
  track: Track,
  i: number,
  j: number,
  ms: number
): boolean {
  const { frames } = all.samples
  let from = i
  while (from > 0 && (track[from]?.[4] ?? 1) < 1) from--
  const fade = track.slice(from, i + 1).map(b => b?.[4] ?? 1)
  return (
    fade.length > 1 &&
    fade.every(
      (o, k) =>
        k === 0 || (o <= fade[k - 1] && (k === 1 || o < fade[k - 2] || o === 0))
    ) &&
    frames[j].t - frames[from].t >= ms
  )
}

/**
 * The page put under Players as Cancel starts to leave: the season page is
 * drawn whole, and then moved to where its slide starts, while Players rests
 * over it at full strength in both frames. Players then only moves right,
 * uncovering it. What the header draws is over both and stays where it is, so
 * it is not this case.
 */
export const underPlayers: Allowance = (flag, all) => {
  if (flag.kind !== 'pop-in' && !(flag.kind === 'snap' && flag.edge === 'left'))
    return false
  const [i, j] = flag.frames
  const covered = labelled(all, LIST).some(list => {
    const a = list[i]
    const b = list[j]
    if (a === undefined || b === undefined) return false
    const after = list.slice(j).filter((c): c is Box => c !== undefined)
    return (
      samePlace(a, b) &&
      a[4] >= WHOLE &&
      b[4] >= WHOLE &&
      a[5] >= WHOLE &&
      b[5] >= WHOLE &&
      after.every((c, k) => k === 0 || c[0] >= after[k - 1][0]) &&
      after.filter((c, k) => k > 0 && c[0] > after[k - 1][0]).length >= 3
    )
  })
  // The frame that puts the page at its start: this one, or for a pop the next.
  const from = flag.kind === 'snap' ? i : j
  return (
    covered &&
    everyTrack(flag, all, track => {
      const a = track[from]
      const b = track[from + 1]
      return a !== undefined && b !== undefined && a[0] - b[0] > 40
    })
  )
}

/**
 * The season's name in the app's header, there once its page has scrolled
 * past its own title: the header takes the new page's title in the frame the
 * page changes, on every page of the app.
 */
export const headerTitle =
  (title: string): Allowance =>
  (flag, all) => {
    const [i, j] = flag.frames
    return (
      isPop(flag) &&
      flag.elements.every(
        label => label === 'headerHandoff' || label === title
      ) &&
      // The frame in which a page with the word Players comes.
      labelled(all, 'Players').some(track => {
        const a = track[i]
        const b = track[j]
        return (
          (a === undefined || a[4] <= GONE) && b !== undefined && b[4] >= WHOLE
        )
      }) &&
      everyTrack(flag, all, track => {
        const b = track[i] ?? track[j]
        return b !== undefined && b[1] + b[3] <= HEADER_BOTTOM
      })
    )
  }

/**
 * A search's results giving way: what the list held goes in the frame in
 * which the list itself goes from whole to nothing, and the list then fades
 * in with what it holds now.
 */
export const resultsSwap =
  (reduced: boolean): Allowance =>
  (flag, all) => {
    const [i, j] = flag.frames
    if (flag.kind !== 'pop-out') return false
    const list = labelled(all, LIST).find(
      track =>
        track[i] !== undefined &&
        track[i][4] >= WHOLE &&
        track[j] !== undefined &&
        samePlace(track[i], track[j]) &&
        fadesIn(all, track, j, reduced ? REDUCED_MS : ENTER_MS)
    )?.[i]
    if (list === undefined) return false
    return everyTrack(flag, all, track => {
      const b = track[i]
      if (b === undefined) return false
      const x = b[0] + b[2] / 2
      const y = b[1] + b[3] / 2
      return (
        x >= list[0] &&
        x <= list[0] + list[2] &&
        y >= list[1] - 0.5 &&
        b[1] <= list[1] + list[3]
      )
    })
  }

/**
 * A row the list no longer holds, put past the end of the window for the next
 * one to use; and the empty space the list keeps. The list lets it go when
 * its fade is over by the clock (`EXIT_MS`), and making the list again holds
 * the page for some frames, so the last one painted can be from before the
 * fade's end: what counts is that it was fading, and that its time was up.
 */
export const recycledRow: Allowance = (flag, all) => {
  const { height } = all.samples.viewport
  const [i, j] = flag.frames
  if (flag.kind !== 'snap' || (flag.edge !== 'top' && flag.edge !== 'bottom'))
    return false
  const gaps = new Set(labelled(all, GAP))
  return everyTrack(flag, all, track => {
    const a = track[i]
    const b = track[j]
    if (a === undefined || b === undefined) return false
    return (
      b[1] >= height &&
      b[5] === 0 &&
      (gaps.has(track) || fadedOutBy(all, track, i, j, EXIT_MS))
    )
  })
}

/**
 * With Reduce Motion, the rows under one switched off moving up into its
 * place: a small move, which plays as it does for everyone (#835). Up, inside
 * the list, by one row and the space under it at most.
 */
export const rowsCloseUp: Allowance = (flag, all) => {
  const [i, j] = flag.frames
  if (flag.kind !== 'reduced-slide' || flag.edge !== 'top') return false
  const tops = labelled(all, ROW)
    .map(track => track[0])
    .filter(b => b !== undefined)
    .map(b => b[1])
    .sort((a, b) => a - b)
  const steps = tops.slice(1).map((y, k) => y - tops[k])
  const pitch = Math.min(...steps.filter(y => y > 1))
  const list = labelled(all, LIST)[0]?.[i]
  if (list === undefined || !Number.isFinite(pitch)) return false
  return everyTrack(flag, all, track => {
    const a = track[i]
    const b = track[j]
    if (a === undefined || b === undefined) return false
    const up = a[1] - b[1]
    return (
      up > 0 &&
      up <= pitch + 1 &&
      a[0] >= list[0] - 0.5 &&
      a[0] + a[2] <= list[0] + list[2] + 0.5
    )
  })
}

/**
 * With Reduce Motion, one page put in the other's place: the app's navigator
 * changes pages at once then, on every page. Every pop of the change is in
 * that one frame, in which Players goes from whole to gone.
 */
export const pageCut: Allowance = (flag, all) => {
  const [i, j] = flag.frames
  return (
    isPop(flag) &&
    all.flags
      .filter(isPop)
      .every(f => f.frames[0] === i && f.frames[1] === j) &&
    labelled(all, LIST).some(list => {
      const a = list[i]
      return a !== undefined && a[4] >= WHOLE && list[j] === undefined
    }) &&
    everyTrack(flag, all, () => true)
  )
}

/** A button's label going as the button is pressed and fading back in its place (#686). */
export const labelFadesBack =
  (label: string): Allowance =>
  (flag, all) => {
    const [i, j] = flag.frames
    return (
      flag.kind === 'pop-out' &&
      flag.elements.every(name => name === label) &&
      everyTrack(flag, all, track => {
        const a = track[i]
        const b = track[j]
        return (
          a !== undefined &&
          b !== undefined &&
          samePlace(a, b) &&
          fadesIn(all, track, j, ENTER_MS)
        )
      })
    )
  }

/**
 * A line too long for its room going back to its start for its next pass
 * (`WordTicker`), as it does everywhere in the app; the names of a test's
 * world make some lines that long. In the frame before, its end stood at the
 * room's end, where it had rested for its pause, or since the check began;
 * in this one its start stands at the room's start.
 */
export const tickerRestarts: Allowance = (flag, all) => {
  const [i, j] = flag.frames
  if (flag.kind !== 'snap' || (flag.edge !== 'left' && flag.edge !== 'right'))
    return false
  if (!flag.elements.every(l => l === TICKER || l === `${TICKER}-motion`))
    return false
  const { frames } = all.samples
  const rooms = labelled(all, TICKER_ROOM)
  return everyTrack(flag, all, track => {
    const a = track[i]
    const b = track[j]
    if (a === undefined || b === undefined) return false
    const room = rooms
      .map(one => one[i])
      .find(one => one !== undefined && near(one[1], a[1]))
    if (room === undefined || a[2] <= room[2]) return false
    let since = i
    while (since > 0 && track[since - 1]?.[0] === a[0]) since--
    return (
      near(b[1], a[1]) &&
      near(edgeOf(a, 'right'), edgeOf(room, 'right')) &&
      near(b[0], room[0]) &&
      (since === 0 || frames[j].t - frames[since].t >= END_PAUSE_MS - FRAME_MS)
    )
  })
}

/**
 * A dialog scaled away, clear for one frame at the size it had come down to
 * before it is taken off the page. `motion.ts` takes a box that left the page
 * while small, smaller in each frame, for a scale to nothing; this one is
 * still there, drawing nothing.
 */
export const scaledAway: Allowance = (flag, all) => {
  const [i, j] = flag.frames
  const area = (b: Box): number => b[2] * b[3]
  return (
    flag.kind === 'pop-out' &&
    everyTrack(flag, all, track => {
      const a = track[i]
      const b = track[j]
      if (a === undefined || (b !== undefined && area(b) > area(a)))
        return false
      const most = Math.max(
        ...track.map(one => (one === undefined ? 0 : area(one)))
      )
      const steps = track.slice(Math.max(0, i - 3), i + 1)
      return (
        area(a) < most / 2 &&
        steps.length === 4 &&
        steps.every((one, k) => {
          const was = steps[k - 1]
          return (
            one !== undefined &&
            (k === 0 || (was !== undefined && area(one) < area(was)))
          )
        }) &&
        track.slice(j).every(one => !drawn(one))
      )
    })
  )
}

/** A text's width in a frame, once that frame was painted, and its opacity. */
export type Painted = [width: number, opacity: number]

/**
 * What a box shows, by its opacity: the part of `whole` it covers. Its width
 * and height scale together in a dialog's entrance.
 */
const shows = (b: Box, whole: Box): number =>
  ((b[2] * b[3]) / (whole[2] * whole[3])) * b[4]

/**
 * The samples without the first of each track that came whole and was all but
 * gone, or off the page, in the next: the sample taken before its entrance.
 * With them, the labels of those tracks.
 */
function withoutFirstWhole({ samples, series }: Sampled): {
  samples: MotionSamples
  labels: Set<string>
} {
  const labels = new Set<string>()
  const cut = new Map<string, number>()
  for (const [id, track] of series) {
    const i = track.findIndex(b => b !== undefined)
    const first = track[i]
    const next = track[i + 1]
    if (i < 1 || i + 1 >= track.length || !drawn(first)) continue
    if (next !== undefined && shows(next, first) > 1 / 16) continue
    cut.set(id, i)
    labels.add(samples.tracks[id].label)
  }
  const frames = samples.frames.map((frame, i) => {
    const boxes: Record<string, Box> = {}
    for (const [id, track] of series) {
      const box = track[i]
      if (box !== undefined && cut.get(id) !== i) boxes[id] = box
    }
    return { ...frame, boxes }
  })
  return { samples: { ...samples, frames, delta: false }, labels }
}

const sameFlag = (a: MotionFlag, b: MotionFlag): boolean =>
  a.kind === b.kind &&
  a.edge === b.edge &&
  a.frames.join() === b.frames.join() &&
  a.elements.join() === b.elements.join()

/**
 * A dialog that is on the page whole for the one sample before its entrance
 * is applied to it, in the same frame and before that frame is painted. The
 * samples cannot tell that from a flash, so `painted`, the dialog's title as
 * each frame was painted, must: small or clear in its first, growing after.
 *
 * The next sample may have the dialog off the page or already small, growing
 * from there. Either way the change is judged again without that one sample,
 * and only what it alone made is taken: a flag that is still raised stands,
 * and so does every one if the dialog's own entrance then raises another.
 */
export const beforeItsEntrance =
  (painted: Painted[]): Allowance =>
  (flag, all) => {
    const first = painted[0]
    const last = painted[painted.length - 1]
    if (first === undefined || last === undefined) return false
    if (flag.kind === 'reduced-slide') return false
    if (first[0] > last[0] / 4 && first[1] > GONE) return false
    if (painted.some(([w], k) => k > 0 && w < painted[k - 1][0] - 0.5))
      return false
    const { samples, labels } = withoutFirstWhole(all)
    if (!flag.elements.every(label => labels.has(label))) return false
    const again = analyzeMotion(samples)
    return !again.some(
      one =>
        sameFlag(one, flag) ||
        (one.elements.some(label => labels.has(label)) &&
          !all.flags.some(was => sameFlag(was, one)))
    )
  }
