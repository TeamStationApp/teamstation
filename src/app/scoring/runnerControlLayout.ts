import type { BaseProjection } from '../field/fieldTypes'

const BUTTON_WIDTH = 68
const BUTTON_HEIGHT = 44
const GAP = 8
const SIDE_OFFSET = 32
const PAIR_HEIGHT = BUTTON_HEIGHT * 2 + GAP

/** How wide a row of `buttons` is. */
function rowWidth(buttons: number): number {
  return BUTTON_WIDTH * buttons + GAP * (buttons - 1)
}

interface Point {
  x: number
  y: number
}
export interface DecisionFrame {
  position: 'absolute'
  left: number
  top: number
  width: number
}

/**
 * Shared with a runner reaching home on a hit; independent of drag targets.
 * `atSecond` is how many buttons the row above second has.
 */
export function homeDecisionFrame(
  projection: BaseProjection | undefined,
  anchor: Point | null,
  back: boolean,
  atSecond = 2
): DecisionFrame | undefined {
  const point = projection?.bases[0] ?? anchor
  if (point == null) return undefined
  const tall = back ? BUTTON_HEIGHT * 3 + GAP * 2 : PAIR_HEIGHT
  const top = Math.max(
    8,
    Math.min((projection?.height ?? 10000) - 128 - tall, point.y - tall / 2)
  )
  let left = point.x + SIDE_OFFSET
  const second = projection?.heads?.[2]
  const beside = rowWidth(atSecond) / 2 + GAP
  // A short field can bring the above-second row alongside home. Keep
  // home on the right, with a gap between the two sets of hit targets.
  if (
    second != null &&
    top < second.y - GAP &&
    top + tall > second.y - BUTTON_HEIGHT - GAP &&
    left < second.x + beside &&
    left + BUTTON_WIDTH > second.x - beside
  )
    left = Math.max(left, second.x + beside)
  return {
    position: 'absolute',
    width: BUTTON_WIDTH,
    left: Math.max(
      GAP,
      Math.min((projection?.width ?? 10000) - BUTTON_WIDTH - GAP, left)
    ),
    top
  }
}

/**
 * Controls stay beside their destination runner, including narrow fields.
 * `buttons` is how many sit in the row or column (Safe and Out, or Safe,
 * Out and Back), which is sized and clamped as one. `atSecond` is how many the
 * row above second has: a column at first or third stands clear of that row,
 * beside it, or under a row of three that leaves no room beside it.
 */
export function choiceDecisionFrame(
  projection: BaseProjection,
  to: number,
  slot = 0,
  count = 1,
  buttons = 2,
  atSecond = 2
): DecisionFrame {
  const base = to % 4
  const point = projection.bases[base]
  const head = projection.heads?.[base] ?? point
  const feet = projection.feet?.[base] ?? point
  // Multiple arrivals share a compact local column, sized as a whole so
  // clamping at the field edge cannot put one runner's Out over another Safe.
  const repeatedHome = base === 0 && count > 1
  const row = base === 2 || repeatedHome
  const width = row ? rowWidth(buttons) : BUTTON_WIDTH
  const height = row
    ? BUTTON_HEIGHT
    : BUTTON_HEIGHT * buttons + GAP * (buttons - 1)
  const home =
    base === 0
      ? homeDecisionFrame(projection, null, buttons > 2, atSecond)!
      : undefined
  let left =
    home?.left ??
    (base === 2
      ? head.x - width / 2
      : base === 3
        ? feet.x - width - SIDE_OFFSET
        : feet.x + SIDE_OFFSET)
  let initialTop =
    home?.top ??
    (base === 2 ? head.y - height - 8 : (head.y + feet.y) / 2 - height / 2)
  const clusterHeight = count * height + (count - 1) * GAP
  initialTop = Math.max(
    GAP,
    Math.min(projection.height - 128 - clusterHeight, initialTop)
  )
  if (base === 1 || base === 3) {
    const second = choiceDecisionFrame(projection, 2, 0, 1, atSecond)
    const under = second.top + BUTTON_HEIGHT + GAP
    if (initialTop < under && initialTop + height > second.top - GAP) {
      const beside = Math.max(
        GAP,
        Math.min(
          projection.width - width - GAP,
          base === 3
            ? Math.min(left, second.left - width - GAP)
            : Math.max(left, second.left + second.width + GAP)
        )
      )
      const clear =
        base === 3
          ? beside + width <= second.left - GAP
          : beside >= second.left + second.width + GAP
      if (
        atSecond > 2 &&
        !clear &&
        under + clusterHeight <= projection.height - 128
      )
        initialTop = under
      else left = beside
    }
  }
  const top = initialTop + slot * (height + GAP)
  return {
    position: 'absolute',
    width,
    left: Math.max(8, Math.min(projection.width - width - 8, left)),
    top: Math.max(8, Math.min(projection.height - height - 8, top))
  }
}
