import { expect } from 'chai'

/**
 * The pure parts of the Home specs (`app-shell/home/card-spacing`,
 * `app-shell/refresh/home-coalesce`, `app-shell/lists/home-window`): values
 * in, values out. The pages are read and driven in the specs.
 */

/** A rectangle as `getBoundingClientRect` gives it. */
export interface Box {
  top: number
  bottom: number
  left: number
  right: number
}

/** One measured region: its own box, its border widths and its children's. */
export interface Region {
  label: string
  box: Box
  /** Its border widths, which the content inset is measured inside of. */
  border?: Box
  children: Box[]
  /** Its parent's vertical padding, which a list card must not add. */
  parentPadding?: { top: number; bottom: number }
}

/** The content inset a card or row draws at the normal text size, in px. */
export const CONTENT_INSET = 16

/**
 * From the region's padding edge to its children's union: top, bottom,
 * left, right. Undefined for a region with no visible children.
 */
export function contentInsets(region: Region): number[] | undefined {
  const shown = region.children.filter(
    child => child.right > child.left || child.bottom > child.top
  )
  if (shown.length === 0) return undefined
  const border = region.border ?? { top: 0, bottom: 0, left: 0, right: 0 }
  const { box } = region
  return [
    Math.min(...shown.map(child => child.top)) - (box.top + border.top),
    box.bottom - border.bottom - Math.max(...shown.map(child => child.bottom)),
    Math.min(...shown.map(child => child.left)) - (box.left + border.left),
    box.right - border.right - Math.max(...shown.map(child => child.right))
  ]
}

/**
 * What is wrong with each region's spacing: an inset more than `tolerance`
 * from `expected`, or a parent that pads it. Empty when all is well.
 */
export function insetProblems(
  regions: Region[],
  expected = CONTENT_INSET,
  tolerance = 0.6
): string[] {
  const problems: string[] = []
  for (const region of regions) {
    const insets = contentInsets(region)
    if (insets == null) {
      problems.push(`${region.label}: nothing inside to measure`)
      continue
    }
    if (insets.some(inset => Math.abs(inset - expected) > tolerance))
      problems.push(
        `${region.label}: ${insets.map(inset => inset.toFixed(1)).join('/')}`
      )
    const padding = region.parentPadding
    if (padding != null && (padding.top > 0 || padding.bottom > 0))
      problems.push(`${region.label}: the list card adds outer padding`)
  }
  return problems
}

/** Each name is in `text`, after the one before it. */
export function showsInOrder(text: string, names: string[]): void {
  let at = -1
  for (const name of names) {
    const next = text.indexOf(name, at + 1)
    expect(next, name).greaterThan(at)
    at = next
  }
}

/** A stored play as `GET /games/:gameId/events` answers it. */
export interface StoredPlay {
  gumbo: {
    about?: { atBatIndex?: number }
    result?: { awayScore?: number; homeScore?: number }
  }
}

/** The game's stored plays: how many, the next at-bat, and the score they leave. */
export function nextAtBat(rows: StoredPlay[]): {
  count: number
  index: number
  away: number
  home: number
} {
  let index = 0
  let away = 0
  let home = 0
  for (const row of rows) {
    const at = row.gumbo.about?.atBatIndex ?? -1
    if (at < index) continue
    index = at + 1
    away = row.gumbo.result?.awayScore ?? away
    home = row.gumbo.result?.homeScore ?? home
  }
  return { count: rows.length, index, away, home }
}

/** A GET the page made, on the browser's clock in seconds. */
export interface Read {
  at: number
  path: string
}

/**
 * The reads of `route` at or after the first notice, with how long after it
 * the first came and the gaps between them, in ms.
 */
