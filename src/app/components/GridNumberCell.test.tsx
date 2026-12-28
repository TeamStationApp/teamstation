import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Keyboard, Platform, View } from 'react-native'

import { standingText } from '../../test/fadingCopy'
import { preferMotion } from '../../test/gameFormDom'
import { ThemeProvider } from '../theme/ThemeContext'
import { EasedHolds } from './EasedHolds'
import {
  GridNumberCell,
  nextGridCell,
  NUMBER_COLUMNS,
  type NumberColumn,
  numberRefusal,
  useGridNumberEditor
} from './GridNumberCell'
import { KEYBOARD_GAP } from './keyboardGap'
import { revealAboveKeyboard, type RevealAim } from './revealAboveKeyboard'

type Values = Record<string, Record<NumberColumn, number>>

const TITLES: Record<NumberColumn, string> = {
  gameMinutes: 'Game MINS',
  bufferMinutes: 'Between MINS',
  regularGames: '# Games',
  maxGamesOnWeekdays: 'Max weekday games',
  maxGamesOnWeekend: 'Max weekend games'
}

const START: Values = {
  a: {
    gameMinutes: 90,
    bufferMinutes: 10,
    regularGames: 4,
    maxGamesOnWeekdays: 1,
    maxGamesOnWeekend: 2
  },
  b: {
    gameMinutes: 60,
    bufferMinutes: 5,
    regularGames: 8,
    maxGamesOnWeekdays: 0,
    maxGamesOnWeekend: 1
  }
}

type Save = (
  divisionId: string,
  column: NumberColumn,
  value: number
) => Promise<string | null>

