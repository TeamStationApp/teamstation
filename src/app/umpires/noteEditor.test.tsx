/* eslint-disable @typescript-eslint/unbound-method -- Retain accessibility functions for restoration. */
import { mock } from 'node:test'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, useEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo, Dimensions, Keyboard, Platform } from 'react-native'

import { TeamStationClient } from '../../common/api'
import type { UmpireGameRow } from '../../common/umpireSchedule'
import { crossed, reads } from '../../test/crossFadeDom'
import { copyOf, firstStanding, leaves, wordsOf } from '../../test/fadingCopy'
import { innerProp, propsAbove } from '../../test/fiberProps'
import {
  FRAME_MS,
  type FrameClock,
  installFrameClock
} from '../../test/frameClock'
import { START_FRAMES } from '../components/drawnStart'
import { Reveal, type RevealProps } from '../components/Reveal'
import { ThemeProvider } from '../theme/ThemeContext'
import { nextNoteCell, useUmpireNoteEditor } from './useUmpireNoteEditor'

describe('spreadsheet umpire notes', () => {
  let root: Root | undefined
  const types = ['color', 'contact'].map((id, position) => ({
    id,
    name: id,
    position,
    inUse: true
  }))
  const row = (id: string): UmpireGameRow =>
    ({
      id,
      home: 'Home',
      away: 'Away',
      date: id,
      umpireNotes: { color: id === 'b' ? 'Gold' : '' }
    }) as unknown as UmpireGameRow
  const rows = ['a', 'b', 'c'].map(row)
  const client = new TeamStationClient({ baseUrl: '/api/v1' })
  let writes: unknown[]
  type Cell = ReturnType<typeof useUmpireNoteEditor>['cell']
  let rowDraws = 0
  const Row = React.memo(function Row({
    game,
    cell
  }: {
    game: UmpireGameRow
    cell: Cell
  }): React.ReactElement {
    rowDraws++
    return (
      <div>
        {types.map(t => (
          <div key={t.id}>{cell(game, t)}</div>
        ))}
      </div>
    )
  })
  /** Rows that are handed their new cells a commit late, as Legend List's are. */
  function LateRows(props: {
    games: UmpireGameRow[]
    cell: Cell
  }): React.ReactElement {
    const { games, cell } = props
    const [held, setHeld] = useState(props)
    useEffect(() => {
      setHeld({ games, cell })
    }, [games, cell])
    return (
      <>
        {held.games.map(g => (
          <Row key={g.id} game={g} cell={held.cell} />
        ))}
      </>
    )
  }
  interface GridProps {
    scope?: string
    editable?: boolean
    /** Draws the rows as a list does, a commit after the editor. */
    late?: boolean
    /** A game whose row is out of the list's drawn window. */
    away?: string
    /** Draws the rows by their place, so one may be given another game. */
    recycled?: boolean
    /** Games below the three. */
    more?: number
    /** How far down the window the page's heads reach. */
    under?: number
    /** How far down the window a note is in sight with no keyboard up. */
    floor?: number
  }
  /** The space asked for above an iPhone's keyboard, for each scroll. */
  let scrolled: number[] = []
  /** Changes a saved note as a read of the rows again does. */
  let replace: (game: string, type: string, text: string) => void
  function Grid({
    scope = 'league',
    editable = true,
    late = false,
    away,
    recycled = false,
    more = 0,
    under,
    floor
  }: GridProps): React.ReactElement {
    const [games, setGames] = useState(() => [
      ...rows,
      ...Array.from({ length: more }, (_, n) => row(`more-${n}`))
    ])
    const put = (game: string, type: string, text: string): void => {
      setGames(gs =>
        gs.map(g =>
          g.id === game
            ? { ...g, umpireNotes: { ...g.umpireNotes, [type]: text } }
            : g
        )
      )
    }
    replace = put
    const editor = useUmpireNoteEditor({
      client,
      scope,
      games,
      types,
      editable,
      onSaved: (cell, value) => {
        put(cell.game, cell.type, value)
      },
      scrollToKeyboard: (_input, gap) => {
        scrolled.push(gap)
      },
      under,
      floor
    })
    return (
      <div>
        <p role="alert">{editor.error}</p>
        {late ? (
          <LateRows games={games} cell={editor.cell} />
        ) : (
          games
            .filter(g => g.id !== away)
            .map((g, at) => (
              <Row key={recycled ? at : g.id} game={g} cell={editor.cell} />
            ))
        )}
        <button
          onClick={() => {
            editor.discard()
          }}
        >
          Discard note changes
        </button>
        <button
          onClick={() => {
            editor.finish().catch(() => undefined)
          }}
        >
          Finish
        </button>
      </div>
    )
  }
  async function mount(props: GridProps = {}): Promise<void> {
    writes = []
    scrolled = []
    client.saveUmpireNote = async (...args) => {
      writes.push(args)
      return { value: args[3] }
    }
    document.body.replaceChildren()
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await render(props)
  }
  async function render(props: GridProps): Promise<void> {
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <Grid {...props} />
        </ThemeProvider>
      )
    })
  }
  afterEach(async () => {
    await act(async () => root?.unmount())
    root = undefined
    document.body.replaceChildren()
  })
  async function click(game: string, type: string): Promise<void> {
    await act(async () => {
      note(game, type).click()
    })
  }
  /** A shut note's button. */
  function note(game: string, type: string): HTMLElement {
    return firstStanding(`[data-testid="umpire-note-${game}-${type}"]`)!
  }
  /** The open note's field, not one that is fading out. */
  function input(): HTMLInputElement {
    return firstStanding<HTMLInputElement>('input')!
  }
  async function fill(value: string, into = input()): Promise<void> {
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value'
      )!.set!.call(into, value)
      into.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
  }
  async function key(key: string, extra = {}, into = input()): Promise<void> {
    await act(async () => {
      into.dispatchEvent(
        new window.KeyboardEvent('keydown', {
          key,
          bubbles: true,
          cancelable: true,
          ...extra
        })
      )
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 10))
    })
  }
  async function finish(): Promise<void> {
    await act(async () => {
      ;[...document.querySelectorAll('button')]
        .find(n => n.textContent === 'Finish')!
        .click()
    })
  }
  /** Every text the page itself writes to the open input from now on. */
  function watchWrites(): string[] {
    const node = input()
    const own = Object.getOwnPropertyDescriptor(node, 'value')!
    const written: string[] = []
    Object.defineProperty(node, 'value', {
      configurable: true,
      get: () => own.get!.call(node) as string,
      set(text: string) {
        written.push(text)
        own.set!.call(node, text)
      }
    })
    return written
  }
  function focused(game: string, type: string): void {
    expect(input().dataset.testid).equals(`umpire-note-input-${game}-${type}`)
    expect(document.activeElement).equals(input())
  }
  it('navigates the visible grid and stops at boundaries or missing cells', () => {
    expect(
      nextNoteCell(
        { game: 'a', type: 'color' },
        ['a', 'c'],
        ['color', 'contact'],
        'down'
      )
    ).deep.equals({ game: 'c', type: 'color' })
    expect(
      nextNoteCell(
        { game: 'c', type: 'color' },
        ['a', 'c'],
        ['color', 'contact'],
        'previous'
      )
    ).deep.equals({ game: 'a', type: 'contact' })
    for (const cell of [
      { game: 'missing', type: 'color' },
      { game: 'a', type: 'missing' }
    ])
      expect(nextNoteCell(cell, ['a'], ['color'], 'down')).equals(undefined)
    expect(
      nextNoteCell({ game: 'a', type: 'color' }, ['a'], ['color'], 'previous')
    ).equals(undefined)
  })
  it('selects the whole note as the cell takes focus, before any timer runs', async () => {
    await mount()
    // No timers run between the click and the read: a key typed at once
    // replaces the note, as on a busy page.
    await click('b', 'color')
    focused('b', 'color')
    expect([
      input().value,
      input().selectionStart,
      input().selectionEnd
    ]).deep.equals(['Gold', 0, 4])
  })
  it('edits in the shared boxed sheet cell, with its border, padding and height, and commits through it', async () => {
    await mount()
    await click('a', 'contact')
    const style = getComputedStyle(input())
    expect(style.borderTopWidth).equals('1px')
    expect(style.borderTopColor).equals('rgb(21, 101, 192)')
    expect(style.borderBottomWidth).equals('1px')
    expect(style.paddingTop).equals('8px')
    expect(style.minHeight).equals('48px')
    await fill('Steady')
    await key('Enter')
    expect(writes).deep.equals([['a', 'contact', '', 'Steady']])
    focused('b', 'contact')
  })
  it('saves with Enter, selects existing text, tabs right and wraps, reverses, cancels and clears', async () => {
    await mount()
    expect(input()).equals(null)
    await click('a', 'color')
    await fill('Blue')
    await key('Enter')
    focused('b', 'color')
    expect(input().value).equals('Gold')
    expect([input().selectionStart, input().selectionEnd]).deep.equals([0, 4])
    await key('Tab')
    focused('b', 'contact')
    await fill('Demo')
    await key('Tab')
    focused('c', 'color')
    await key('Tab', { shiftKey: true })
    focused('b', 'contact')
    await fill('Discard')
    await key('Escape')
    expect(input()).equals(null)
    await click('b', 'contact')
    expect(input().value).equals('Demo')
    await fill('   ')
    await key('Enter')
    focused('c', 'contact')
    await key('Tab')
    expect(input()).equals(null)
    expect(writes).deep.equals([
      ['a', 'color', '', 'Blue'],
      ['b', 'contact', '', 'Demo'],
      ['b', 'contact', 'Demo', '']
    ])
  })
  it('commits blur and click once, and ignores fast keys during the save', async () => {
    await mount()
    let resolve!: (value: { value: string }) => void
    client.saveUmpireNote = async (...args) => {
      writes.push(args)
      return await new Promise(_resolve => {
        resolve = _resolve
      })
    }
    await click('a', 'color')
    await fill('Blue')
    await act(async () => {
      input().blur()
    })
    await click('a', 'contact')
    await key('Enter')
    await key('Escape')
    expect(writes).length(1)
    await act(async () => {
      resolve({ value: 'Blue' })
    })
    focused('a', 'contact')
  })
  it('opens the next note on the text a refresh gave it during the save', async () => {
    await mount()
    let resolve!: (value: { value: string }) => void
    client.saveUmpireNote = async (...args) => {
      writes.push(args)
      return await new Promise(_resolve => {
        resolve = _resolve
      })
    }
    await click('a', 'color')
    await fill('Blue')
    await click('b', 'color')
    await act(async () => {
      replace('b', 'color', 'Green')
    })
    await act(async () => {
      resolve({ value: 'Blue' })
    })
    focused('b', 'color')
    expect(input().value).equals('Green')
    await fill('Red')
    await act(async () => {
      input().blur()
    })
    expect(writes[1]).deep.equals(['b', 'color', 'Green', 'Red'])
  })
  it('uses native submit to save and focus the next row with its text selected', async () => {
    await mount()
    await click('a', 'color')
    await fill('Blue')
    const node = input()
    const key = Object.keys(node).find(k => k.startsWith('__reactFiber'))!
    let fiber = (node as unknown as Record<string, unknown>)[key] as {
      memoizedProps?: { onSubmitEditing?: () => void; submitBehavior?: string }
      return?: unknown
    } | null
    let submit: (() => void) | undefined
    while (fiber != null) {
      if (fiber.memoizedProps?.submitBehavior === 'submit')
        submit = fiber.memoizedProps.onSubmitEditing
      fiber = fiber.return as typeof fiber
    }
    expect(submit).a('function')
    const os = Platform.OS
    try {
      Platform.OS = 'ios'
      await act(async () => {
        submit!()
      })
    } finally {
      Platform.OS = os
    }
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 10))
    })
    focused('b', 'color')
    expect([input().selectionStart, input().selectionEnd]).deep.equals([0, 4])
    expect(writes).deep.equals([['a', 'color', '', 'Blue']])
  })
  describe('and a phone’s keyboard', () => {
    const os = Platform.OS
    const was = Object.getOwnPropertyDescriptors(Keyboard)
    /** The keyboard's top; none while it is down. */
    let top: number | undefined
    let told: Array<() => void> = []
    beforeEach(() => {
      top = undefined
      told = []
      Platform.OS = 'ios'
      Keyboard.isVisible = () => top != null
      Keyboard.metrics = () =>
        top == null
          ? undefined
          : { screenX: 0, screenY: top, width: 375, height: 300 }
      Keyboard.addListener = (name: string, hear: () => void) => {
        if (name === 'keyboardDidShow') told.push(hear)
        return {
          remove: () => {
            told = told.filter(one => one !== hear)
          }
        }
      }
    })
    afterEach(() => {
      Platform.OS = os
      // The web's has none to put back.
      delete (Keyboard as { metrics?: unknown }).metrics
      Object.defineProperties(Keyboard, was)
    })
    /** The keyboard comes up with its top at `at`. */
    const rise = async (at: number): Promise<void> => {
      top = at
      await act(async () => {
        for (const hear of told) hear()
        await new Promise(resolve => setTimeout(resolve, 10))
      })
    }

    it('scrolls a note it covers once it is up, and not as the note takes the focus', async () => {
      await mount()
      await click('a', 'color')
      expect(scrolled).deep.equals([])
      await rise(-10)
      expect(scrolled).deep.equals([16])
    })
    it('leaves the page where it is for a note it does not cover', async () => {
      await mount()
      await click('a', 'color')
      await rise(500)
      expect(scrolled).deep.equals([])
    })
    it('scrolls a note opened with it up at once, and no more for a shut one', async () => {
      await mount()
      await click('a', 'color')
      await rise(-10)
      await click('b', 'color')
      await rise(-10)
      expect(scrolled).deep.equals([16, 16, 16])
      const button = [...document.querySelectorAll('button')].find(
        n => n.textContent === 'Discard note changes'
      )!
      await act(async () => {
        button.click()
      })
      await rise(-10)
      expect(scrolled).length(3)
    })
    it('brings down a note that stands behind the page’s heads', async () => {
      await mount({ under: 100 })
      await click('a', 'color')
      await rise(500)
      expect(scrolled).deep.equals([16])
    })
    const wait = async (ms: number): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, ms))
      })
    }
    it('looks again until the note has come to rest', async () => {
      await mount()
      await click('a', 'color')
      await rise(500)
      await click('b', 'color')
      // The row above goes on easing to a longer text, for longer than one
      // wait, and pushes it down.
      let y = 430
      let looks = 0
      input().getBoundingClientRect = () => {
        looks++
        const edges = { left: 0, right: 100, top: y, bottom: y + 48 }
        const box = { x: 0, y, width: 100, height: 48, ...edges }
        return { ...box, toJSON: () => box }
      }
      await wait(100)
      y = 440
      await wait(400)
      y = 451
      await wait(400)
      expect(scrolled).deep.equals([])
      y = 510
      await wait(400)
      expect(scrolled).deep.equals([16])
      y = 436
      await wait(850)
      expect(scrolled).deep.equals([16])
      // It has stood still from one look to the next.
      const rested = looks
      await wait(850)
      expect(looks).equals(rested)
    })
    it('brings a note into sight when no keyboard comes up', async () => {
      await mount({ under: 100, floor: Dimensions.get('window').height })
      await click('a', 'color')
      await wait(500)
      expect(scrolled).deep.equals([])
      await wait(600)
      expect(scrolled[0]).equals(16)
    })
    it('leaves the page to a reader who drags it away from a note being saved', async () => {
      await mount({ under: 100, floor: Dimensions.get('window').height })
      let resolve!: (value: { value: string }) => void
      client.saveUmpireNote = async () =>
        await new Promise(_resolve => {
          resolve = _resolve
        })
      await click('a', 'color')
      await rise(-10)
      await fill('Blue')
      expect(scrolled).deep.equals([16])
      // The drag puts the keyboard away, and the note goes behind the heads.
      top = undefined
      await act(async () => {
        input().blur()
      })
      await wait(900)
      expect(scrolled).deep.equals([16])
      await act(async () => {
        resolve({ value: 'Blue' })
      })
      expect(input()).equals(null)
    })
    /** Has the open field `y` down the window. */
    const stand = (y: number): void => {
      const edges = { left: 0, right: 100, top: y, bottom: y + 48 }
      const box = { x: 0, y, width: 100, height: 48, ...edges }
      input().getBoundingClientRect = () => ({ ...box, toJSON: () => box })
    }
    /**
     * Has a note's save fail in mid-page, `open` ms after it opened, which
     * gives it the focus back.
     */
    const failed = async (open = 0): Promise<void> => {
      client.saveUmpireNote = async () => {
        throw new Error('Try again')
      }
      await click('a', 'color')
      stand(200)
      await wait(open)
      await fill('Blue')
      scrolled = []
      await act(async () => {
        input().blur()
      })
      focused('a', 'color')
    }
    it('leaves the page to a reader who drags it after a save has failed', async () => {
      await mount({ under: 100, floor: Dimensions.get('window').height })
      top = 500
      await failed()
      await wait(50)
      expect(scrolled).deep.equals([])
      // The drag puts the keyboard away, and the note goes behind the heads.
      top = undefined
      stand(0)
      await act(async () => {
        input().blur()
      })
      await wait(1500)
      expect(input().value).equals('Blue')
      expect(scrolled).deep.equals([])
    })
    it('brings a note into sight after a failed save with no keyboard', async () => {
      const height = Dimensions.get('window').height
      await mount({ under: 100, floor: height - 80 })
      // By then the looks its opening began are over.
      await failed(1600)
      await wait(50)
      expect(scrolled).deep.equals([])
      // The error above the rows has pushed the note behind the tab bar.
      stand(height - 60)
      await wait(1100)
      expect(scrolled[0]).equals(96)
    })
    it('looks no more at a note that has shut', async () => {
      await mount({ under: 100, floor: Dimensions.get('window').height })
      await click('a', 'color')
      await act(async () => {
        input().blur()
      })
      await wait(1100)
      expect(scrolled).deep.equals([])
    })
    it('leaves it to the page on Android', async () => {
      Platform.OS = 'android'
      await mount()
      await click('a', 'color')
      await rise(-10)
      expect(scrolled).deep.equals([])
    })
  })
  it('discards a permanently conflicting native draft without saving again', async () => {
    await mount()
    const os = Platform.OS
    try {
      Platform.OS = 'ios'
      await click('a', 'color')
      await fill('Conflicting value')
      let attempts = 0
      client.saveUmpireNote = async () => {
        attempts++
        throw new Error(
          'Note changed elsewhere. Reload to edit the latest value.'
        )
      }
      const button = (text: string): HTMLButtonElement =>
        [...document.querySelectorAll('button')].find(
          n => n.textContent === text
        )!
      await act(async () => {
        button('Finish').click()
      })
      expect(attempts).equals(1)
      expect(input().value).equals('Conflicting value')
      await act(async () => {
        input().blur()
      })
      await act(async () => {
        button('Discard note changes').click()
      })
      expect(input()).equals(null)
      expect(document.querySelector('[role="alert"]')!.textContent).equals('')
      await act(async () => {
        button('Finish').click()
      })
      expect(attempts).equals(1)
    } finally {
      Platform.OS = os
    }
  })
  it('restores failed-save focus only after the input is editable again', async () => {
    await mount()
    await click('a', 'color')
    await fill('Blue')
    let reject!: (error: Error) => void
    client.saveUmpireNote = async () =>
      await new Promise<{ value: string }>((_resolve, _reject) => {
        reject = _reject
      })
    const node = input()
    const focus = node.focus.bind(node)
    let refused = 0
    node.focus = () => {
      if (node.readOnly) refused++
      else focus()
    }
    await act(async () => {
      node.blur()
    })
    expect(node.readOnly).equals(true)
    await act(async () => {
      reject(new Error('Try again'))
    })
    expect(refused).equals(0)
    expect(node.readOnly).equals(false)
    focused('a', 'color')
    expect(node.value).equals('Blue')
  })
  for (const platform of ['web', 'ios'] as const)
    it(`retries an edited failed note on blur on ${platform}`, async () => {
      await mount()
      const os = Platform.OS
      try {
        Platform.OS = platform
        await click('a', 'color')
        await fill('Blue')
        client.saveUmpireNote = async (...args) => {
          writes.push(args)
          if (writes.length === 1) throw new Error('Temporary network failure')
          return { value: args[3] }
        }
        await act(async () => {
          input().blur()
        })
        focused('a', 'color')
        expect(document.body.textContent).contains('Temporary network failure')
        await fill('Green')
        await act(async () => {
          input().blur()
        })
        expect(writes).deep.equals([
          ['a', 'color', '', 'Blue'],
          ['a', 'color', '', 'Green']
        ])
        expect(input()).equals(null)
        expect(document.body.textContent).not.contains(
          'Temporary network failure'
        )
        await click('a', 'color')
        expect(input().value).equals('Green')
      } finally {
        Platform.OS = os
      }
    })
  it('retains a failed draft and focus for retry and ignores composing Enter', async () => {
    await mount()
    await click('a', 'color')
    await fill('Blue')
    await key('Enter', { isComposing: true })
    focused('a', 'color')
    await key('Enter', { keyCode: 229 })
    expect(writes).length(0)
    await key('ArrowLeft')
    expect(writes).length(0)
    client.saveUmpireNote = async () => {
      throw new Error('Changed elsewhere')
    }
    await key('Enter')
    focused('a', 'color')
    expect(input().value).equals('Blue')
    expect(document.body.textContent).contains('Changed elsewhere')
    client.saveUmpireNote = async () => {
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- Exercise an unknown transport failure.
      throw 'network'
    }
    await key('Enter')
    expect(document.body.textContent).contains('Could not save this note')
    client.saveUmpireNote = async (...args) => {
      writes.push(args)
      return { value: args[3] }
    }
    await key('Enter')
    focused('b', 'color')
    expect(writes).length(1)
  })
  it('does not resurrect an editor after the league changes or the grid unmounts', async () => {
    await mount()
    let resolve!: (value: { value: string }) => void
    client.saveUmpireNote = async () =>
      await new Promise(_resolve => {
        resolve = _resolve
      })
    await click('a', 'color')
    await fill('Blue')
    await key('Enter')
    await render({ scope: 'other' })
    expect(input()).equals(null)
    await act(async () => {
      resolve({ value: 'Blue' })
    })
    expect(input()).equals(null)
    await render({ scope: 'other', editable: false })
    expect(
      document.querySelector('[data-testid="umpire-note-a-color"]')
    ).equals(null)
    expect(document.body.textContent).contains('Gold')
    await render({ scope: 'other' })
    await click('a', 'color')
    await fill('Gold')
    await key('Enter')
    await act(async () => {
      root!.unmount()
    })
    root = undefined
    await act(async () => {
      resolve({ value: 'Gold' })
    })
    expect(input()).equals(null)
  })
  it('never writes the empty text back over the first letter typed', async () => {
    await mount({ late: true })
    await click('a', 'color')
    const written = watchWrites()
    await fill('N')
    expect(written).deep.equals([])
    expect(input().value).equals('N')
  })
  it('never writes an earlier text back as letters follow one another, and saves them all', async () => {
    await mount({ late: true })
    await click('a', 'color')
    const written = watchWrites()
    for (const text of ['N', 'Na', 'Nav', 'Navy']) await fill(text)
    expect(written).deep.equals([])
    expect(input().value).equals('Navy')
    await finish()
    expect(writes).deep.equals([['a', 'color', '', 'Navy']])
    expect(input()).equals(null)
    expect(note('a', 'color').textContent).equals('Navy')
  })
  it('draws none of the rows again for what is typed', async () => {
    await mount({ late: true })
    await click('a', 'color')
    const drawn = rowDraws
    for (const text of ['N', 'Na', 'Nav']) await fill(text)
    expect(rowDraws).equals(drawn)
    expect(input().value).equals('Nav')
  })
  it('shows the current draft in a row that left the list and came back', async () => {
    await mount()
    await click('a', 'color')
    await fill('Navy')
    await render({ away: 'a' })
    expect(input()).equals(null)
    await render({})
    expect(input().value).equals('Navy')
    await finish()
    expect(writes).deep.equals([['a', 'color', '', 'Navy']])
  })
  it('keeps the draft through a failed save, takes no typing during one, and retries with the new text', async () => {
    await mount({ late: true })
    const settle: Array<(error?: Error) => void> = []
    client.saveUmpireNote = async (...args) => {
      writes.push(args)
      return await new Promise((resolve, reject) => {
        settle.push(error => {
          if (error == null) resolve({ value: args[3] })
          else reject(error)
        })
      })
    }
    const alert = (): string | null =>
      document.querySelector('[role="alert"]')!.textContent
    await click('a', 'color')
    await fill('Blue')
    await finish()
    await fill('Typed while saving')
    expect(input().value).equals('Blue')
    await act(async () => {
      settle[0](new Error('Try again'))
    })
    expect(alert()).equals('Try again')
    expect(input().value).equals('Blue')
    await fill('Green')
    expect(alert()).equals('')
    await finish()
    await act(async () => {
      settle[1]()
    })
    expect(writes).deep.equals([
      ['a', 'color', '', 'Blue'],
      ['a', 'color', '', 'Green']
    ])
    expect(input()).equals(null)
  })

  describe('as a cell opens, closes and is given another text', () => {
    const query = AccessibilityInfo.isReduceMotionEnabled
    const subscribe = AccessibilityInfo.addEventListener
    const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
    const proto = window.HTMLElement.prototype
    const focus = proto.focus
    /** How tall each note's text is laid out, in points; 48 when not here. */
    let tall: Record<string, number>
    let clock: FrameClock
    let unlay: () => void

    const onPhone = (): void => {
      Object.defineProperty(Platform, 'OS', { ...os, value: 'android' })
    }
    /** The view a cell eases its height with. */
    const boxOf = (node: Element): HTMLElement =>
      copyOf(node).view.parentElement!.parentElement!.parentElement!
    const revealOf = (node: Element): RevealProps =>
      propsAbove<RevealProps>(node, Reveal)[0]
    const cells = (): HTMLElement[] => [
      ...document.querySelectorAll<HTMLElement>('[data-testid^="umpire-note-"]')
    ]
    const leaving = (): HTMLElement[] => cells().filter(leaves)
    /** The cells whose box has a height in pixels. */
    const sized = (): string[] =>
      cells()
        .filter(node => boxOf(node).style.height.endsWith('px'))
        .map(node => node.dataset.testid!)

    /**
     * Lays a cell out as tall as what stands in it, in the commit that draws
     * it: a browser does, and React Native on the phones; jsdom lays out
     * nothing.
     */
    function layOut(): () => void {
      const pixels = (given: string): number =>
        given.endsWith('px') ? parseFloat(given) : 0
      const heightOf = (node: HTMLElement): number | undefined => {
        const drawn = node.firstElementChild?.firstElementChild
          ?.firstElementChild as HTMLElement | null | undefined
        if (drawn?.dataset.testid?.startsWith('umpire-note-') !== true)
          return undefined
        const { paddingTop, paddingBottom } = getComputedStyle(node)
        return (
          (drawn.nodeName === 'INPUT'
            ? parseFloat(getComputedStyle(drawn).minHeight) +
              pixels(getComputedStyle(drawn).marginBottom)
            : (tall[drawn.textContent ?? ''] ?? 48)) +
          pixels(paddingTop) +
          pixels(paddingBottom)
        )
      }
      const parent = Object.getOwnPropertyDescriptor(proto, 'offsetParent')!
      const height = Object.getOwnPropertyDescriptor(proto, 'offsetHeight')!
      Object.defineProperty(proto, 'offsetParent', {
        configurable: true,
        get(this: HTMLElement) {
          return heightOf(this) == null ? null : document.body
        }
      })
      Object.defineProperty(proto, 'offsetHeight', {
        configurable: true,
        get(this: HTMLElement) {
          return heightOf(this) ?? 0
        }
      })
      Object.defineProperty(proto, 'getBoundingClientRect', {
        configurable: true,
        value(this: HTMLElement) {
          return {
            x: 0,
            y: 0,
            top: 0,
            left: 0,
            width: 160,
            height: heightOf(this) ?? 0
          }
        }
      })
      return () => {
        Object.defineProperty(proto, 'offsetParent', parent)
        Object.defineProperty(proto, 'offsetHeight', height)
        Reflect.deleteProperty(proto, 'getBoundingClientRect')
      }
    }
    /** Tells a shut note's button how tall it was laid out. */
    async function measured(node: HTMLElement): Promise<void> {
      const told = node as HTMLElement & {
        __reactLayoutHandler: (event: unknown) => void
      }
      await act(async () => {
        told.__reactLayoutHandler({
          nativeEvent: {
            layout: {
              x: 0,
              y: 0,
              width: 160,
              height: tall[node.textContent ?? ''] ?? 48
            }
          }
        })
      })
    }
    /** Draws `count` frames, telling `look` after each. */
    async function frames(count: number, look?: () => void): Promise<void> {
      for (let n = 0; n < count; n++) {
        await act(async () => {
          clock.advance(FRAME_MS)
          mock.timers.tick(FRAME_MS)
          await Promise.resolve()
        })
        look?.()
      }
    }
    /** Long enough for every fade and ease to end. */
    const settle = async (): Promise<void> => {
      await frames(40)
    }
    async function give(text: string): Promise<void> {
      await act(async () => {
        replace('b', 'color', text)
      })
    }
    /** The heights a note's box has until it rests, in points. */
    async function heights(of: () => Element): Promise<number[]> {
      const seen: number[] = []
      await frames(40, () => {
        const at = parseFloat(boxOf(of()).style.height)
        if (!Number.isNaN(at)) seen.push(at)
      })
      return seen
    }
    /** Eases one way from `from` to `to`, through heights in between. */
    function eased(seen: number[], from: number, to: number): void {
      const way = Math.sign(to - from)
      const between = seen.filter(
        at => (at - from) * way > 1 && (to - at) * way > 1
      )
      expect(between.length, seen.join(' ')).greaterThan(3)
      for (const [n, at] of seen.entries())
        if (n > 0) expect((at - seen[n - 1]) * way).greaterThanOrEqual(-0.01)
    }
    /** Fires all a field may still send on one that has closed. */
    async function fireOn(old: HTMLInputElement): Promise<void> {
      expect(leaves(old)).equals(true)
      await act(async () => {
        old.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true }))
        old.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true }))
      })
      await fill('Late', old)
      for (const name of ['Enter', 'Tab', 'Escape']) await key(name, {}, old)
      const submit = innerProp<() => void>(old, 'onSubmitEditing')
      const web = Platform.OS
      try {
        Platform.OS = 'android'
        await act(async () => {
          submit()
        })
      } finally {
        Platform.OS = web
      }
    }

    beforeEach(async () => {
      tall = {}
      AccessibilityInfo.isReduceMotionEnabled = async () => false
      AccessibilityInfo.addEventListener = () => ({ remove: () => undefined })
      clock = installFrameClock(performance.now())
      mock.timers.enable({ apis: ['Date'], now: Date.now() })
      unlay = layOut()
    })
    afterEach(async () => {
      await act(async () => root?.unmount())
      root = undefined
      unlay()
      clock.restore()
      mock.timers.reset()
      proto.focus = focus
      Object.defineProperty(Platform, 'OS', os)
      AccessibilityInfo.isReduceMotionEnabled = query
      AccessibilityInfo.addEventListener = subscribe
    })

    it('fades each cell as a note opens, moves and closes, the old copy out of reach', async () => {
      await mount()
      const is =
        (id: string) =>
        (node: Element): boolean =>
          node.getAttribute('data-testid') === `umpire-note-${id}`
      const crosses = async (
        step: () => Promise<void>,
        ...changes: Array<[string, string]>
      ): Promise<void> => {
        const seen: boolean[] = []
        // One step, watched for every cell it changes.
        let run = step
        for (const [old, next] of changes) {
          const inner = run
          run = async () => {
            seen.push(await crossed(inner, is(old), is(next)))
          }
        }
        await run()
        expect(seen).deep.equals(changes.map(() => true))
        expect(leaving()).length(changes.length)
        // Partly drawn, both of them, on the way.
        await frames(3)
        for (const node of leaving())
          expect(copyOf(node).opacity).greaterThan(0).lessThan(1)
        await settle()
        expect(leaving()).length(0)
        expect(cells()).length(6)
      }
      await crosses(async () => {
        await click('a', 'color')
      }, ['a-color', 'input-a-color'])
      await crosses(
        async () => {
          await key('Enter')
        },
        ['input-a-color', 'a-color'],
        ['b-color', 'input-b-color']
      )
      await crosses(async () => {
        await key('Escape')
      }, ['input-b-color', 'b-color'])
    })

    it('lets a field that has closed change nothing in the note opened after it by a key', async () => {
      await mount()
      await click('a', 'color')
      await fill('Blue')
      const first = input()
      await key('Enter')
      focused('b', 'color')
      await fireOn(first)
      focused('b', 'color')
      expect(input().value).equals('Gold')
      const second = input()
      await key('Tab')
      focused('b', 'contact')
      await fill('Demo')
      await fireOn(second)
      focused('b', 'contact')
      expect(input().value).equals('Demo')
      await finish()
      expect(writes).deep.equals([
        ['a', 'color', '', 'Blue'],
        ['b', 'contact', '', 'Demo']
      ])
    })

    it('lets it change nothing in the note tapped while it was open', async () => {
      await mount()
      await click('a', 'color')
      await fill('Blue')
      const first = input()
      await act(async () => {
        first.blur()
        note('b', 'color').click()
      })
      focused('b', 'color')
      await fireOn(first)
      focused('b', 'color')
      expect(input().value).equals('Gold')
      expect(writes).deep.equals([['a', 'color', '', 'Blue']])
    })

    it('focuses the second note again after its save fails, the first one’s field gone', async () => {
      await mount()
      await click('a', 'color')
      await key('Enter')
      await settle()
      expect(document.querySelectorAll('input')).length(1)
      await fill('Red')
      client.saveUmpireNote = async () => {
        throw new Error('Try again')
      }
      await act(async () => {
        input().blur()
      })
      expect(document.body.textContent).contains('Try again')
      focused('b', 'color')
      expect(input().value).equals('Red')
    })

    it('asks a browser that refused the focus again each frame, only while the note is open, and a phone once', async () => {
      let refuses = true
      let asked = 0
      proto.focus = function (this: HTMLElement, ...args) {
        if (this.nodeName === 'INPUT') {
          asked++
          if (refuses) return
        }
        focus.apply(this, args)
      }
      await mount()
      await click('b', 'color')
      expect(document.activeElement).not.equals(input())
      refuses = false
      await frames(1)
      focused('b', 'color')
      expect([input().selectionStart, input().selectionEnd]).deep.equals([0, 4])
      refuses = true
      await key('Tab')
      expect(document.activeElement).not.equals(input())
      await finish()
      expect(input()).equals(null)
      asked = 0
      await frames(5)
      expect(asked).equals(0)
      onPhone()
      await click('c', 'color')
      await frames(5)
      expect(asked).equals(1)
    })

    for (const platform of ['web', 'phone'] as const) {
      // The room `Reveal` leaves around what it draws at a height in pixels.
      const room = platform === 'web' ? 0 : 16
      it(`opens no lower than the shut cell, and eases to a shorter note on ${platform === 'web' ? 'the web' : 'a phone'}`, async () => {
        if (platform === 'phone') onPhone()
        tall.Gold = 120
        await mount()
        await settle()
        await measured(note('b', 'color'))
        await click('b', 'color')
        expect(getComputedStyle(input()).minHeight).equals('120px')
        // Opening moves nothing.
        for (const at of await heights(input)) expect(at).equals(120 + room)
        await fill('Red')
        await finish()
        const seen = await heights(() => note('b', 'color'))
        eased(seen, 120 + room, 48 + room)
        expect(boxOf(note('b', 'color')).style.height).equals(
          platform === 'web' ? 'auto' : `${48 + room}px`
        )
      })
      it(`opens a very long note in a field that fits over a keyboard, moving nothing, on ${platform === 'web' ? 'the web' : 'a phone'}`, async () => {
        if (platform === 'phone') onPhone()
        tall.Gold = 600
        await mount()
        await settle()
        await measured(note('b', 'color'))
        await click('b', 'color')
        const { minHeight, marginBottom } = getComputedStyle(input())
        expect([minHeight, marginBottom]).deep.equals(['144px', '456px'])
        for (const at of await heights(input)) expect(at).equals(600 + room)
      })
      it(`fades a shut note into the text a refresh gives it, easing its height, on ${platform === 'web' ? 'the web' : 'a phone'}`, async () => {
        if (platform === 'phone') onPhone()
        tall['Six lines'] = 120
        await mount()
        await settle()
        expect(sized()).deep.equals([])
        if (platform === 'web')
          expect(
            await crossed(
              async () => {
                await give('Six lines')
              },
              reads('Gold'),
              reads('Six lines')
            )
          ).equals(true)
        else {
          await give('Six lines')
          // Worklets takes a frame of its own on the web to start counting.
          await frames(START_FRAMES, () => {
            expect(note('b', 'color').textContent).equals('Gold')
            expect(leaving()).length(0)
            expect(sized()).deep.equals(['umpire-note-b-color'])
            expect(boxOf(note('b', 'color')).style.height).equals('64px')
          })
          await frames(1)
        }
        expect(note('b', 'color').textContent).equals('Six lines')
        expect(leaving().map(node => node.textContent)).deep.equals(['Gold'])
        eased(await heights(() => note('b', 'color')), 48 + room, 120 + room)
        expect(leaving()).length(0)
        expect(sized()).deep.equals(
          platform === 'web' ? [] : ['umpire-note-b-color']
        )
      })
    }

    it('opens a note again while its last field still fades out, in a field of its own', async () => {
      await mount()
      await click('b', 'color')
      const first = input()
      await fill('Red')
      await finish()
      expect(leaves(first)).equals(true)
      await click('b', 'color')
      expect(first.isConnected).equals(true)
      expect(input()).not.equals(first)
      focused('b', 'color')
      expect(input().value).equals('Red')
      await fireOn(first)
      focused('b', 'color')
      expect(input().value).equals('Red')
      await finish()
      expect(writes).deep.equals([['b', 'color', 'Gold', 'Red']])
    })

    it('on a phone gives a height in pixels to the opened cell alone, whose field stays the same one', async () => {
      onPhone()
      tall.Gold = 120
      await mount({ more: 30 })
      await settle()
      expect(cells()).length(66)
      expect(sized()).deep.equals([])
      for (const node of cells())
        expect(revealOf(node).resizes, node.dataset.testid).equals(false)
      await measured(note('b', 'color'))
      await click('b', 'color')
      const field = input()
      await frames(20, () => {
        expect(input()).equals(field)
        expect(document.activeElement).equals(field)
      })
      for (const text of ['N', 'Na']) await fill(text)
      expect(input()).equals(field)
      expect(document.activeElement).equals(field)
      expect(sized()).deep.equals(['umpire-note-input-b-color'])
      expect(boxOf(field).style.height).equals('136px')
    })

    describe('a phone’s shut note, waiting to draw its new text', () => {
      beforeEach(onPhone)
      const drawn = (): string => wordsOf(note('b', 'color'))

      it('draws the last one given, when the first would have been', async () => {
        await mount()
        await settle()
        await give('First')
        await frames(2)
        await give('Last')
        expect(drawn()).equals('Gold')
        // With the frame Worklets takes on the web to start counting.
        await frames(START_FRAMES - 2)
        expect(drawn()).equals('Gold')
        expect(document.body.textContent).not.contains('Last')
        await frames(1)
        expect(drawn()).equals('Last')
        expect(document.body.textContent).not.contains('First')
      })

      it('eases on from where it was seen, when the phone draws nothing for a while', async () => {
        // What `Reveal` adds to the height of a box it holds in pixels.
        const room = 16
        tall['Six lines'] = 120
        await mount()
        await settle()
        await give('Six lines')
        await frames(START_FRAMES + 4)
        const at = (): number =>
          parseFloat(boxOf(note('b', 'color')).style.height)
        const seen = at()
        expect(seen)
          .greaterThan(48 + room)
          .lessThan(120 + room)
        clock.stall(250)
        await frames(1)
        expect(at())
          .greaterThan(seen)
          .lessThan(120 + room)
        await settle()
        expect(at()).equals(120 + room)
      })

      it('crosses nothing where the last one is the text it shows', async () => {
        await mount()
        await settle()
        await give('First')
        await frames(2)
        await give('Gold')
        await frames(10, () => {
          expect(drawn()).equals('Gold')
          expect(leaving()).length(0)
        })
        // Its wait is over: the next text is drawn at once.
        await give('Next')
        expect(drawn()).equals('Next')
      })

      it('opens at once on the saved text, which it shows once it closes', async () => {
        await mount()
        await settle()
        await give('Saved')
        await frames(1)
        await click('b', 'color')
        const field = input()
        expect(field.value).equals('Saved')
        expect(leaving().map(node => node.textContent)).deep.equals(['Gold'])
        await frames(20, () => {
          expect(input()).equals(field)
          expect(field.value).equals('Saved')
        })
        await finish()
        expect(drawn()).equals('Saved')
        expect(writes).deep.equals([])
      })

      it('leaves nothing waiting once its row is gone', async () => {
        await mount()
        await settle()
        expect(clock.waiting()).equals(0)
        await give('Late')
        await frames(1)
        expect(clock.waiting()).greaterThan(0)
        await render({ away: 'b' })
        // The frames it counts run out, and draw nothing.
        await frames(START_FRAMES, () => {
          expect(document.body.textContent).not.contains('Late')
        })
        expect(clock.waiting()).equals(0)
      })

      it('stands at once with the text of another game given to its row', async () => {
        await mount({ recycled: true })
        await settle()
        await act(async () => {
          replace('a', 'color', 'Late')
        })
        await frames(1)
        await render({ recycled: true, away: 'a' })
        expect(drawn()).equals('Gold')
        expect(leaving()).length(0)
        await frames(10)
        expect(drawn()).equals('Gold')
        expect(document.body.textContent).not.contains('Late')
      })
    })
  })
})
