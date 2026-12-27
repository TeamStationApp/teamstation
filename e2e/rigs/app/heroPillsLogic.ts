import {
  type Box as SampledBox,
  type MotionSamples,
  seriesOf
} from '../../core/motion'

/**
 * The top row of a hero card, judged from the boxes drawn: each pill's top
 * edge level with the settings gear's visible disc, and the pills and the disc
 * evenly spaced; and what its pieces do as something arrives, leaves or
 * changes (`heroProblems`). Boxes in and problems out: nothing here reaches a
 * page, a phone or Mason. A browser's boxes are in CSS px, an iPhone's in
 * points and an Android phone's in pixels, `scale` of them to a point.
 */

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

/** A pill, by the words on it. */
export interface Pill {
  words: string
  box: Box
}

export interface HeroRow {
  /** The pills beside one another, left to right: the kind pill is the last. */
  row: Pill[]
  /** The pills under the kind pill, top to bottom. */
  under?: Pill[]
  /** The gear's whole press target, where the viewer has a gear. */
  target?: Box
  /**
   * The card inside its padding: where its first row starts, when that can be
   * read, and where it ends.
   */
  inner: { top?: number; right: number }
}

export interface Units {
  /** Units of a box in a point: 1 but for an Android phone's pixels. */
  scale?: number
  /** How far off, in points, still counts as level or even. */
  tolerance?: number
}

/** A rem, in points: what the app's sizes are given in. */
const REM = 16
/** The gap between two pills, and between the last one and the disc. */
const GAP = 0.5 * REM
/** The gear's press target, a square. */
const TARGET = 3 * REM
/** The line around a pill, which `Badge` draws outside its padding. */
const BORDER = 1

/** How tall each pill is, in rem: `Badge`, and `Badge compact`. */
export const PLACE_REM = 1.5
export const KIND_REM = 1.25

/**
 * The width from which a manager's place is beside the kind pill, in points at
 * the default text size (`HeroControls`' 14.5rem and 6.3rem more).
 */
export const PLACE_BESIDE_FROM = 333

const right = (box: Box): number => box.x + box.width
const bottom = (box: Box): number => box.y + box.height

/** The gear's visible disc: the right two thirds of its target, at its top. */
export function discOf(target: Box): Box {
  return {
    x: target.x + target.width / 3,
    y: target.y,
    width: (target.width * 2) / 3,
    height: (target.height * 2) / 3
  }
}

/**
 * A pill's box from its label's, where only the words can be read: the same
 * middle, the pill's own height, and half that height and the border more at
 * each end, as `Badge` pads it.
 */
export function pillOfLabel(label: Box, heightRem: number, scale = 1): Box {
  const height = heightRem * REM * scale
  const end = height / 2 + BORDER * scale
  return {
    x: label.x - end,
    y: label.y + label.height / 2 - height / 2,
    width: label.width + 2 * end,
    height
  }
}

/** What is wrong with a hero card's top row, in points; nothing when it is right. */
export function rowProblems(
  { row, under = [], target, inner }: HeroRow,
  { scale = 1, tolerance = 1 }: Units = {}
): string[] {
  const kind = row.at(-1)
  if (kind == null) return ['no pill']
  const problems: string[] = []
  const points = (units: number): number =>
    Math.round((units / scale) * 10) / 10
  const check = (what: string, units: number, wanted: number): void => {
    // A hundredth over, for the rounding of the boxes' own arithmetic.
    if (Math.abs(units / scale - wanted) > tolerance + 0.01)
      problems.push(`${what} is ${points(units)}, not ${wanted}`)
  }

  const disc = target == null ? undefined : discOf(target)
  const top = disc?.y ?? inner.top
  if (top != null)
    for (const { words, box } of row)
      check(
        `${words}'s top below the ${disc == null ? 'row' : 'disc'}'s`,
        box.y - top,
        0
      )
  row.slice(1).forEach((pill, index) => {
    const before = row[index]
    check(
      `the gap from ${before.words} to ${pill.words}`,
      pill.box.x - right(before.box),
      GAP
    )
  })
  if (target != null && disc != null) {
    check(
      `the gap from ${kind.words} to the disc`,
      disc.x - right(kind.box),
      GAP
    )
    check('the disc past the padding', right(disc) - inner.right, 0)
    if (
      Math.min(target.width, target.height) / scale <
      TARGET - tolerance - 0.01
    )
      problems.push(
        `the gear's target is ${points(target.width)} by ${points(target.height)}, under ${TARGET}`
      )
  } else
    check(`${kind.words} past the padding`, right(kind.box) - inner.right, 0)

  under.forEach((pill, index) => {
    const over = index === 0 ? kind : under[index - 1]
    check(
      `${pill.words}'s right edge past ${kind.words}'s`,
      right(pill.box) - right(kind.box),
      0
    )
    if (pill.box.y < bottom(over.box) - tolerance * scale)
      problems.push(`${pill.words} is not under ${over.words}`)
  })
  return problems
}

