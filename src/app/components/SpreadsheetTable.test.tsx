import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'
import { Keyboard, Platform, Pressable, TextInput } from 'react-native'
import Animated from 'react-native-reanimated'

import { firstStanding } from '../../test/fadingCopy'
import { propsAbove, propsOf } from '../../test/fiberProps'
import {
  mount,
  preferMotion,
  press,
  settle,
  unmount
} from '../../test/gameFormDom'
import { layOutEach } from '../../test/revealDom'
import { fakeWindowSize } from '../../test/windowSize'
import { KEYBOARD_ASKS, KEYBOARD_WAIT_MS } from './askForKeyboard'
import { InPlaceFade } from './InPlaceFade'
import { MoveScope } from './Moved'
import {
  SpreadsheetCell,
  SpreadsheetTable,
  type SpreadsheetTableProps,
  useCellCursor
} from './SpreadsheetTable'

interface Team {
  id: string
  name: string
}
const TEAMS: Team[] = [
  { id: 'hawks', name: 'Hawks' },
  { id: 'owls', name: 'Owls' },
  { id: 'terns', name: 'Terns' }
]
const COLUMNS = [
  { id: 'f1', title: 'F1', widthRem: 6 },
  { id: 'f2', title: 'F2', widthRem: 6, spoken: 'Field 2' }
]

/** Every value a cell took, as `team/field:value`. */
let taken: string[] = []

/** A table of numbers, 1 to 99: the owls' F2 can't be opened. */
function Numbers({
  rows = TEAMS,
  ...table
}: Partial<SpreadsheetTableProps<Team>>): React.ReactElement {
  const [values, setValues] = useState<Record<string, string>>({})
  const canOpen = ({
    rowId,
    columnId
  }: {
    rowId: string
    columnId: string
  }): boolean => !(rowId === 'owls' && columnId === 'f2')
  const cursor = useCellCursor(
    rows.map(row => row.id),
    COLUMNS.map(column => column.id),
    canOpen
  )
  return (
    <SpreadsheetTable
      testID="numbers"
      nameTitle="Team"
      rows={rows}
      columns={COLUMNS}
      {...table}
      cell={(row, column) => {
        const at = { rowId: row.id, columnId: column.id }
        const key = `${row.id}/${column.id}`
        return (
          <SpreadsheetCell
            testID={key}
            label={`${row.name} ${column.title}`}
            text={values[key] ?? '1'}
            width={96}
            open={cursor.isOpen(row.id, column.id)}
            disabled={!canOpen(at)}
            accepts={text => /^\d*$/.test(text)}
            onOpen={() => {
              cursor.open(at)
            }}
            onCommit={(text, move) => {
              if (Number(text) < 1 || Number(text) > 99)
                return 'Choose 1 to 99.'
              taken.push(`${key}:${text}`)
              setValues(before => ({ ...before, [key]: text }))
              cursor.move(at, move)
              return undefined
            }}
            onCancel={() => {
              cursor.close()
            }}
          />
        )
      }}
    />
  )
}

type Laid = HTMLElement & {
  __reactLayoutHandler?: (event: unknown) => void
}

const cell = (key: string): Laid =>
  firstStanding<Laid>(`[data-testid="${key}"]`)!
/** The open cell's key, by its field, or none. */
const openKey = (): string | undefined =>
  firstStanding('input[data-testid$="-input"]')
    ?.getAttribute('data-testid')
    ?.replace(/-input$/, '')
const field = (): HTMLInputElement => firstStanding<HTMLInputElement>('input')!
const alert = (): string | null | undefined =>
  document.querySelector('[role="alert"]')?.textContent

async function type(value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    )!.set!.call(field(), value)
    field().dispatchEvent(new window.Event('input', { bubbles: true }))
  })
}
async function key(name: string, more = {}): Promise<void> {
  await act(async () => {
    field().dispatchEvent(
      new window.KeyboardEvent('keydown', {
        key: name,
        bubbles: true,
        cancelable: true,
        ...more
      })
    )
  })
  await settle(20)
}
async function open(team: string, column: string): Promise<void> {
  await press(`${team} ${column}: 1`)
  await settle(20)
}