describe('the grid’s spreadsheet number cells', () => {
  let root: Root | undefined
  let writes: Array<[string, NumberColumn, number]>
  let save: Save
  let scrolled: Array<[HTMLElement, number]>
  const succeed: Save = async (...args) => {
    writes.push(args)
    return null
  }
  function Grid(): React.ReactElement {
    const [values, setValues] = useState(START)
    const editor = useGridNumberEditor({
      divisionIds: Object.keys(values),
      valueOf: (divisionId, column) => values[divisionId]?.[column],
      titleOf: column => TITLES[column],
      scrollToKeyboard: (node, gap) => {
        scrolled.push([node as unknown as HTMLElement, gap])
      },
      onSave: async (divisionId, column, value) => {
        const failure = await save(divisionId, column, value)
        if (failure == null)
          setValues(current => ({
            ...current,
            [divisionId]: { ...current[divisionId], [column]: value }
          }))
        return failure
      }
    })
    return (
      <View>
        {Object.keys(values).map(divisionId => (
          <View key={divisionId}>
            {NUMBER_COLUMNS.map(column =>
              editor.cell({
                divisionId,
                divisionName: `Division ${divisionId.toUpperCase()}`,
                column,
                style: { width: 80 },
                textStyle: { fontSize: 15 }
              })
            )}
          </View>
        ))}
        <p role="alert">{editor.error}</p>
      </View>
    )
  }
  async function mount(): Promise<void> {
    writes = []
    scrolled = []
    save = succeed
    document.body.replaceChildren()
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <Grid />
        </ThemeProvider>
      )
    })
  }
  afterEach(async () => {
    await act(async () => root?.unmount())
    root = undefined
    document.body.replaceChildren()
  })
  async function wait(milliseconds = 10): Promise<void> {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, milliseconds))
    })
  }
  async function tap(divisionId: string, column: NumberColumn): Promise<void> {
    await act(async () => {
      document
        .querySelector<HTMLElement>(
          `[data-testid="grid-cell-${divisionId}-${column}"]`
        )!
        .click()
    })
    await wait()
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
  async function key(name: string, extra = {}): Promise<void> {
    await act(async () => {
      input().dispatchEvent(
        new window.KeyboardEvent('keydown', {
          key: name,
          bubbles: true,
          cancelable: true,
          ...extra
        })
      )
    })
    await wait()
  }
  async function blur(): Promise<void> {
    await act(async () => {
      input().blur()
    })
    await wait()
  }
  /** The open cell, focused, with its whole number selected. */
  function selected(divisionId: string, column: NumberColumn): void {
    expect(input().dataset.testid).equals(
      `grid-cell-input-${divisionId}-${column}`
    )
    expect(document.activeElement).equals(input())
    expect([input().selectionStart, input().selectionEnd]).deep.equals([
      0,
      input().value.length
    ])
  }
  function alert(): string {
    return document.querySelector('[role="alert"]')!.textContent ?? ''
  }
  function shown(divisionId: string, column: NumberColumn): string {
    return document.querySelector<HTMLElement>(
      `[data-testid="grid-cell-${divisionId}-${column}"]`
    )!.textContent!
  }
  /** The TextInput's own props, as React holds them. */
  function inputProps(): Record<string, unknown> {
    const node = input()
    const fiberKey = Object.keys(node).find(k => k.startsWith('__reactFiber'))!
    let fiber = (node as unknown as Record<string, unknown>)[fiberKey] as {
      memoizedProps?: Record<string, unknown>
      return?: unknown
    } | null
    let found: Record<string, unknown> | undefined
    while (fiber != null) {
      if (fiber.memoizedProps?.submitBehavior != null)
        found = fiber.memoizedProps
      fiber = fiber.return as typeof fiber
    }
    return found!
  }

  it('draws a cell not asked to be steady in no box of its own, inside eased buttons or out of them', async () => {
    const draw = async (open: boolean): Promise<HTMLElement[]> => {
      const cell = (
        <GridNumberCell
          label="Games"
          testID="grid-cell-plain"
          value={4}
          style={{ width: 80 }}
          textStyle={{ fontSize: 15 }}
          editing={
            open
              ? { ref: React.createRef(), value: '4', onChangeText: () => {} }
              : undefined
          }
          onOpen={() => undefined}
        />
      )
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <p>{cell}</p>
            <EasedHolds>
              <p>{cell}</p>
            </EasedHolds>
          </ThemeProvider>
        )
      })
      return [...document.querySelectorAll('p')]
    }
    await mount()
    for (const host of await draw(false)) {
      // The button itself, in no box of its own.
      expect(host.children).length(1)
      const button = host.children[0] as HTMLElement
      expect(button.dataset.testid).equals('grid-cell-plain')
      expect(getComputedStyle(button).width).equals('80px')
      expect(button.style.opacity).equals('')
      expect(host.textContent).equals('4')
    }
    for (const host of await draw(true)) {
      expect(host.children).length(1)
      const box = getComputedStyle(host.children[0])
      expect([box.width, box.alignSelf, box.paddingTop]).deep.equals([
        '80px',
        'stretch',
        '4px'
      ])
      expect(host.children[0].children).length(1)
      const field = host.querySelector('input')!
      const style = getComputedStyle(field)
      expect([
        style.position,
        style.width,
        style.borderTopWidth,
        style.paddingLeft
      ]).deep.equals(['static', '100%', '1px', '4px'])
    }
  })

  it('fades a new number set elsewhere over the old one, in a cell that is shut', async () => {
    const back = preferMotion(false)
    const draw = async (value: number): Promise<void> => {
      await act(async () => {
        root!.render(
          <ThemeProvider>
            <GridNumberCell
              label="Games"
              testID="grid-cell-shut"
              value={value}
              style={{ width: 80 }}
              textStyle={{ fontSize: 15 }}
              disabled
              onOpen={() => undefined}
            />
          </ThemeProvider>
        )
      })
    }
    await mount()
    try {
      await draw(4)
      const cell = document.querySelector('[data-testid="grid-cell-shut"]')!
      expect(cell.textContent).equals('4')
      await draw(9)
      expect(standingText(cell)).equals('9')
      // The old one is still on its way out, under it.
      expect(cell.textContent).equals('94')
    } finally {
      back()
    }
  })

  it('moves row by row through the number cells, and stops at the ends', () => {
    // # Games is followed by the weekly maxima: no exhibition column.
    expect(NUMBER_COLUMNS).deep.equals([
      'gameMinutes',
      'bufferMinutes',
      'regularGames',
      'maxGamesOnWeekdays',
      'maxGamesOnWeekend'
    ])
    const ids = ['a', 'b']
    expect(
      nextGridCell(
        { divisionId: 'a', column: 'maxGamesOnWeekend' },
        ids,
        NUMBER_COLUMNS,
        'next'
      )
    ).deep.equals({ divisionId: 'b', column: 'gameMinutes' })
    expect(
      nextGridCell(
        { divisionId: 'b', column: 'gameMinutes' },
        ids,
        NUMBER_COLUMNS,
        'previous'
      )
    ).deep.equals({ divisionId: 'a', column: 'maxGamesOnWeekend' })
    expect(
      nextGridCell(
        { divisionId: 'a', column: 'gameMinutes' },
        ids,
        NUMBER_COLUMNS,
        'previous'
      )
    ).equals(undefined)
    expect(
      nextGridCell(
        { divisionId: 'b', column: 'maxGamesOnWeekend' },
        ids,
        NUMBER_COLUMNS,
        'next'
      )
    ).equals(undefined)
    expect(
      nextGridCell(
        { divisionId: 'gone', column: 'gameMinutes' },
        ids,
        NUMBER_COLUMNS,
        'next'
      )
    ).equals(undefined)
  })

  it('passes over a cell that cannot be opened', () => {
    const next = (
      direction: 'next' | 'previous',
      canOpen: (cell: { divisionId: string }) => boolean
    ): unknown =>
      nextGridCell(
        {
          divisionId: direction === 'next' ? 'sea_a' : 'sea_c',
          column: 'gameMinutes'
        },
        ['sea_a', 'sea_b', 'sea_c'],
        ['gameMinutes'],
        direction,
        canOpen
      )
    const notB = ({ divisionId }: { divisionId: string }): boolean =>
      divisionId !== 'sea_b'
    expect(next('next', notB)).deep.equals({
      divisionId: 'sea_c',
      column: 'gameMinutes'
    })
    expect(next('previous', notB)).deep.equals({
      divisionId: 'sea_a',
      column: 'gameMinutes'
    })
    expect(next('next', () => false)).equals(undefined)
  })

  it('refuses numbers outside each column’s range and step', () => {
    expect(numberRefusal('gameMinutes', 'Game MINS', '47')).equals(
      'Game MINS: choose 30 to 600, in 5-minute steps.'
    )
    expect(numberRefusal('gameMinutes', 'Game MINS', '610')).not.equals(
      undefined
    )
    expect(numberRefusal('bufferMinutes', 'Between MINS', '0')).equals(
      undefined
    )
    expect(numberRefusal('regularGames', '# Games', '0')).equals(undefined)
    expect(numberRefusal('regularGames', '# Games', '')).equals(
      '# Games: choose 0 to 200.'
    )
    expect(
      numberRefusal('maxGamesOnWeekdays', 'Max weekday games', '201')
    ).equals('Max weekday games: choose 0 to 200.')
  })

  it('opens a tapped cell with its whole number selected, and typing replaces it', async () => {
    await mount()
    expect(document.querySelector('input')).equals(null)
    expect(
      document
        .querySelector('[data-testid="grid-cell-a-gameMinutes"]')!
        .getAttribute('aria-label')
    ).equals('Division A Game length in minutes: 90')
    expect(shown('a', 'gameMinutes')).equals('90')
    await tap('a', 'gameMinutes')
    expect(input().value).equals('90')
    expect(input().getAttribute('aria-label')).equals(
      'Edit Division A Game length in minutes'
    )
    expect(input().getAttribute('inputmode')).equals('numeric')
    expect(input().maxLength).equals(3)
    selected('a', 'gameMinutes')
    expect(inputProps()).deep.include({
      selectTextOnFocus: true,
      returnKeyType: 'done',
      submitBehavior: 'blurAndSubmit',
      keyboardType: 'number-pad'
    })
    // Whatever is typed over the selection replaces it; only digits stay.
    await fill('1a0-0')
    expect(input().value).equals('100')
    await key('Enter')
    expect(document.querySelector('input')).equals(null)
    expect(writes).deep.equals([['a', 'gameMinutes', 100]])
    expect(shown('a', 'gameMinutes')).equals('100')
  })

  it('selects the whole number once the field has focused, as iOS needs', async () => {
    await mount()
    await tap('a', 'gameMinutes')
    // iOS leaves the caret after the number when the field focuses as it
    // mounts; the focus handler selects it all a tick later.
    input().setSelectionRange(2, 2)
    await act(async () => {
      ;(inputProps().onFocus as () => void)()
    })
    await wait()
    selected('a', 'gameMinutes')
    // A native field has no select(): its setSelection selects the number.
    const node = input() as HTMLInputElement & {
      setSelection?: (start: number, end: number) => void
    }
    const calls: Array<[number, number]> = []
    Object.defineProperty(node, 'select', { value: undefined })
    node.setSelection = (start, end) => {
      calls.push([start, end])
    }
    await act(async () => {
      ;(inputProps().onFocus as () => void)()
    })
    await wait()
    expect(calls).deep.equals([[0, 2]])
    // A cell closed before the tick selects nothing. The Escape lands in the
    // same turn as the focus: a loaded machine can let the tick run between
    // two acts, before the cell has closed.
    const focused = inputProps().onFocus as () => void
    await act(async () => {
      focused()
      input().dispatchEvent(
        new window.KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true
        })
      )
    })
    await wait()
    expect(document.querySelector('input')).equals(null)
    expect(calls).deep.equals([[0, 2]])
  })

  it('saves on blur only when the number changed, and Escape restores it', async () => {
    await mount()
    await tap('a', 'bufferMinutes')
    await blur()
    expect(document.querySelector('input')).equals(null)
    await tap('a', 'bufferMinutes')
    await fill('010')
    await key('Enter')
    // 010 is still 10.
    expect(writes).deep.equals([])
    await tap('a', 'bufferMinutes')
    await fill('15')
    await blur()
    expect(writes).deep.equals([['a', 'bufferMinutes', 15]])
    expect(document.querySelector('input')).equals(null)
    await tap('a', 'regularGames')
    await fill('9')
    await key('Escape')
    expect(document.querySelector('input')).equals(null)
    expect(shown('a', 'regularGames')).equals('4')
    expect(writes).length(1)
    // Other keys, and keys while composing, leave the cell as it is.
    await tap('a', 'regularGames')
    await key('ArrowLeft')
    await key('Enter', { isComposing: true })
    await key('Enter', { keyCode: 229 })
    selected('a', 'regularGames')
  })

  it('saves with Tab and opens the next cell, Shift-Tab the previous, and closes past the last', async () => {
    await mount()
    await tap('a', 'gameMinutes')
    await fill('100')
    await key('Tab')
    selected('a', 'bufferMinutes')
    await fill('5')
    await key('Tab')
    selected('a', 'regularGames')
    await key('Tab', { shiftKey: true })
    selected('a', 'bufferMinutes')
    expect(input().value).equals('5')
    await tap('b', 'maxGamesOnWeekend')
    await fill('2')
    await key('Tab')
    expect(document.querySelector('input')).equals(null)
    expect(writes).deep.equals([
      ['a', 'gameMinutes', 100],
      ['a', 'bufferMinutes', 5],
      ['b', 'maxGamesOnWeekend', 2]
    ])
    // Opening another cell saves the open one first.
    await tap('b', 'regularGames')
    await fill('6')
    await tap('a', 'regularGames')
    selected('a', 'regularGames')
    expect(writes.at(-1)).deep.equals(['b', 'regularGames', 6])
  })

  it('keeps a refused number open and selected, with the reason', async () => {
    await mount()
    await tap('a', 'gameMinutes')
    await fill('47')
    await key('Enter')
    selected('a', 'gameMinutes')
    expect(alert()).equals('Game MINS: choose 30 to 600, in 5-minute steps.')
    // The same refusal again still reselects.
    await key('Enter')
    selected('a', 'gameMinutes')
    // A refused cell isn't left for another one.
    await tap('a', 'regularGames')
    selected('a', 'gameMinutes')
    await key('Escape')
    expect(alert()).equals('')
    expect(shown('a', 'gameMinutes')).equals('90')
    await tap('a', 'regularGames')
    await fill('')
    await key('Enter')
    expect(alert()).equals('# Games: choose 0 to 200.')
    await fill('0')
    expect(alert()).equals('')
    await key('Enter')
    await tap('a', 'maxGamesOnWeekdays')
    await fill('201')
    await blur()
    expect(alert()).equals('Max weekday games: choose 0 to 200.')
    selected('a', 'maxGamesOnWeekdays')
    expect(writes).deep.equals([['a', 'regularGames', 0]])
  })

  it('keeps a failed save open with the server’s message, and refocuses once editable', async () => {
    await mount()
    let answer!: (failure: string | null) => void
    save = async (...args) => {
      writes.push(args)
      return await new Promise(resolve => {
        answer = resolve
      })
    }
    await tap('a', 'gameMinutes')
    await fill('120')
    const node = input()
    const focus = node.focus.bind(node)
    let refused = 0
    node.focus = () => {
      if (node.readOnly) refused++
      else focus()
    }
    await blur()
    expect(node.readOnly).equals(true)
    // While the save is in flight, nothing else starts.
    await act(async () => {
      node.click()
    })
    await key('Enter')
    await key('Tab')
    await key('Escape')
    await tap('b', 'gameMinutes')
    expect(writes).length(1)
    await act(async () => {
      answer('Choose game minutes from 30 to 600')
    })
    await wait()
    expect(refused).equals(0)
    expect(node.readOnly).equals(false)
    selected('a', 'gameMinutes')
    expect(input().value).equals('120')
    expect(alert()).equals('Choose game minutes from 30 to 600')
    // Leaving after a failure keeps the draft without trying again.
    await blur()
    expect(writes).length(1)
    save = async () => {
      throw new Error('Server down')
    }
    await act(async () => {
      input().focus()
    })
    await key('Enter')
    expect(alert()).equals('Server down')
    save = async () => {
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- An unknown transport failure.
      throw 'network'
    }
    await key('Enter')
    expect(alert()).equals('That could not be saved. Try again.')
    save = succeed
    await key('Enter')
    expect(document.querySelector('input')).equals(null)
    expect(shown('a', 'gameMinutes')).equals('120')
  })

  it('does not come back after the grid unmounts during a save', async () => {
    await mount()
    let answer!: (failure: string | null) => void
    let fail!: (error: Error) => void
    save = async () =>
      await new Promise((resolve, reject) => {
        answer = resolve
        fail = reject
      })
    await tap('a', 'gameMinutes')
    await fill('120')
    await key('Enter')
    await act(async () => root?.unmount())
    root = undefined
    await act(async () => {
      answer(null)
    })
    await mount()
    save = async () =>
      await new Promise((resolve, reject) => {
        answer = resolve
        fail = reject
      })
    await tap('a', 'gameMinutes')
    await fill('120')
    await key('Enter')
    await act(async () => root?.unmount())
    root = undefined
    await act(async () => {
      fail(new Error('late'))
    })
    expect(document.querySelector('input')).equals(null)
  })

  for (const [os, keyboard] of [
    ['ios', 'numbers-and-punctuation'],
    ['android', 'number-pad']
  ] as const)
    it(`saves with Return on ${os}, whose keyboard has one`, async () => {
      const was = Platform.OS
      try {
        Platform.OS = os
        await mount()
        await tap('a', 'gameMinutes')
        const props = inputProps()
        expect(props.keyboardType).equals(keyboard)
        expect(props.inputMode).equals(undefined)
        await fill('95')
        await act(async () => {
          ;(props.onSubmitEditing as () => void)()
        })
        await wait()
        expect(writes).deep.equals([['a', 'gameMinutes', 95]])
        expect(document.querySelector('input')).equals(null)
      } finally {
        Platform.OS = was
      }
    })

  it('ignores Return’s submit on web, where Enter saves', async () => {
    await mount()
    await tap('a', 'gameMinutes')
    await fill('95')
    const props = inputProps()
    await act(async () => {
      ;(props.onSubmitEditing as () => void)()
    })
    expect(writes).deep.equals([])
  })
  describe('on an iPhone, with its keyboard', () => {
    type Listener = () => void
    const was = Platform.OS
    // The web's Keyboard, put back after each case; it has no metrics.
    const real = Object.getOwnPropertyDescriptors(Keyboard)
    const inputs = window.HTMLInputElement.prototype
    const rect = Object.getOwnPropertyDescriptor(
      inputs,
      'getBoundingClientRect'
    )
    let listeners: Listener[]
    let visible: boolean
    // How far down the window the open cell's input sits.
    let top: number
    beforeEach(() => {
      Platform.OS = 'ios'
      listeners = []
      visible = false
      top = 0
      Object.defineProperty(inputs, 'getBoundingClientRect', {
        configurable: true,
        value: (): Partial<DOMRect> => ({ top, left: 0, width: 80, height: 32 })
      })
      Object.assign(Keyboard, {
        // The keyboard's top edge, 600 points down the window.
        metrics: () =>
          visible
            ? { screenX: 0, screenY: 600, width: 400, height: 300 }
            : undefined,
        isVisible: () => visible,
        addListener: (event: string, listener: Listener) => {
          if (event === 'keyboardDidShow') listeners.push(listener)
          return {
            remove: () => {
              listeners = listeners.filter(item => item !== listener)
            }
          }
        }
      })
    })
    afterEach(() => {
      Platform.OS = was
      delete (Keyboard as { metrics?: unknown }).metrics
      Object.defineProperties(Keyboard, real)
      if (rect == null)
        delete (inputs as { getBoundingClientRect?: unknown })
          .getBoundingClientRect
      else Object.defineProperty(inputs, 'getBoundingClientRect', rect)
    })
    function at(y: number): void {
      top = y
    }
    async function keyboardUp(): Promise<void> {
      visible = true
      await act(async () => {
        for (const listener of listeners) listener()
      })
      await wait()
    }

    it('scrolls a cell the keyboard covers up above it once the keyboard is up', async () => {
      await mount()
      at(700)
      await tap('a', 'gameMinutes')
      expect(scrolled).deep.equals([])
      await keyboardUp()
      expect(scrolled).deep.equals([[input(), KEYBOARD_GAP]])
    })

    it('scrolls a cell the keyboard already covers part of, and leaves one at its edge', async () => {
      await mount()
      visible = true
      // Its bottom, 580 + 32, is under the keyboard's top at 600.
      at(580)
      await tap('a', 'gameMinutes')
      expect(scrolled).deep.equals([[input(), KEYBOARD_GAP]])
      // The next cell, its bottom on the keyboard's edge as iOS leaves it,
      // is clear of it.
      at(568)
      await tap('a', 'bufferMinutes')
      await keyboardUp()
      expect(scrolled.length).equals(1)
    })

    it('stops listening once the cell closes, and asks nothing without a keyboard', async () => {
      await mount()
      await tap('a', 'gameMinutes')
      expect(listeners.length).equals(1)
      // Return saves the unchanged number, which closes the cell.
      await act(async () => {
        ;(inputProps().onSubmitEditing as () => void)()
      })
      await wait()
      expect(document.querySelector('input')).equals(null)
      expect(listeners.length).equals(0)
      // Open again with no keyboard metrics: nothing to measure against.
      at(700)
      await tap('a', 'gameMinutes')
      await act(async () => {
        for (const listener of listeners) listener()
      })
      await wait()
      expect(scrolled).deep.equals([])
    })

    it('scrolls for the part of a field’s surroundings it is aimed at, past either edge', () => {
      visible = true
      /** The gaps asked for a field 48 points tall at `y`. */
      const asked = (y: number, aim?: RevealAim): number[] => {
        const gaps: number[] = []
        const field = {
          measureInWindow: (
            hear: (x: number, y: number, w: number, h: number) => void
          ) => {
            hear(0, y, 80, 48)
          }
        }
        revealAboveKeyboard(
          field as unknown as Parameters<typeof revealAboveKeyboard>[0],
          (_input, gap) => gaps.push(gap),
          aim
        )
        return gaps
      }
      // The field alone: its bottom, and a point of rounding, on the edge.
      expect(asked(553)).deep.equals([])
      expect(asked(554)).deep.equals([KEYBOARD_GAP])
      // With 32 points more under it.
      const aim = { foot: 80, top: 0, under: 100 }
      expect(asked(521, aim)).deep.equals([])
      expect(asked(522, aim)).deep.equals([KEYBOARD_GAP + 32])
      // Its top at the header's foot, a point of rounding above it, and more.
      expect(asked(99, aim)).deep.equals([])
      expect(asked(98, aim)).deep.equals([KEYBOARD_GAP + 32])
      expect(asked(98, { foot: 80 })).deep.equals([])
      // In the middle of a box 80 points tall, 16 of them under it.
      expect(asked(537, { box: 80 })).deep.equals([])
      expect(asked(538, { box: 80 })).deep.equals([KEYBOARD_GAP + 16])
    })

    it('leaves the keyboard to the page on Android', async () => {
      Platform.OS = 'android'
      await mount()
      visible = true
      at(700)
      await tap('a', 'gameMinutes')
      expect(document.querySelector('input')).not.equals(null)
      expect(listeners).deep.equals([])
      await keyboardUp()
      expect(scrolled).deep.equals([])
    })
  })

  it('leaves the keyboard to the browser on the web', async () => {
    const real = Object.getOwnPropertyDescriptors(Keyboard)
    let count = 0
    try {
      Object.assign(Keyboard, {
        addListener: () => {
          count++
          return { remove: () => undefined }
        }
      })
      await mount()
      await tap('a', 'gameMinutes')
      expect(count).equals(0)
    } finally {
      Object.defineProperties(Keyboard, real)
    }
  })
})