/** Which of `pieces` lie over any of the name's lines, by a point or more. */
export function overName(
  lines: Box[],
  pieces: Pill[],
  { scale = 1, tolerance = 1 }: Units = {}
): string[] {
  const slack = tolerance * scale
  return pieces
    .filter(({ box }) =>
      lines.some(
        line =>
          Math.min(right(line), right(box)) - Math.max(line.x, box.x) > slack &&
          Math.min(bottom(line), bottom(box)) - Math.max(line.y, box.y) > slack
      )
    )
    .map(({ words }) => `${words} is over the name`)
}

/** Something drawn on a card, as a change finds it in the motion checker's samples. */
export interface Piece {
  /** What a problem calls it. */
  what: string
  /** Its test id, its accessible name, or its own words. */
  label: string
  /** Its label is what a badge or a button holds, and that is the piece. */
  inside?: 'badge' | 'button'
  /** Its label is the gear's, and the disc inside its target is the piece. */
  disc?: boolean
  /** Words: judged by how they fade, not by where they are. */
  words?: boolean
  /**
   * It fades in, or out, or is there throughout; with `replaced`, one of it
   * leaves as another comes.
   */
  does: 'comes' | 'goes' | 'stays' | 'replaced'
  /** It is somewhere else after, sliding there. */
  slides?: boolean
  /** A button that waits, before the change or after, is at half strength. */
  waits?: 'before' | 'after'
}

/** Drawn, however faintly. */
const FAINT = 0.02
/** Drawn whole, of its full strength. */
const WHOLE = 0.98
/** The full strength of a button that waits (`Button`). */
const WAITING = 0.5
/** Fewer frames than this between a change's ends and it jumped. */
const BETWEEN = 3
/**
 * The same for a piece that leaves: it has faded half way through the slide,
 * so fewer frames hold what it is drawn for.
 */
const BETWEEN_LEAVING = 2
/** The most of its move a piece may make in one frame. */
const STRIDE = 2 / 3

/** The longest label the checker keeps. */
const LABEL = 80

const tenth = (value: number): number => Math.round(value * 10) / 10

type Frames = Array<SampledBox | undefined>

/** A track's frames, with one it is not drawn in left out. */
const drawnOnly = (frames: Frames): Frames =>
  frames.map(box =>
    box != null && box[4] > FAINT && box[2] * box[3] > 0 ? box : undefined
  )

/** Whether two boxes share some of the page. */
const overlap = (a: SampledBox, b: SampledBox): boolean =>
  Math.min(a[0] + a[2], b[0] + b[2]) > Math.max(a[0], b[0]) &&
  Math.min(a[1] + a[3], b[1] + b[3]) > Math.max(a[1], b[1])

/** The frames of everything the samples hold of `piece`, from `top` to `bottom`. */
function tracksOf(
  samples: MotionSamples,
  all: Map<string, Frames>,
  piece: Omit<Piece, 'does'>,
  top: number,
  bottom: number
): Frames[] {
  const labelled = (label: string): Frames[] =>
    Object.entries(samples.tracks)
      .filter(([, track]) => track.label === label.slice(0, LABEL))
      .map(([id]) => drawnOnly(all.get(id) ?? []))
      .filter(frames =>
        frames.some(box => box != null && box[1] >= top && box[1] <= bottom)
      )
  const found = labelled(piece.label)
  if (piece.disc === true)
    return found.map(frames =>
      frames.map(box => {
        if (box == null) return undefined
        const [x, y, width, height, opacity, shown] = box
        const disc = discOf({ x, y, width, height })
        return [disc.x, disc.y, disc.width, disc.height, opacity, shown]
      })
    )
  if (piece.inside == null) return found
  // The pill around the words, by where they both are in every frame.
  const pills = labelled(`settings-pill-${piece.inside}`)
  return found.flatMap(words =>
    pills.filter(pill =>
      words.every((box, frame) => {
        const around = pill[frame]
        return box == null || (around != null && overlap(around, box))
      })
    )
  )
}

const EDGES = [
  ['left', (box: SampledBox) => box[0]],
  ['top', (box: SampledBox) => box[1]],
  ['right', (box: SampledBox) => box[0] + box[2]],
  ['bottom', (box: SampledBox) => box[1] + box[3]]
] as const

/** What is wrong with how the values go from their first to their last. */
function gaitProblems(
  values: number[],
  reduced: boolean,
  between: number
): string[] {
  const [from, to] = [values[0], values[values.length - 1]]
  const distance = Math.abs(to - from)
  const way = Math.sign(to - from)
  // Set at once, a place out of the flow is still laid out to a whole pixel.
  const near = reduced ? 1 : 0.1
  const partly = values.filter(
    value => (value - from) * way > near && (to - value) * way > near
  ).length
  if (reduced)
    return partly > 0 ? [`slides ${tenth(distance)} with Reduce Motion on`] : []
  const problems: string[] = []
  const steps = values.slice(1).map((value, at) => (value - values[at]) * way)
  if (partly < between)
    problems.push(`moves ${tenth(distance)} with ${partly} frames between`)
  else if (Math.max(...steps) > STRIDE * distance)
    problems.push(
      `makes ${tenth(Math.max(...steps))} of its ${tenth(distance)} in one frame`
    )
  if (Math.min(...steps) < -1) problems.push('goes back')
  return problems
}

