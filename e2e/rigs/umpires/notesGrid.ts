import { expect } from 'chai'

import { tapCss, until, type Web } from './web'

/**
 * The umpire schedule's per-game notes, a grid a league's administrator
 * edits from the keyboard: a row per game in schedule order, a column per
 * note type. Enter saves and goes down, Tab right (wrapping to the next
 * row's first note), Shift+Tab back; past the grid's edge, and on Escape,
 * nothing is edited.
 */

export interface Cell {
  game: string
  type: string
}

export interface Grid {
  /** The games, top to bottom. */
  games: string[]
  /** The note types, left to right. */
  types: string[]
}

export type GridKey = 'Enter' | 'Tab' | 'Shift+Tab' | 'Escape'

/** The note a key moves the editor to, or null when it leaves the grid. */
export function nextCell(grid: Grid, at: Cell, key: GridKey): Cell | null {
  const row = grid.games.indexOf(at.game)
  const column = grid.types.indexOf(at.type)
  if (row < 0 || column < 0)
    throw new Error(`${at.game}/${at.type} is not in the grid`)
  if (key === 'Escape') return null
  if (key === 'Enter') {
    const game = grid.games[row + 1]
    return game == null ? null : { game, type: at.type }
  }
  const step = key === 'Tab' ? 1 : -1
  const place = row * grid.types.length + column + step
  if (place < 0 || place >= grid.games.length * grid.types.length) return null
  return {
    game: grid.games[Math.floor(place / grid.types.length)],
    type: grid.types[place % grid.types.length]
  }
}

/** What a note's editor holds after Backspace over all of `value`: nothing. */
export function cleared(value: string, selection: [number, number]): string {
  return value.slice(0, selection[0]) + value.slice(selection[1])
}

/** A note's cell, or its editor with `editing`. */
export function noteCss(cell: Cell, editing = false): string {
  return `[data-testid="umpire-note-${editing ? 'input-' : ''}${cell.game}-${cell.type}"]`
}

export const ANY_EDITOR = 'input[data-testid^="umpire-note-input-"]'

/**
 * Waits for the editor of `cell` to hold the focus, and, with `value`, to
 * hold `value` all selected, as an editor opened by a key does.
 */
export async function editing(
  web: Web,
  cell: Cell,
  value?: string
): Promise<void> {
  await until(
    web,
    (selector: string) =>
      document.activeElement === document.querySelector(selector),
    noteCss(cell, true)
  )
  if (value == null) return
  const held = await web.page.evaluate(
    (selector: string) => {
      const input = document.querySelector<HTMLInputElement>(selector)!
      return [input.value, input.selectionStart, input.selectionEnd]
    },
    noteCss(cell, true)
  )
  expect(held).deep.equals([value, 0, value.length])
}

/** Waits until no note is being edited. */
export async function notEditing(web: Web): Promise<void> {
  await until(
    web,
    (selector: string) => document.querySelector(selector) === null,
    ANY_EDITOR
  )
}

/** Taps a note's cell, and waits for its editor to take the focus. */
export async function openNote(web: Web, cell: Cell): Promise<void> {
  await tapCss(web, noteCss(cell))
  await editing(web, cell)
}

/** The text a note's cell shows. */
export async function noteText(web: Web, cell: Cell): Promise<string> {
  await until(
    web,
    (selector: string) => document.querySelector(selector) !== null,
    noteCss(cell)
  )
  return await web.page.evaluate(
    (selector: string) =>
      String(document.querySelector<HTMLInputElement>(selector)!.textContent),
    noteCss(cell)
  )
}

/** The text an open editor holds. */
export async function editorValue(web: Web, cell: Cell): Promise<string> {
  return await web.page.evaluate(
    (selector: string) =>
      document.querySelector<HTMLInputElement>(selector)!.value,
    noteCss(cell, true)
  )
}
