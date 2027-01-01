import { bulbGlyph } from '../../../src/app/field/bulbFont'
import {
  SCOREBOARD_SCALE,
  SCOREBOARD_Y,
  SCOREBOARD_Z
} from '../../../src/app/field/cameraModel'
import {
  BOARD_HEIGHT,
  BOARD_WIDTH,
  COUNT_LAMP_RADIUS,
  COUNT_LAMP_X,
  COUNT_LAMP_Y,
  SCOREBOARD_MARGIN,
  SCOREBOARD_RULE_X,
  SCOREBOARD_RULE_Y,
  SCOREBOARD_TEXT_LEFT,
  SCOREBOARD_TEXT_RIGHT
} from '../../../src/app/field/scoreboardTexture'

/**
 * The scoring screen's scoreboard, read off a screenshot bulb by bulb. The
 * phone apps draw it in 3D and their hierarchy lists none of its words, so
 * what the scorer sees there is only in the picture. Its bulbs, letters and
 * places are the app's own (`scoreboardTexture.ts`, whose private sizes are
 * repeated here: the unit test reads boards that file paints).
 */
export interface BoardReading {
  away: { name: string; runs: number }
  home: { name: string; runs: number }
  balls: number
  strikes: number
  outs: number
  half: 'Top' | 'Bottom'
  inning: number
  batter: string
  /** As drawn: `#1 OHTANI`, or `TEAM`. */
  pitcher: string
  pitches: number
}

/** An RGBA picture, as pngjs reads one. */
export interface Picture {
  width: number
  height: number
  data: Uint8Array
}

interface Point {
  x: number
  y: number
}

/** Where a point of the board's own picture (1024 by 256) is on the screenshot. */
export type OnScreen = (x: number, y: number) => Point

const TEAM_PITCH = 5.5
const NAME_PITCH = 4.5
const MARK_PITCH = 4
const TEAM_GAP = 12
const NAME_GAP = 14
const TEAM_H = 7 * TEAM_PITCH
const NAME_H = 7 * NAME_PITCH
const TEAM_Y = 12 + (SCOREBOARD_RULE_Y - 12 - TEAM_H * 2 - TEAM_GAP) / 2
const NAME_Y =
  SCOREBOARD_RULE_Y +
  2 +
  (244 - SCOREBOARD_RULE_Y - 2 - NAME_H * 2 - NAME_GAP) / 2
const MARK_X = SCOREBOARD_MARGIN * 2
/** The half inning's arrow, four rows of bulbs, seven at its widest. */
const ARROW_W = 6 * TEAM_PITCH
const ARROW_H = 3 * TEAM_PITCH
const INNING_MIDDLE = 12 + (SCOREBOARD_RULE_Y - 12) / 2
/** How far a camera rebuilt from the hierarchy may be off, in pixels. */
const SLACK = 8
/** Bulbs of a letter's 35 a picture may show wrong. */
const WRONG_BULBS = 2
const LETTERS = Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789#:.- ')
const MASKS = LETTERS.map(letter => bulbGlyph(letter).join(''))

/** Where the board's picture draws, from where the screen draws field points. */
export function boardOnScreen(
  project: (x: number, z: number, y?: number) => Point,
  scale: number
): OnScreen {
  return (x, y) => {
    const at = project(
      (((x + 0.5) / BOARD_WIDTH) * 64 - 32) * SCOREBOARD_SCALE,
      SCOREBOARD_Z + 1.02 * SCOREBOARD_SCALE,
      SCOREBOARD_Y + (8 - ((y + 0.5) / BOARD_HEIGHT) * 16) * SCOREBOARD_SCALE
    )
    return { x: at.x * scale, y: at.y * scale }
  }
}

