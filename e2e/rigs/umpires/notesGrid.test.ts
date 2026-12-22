import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  ANY_EDITOR,
  cleared,
  editing,
  editorValue,
  type Grid,
  nextCell,
  noteCss,
  notEditing,
  noteText,
  openNote
} from './notesGrid'
import { fakeWeb } from './web.test'

/** The legacy grid: three games, top to bottom, and two note types. */
const GRID: Grid = {
  games: ['g1', 'second', 'third'],
  types: ['color', 'contact']
}

describe('the umpire notes grid', function () {
  it('goes down a column on Enter, and out below the last game', function () {
    expect(nextCell(GRID, { game: 'g1', type: 'color' }, 'Enter')).deep.equals({
      game: 'second',
      type: 'color'
    })
    expect(
      nextCell(GRID, { game: 'second', type: 'contact' }, 'Enter')
    ).deep.equals({ game: 'third', type: 'contact' })
    expect(nextCell(GRID, { game: 'third', type: 'color' }, 'Enter')).equals(
      null
    )
  })

  it('goes right on Tab, wrapping to the next game, and out at the edge', function () {
    expect(
      nextCell(GRID, { game: 'second', type: 'color' }, 'Tab')
    ).deep.equals({ game: 'second', type: 'contact' })
    expect(
      nextCell(GRID, { game: 'second', type: 'contact' }, 'Tab')
    ).deep.equals({ game: 'third', type: 'color' })
    expect(nextCell(GRID, { game: 'third', type: 'contact' }, 'Tab')).equals(
      null
    )
  })

  it('goes back on Shift+Tab, wrapping to the game above, and out at the start', function () {
    expect(
      nextCell(GRID, { game: 'third', type: 'color' }, 'Shift+Tab')
    ).deep.equals({ game: 'second', type: 'contact' })
    expect(
      nextCell(GRID, { game: 'second', type: 'contact' }, 'Shift+Tab')
    ).deep.equals({ game: 'second', type: 'color' })
    expect(nextCell(GRID, { game: 'g1', type: 'color' }, 'Shift+Tab')).equals(
      null
    )
  })

  it('leaves the grid on Escape, and refuses a cell not in it', function () {
    expect(nextCell(GRID, { game: 'g1', type: 'contact' }, 'Escape')).equals(
      null
    )
    expect(() => nextCell(GRID, { game: 'nope', type: 'color' }, 'Tab')).throws(
      'not in the grid'
    )
  })

  it('leaves a blank cell when Backspace takes the whole selection', function () {
    expect(cleared('Demo contact', [0, 12])).equals('')
    expect(cleared('Demo contact', [4, 12])).equals('Demo')
  })

  it('reads the cells and editors the page shows', async function () {
    const cell = { game: 'g1', type: 'color' }
    expect(noteCss(cell)).equals('[data-testid="umpire-note-g1-color"]')
    expect(noteCss(cell, true)).equals(
      '[data-testid="umpire-note-input-g1-color"]'
    )
    const web = fakeWeb(
      '<div data-testid="umpire-note-g1-color">Navy</div><input data-testid="umpire-note-input-g1-color" value="Gold">'
    )
    const input = web.dom.window.document.querySelector('input')!
    input.focus()
    input.setSelectionRange(0, 4)
    await editing(web, cell, 'Gold')
    await editing(web, cell)
    await openNote(web, cell)
    expect(web.calls.filter(([name]) => name === 'tapOn')).deep.equals([
      ['tapOn', { css: noteCss(cell), timeout: 15000 }]
    ])
    expect(await noteText(web, cell)).equals('Navy')
    expect(await editorValue(web, cell)).equals('Gold')
    // Every read went through the browser's scripts: the tap is the one step.
    expect(web.calls.map(([name]) => name)).deep.equals([
      'evalBrowserScript',
      'evalBrowserScript',
      'evalBrowserScript',
      'tapOn',
      'evalBrowserScript',
      'evalBrowserScript',
      'evalBrowserScript',
      'evalBrowserScript'
    ])
    input.setSelectionRange(1, 4)
    let partial = ''
    await editing(web, cell, 'Gold').catch((error: unknown) => {
      partial = (error as Error).message
    })
    expect(partial).contains('expected')
    input.remove()
    expect(web.dom.window.document.querySelector(ANY_EDITOR)).equals(null)
    await notEditing(web)
  })
})
