/**
 * The top row of a hero card, judged from the boxes drawn: each pill's top
 * edge level with the settings gear's visible disc, and the pills and the disc
 * evenly spaced. Boxes in and problems out: nothing here reaches a page, a
 * phone or Mason. A browser's boxes are in CSS px, an iPhone's in points and
 * an Android phone's in pixels, `scale` of them to a point.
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