/** The board as it reads; undefined where none is drawn whole (a message or a home run's lights over it). */
export function readScoreboard(
  picture: Picture,
  onScreen: OnScreen
): BoardReading | undefined {
  let shift: Point = { x: 0, y: 0 }
  /** How bright the picture is where a bulb centred on `x`, `y` draws. */
  const light = (x: number, y: number): number => {
    const at = onScreen(x, y)
    const px = at.x + shift.x - 0.5
    const py = at.y + shift.y - 0.5
    const left = Math.floor(px)
    const top = Math.floor(py)
    let sum = 0
    for (const [dx, dy] of [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1]
    ]) {
      const cx = left + dx
      const cy = top + dy
      if (cx < 0 || cy < 0 || cx >= picture.width || cy >= picture.height)
        return 0
      const i = (cy * picture.width + cx) * 4
      sum +=
        Math.max(picture.data[i], picture.data[i + 1]) *
        (1 - Math.abs(px - cx)) *
        (1 - Math.abs(py - cy))
    }
    return sum
  }
  const cell = (x: number, y: number, pitch: number): number[] =>
    Array.from({ length: 35 }, (_, i) =>
      light(x + (i % 5) * pitch, y + Math.floor(i / 5) * pitch)
    )

  // The marks B, S and O are on every board: they place it, and give how
  // bright a lit bulb and the board behind it are in this picture.
  const marks = (['B', 'S', 'O'] as const).map((mark, i) => ({
    mask: bulbGlyph(mark).join(''),
    y: COUNT_LAMP_Y[i] - (7 * MARK_PITCH) / 2
  }))
  let best = { contrast: 0, lit: 0, dark: 0, shift }
  for (let dy = -SLACK; dy <= SLACK; dy++)
    for (let dx = -SLACK; dx <= SLACK; dx++) {
      shift = { x: dx, y: dy }
      const on: number[] = []
      const off: number[] = []
      for (const { mask, y } of marks)
        cell(MARK_X, y, MARK_PITCH).forEach((value, i) => {
          ;(mask[i] === '1' ? on : off).push(value)
        })
      const mean = (all: number[]): number =>
        all.reduce((sum, value) => sum + value, 0) / all.length
      const lit = mean(on)
      const dark = mean(off)
      if (lit - dark > best.contrast)
        best = { contrast: lit - dark, lit, dark, shift }
    }
  if (best.contrast < 40) return undefined
  shift = best.shift
  const bar = (best.lit + best.dark) / 2
  const letter = (x: number, y: number, pitch: number): string | undefined => {
    const drawn = cell(x, y, pitch).map(value => (value > bar ? '1' : '0'))
    const wrong = MASKS.map(mask =>
      drawn.reduce((sum, bit, i) => sum + (bit === mask[i] ? 0 : 1), 0)
    )
    const least = Math.min(...wrong)
    if (least > WRONG_BULBS || wrong.filter(n => n === least).length > 1)
      return undefined
    return LETTERS[wrong.indexOf(least)]
  }
  if (
    marks.some(({ y }, i) => letter(MARK_X, y, MARK_PITCH) !== 'BSO'.charAt(i))
  )
    return undefined

  /** A line's words from the left and its figure at the right edge. */
  const line = (
    y: number,
    pitch: number
  ): { words: string; figure: string } | undefined => {
    let figure = ''
    for (let i = 0; ; i++) {
      const read = letter(
        SCOREBOARD_TEXT_RIGHT - 5 * pitch - i * 6 * pitch,
        y,
        pitch
      )
      if (read == null) return undefined
      if (read === ' ') break
      figure = read + figure
    }
    const end = SCOREBOARD_TEXT_RIGHT - (figure.length * 6 + 11) * pitch
    let words = ''
    for (
      let x = SCOREBOARD_TEXT_LEFT;
      x + 5 * pitch <= end + pitch;
      x += 6 * pitch
    ) {
      const read = letter(x, y, pitch)
      if (read == null) return undefined
      words += read
    }
    return { words: words.trimEnd(), figure }
  }
  /** The inning, of one digit or two, right of its arrow. */
  const half = (): Pick<BoardReading, 'half' | 'inning'> | undefined => {
    for (const digits of [1, 2]) {
      const width = ARROW_W + SCOREBOARD_MARGIN + (digits * 6 - 1) * TEAM_PITCH
      const x = 16 + (SCOREBOARD_RULE_X - 16 - width) / 2
      const number = Array.from({ length: digits }, (_, i) =>
        letter(
          Math.round(x + ARROW_W + SCOREBOARD_MARGIN) + i * 6 * TEAM_PITCH,
          Math.round(INNING_MIDDLE - TEAM_H / 2),
          TEAM_PITCH
        )
      ).join('')
      if (!new RegExp(`^\\d{${digits}}$`).test(number)) continue
      // The row of seven bulbs is at the bottom of an arrow that points up.
      const wide = (y: number): boolean =>
        light(x, y) > bar && light(x + ARROW_W, y) > bar
      const top = wide(INNING_MIDDLE - ARROW_H / 2)
      const bottom = wide(INNING_MIDDLE + ARROW_H / 2)
      if (top === bottom) return undefined
      return { half: bottom ? 'Top' : 'Bottom', inning: Number(number) }
    }
    return undefined
  }
  const lamps = (row: number, count: number): number =>
    COUNT_LAMP_X.slice(0, count).filter(
      x =>
        light(x, COUNT_LAMP_Y[row]) > bar &&
        light(x + COUNT_LAMP_RADIUS / 2, COUNT_LAMP_Y[row]) > bar
    ).length
  const away = line(TEAM_Y, TEAM_PITCH)
  const home = line(TEAM_Y + TEAM_H + TEAM_GAP, TEAM_PITCH)
  const batter = line(NAME_Y, NAME_PITCH)
  const pitcher = line(NAME_Y + NAME_H + NAME_GAP, NAME_PITCH)
  const now = half()
  if (
    away == null ||
    home == null ||
    batter == null ||
    pitcher == null ||
    now == null
  )
    return undefined
  const pitches = /^P:(\d+)$/.exec(pitcher.figure)?.[1]
  if (
    !/^\d+$/.test(away.figure) ||
    !/^\d+$/.test(home.figure) ||
    pitches == null
  )
    return undefined
  return {
    ...now,
    away: { name: away.words, runs: Number(away.figure) },
    home: { name: home.words, runs: Number(home.figure) },
    balls: lamps(0, 3),
    strikes: lamps(1, 2),
    outs: lamps(2, 2),
    batter: batter.words,
    pitcher: pitcher.words,
    pitches: Number(pitches)
  }
}

const ordinal = (n: number): string => {
  const teen = n % 100 > 10 && n % 100 < 14
  return `${n}${teen ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`
}

/** The reading in the order and words of the screen's spoken summary. */
export function boardLine(read: BoardReading): string {
  return [
    `${read.away.name} ${read.away.runs}`,
    `${read.home.name} ${read.home.runs}`,
    `${read.half} ${ordinal(read.inning)}`,
    `${read.balls} balls ${read.strikes} strikes ${read.outs} outs`,
    `Batter ${read.batter}`,
    `Pitcher ${read.pitcher}`
  ].join(' · ')
}
