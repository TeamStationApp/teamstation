import { Dimensions, Platform } from 'react-native'

/** The rows of a card, by key, and the lines above them, by place, that can be seen to slide. */
export interface SlidesInSight {
  rows: ReadonlySet<string>
  lines: ReadonlySet<number>
}

/**
 * What of a card, laid out as it stands now, can be seen on its way to a new
 * order: what is, comes or passes in the window or within an eighth of it
 * above or below. In a browser each view that slides costs the page a new
 * layout of all of them, and a card of hundreds that all slid held it up for a
 * second, past the end of the slide. On the phones each is started again on
 * every frame in which a row above it changes height.
 *
 * Every place is read before anything is written, so all are read in one
 * layout. The rows keep their heights in the render that moves them
 * (`EasedRow`), and who joins has none yet. Undefined where the card is not
 * laid out as rows with a line between each two.
 */
export function slidesInSight(
  card: Element | null,
  was: readonly string[],
  now: readonly string[]
): SlidesInSight | undefined {
  const places = placesOf(card, was)
  if (card == null || places == null) return undefined
  const stood = new Map(was.map((key, index) => [key, places[index * 2]]))
  const { from, to } = sight()
  let top = card.getBoundingClientRect().top
  /** Whether what stands at `place` can be seen to go to `top`, the next place. */
  const passes = (place: DOMRect): boolean => {
    const seen =
      Math.max(place.top, top) + place.height >= from &&
      Math.min(place.top, top) <= to
    top += place.height
    return seen
  }
  const rows = new Set<string>()
  const lines = new Set<number>()
  now.forEach((key, index) => {
    const line = index === 0 ? undefined : places[index * 2 - 1]
    if (line != null && passes(line)) lines.add(index)
    const row = stood.get(key)
    if (row != null && passes(row)) rows.add(key)
  })
  return { rows, lines }
}

/** The rows of a card, by key, by where they stand. */
export interface Sighted {
  /** In the window, or within an eighth of it above or below. */
  rows: ReadonlySet<string>
  /** Further down: nothing that happens to one moves what is in sight. */
  below: ReadonlySet<string>
  /** Where the card starts, and how high each row is with the line after it. */
  top: number
  heights: ReadonlyMap<string, number>
  /** The least of those heights, and how far down can still be seen. */
  least: number
  to: number
}

/** Undefined where the card is not laid out as its rows. */
export function rowsInSight(
  card: Element | null,
  was: readonly string[]
): Sighted | undefined {
  const places = placesOf(card, was)
  if (places == null) return undefined
  const { from, to } = sight()
  const rows = new Set<string>()
  const below = new Set<string>()
  const heights = new Map<string, number>()
  let least = Infinity
  was.forEach((key, index) => {
    const { top, height } = places[index * 2]
    const line = index === was.length - 1 ? 0 : places[index * 2 + 1].height
    heights.set(key, height + line)
    least = Math.min(least, height + line)
    if (top > to) below.add(key)
    else if (top + height >= from) rows.add(key)
  })
  return { rows, below, top: places[0].top, heights, least, to }
}

/** Where a card's rows, and the line between each two, are laid out now. */
function placesOf(
  card: Element | null,
  was: readonly string[]
): DOMRect[] | undefined {
  if (card?.childElementCount !== was.length * 2 - 1) return undefined
  return [...card.children].map(view => view.getBoundingClientRect())
}

/** The window, and an eighth of it above and below. */
function sight(): { from: number; to: number } {
  const height =
    Platform.OS === 'web' ? window.innerHeight : Dimensions.get('window').height
  return { from: -height / 8, to: height * 1.125 }
}
