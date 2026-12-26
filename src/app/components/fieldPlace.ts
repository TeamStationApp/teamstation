/**
 * Where a page goes so that its focused field shows, for `usePageKeyboard`:
 * plain sums, in points.
 */

/** What must show of a view that takes focus, and where it may stand. */
export interface Aim {
  /** The view's top in the page's content. */
  y: number
  /**
   * Where that top was, when what is above the view has just moved it: a page
   * that did not show it there was taken away from it, and is left alone.
   */
  was?: number
  /** How far below its top the part that must show begins, and ends. */
  top: number
  foot: number
  /** The space to keep under that part. */
  gap: number
  /** The window's stretch it must stand in. */
  under: number
  limit: number
  /** Where the page starts in the window, and how far it scrolls. */
  pageTop: number
  end: number
  /** From above, to the stretch's top and not its foot. */
  nearest: boolean
}

/**
 * Where a page at `at` goes so that what `aim` asks for shows; undefined where
 * it shows already, or the page can go no nearer.
 */
export function placeFor(aim: Aim, at: number): number | undefined {
  'worklet'
  const gone = aim.y - at + aim.pageTop + aim.top < aim.under - 1
  // A point of rounding is not a cover.
  const shows = (y: number, gap: number): boolean =>
    y - at + aim.pageTop + aim.foot + gap <= aim.limit + 1 &&
    y - at + aim.pageTop + aim.top >= aim.under - 1
  if (shows(aim.y, aim.gap)) return undefined
  // One that shows still lost no more than its space, if it had that.
  const had = shows(aim.y, 0) ? aim.gap : 0
  if (aim.was != null && !shows(aim.was, had)) return undefined
  const place =
    gone && aim.nearest ? aim.top - aim.under : aim.foot + aim.gap - aim.limit
  const to = Math.max(0, Math.min(aim.end, aim.y + aim.pageTop + place))
  return Math.abs(to - at) < 1 ? undefined : to
}

/** A field, and the space there is for it. */
export interface Fit {
  whole: number
  space: number
  /**
   * How far below the field's top the line being typed is; undefined while
   * the field holds its foot.
   */
  line: number | undefined
  /** The height of one of its lines, and its padding above the first. */
  tallLine: number
  padding: number
  /** Its lines have just moved, so `line` is no longer where a tap was. */
  moved: boolean
}

/** What of the field must show: all of it, or in one too tall its line. */
export function partOf(fit: Fit): { top: number; foot: number } {
  const { whole, space, line, tallLine, padding, moved } = fit
  if (whole <= space) return { top: 0, foot: whole }
  if (line == null)
    return { top: Math.max(0, whole - tallLine - padding), foot: whole }
  const foot = Math.min(whole, line + tallLine)
  // The line's own top, and once its lines have moved, no lower than it.
  const row = Math.floor((line - padding) / tallLine)
  const top = moved ? line - tallLine : padding + row * tallLine
  return { top: Math.max(0, Math.min(top, whole)), foot }
}
