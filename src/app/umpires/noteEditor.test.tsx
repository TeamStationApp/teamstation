import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Platform } from 'react-native'

import { TeamStationClient } from '../../common/api'
import type { UmpireGameRow } from '../../common/umpireSchedule'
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
  const rows = ['a', 'b', 'c'].map(
    id =>
      ({
        id,
        home: 'Home',
        away: 'Away',
        date: id,
        umpireNotes: { color: id === 'b' ? 'Gold' : '' }
      }) as unknown as UmpireGameRow
  )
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
  }
  function Grid({
    scope = 'league',
    editable = true,
    late = false,
    away
  }: GridProps): React.ReactElement {
    const [games, setGames] = useState(rows)
    const editor = useUmpireNoteEditor({
      client,
      scope,
      games,
      types,
      editable,
      onSaved: (cell, value) => {
        setGames(gs =>
          gs.map(g =>
            g.id === cell.game
              ? { ...g, umpireNotes: { ...g.umpireNotes, [cell.type]: value } }
              : g
          )
        )
      }
    })
    return (
      <div>
        <p role="alert">{editor.error}</p>
        {late ? (
          <LateRows games={games} cell={editor.cell} />
        ) : (
          games
            .filter(g => g.id !== away)
            .map(g => <Row key={g.id} game={g} cell={editor.cell} />)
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
      document
        .querySelector<HTMLElement>(
          `[data-testid="umpire-note-${game}-${type}"]`
        )!
        .click()
    })
  }
  function input(): HTMLInputElement {
    return document.querySelector('input')!
  }
  async function fill(value: string): Promise<void> {
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value'
      )!.set!.call(input(), value)
      input().dispatchEvent(new window.Event('input', { bubbles: true }))
    })
  }
  async function key(key: string, extra = {}): Promise<void> {
    await act(async () => {
      input().dispatchEvent(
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
      expect(document.querySelector('input')).equals(null)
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
        expect(document.querySelector('input')).equals(null)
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
    expect(
      document.querySelector('[data-testid="umpire-note-a-color"]')!.textContent
    ).equals('Navy')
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
})