/** What is wrong with where a piece is, over the frames that draw it. */
function placeProblems(
  frames: Frames,
  slides: boolean,
  reduced: boolean,
  between: number
): string[] {
  const drawn = frames.filter(box => box != null)
  const whole = drawn.length === frames.length
  if (
    slides &&
    whole &&
    EDGES.every(([, of]) => Math.abs(of(drawn[0]) - of(drawn.at(-1)!)) <= 1)
  )
    return ['is where it was']
  return EDGES.flatMap(([edge, of]) => {
    const values = drawn.map(of)
    const span = Math.max(...values) - Math.min(...values)
    if (span <= 1) return []
    if (!slides) return [`its ${edge} moves ${tenth(span)} where it must rest`]
    if (Math.abs(values[values.length - 1] - values[0]) <= 1)
      return [`its ${edge} goes ${tenth(span)} and back`]
    return gaitProblems(values, reduced, between).map(
      problem => `its ${edge} ${problem}`
    )
  })
}

/** What is wrong with how a piece fades, from nothing to whole or back. */
function fadeProblems(frames: Frames, comes: boolean, full: number): string[] {
  const opacities = frames.map(box => box?.[4] ?? 0)
  const ends = [opacities[0], opacities[opacities.length - 1]]
  const [none, whole] = comes ? ends : ends.reverse()
  const problems: string[] = []
  if (none > FAINT) problems.push(`is there ${comes ? 'before' : 'after'}`)
  if (whole < WHOLE * full)
    problems.push(`is not whole ${comes ? 'after' : 'before'}`)
  const partly = opacities.filter(at => at > FAINT && at < WHOLE * full).length
  if (partly < BETWEEN)
    problems.push(
      `${comes ? 'comes' : 'goes'} with ${partly} frames of its fade between`
    )
  return problems
}

/**
 * What a person would see go wrong as a card changes, from the motion
 * checker's samples: a piece that comes or goes with no fade, one that jumps,
 * goes back or moves where it must rest, and with Reduce Motion one that
 * slides. It reads the pieces that are drawn and never the views around them,
 * which take their settled size at once. Only what is drawn from `top` to
 * `bottom` counts: the header names a card too, and a row under it another.
 */
export function heroProblems(
  samples: MotionSamples,
  pieces: Piece[],
  { reduced = false, top = 0, bottom = Infinity } = {}
): string[] {
  const all = seriesOf(samples)
  const last = samples.frames.length - 1
  return pieces.flatMap(piece => {
    const tracks = tracksOf(samples, all, piece, top, bottom)
    const at = (frame: number): Frames[] =>
      tracks.filter(frames => frames[frame] != null)
    const slides = piece.slides === true
    const judged = (frames: Frames | undefined, does: string): string[] => {
      if (frames == null) return [`is not there to have ${does}`]
      return [
        ...(does === 'stayed'
          ? frames.some(box => box == null || box[4] < WHOLE)
            ? ['is not whole throughout']
            : []
          : fadeProblems(
              frames,
              does === 'come',
              piece.waits === (does === 'come' ? 'after' : 'before')
                ? WAITING
                : 1
            )),
        ...(piece.words === true
          ? []
          : placeProblems(
              frames,
              slides,
              reduced,
              does === 'gone' ? BETWEEN_LEAVING : BETWEEN
            ))
      ]
    }
    const coming = (): string[] =>
      judged(
        at(last).find(frames => frames[0] == null),
        'come'
      )
    const going = (): string[] =>
      judged(
        at(0).find(frames => frames[last] == null),
        'gone'
      )
    const problems =
      piece.does === 'comes'
        ? coming()
        : piece.does === 'goes'
          ? going()
          : piece.does === 'replaced'
            ? [...going(), ...coming()]
            : judged(
                at(0).find(frames => frames[last] != null),
                'stayed'
              )
    // Whatever it does, there is never one more of it than it leaves.
    const after = at(last).length
    const wanted = piece.does === 'goes' ? 0 : 1
    if (after !== wanted) problems.push(`is there ${after} times after`)
    return problems.map(problem => `${piece.what} ${problem}`)
  })
}

/**
 * What is wrong between pieces that take one another's place (Follow, the
 * waiting pill, Following): all that is drawn of any has one right edge and
 * one top.
 */
export function apartProblems(
  samples: MotionSamples,
  pieces: ReadonlyArray<Omit<Piece, 'does'>>,
  { top = 0, bottom = Infinity } = {}
): string[] {
  const all = seriesOf(samples)
  const drawn = pieces
    .flatMap(piece => tracksOf(samples, all, piece, top, bottom).flat())
    .filter(box => box != null)
  return EDGES.filter(([edge]) => edge === 'right' || edge === 'top').flatMap(
    ([edge, of]) => {
      const values = drawn.map(of)
      const span = Math.max(...values) - Math.min(...values)
      return span > 1
        ? [
            `${pieces.map(({ what }) => what).join(', ')}: their ${edge}s are ${tenth(span)} apart`
          ]
        : []
    }
  )
}