export function readTiming(
  reads: Read[],
  route: string,
  first: number | undefined
): { times: number[]; lead: number | undefined; gaps: number[] } {
  const times =
    first == null
      ? []
      : reads
          .filter(read => read.path === route && read.at >= first)
          .map(read => read.at)
  const gaps = times.slice(1).map((at, i) => (at - times[i]) * 1000)
  const lead =
    times[0] == null || first == null ? undefined : (times[0] - first) * 1000
  return { times, lead, gaps }
}

/** How many of `reads`, from `from` up to `to`, read `route`. */
export function readsBetween(
  reads: Read[],
  from: number,
  to: number,
  route: string
): number {
  return reads.slice(from, to).filter(read => read.path === route).length
}

/** The pitch calls a scorer sends, as the game's records spell them. */
export const CALLS = {
  B: { code: 'B', description: 'Ball', isBall: true, isStrike: false },
  C: {
    code: 'C',
    description: 'Called Strike',
    isBall: false,
    isStrike: true
  },
  F: { code: 'F', description: 'Foul', isBall: false, isStrike: true },
  X: {
    code: 'X',
    description: 'In play, run(s)',
    isBall: false,
    isStrike: false
  }
} as const

export type Call = keyof typeof CALLS

/** An at-bat's pitches so far, and the count they leave. */
export interface Pitched {
  events: Array<Record<string, unknown>>
  balls: number
  strikes: number
}

/**
 * The play events of `calls`, pitched in order, and the count: a foul at
 * two strikes leaves the count as it was.
 */
export function pitchEvents(calls: readonly Call[]): Pitched {
  const events: Array<Record<string, unknown>> = []
  let balls = 0
  let strikes = 0
  for (const call of calls) {
    const details = CALLS[call]
    if (details.isBall) balls += 1
    else if (details.isStrike && (call !== 'F' || strikes < 2)) strikes += 1
    events.push({
      type: 'pitch',
      isPitch: true,
      index: events.length,
      pitchNumber: events.length + 1,
      details: {
        call: { code: details.code, description: details.description },
        description: details.description,
        isBall: details.isBall,
        isStrike: details.isStrike,
        isInPlay: call === 'X'
      },
      count: { balls, strikes, outs: 0 }
    })
  }
  return { events, balls, strikes }
}

/** The top of the first's at-bat `atBatIndex`, not yet over. */
export function aboutAtBat(atBatIndex: number): Record<string, unknown> {
  return {
    atBatIndex,
    inning: 1,
    halfInning: 'top',
    isTopInning: true,
    isComplete: false
  }
}

/** The at-bat in progress, as a live post's `currentPlay`. */
export function currentAtBat(
  atBatIndex: number,
  pitched: Pitched
): Record<string, unknown> {
  return {
    about: aboutAtBat(atBatIndex),
    count: { balls: pitched.balls, strikes: pitched.strikes, outs: 0 },
    playEvents: [...pitched.events]
  }
}

/** The at-bat `pitched` ends in a home run, leaving `away`-`home`. */
export function homeRunAtBat(
  atBatIndex: number,
  pitched: Pitched,
  away: number,
  home: number
): Record<string, unknown> {
  return {
    about: {
      ...aboutAtBat(atBatIndex),
      isComplete: true,
      isScoringPlay: true
    },
    count: { balls: pitched.balls, strikes: pitched.strikes, outs: 0 },
    playEvents: [...pitched.events],
    result: {
      type: 'atBat',
      event: 'Home Run',
      eventType: 'home_run',
      description: 'Home run',
      rbi: 1,
      awayScore: away,
      homeScore: home
    }
  }
}

/** A run scored on a home run at `atBatIndex`, as the coalesce scenario posts. */
export function scoringPlay(
  atBatIndex: number,
  away: number,
  home: number
): Record<string, unknown> {
  return {
    about: {
      atBatIndex,
      inning: 1,
      halfInning: 'top',
      isScoringPlay: true
    },
    count: { outs: 0 },
    result: {
      eventType: 'home_run',
      awayScore: away,
      homeScore: home,
      rbi: 1,
      description: 'Home run'
    }
  }
}
