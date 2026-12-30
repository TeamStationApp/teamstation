import type { Box, Node } from './keyboardDock'
import { boxOf } from './keyboardDock'
import {
  iphoneKeyboardTop,
  type Picture,
  type Rows,
  unlike
} from './pageKeyboard'

/**
 * What the typed-letters scenarios work out for themselves: where an iPhone's
 * keys are, what came of each round of typing, and what a recording shows of
 * one text giving way to another and of the rows below it. Nothing here
 * reaches a phone.
 */

/** The widest a letter's, a digit's or the delete key is on an iPhone, in points. */
const KEY_WIDTH = 60

/** The key that takes letters away, as an iPhone's tree names it. */
export const DELETE_KEY = 'delete'

/**
 * Where the letter and digit keys of the keyboard an iPhone shows are, by
 * their small letter, and its delete key: Mason's own typing brings up no
 * keyboard there, so a test of the keyboard taps its keys.
 */
export function keyPlaces(nodes: Node[]): Map<string, Box> {
  const top = iphoneKeyboardTop(nodes)
  const places = new Map<string, Box>()
  for (const node of nodes) {
    const name = (node.text ?? node.id ?? '').toLowerCase()
    const box = boxOf(node)
    if (box == null || box.y < top || box.width >= KEY_WIDTH) continue
    if ((/^[a-z0-9]$/.test(name) || name === DELETE_KEY) && !places.has(name))
      places.set(name, box)
  }
  return places
}

/** The keys that type `text`, in its order; one not on the keyboard fails. */
export function keysOf(places: Map<string, Box>, text: string): Box[] {
  return Array.from(text.toLowerCase(), letter => {
    const box = places.get(letter)
    if (box == null)
      throw new Error(`no key "${letter}" on the iPhone's keyboard`)
    return box
  })
}

/** One word typed into a field that had just opened. */
export interface Round {
  typed: string
  /** What was saved: null for nothing. */
  saved: string | null
  ms: number
  /** Why the round's steps did not all run; it then says nothing of letters. */
  broken?: string
}

const outcome = ({ typed, saved, broken }: Round): string =>
  broken != null ? 'BROKEN' : saved === typed ? 'KEPT' : 'LOST'

export interface Counts {
  kept: number
  lost: number
  broken: number
}

export function countRounds(rounds: Round[]): Counts {
  const of = (what: string): number =>
    rounds.filter(round => outcome(round) === what).length
  return { kept: of('KEPT'), lost: of('LOST'), broken: of('BROKEN') }
}

/** Every round on a line of its own, and their counts. */
export function roundsReport(rounds: Round[]): string {
  const { kept, lost, broken } = countRounds(rounds)
  return [
    ...rounds.map((round, n) => {
      const { typed, saved, ms, broken: why } = round
      const said = why ?? `saved=${JSON.stringify(saved)}`
      return `ROUND ${n + 1} typed=${typed} ${outcome(round)} ${said} ${ms}ms`
    }),
    `${kept} kept, ${lost} lost, ${broken} broken`,
    ''
  ].join('\n')
}

/** Fails unless `wanted` rounds ran, none broke and none lost a letter. */
export function expectAllKept(rounds: Round[], wanted: number): void {
  if (countRounds(rounds).kept === wanted && rounds.length === wanted) return
  throw new Error(`of ${wanted} rounds:\n${roundsReport(rounds)}`)
}

/** `count` columns spread over `box`, as shares of the picture's width. */
export function sharesAcross(box: Box, screen: Box, count: number): number[] {
  return Array.from(
    { length: count },
    (_, n) =>
      (box.x - screen.x + (box.width * (n + 0.5)) / count) / screen.width
  )
}

/** The picture on the screen `at` seconds into a recording: the last one drawn. */
export function pictureAt(pictures: Picture[], at: number): Picture {
  return pictures.findLast(picture => picture.at <= at) ?? pictures[0]
}

/**
 * Which frames of a recording are on the screen at some time in one of
 * `spans`, in seconds: by when a frame was drawn and when the next one was. A
 * phone draws none while its screen is still, so the one a span starts on may
 * be from long before it.
 */
export const onShowIn =
  (spans: Array<[number, number]>) =>
  (at: number, until: number): boolean =>
    spans.some(([from, to]) => at <= to && until > from)