describe('a table typed in place', () => {
  const was = Platform.OS
  afterEach(async () => {
    Platform.OS = was
    await unmount()
    taken = []
  })

  it('opens a cell with its text selected, and moves with Enter, Shift+Enter, Tab and Shift+Tab, past a cell that can’t open', async () => {
    await mount(<Numbers />)
    await open('Hawks', 'F1')
    expect(openKey()).equals('hawks/f1')
    expect(document.activeElement).equals(field())
    expect([field().selectionStart, field().selectionEnd]).deep.equals([0, 1])
    await type('5')
    await key('Enter')
    expect(taken).deep.equals(['hawks/f1:5'])
    expect(cell('hawks/f1').textContent).equals('5')
    expect(openKey()).equals('owls/f1')
    await key('Enter', { shiftKey: true })
    expect(openKey()).equals('hawks/f1')
    await key('Tab')
    expect(openKey()).equals('hawks/f2')
    // Down its column, the owls' F2 is passed over.
    await key('Enter')
    expect(openKey()).equals('terns/f2')
    await key('Tab', { shiftKey: true })
    expect(openKey()).equals('terns/f1')
    // Past the last row the cursor closes, and the cell keeps the focus.
    await key('Enter')
    expect(openKey()).equals(undefined)
    expect(document.activeElement).equals(cell('terns/f1'))
  })

  it('leaves a cell as it was on Esc, and takes the text of one that is left', async () => {
    await mount(<Numbers />)
    await open('Hawks', 'F1')
    await type('7')
    await key('Escape')
    expect(openKey()).equals(undefined)
    expect(taken).deep.equals([])
    expect(cell('hawks/f1').textContent).equals('1')
    await open('Hawks', 'F1')
    await type('8')
    await act(async () => {
      field().blur()
    })
    expect(taken).deep.equals(['hawks/f1:8'])
    expect(openKey()).equals(undefined)
    expect(cell('owls/f2').getAttribute('aria-disabled')).equals('true')
  })

  it('takes a new text in a cell opened again as its last field still fades out', async () => {
    await mount(<Numbers />)
    await open('Hawks', 'F1')
    const first = field()
    await type('5')
    await key('Enter')
    await key('Enter', { shiftKey: true })
    expect(openKey()).equals('hawks/f1')
    expect(first.isConnected).equals(true)
    expect(field()).not.equals(first)
    await type('7')
    await key('Enter')
    expect(taken).deep.equals(['hawks/f1:5', 'owls/f1:1', 'hawks/f1:7'])
  })

  it('moves down on a phone’s Enter, and takes the open cell’s text as another is tapped', async () => {
    Platform.OS = 'ios'
    await mount(<Numbers />)
    await open('Hawks', 'F1')
    await type('6')
    await key('Enter')
    expect(taken).deep.equals(['hawks/f1:6'])
    expect(openKey()).equals('owls/f1')
    await type('4')
    // The tap comes with the field still focused.
    await open('Terns', 'F2')
    expect(taken).deep.equals(['hawks/f1:6', 'owls/f1:4'])
    expect(openKey()).equals('terns/f2')
  })

  it('keeps a refused text’s cell open and says why under the table, until it is typed over', async () => {
    const undo = [preferMotion(false), layOutEach(() => 40)]
    try {
      await mount(<Numbers />)
      await open('Hawks', 'F1')
      await type('0')
      await key('Enter')
      expect(openKey()).equals('hawks/f1')
      expect(field().value).equals('0')
      expect(alert()).equals('Choose 1 to 99.')
      const table = cell('numbers')
      expect(
        table.lastElementChild!.contains(
          cell('numbers').querySelector('[role="alert"]')
        )
      ).equals(true)
      // Another cell does not open over it.
      await open('Owls', 'F1')
      expect(openKey()).equals('hawks/f1')
      expect(taken).deep.equals([])
      await type('9')
      // It shrinks out, saying so still.
      expect(table.lastElementChild!.getAttribute('aria-hidden')).equals('true')
      await settle(400)
      expect(alert()).equals(undefined)
      await key('Enter')
      expect(taken).deep.equals(['hawks/f1:9'])
    } finally {
      for (const one of undo.reverse()) one()
    }
  })

  it('refuses a keystroke, flashing the field’s border, and leaves the text', async () => {
    await mount(<Numbers />)
    await open('Hawks', 'F1')
    const border = field().parentElement!
    const colour = (): string => getComputedStyle(border).borderTopColor
    const focused = colour()
    await type('x')
    expect(field().value).equals('1')
    await settle(100)
    expect(colour()).not.equals(focused)
    await settle(400)
    expect(colour()).equals(focused)
    expect(alert()).equals(undefined)
  })

  it('looks pressed without being drawn again, until the press ends or the cell opens', async () => {
    await mount(<Numbers />)
    interface Press {
      style: unknown
      onPressIn: () => void
      onPressOut: () => void
    }
    const button = (): Press =>
      propsAbove<Press>(cell('hawks/f1'), Pressable)[0]
    const shown = (): string => {
      const { opacity } = getComputedStyle(cell('hawks/f1').firstElementChild!)
      return opacity === '' ? '1' : opacity
    }
    // A style by `pressed` is what has a phone draw the cell again.
    expect(button().style).not.a('function')
    button().onPressIn()
    await settle(40)
    expect(shown()).equals('0.6')
    button().onPressOut()
    await settle(40)
    expect(shown()).equals('1')
    // Gone as the cell opens, its button never told that the press ended.
    button().onPressIn()
    await open('Hawks', 'F1')
    expect(openKey()).equals('hawks/f1')
    await key('Escape')
    await settle(400)
    expect(shown()).equals('1')
  })

  it('swaps a value and its field through a cross-fade, neither changing the cell’s size', async () => {
    await mount(<Numbers />)
    const fade = (): string =>
      propsOf<{ id: string }>(InPlaceFade).map(({ id }) => id)[0]
    const size = (): string[] => {
      const box = cell('hawks/f1-input') ?? cell('hawks/f1')
      let outer: HTMLElement = box
      while (outer.style.width !== '96px') outer = outer.parentElement!
      return [outer.style.width, outer.style.height]
    }
    expect(fade()).equals('value:1')
    const before = size()
    await open('Hawks', 'F1')
    expect(fade()).equals('open:1')
    expect(size()).deep.equals(before)
    await type('5')
    await key('Enter')
    expect(fade()).equals('value:5')
    expect(size()).deep.equals(before)
  })

  it('has the table show the whole column of a cell that opens, and its field as tall as the row', async () => {
    Platform.OS = 'android'
    await mount(<Numbers />)
    const table = [
      ...document.querySelectorAll<Laid>('[data-testid="numbers"] div')
    ].find(node => 'scrollResponderScrollNativeHandleToKeyboard' in node)!
    Object.defineProperty(table, 'scroll', {
      configurable: true,
      value: ({ left = 0 }: ScrollToOptions) => {
        table.scrollLeft = left
      }
    })
    const lay = async (node: Laid, x: number, width: number): Promise<void> => {
      await act(async () => {
        node.__reactLayoutHandler!({
          nativeEvent: { layout: { x, y: 0, width, height: 64 } }
        })
      })
    }
    await lay(table, 0, 120)
    // The column's own box, the row's child.
    let column: Laid = cell('hawks/f2')
    while (column.parentElement!.children.length < 2)
      column = column.parentElement as Laid
    await lay(column, 96, 96)
    await open('Hawks', 'F2')
    // Its right edge, 192, comes to the table's, 120 wide.
    expect(table.scrollLeft).equals(72)
    const frame = field().parentElement!
    // The row less its rule, and four points above and below.
    expect(frame.style.height).equals('55px')
  })

  it('scrolls an open cell above an iPhone’s keyboard', async () => {
    Platform.OS = 'ios'
    const was = Object.getOwnPropertyDescriptors(Keyboard)
    const scrolled: number[] = []
    try {
      Keyboard.isVisible = () => true
      Keyboard.metrics = () => ({
        screenX: 0,
        screenY: -10,
        width: 375,
        height: 300
      })
      await mount(
        <Numbers
          scrollToKeyboard={(_input, gap) => {
            scrolled.push(gap)
          }}
        />
      )
      await open('Hawks', 'F1')
      // Clear of the keyboard by the foot of the bordered box, half of which
      // is under a text that has no height here.
      const box = parseFloat(field().parentElement!.style.height)
      expect(box).greaterThan(0)
      expect(scrolled).deep.equals([16 + box / 2])
    } finally {
      Object.defineProperties(Keyboard, was)
    }
  })

  it('leaves the keyboard to the page on Android', async () => {
    Platform.OS = 'android'
    const was = Object.getOwnPropertyDescriptors(Keyboard)
    const scrolled: number[] = []
    try {
      Keyboard.isVisible = () => true
      Keyboard.metrics = () => ({
        screenX: 0,
        screenY: -10,
        width: 375,
        height: 300
      })
      await mount(
        <Numbers
          scrollToKeyboard={(_input, gap) => {
            scrolled.push(gap)
          }}
        />
      )
      await open('Hawks', 'F1')
      expect(field()).not.equals(null)
      expect(scrolled).deep.equals([])
    } finally {
      Object.defineProperties(Keyboard, was)
    }
  })

  describe('as Android lets the keyboard’s first ask go', () => {
    const was = Object.getOwnPropertyDescriptors(Keyboard)
    let up = false
    let told: Array<() => void> = []
    let asked = 0
    let blurred = 0
    beforeEach(() => {
      Platform.OS = 'android'
      up = false
      told = []
      asked = 0
      blurred = 0
      Keyboard.isVisible = () => up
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
      Object.defineProperties(Keyboard, was)
    })
    /** Opens a cell, and counts what its field is asked from then on. */
    const opened = async (): Promise<void> => {
      await mount(<Numbers />)
      await open('Hawks', 'F1')
      const input = field()
      const focus = input.focus.bind(input)
      input.focus = () => {
        asked++
        focus()
      }
      input.addEventListener('blur', () => {
        blurred++
      })
    }
    const wait = async (ms: number): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, ms))
      })
    }

    it('asks again a few times, then no more, the field keeping the focus', async () => {
      await opened()
      await wait(KEYBOARD_WAIT_MS * 1.5)
      expect(asked).equals(1)
      await wait(KEYBOARD_WAIT_MS * (KEYBOARD_ASKS + 1))
      expect(asked).equals(KEYBOARD_ASKS)
      // Nothing was committed: the cell is still open, as it was.
      expect(blurred).equals(0)
      expect(taken).deep.equals([])
      expect(document.activeElement).equals(field())
    })

    it('does not once it has come, also if it is put away again', async () => {
      await opened()
      up = true
      for (const hear of told) hear()
      up = false
      await wait(KEYBOARD_WAIT_MS * 2.5)
      expect(asked).equals(0)
    })

    it('does not while it is up already, as from the cell before', async () => {
      up = true
      await opened()
      await wait(KEYBOARD_WAIT_MS * 1.5)
      up = false
      await wait(KEYBOARD_WAIT_MS)
      expect(asked).equals(0)
    })

    it('does not once the cell has closed', async () => {
      await opened()
      expect(told.length).greaterThan(0)
      await act(async () => {
        field().blur()
      })
      await wait(KEYBOARD_WAIT_MS * 2.5)
      expect(asked).equals(0)
      expect(told).deep.equals([])
    })

    it('asks as the field comes onto the screen, on Android alone', async () => {
      for (const os of ['android', 'ios', 'web'] as const) {
        Platform.OS = os
        await mount(<Numbers />)
        await open('Hawks', 'F1')
        expect(
          propsAbove<{ autoFocus?: boolean }>(field(), TextInput)[0]?.autoFocus,
          os
        ).equals(os === 'android')
        await unmount()
      }
    })

    it('leaves an iPhone’s alone', async () => {
      Platform.OS = 'ios'
      await opened()
      await wait(KEYBOARD_WAIT_MS * 1.5)
      expect(asked).equals(0)
    })
  })

  it('takes what is typed in a cell still open as the table goes', async () => {
    await mount(<Numbers />)
    await open('Hawks', 'F1')
    await type('3')
    await unmount()
    expect(taken).deep.equals(['hawks/f1:3'])
  })

  it('gives its head the height asked for, and reads out a column’s whole name', async () => {
    const head = (): HTMLElement =>
      [...document.querySelectorAll<HTMLElement>('[dir="auto"]')].find(
        node => node.textContent === 'Team'
      )!.parentElement!
    await mount(<Numbers />)
    expect(getComputedStyle(head()).height).equals('52px')
    expect(
      document.querySelector('[aria-label="Field 2"]')!.textContent
    ).equals('F2')
    await unmount()
    await mount(<Numbers headerHeight={72} />)
    expect(getComputedStyle(head()).height).equals('72px')
  })

  it('shrinks a row that goes out of both its halves, and grows in one that comes', async () => {
    const undo = [preferMotion(false), layOutEach(() => 64)]
    let show: (rows: Team[]) => void = () => undefined
    function Host(): React.ReactElement {
      const [rows, setRows] = useState(TEAMS)
      show = setRows
      return <Numbers rows={rows} />
    }
    const leaving = (): number =>
      document.querySelectorAll('[data-testid="numbers"] [aria-hidden="true"]')
        .length
    try {
      await mount(<Host />)
      expect(leaving()).equals(0)
      await act(async () => {
        show([TEAMS[0], TEAMS[2]])
      })
      expect(leaving()).equals(2)
      expect(cell('owls/f1')).not.equals(null)
      await settle(400)
      expect(cell('owls/f1')).equals(null)
      await act(async () => {
        show(TEAMS)
      })
      const row = cell('owls/f1')
      let box: HTMLElement = row
      while (box.style.overflow !== 'hidden' || box.style.height === '')
        box = box.parentElement!
      expect(parseFloat(box.style.height)).lessThan(64)
      await settle(400)
      expect(box.style.height).equals('auto')
    } finally {
      for (const one of undo.reverse()) one()
    }
  })

  const BANDS = ['Majors', 'Minors'].map((title, at) => ({
    id: title,
    title,
    tint: at === 0 ? '#1D4ED8' : '#B91C1C'
  }))
  const BANDED = BANDS.flatMap(band =>
    COLUMNS.map(column => ({ ...column, id: `${band.id}-${column.id}`, band }))
  )
  const heading = (words: string): HTMLElement =>
    [...document.querySelectorAll<HTMLElement>('[dir="auto"]')].find(
      node => node.textContent === words
    )!
  /** The coloured box a band's name is pinned in. */
  const bandOf = (title: string): HTMLElement =>
    cell(`spreadsheet-band-${title}`).parentElement!.parentElement!
  /** The box an element is in that has a width of its own. */
  const widthOf = (node: HTMLElement): string => {
    let at = node
    while (at.style.width === '') at = at.parentElement!
    return at.style.width
  }

  it('fills each band’s heading over its columns, both halves as high', async () => {
    let show: (columns: typeof BANDED) => void = () => undefined
    function Host(): React.ReactElement {
      const [columns, setColumns] = useState(BANDED)
      show = setColumns
      return <Numbers columns={columns} />
    }
    await mount(<Host />)
    for (const { title } of BANDS) {
      const box = bandOf(title)
      expect(getComputedStyle(box).height).equals('51px')
      expect(widthOf(heading(title))).equals('192px')
    }
    expect(getComputedStyle(bandOf('Majors')).backgroundColor).equals(
      'rgb(29, 78, 216)'
    )
    // The names' half has a blank row as high over its own heading.
    const blank = heading('Team').parentElement!.previousElementSibling!
    expect(getComputedStyle(blank).height).equals('52px')
    // As a column goes, its band is as wide as what is left of it.
    await act(async () => {
      show(BANDED.slice(0, 3))
    })
    await settle(500)
    expect(widthOf(heading('Minors'))).equals('96px')
  })

  it('gives a row the height asked for, its name and cells at its top, with a picture', async () => {
    await mount(
      <Numbers
        rowHeight={row => (row.id === 'owls' ? 128 : 64)}
        picture={row => <span data-testid={`picture-${row.id}`} />}
      />
    )
    const rowOf = (node: Element): HTMLElement => {
      let at = node as HTMLElement
      while (getComputedStyle(at).borderBottomWidth !== '1px')
        at = at.parentElement!
      return at
    }
    const heights = ['hawks', 'owls'].flatMap(id =>
      [cell(`picture-${id}`), cell(`${id}/f1`)].map(node => {
        const { height, alignItems } = getComputedStyle(rowOf(node))
        return `${height} ${alignItems}`
      })
    )
    expect(heights).deep.equals([
      '64px flex-start',
      '64px flex-start',
      '128px flex-start',
      '128px flex-start'
    ])
  })

  /** Takes a row and a column out of a table, and says how they are drawn as they go. */
  async function takeOneOfEach(eases: boolean): Promise<{
    row: number
    column: number
    copies: number
    moves: boolean
  }> {
    let less: () => void = () => undefined
    function Host(): React.ReactElement {
      const [all, setAll] = useState(true)
      less = () => {
        setAll(false)
      }
      const rows = all ? TEAMS : TEAMS.slice(0, 2)
      const columns = all ? COLUMNS : COLUMNS.slice(0, 1)
      return (
        <MoveScope arrangement={String(all)}>
          <Numbers
            rows={rows}
            columns={columns}
            view={[...rows, ...columns].map(({ id }) => id).join(' ')}
            rowHeight={() => 64}
            eases={eases}
          />
        </MoveScope>
      )
    }
    await mount(<Host />)
    const going = cell('terns/f1')
    const other = cell('hawks/f2')
    /** The least of the sizes given to the boxes round a node. */
    const sized = (node: HTMLElement, side: 'height' | 'width'): number => {
      const sizes: number[] = []
      for (let at = node.parentElement; at != null; at = at.parentElement)
        if (at.style[side].endsWith('px'))
          sizes.push(Number.parseFloat(at.style[side]))
      return Math.min(...sizes)
    }
    await act(async () => {
      less()
    })
    const [card] = propsAbove<{ layout?: unknown }>(
      cell('numbers'),
      Animated.View
    )
    const moves = card.layout != null
    const copies = document.querySelectorAll('[data-testid="numbers"]').length
    await settle(60)
    const seen = {
      row: sized(going, 'height'),
      column: sized(other, 'width'),
      copies,
      moves
    }
    await settle(600)
    expect(cell('terns/f1')).equals(null)
    expect(cell('hawks/f2')).equals(null)
    return seen
  }

  it('that eases goes along with the page and shrinks what goes, with Reduce Motion on', async () => {
    const undo = [preferMotion(true), layOutEach(() => 64)]
    try {
      const { row, column, copies, moves } = await takeOneOfEach(true)
      expect(row).within(1, 63)
      expect(column).within(1, 95)
      // It stays one table, which the page's own cross-fade carries.
      expect(copies).equals(1)
      expect(moves).equals(true)
    } finally {
      for (const one of undo.reverse()) one()
    }
  })

  it('leaves a table without any of these as it was', async () => {
    await mount(<Numbers />)
    expect(heading('Team').parentElement!.previousElementSibling).equals(null)
    expect(cell('spreadsheet-foot')).equals(null)
  })

  for (const reduced of [false, true])
    it(`stands a foot under its own band, and shrinks it out${reduced ? ', with Reduce Motion on too' : ''}`, async () => {
      let show: (foot: boolean) => void = () => undefined
      function Host(): React.ReactElement {
        const [foot, setFoot] = useState(false)
        show = setFoot
        return (
          <Numbers
            columns={BANDED}
            foot={
              foot
                ? { bandId: 'Minors', size: 'one', content: <b>Share</b> }
                : undefined
            }
          />
        )
      }
      const undo = [
        preferMotion(reduced),
        layOutEach(() => 60),
        fakeWindowSize({ width: 1200 })
      ]
      try {
        await mount(<Host />)
        await act(async () => {
          show(true)
        })
        await settle(500)
        const band = [...cell('spreadsheet-foot').querySelectorAll('b')]
        expect(band.map(node => node.textContent)).deep.equals(['Share'])
        expect(widthOf(band[0])).equals('192px')
        await act(async () => {
          show(false)
        })
        await settle(40)
        const going = parseFloat(cell('spreadsheet-foot').style.height)
        expect(going).greaterThan(0)
        expect(going).lessThan(60)
        await settle(500)
        expect(cell('spreadsheet-foot')).equals(null)
      } finally {
        for (const one of undo.reverse()) one()
      }
    })
})