/** What the screen showed from one time to another, from the frame it started on. */
export function filmBetween(
  pictures: Picture[],
  from: number,
  to: number
): Picture[] {
  const first = pictureAt(pictures, from)
  return [
    first,
    ...pictures.filter(({ at }) => at > Math.max(from, first.at) && at <= to)
  ]
}

/** When `rows` first showed something else than in the first picture, if ever. */
export function firstChange(
  pictures: Picture[],
  rows: Rows
): number | undefined {
  // The same rows read under 2 in recordings, and any others over 12.
  return pictures.find(picture => unlike(pictures[0], picture, rows) > 4)?.at
}

/** A path as it is logged: each place once, with how many frames it held. */
export function pathLine(path: number[]): string {
  const held: Array<{ at: number; frames: number }> = []
  for (const at of path) {
    const last = held.at(-1)
    if (last?.at === at) last.frames++
    else held.push({ at, frames: 1 })
  }
  return held
    .map(({ at, frames }) => (frames === 1 ? `${at}` : `${at}x${frames}`))
    .join(' ')
}

/** The brightness most of `rows` has: what the text there stands on. */
function ground(picture: Picture, rows: Rows): number {
  const levels = picture.columns
    .flatMap(column => Array.from(column.subarray(rows.top, rows.bottom)))
    .sort((a, b) => a - b)
  return levels[Math.floor(levels.length / 2)]
}

/** How much of each of two texts a frame shows: 0 none of it, 1 the whole. */
export interface Mix {
  old: number
  next: number
  /** How much of what it shows is neither text: 0 nothing, 1 all of it. */
  other: number
}

/**
 * Reads a cross-fade in `rows` of `frame`: the shares of the old text and of
 * the next that together come closest to what it shows, each text and the
 * frame taken against its own ground.
 */
export function mixOf(
  frame: Picture,
  old: Picture,
  next: Picture,
  rows: Rows
): Mix {
  const grounds = [frame, old, next].map(picture => ground(picture, rows))
  let oo = 0
  let nn = 0
  let on = 0
  let fo = 0
  let fn = 0
  let ff = 0
  frame.columns.forEach((column, i) => {
    for (let y = rows.top; y < rows.bottom; y++) {
      const f = column[y] - grounds[0]
      const o = old.columns[i][y] - grounds[1]
      const n = next.columns[i][y] - grounds[2]
      oo += o * o
      nn += n * n
      on += o * n
      fo += f * o
      fn += f * n
      ff += f * f
    }
  })
  const apart = oo * nn - on * on
  if (apart < 1e-6 * oo * nn || oo === 0 || nn === 0)
    throw new Error('the two texts look the same, or one shows nothing')
  const a = (fo * nn - fn * on) / apart
  const b = (fn * oo - fo * on) / apart
  return { old: a, next: b, other: ff === 0 ? 0 : 1 - (a * fo + b * fn) / ff }
}

/** Whether a share is neither none nor all, beyond what a film's noise makes. */
export const partly = (share: number): boolean => share > 0.06 && share < 0.94

/**
 * The top, in each picture, of what `patch` shows in `rows`: where in `within`
 * the picture looks most like it, and none where nothing there does.
 */
export function topsOf(
  pictures: Picture[],
  patch: Picture,
  rows: Rows,
  within: Rows
): Array<number | undefined> {
  const height = rows.bottom - rows.top
  const base = ground(patch, rows)
  const look = patch.columns.map(column =>
    Array.from(column.subarray(rows.top, rows.bottom), v => v - base)
  )
  // Half of what a bare ground, or another text, would be off by.
  const most = look.flat().reduce((sum, v) => sum + Math.abs(v), 0) / 2
  return pictures.map(picture => {
    const level = ground(picture, within)
    let best: number | undefined
    let least = most
    for (let top = within.top; top <= within.bottom - height; top++) {
      let off = 0
      for (let i = 0; i < look.length && off < least; i++)
        for (let y = 0; y < height; y++)
          off += Math.abs(picture.columns[i][top + y] - level - look[i][y])
      if (off >= least) continue
      least = off
      best = top
    }
    return best
  })
}

/** How far the second is under the first in each frame that shows both. */
export function gapsBetween(
  above: Array<number | undefined>,
  below: Array<number | undefined>
): number[] {
  return above.flatMap((top, n) => {
    const other = below[n]
    return top == null || other == null ? [] : [other - top]
  })
}
