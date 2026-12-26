import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useCallback, useState } from 'react'

import type {
  FieldRanks,
  RankKind
} from '../../common/autoScheduler/fieldRanks'
import { firstStanding } from '../../test/fadingCopy'
import { propsOf } from '../../test/fiberProps'
import {
  endLeavingDialogs,
  find,
  mount,
  preferMotion,
  press,
  settle,
  text,
  unmount
} from '../../test/gameFormDom'
import { layOutEach } from '../../test/revealDom'
import { changeTextSize, rowHeights } from '../../test/textSize'
import {
  PriorityRankTable,
  type RankFocus,
  type RankTableDivision,
  type RankTableField
} from './PriorityRankTable'
import { SpreadsheetCell, SpreadsheetTable } from './SpreadsheetTable'
import { WideTable, type WideTableSpan } from './WideTable'

const field = (
  id: string,
  name: string,
  more: Partial<RankTableField> = {}
): RankTableField => ({
  id,
  name,
  venueId: 'oak',
  venueName: 'Oak Hill Sports Complex',
  byVenue: false,
  sizes: ['46/60'],
  deleted: false,
  ...more
})
const FIELDS = [field('f1', 'F1'), field('f2', 'F2'), field('f3', 'F3')]

const division = (
  id: string,
  name: string,
  fieldIds: string[] = ['f1', 'f2']
): RankTableDivision => ({
  id,
  name,
  settings: { fieldIds, fieldSize: '46/60' },
  practices: { fieldIds }
})
// F3 is AA's alone.
const DIVISIONS = [
  division('juniors', 'Juniors'),
  division('majors', 'Majors'),
  division('aa', 'AA', ['f1', 'f2', 'f3'])
]

let placed: Array<[string, Record<string, number>, string | undefined]> = []

function Table({
  first = {},
  fields = FIELDS,
  divisions = DIVISIONS,
  kind = 'games'
}: {
  first?: Record<string, FieldRanks>
  fields?: RankTableField[]
  divisions?: RankTableDivision[]
  kind?: RankKind
}): React.ReactElement {
  const [ranks, setRanks] = useState(new Map(Object.entries(first)))
  const [focus, setFocus] = useState<RankFocus>()
  // The same one from draw to draw, as the screen's.
  const handleFocus = useCallback((next: RankFocus) => {
    setFocus(was =>
      was?.line === next.line && was.id === next.id ? undefined : next
    )
  }, [])
  return (
    <PriorityRankTable
      kind={kind}
      divisions={divisions}
      fields={fields}
      ranks={ranks}
      focus={focus}
      onFocus={handleFocus}
      onRank={(fieldId, changed, notice) => {
        placed.push([fieldId, Object.fromEntries(changed), notice])
        setRanks(before => {
          const next = new Map(before)
          for (const [id, rank] of changed)
            next.set(id, { ...next.get(id), [fieldId]: rank })
          return next
        })
      }}
    />
  )
}

/** What an element is in, itself first. */
function* ancestors(node: Element): Generator<Element> {
  for (let at: Element | null = node; at != null; at = at.parentElement)
    yield at
}
const place = (name: string): string => `Oak Hill Sports Complex/${name}`
const cell = (id: string): HTMLElement =>
  firstStanding(`[data-testid="rank-${id}"]`)!
const input = (): HTMLInputElement => firstStanding<HTMLInputElement>('input')!
const openCell = (): string | undefined =>
  firstStanding('input')
    ?.getAttribute('data-testid')
    ?.replace(/^rank-(.*)-input$/, '$1')
async function type(value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    )!.set!.call(input(), value)
    input().dispatchEvent(new window.Event('input', { bubbles: true }))
  })
}
async function key(name: string, more = {}): Promise<void> {
  await act(async () => {
    input().dispatchEvent(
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
async function open(id: string): Promise<void> {
  await act(async () => {
    cell(id).click()
  })
  await settle(20)
}
/** The rows' numbers as drawn, top to bottom and left to right. */
const drawn = (): string[] =>
  [...document.querySelectorAll('[data-testid^="rank-"]')]
    .filter(node => node.closest('[aria-hidden="true"]') == null)
    .map(node =>
      node.getAttribute('data-testid')!.replace(/^rank-|-input$/g, '')
    )
/** A column header's own box, whose width eases. */
const box = (name: string): HTMLElement =>
  find(place(name))!.parentElement!.parentElement!

describe('the field priority table', () => {
  const undo: Array<() => void> = []
  afterEach(async () => {
    await unmount()
    placed = []
    for (const one of undo.splice(0).reverse()) one()
  })

  it('draws 1 in each cell a division can use and a dash that takes no typing in the rest, under headers of three lines', async () => {
    await mount(<Table first={{ majors: { f2: 4.5, f3: 9 } }} />)
    expect(drawn()).length(7)
    expect(cell('juniors-f1').textContent).equals('1')
    expect(cell('majors-f2').textContent).equals('4.5')
    const dash = document.querySelector(
      `[aria-label="Majors on ${place('F3')}: not used"]`
    )!
    expect(dash.textContent).equals('–')
    expect(dash.closest('[role="button"]')).equals(null)
    // One venue: the field's name alone, its whole place read out and shown
    // under the pointer.
    const head = find(place('F1'))!
    expect(head.textContent).equals('F1')
    expect(head.title).equals(place('F1'))
    expect(
      getComputedStyle(head.parentElement!.parentElement!.parentElement!).height
    ).equals('72px')
    // Three lines of 12 px text, at 1.2, and 8 px above and below.
    expect(getComputedStyle(head.firstElementChild!).fontSize).equals('12px')
    expect(3 * 12 * 1.2 + 2 * 8).lessThan(72)
  })

  it('keeps its names level with their numbers at a larger text size, both taller, its columns wider', async () => {
    await mount(<Table />)
    const heights = (): string[][] => {
      const [names, numbers] = document.querySelector(
        '[data-testid="field-ranks"]'
      )!.firstElementChild!.children
      return [names, numbers].map(part =>
        rowHeights(part, '*').filter(height =>
          /^(72|64|108|96)px$/.test(height)
        )
      )
    }
    const normal = ['72px', '64px', '64px', '64px']
    expect(heights()).deep.equals([normal, normal])
    const back = await changeTextSize(1.5)
    const larger = ['108px', '96px', '96px', '96px']
    expect(heights()).deep.equals([larger, larger])
    // A cell of a number, or of none, fills its row but for the rule.
    for (const box of [
      cell('majors-f1'),
      document.querySelector('[aria-label$=": not used"]')!
    ])
      expect(
        [...ancestors(box)].map(node => {
          const { width, height } = getComputedStyle(node)
          return `${width} ${height}`
        })
      ).includes('144px 95px')
    await back()
    expect(heights()).deep.equals([normal, normal])
  })

  it('names the shortened venue too where there are several', async () => {
    await mount(
      <Table
        fields={[
          FIELDS[0],
          field('f2', 'Diamond', { venueId: 'elm', venueName: 'Elm Park' })
        ]}
      />
    )
    expect(find(place('F1'))!.textContent).equals('OHS/F1')
  })

  it('takes one decimal and refuses a second, a second point and a third digit with a flash of the border', async () => {
    await mount(<Table />)
    await open('juniors-f1')
    const colour = (): string =>
      getComputedStyle(input().parentElement!).borderTopColor
    const calm = colour()
    await type('2.5')
    expect(input().value).equals('2.5')
    for (const refused of ['2.55', '2..5', '100']) {
      await type(refused)
      expect(input().value).equals('2.5')
      await settle(100)
      expect(colour(), refused).not.equals(calm)
      await settle(300)
      expect(colour(), refused).equals(calm)
    }
    expect(placed).deep.equals([])
    await key('Enter')
    expect(placed).deep.equals([['f1', { juniors: 2.5 }, undefined]])
    expect(openCell()).equals('majors-f1')
  })

  it('keeps a refused number’s cell open and says why under the table', async () => {
    await mount(<Table />)
    await open('aa-f3')
    for (const refused of ['', '0', '0.5']) {
      await type(refused)
      await key('Enter')
      expect(openCell()).equals('aa-f3')
      expect(document.querySelector('[role="alert"]')!.textContent).equals(
        'Choose a priority from 1 to 99, with at most one decimal.'
      )
    }
    expect(placed).deep.equals([])
  })

  it('moves with Enter, Shift+Enter, Tab and Shift+Tab past a cell with no number, and leaves one as it was on Esc', async () => {
    await mount(<Table />)
    await open('juniors-f2')
    await key('Tab')
    // Juniors have no F3.
    expect(openCell()).equals(undefined)
    await open('juniors-f1')
    for (const [name, more, at] of [
      ['Tab', {}, 'juniors-f2'],
      ['Tab', { shiftKey: true }, 'juniors-f1'],
      ['Enter', {}, 'majors-f1'],
      ['Enter', { shiftKey: true }, 'juniors-f1']
    ] as const) {
      await key(name, more)
      expect(openCell()).equals(at)
    }
    await type('7')
    await key('Escape')
    expect(openCell()).equals(undefined)
    expect(cell('juniors-f1').textContent).equals('1')
    // A number typed as it was changes nothing.
    expect(placed).deep.equals([])
  })

  it('draws the two cells a key moves between and the numbers a number changes, and keeps its columns', async () => {
    await mount(<Table first={{ juniors: { f1: 5 } }} />)
    await open('juniors-f2')
    const cells = (): Array<{ testID: string }> => propsOf(SpreadsheetCell)
    const columns = (): unknown =>
      propsOf<{ columns: unknown }>(SpreadsheetTable)[0].columns
    const first = columns()
    let before = cells()
    /** Each cell drawn since the last ask. */
    const drawn = (): string[] => {
      const now = cells()
      const changed = now.filter(props => !before.includes(props))
      before = now
      return changed.map(({ testID }) => testID).sort()
    }
    await key('Enter')
    expect(drawn()).deep.equals(['rank-juniors-f2', 'rank-majors-f2'])
    await key('Escape')
    expect(drawn()).deep.equals(['rank-majors-f2'])
    await open('aa-f1')
    drawn()
    await type('5')
    expect(drawn()).deep.equals([])
    await key('Enter')
    expect(drawn()).deep.equals(['rank-aa-f1', 'rank-juniors-f1'])
    expect(columns()).equals(first)
  })

  it('moves the division a number ties just below it, and names it', async () => {
    await mount(<Table first={{ juniors: { f1: 5 } }} />)
    await open('aa-f1')
    await type('5')
    await key('Enter')
    expect(placed).deep.equals([
      ['f1', { aa: 5, juniors: 4.9 }, 'Juniors moved to 4.9 on F1']
    ])
    expect(cell('juniors-f1').textContent).equals('4.9')
  })

  it('narrows a tapped field’s table to its column, highest first, sorts it again as a number changes, and widens back', async () => {
    undo.push(
      preferMotion(false),
      layOutEach(() => 64)
    )
    await mount(<Table first={{ majors: { f1: 3 }, aa: { f1: 2 } }} />)
    const other = box('F2')
    expect(other.style.width).equals('96px')
    await press(place('F1'))
    // It eases, rather than going at once.
    await settle(60)
    expect(parseFloat(other.style.width)).within(1, 95)
    expect(Number(other.style.opacity)).within(0.01, 0.99)
    expect(other.getAttribute('aria-hidden')).equals('true')
    await settle(400)
    expect(other.isConnected).equals(false)
    expect(drawn()).deep.equals(['majors-f1', 'aa-f1', 'juniors-f1'])
    await open('juniors-f1')
    await type('9')
    await key('Escape')
    await open('juniors-f1')
    await type('9')
    await key('Enter')
    await settle(400)
    expect(drawn()).deep.equals(['juniors-f1', 'majors-f1', 'aa-f1'])
    // The same header again shows the whole table.
    await press(place('F1'))
    await settle(400)
    expect(box('F2').style.width).equals('96px')
    expect(drawn()).deep.equals([
      'juniors-f1',
      'juniors-f2',
      'majors-f1',
      'majors-f2',
      'aa-f1',
      'aa-f2',
      'aa-f3'
    ])
  })

  describe('with more fields than its window shows', () => {
    const MANY = Array.from({ length: 12 }, (_, i) =>
      field(`f${i + 1}`, `F${i + 1}`)
    )
    const share = (name: string): number => parseFloat(box(name).style.width)
    /** The boxes that stand for the columns out of sight at the left. */
    const asides = (): number[] =>
      [
        ...document.querySelectorAll<HTMLElement>(
          '[data-testid="columns-aside"]'
        )
      ].map(({ style }) => parseFloat(style.width))
    /** Mounts the table with a window two columns wide, scrolled to `x`. */
    const laidOut = async (x: number): Promise<void> => {
      undo.push(
        preferMotion(false),
        layOutEach(() => 64)
      )
      await mount(
        <Table
          fields={MANY}
          divisions={[
            division(
              'juniors',
              'Juniors',
              MANY.map(({ id }) => id)
            )
          ]}
        />
      )
      const { onShown } = propsOf<{
        onShown: (part: WideTableSpan) => void
      }>(WideTable)[0]
      onShown({ x, width: 192 })
    }

    it('eases the columns in sight, those out of it at the right gone at once, and back', async () => {
      await laidOut(0)
      await press(place('F2'))
      await settle(60)
      expect(share('F1')).within(1, 95)
      expect(share('F2')).equals(96)
      for (const name of ['F3', 'F7', 'F12']) expect(share(name)).equals(0)
      expect(asides().every(width => width === 0)).equals(true)
      await settle(500)
      expect(drawn()).deep.equals(['juniors-f2'])
      await press(place('F2'))
      await settle(60)
      expect(share('F1')).within(1, 95)
      // Out of sight as the table ends, they wait for the rest.
      for (const name of ['F3', 'F12']) expect(share(name)).equals(0)
      await settle(500)
      expect(MANY.map(({ name }) => share(name))).deep.equals(
        MANY.map(() => 96)
      )
    })

    it('eases those at the left of its window as one box, so that what is in sight stands still at first', async () => {
      await laidOut(5 * 96)
      const inWindow = box('F6')
      await press(place('F7'))
      await settle(60)
      expect(share('F6')).within(1, 95)
      for (const name of ['F1', 'F5', 'F8', 'F12'])
        expect(share(name)).equals(0)
      // One in the head and one in the row, five columns wide between them
      // all, by as much as the column in sight still is.
      const part = parseFloat(inWindow.style.width) / 96
      const widths = asides().filter(width => width > 0)
      expect(widths).length(2)
      for (const width of widths) expect(width).closeTo(5 * 96 * part, 1)
      await settle(500)
      expect(asides().every(width => width === 0)).equals(true)
      expect(drawn()).deep.equals(['juniors-f7'])
    })

    it('goes back from where it is when it is widened before it has narrowed', async () => {
      await laidOut(5 * 96)
      await press(place('F7'))
      await settle(60)
      const width = share('F6')
      await press(place('F7'))
      await settle(40)
      expect(share('F6')).greaterThan(width)
      await settle(600)
      expect(MANY.map(({ name }) => share(name))).deep.equals(
        MANY.map(() => 96)
      )
      expect(asides().every(one => one === 0)).equals(true)
      expect(drawn()).length(12)
    })
  })

  it('leaves out of a focused field a division that can’t use it', async () => {
    undo.push(
      preferMotion(false),
      layOutEach(() => 64)
    )
    await mount(<Table />)
    await press(place('F3'))
    await settle(500)
    expect(drawn()).deep.equals(['aa-f3'])
  })

  it('narrows a tapped division’s table to its row, its highest field at the left', async () => {
    undo.push(
      preferMotion(false),
      layOutEach(() => 64)
    )
    await mount(<Table first={{ aa: { f2: 2, f3: 7 } }} kind="practices" />)
    await press('AA')
    await settle(500)
    expect(drawn()).deep.equals(['aa-f3', 'aa-f2', 'aa-f1'])
    expect(text()).not.includes('Juniors')
    await press('AA')
    await settle(500)
    expect(drawn()).length(7)
  })

  it('commits an open cell as a header is tapped, and stays put while it refuses its text', async () => {
    await mount(<Table />)
    await open('juniors-f1')
    await type('0')
    await press(place('F1'))
    await settle(400)
    expect(openCell()).equals('juniors-f1')
    expect(drawn()).length(7)
    await type('6')
    await press(place('F1'))
    await settle(400)
    expect(placed).deep.equals([['f1', { juniors: 6 }, undefined]])
    expect(drawn()).deep.equals(['juniors-f1', 'majors-f1', 'aa-f1'])
  })

  it('cross-fades the whole table with Reduce Motion on, no column narrowing', async () => {
    undo.push(
      preferMotion(true),
      layOutEach(() => 64)
    )
    await mount(<Table />)
    const other = box('F2')
    await press(place('F1'))
    expect(other.style.width).equals('96px')
    await endLeavingDialogs()
    await settle(400)
    expect(drawn()).deep.equals(['juniors-f1', 'majors-f1', 'aa-f1'])
    await press(place('F1'))
    await endLeavingDialogs()
    await settle(400)
    expect(box('F2').style.width).equals('96px')
    expect(drawn()).length(7)
  })

  it('fades the old table out with every row and its height in it, with Reduce Motion on', async () => {
    undo.push(
      preferMotion(true),
      layOutEach(() => 64)
    )
    await mount(<Table />)
    await press(place('F1'))
    const tables = [
      ...document.querySelectorAll('[data-testid="field-ranks"]')
    ].map(table => table.querySelectorAll('[data-testid^="rank-"]').length)
    expect(tables.sort((a, b) => a - b)).deep.equals([3, 7])
    await endLeavingDialogs()
    await settle(400)
    expect(document.querySelectorAll('[data-testid="field-ranks"]')).length(1)
  })

  it('cross-fades a new order with Reduce Motion on, the focus staying on the cell typed last', async () => {
    undo.push(
      preferMotion(true),
      layOutEach(() => 64)
    )
    await mount(<Table />)
    await press(place('F1'))
    await endLeavingDialogs()
    await open('aa-f1')
    await type('9')
    await key('Enter')
    await endLeavingDialogs()
    await settle(400)
    expect(drawn()).deep.equals(['aa-f1', 'juniors-f1', 'majors-f1'])
    expect(openCell()).equals(undefined)
    expect(document.activeElement?.getAttribute('data-testid')).equals(
      'rank-aa-f1'
    )
  })

  it('says under the table that only six numbers are told apart, once more than six compete', async () => {
    const many = (count: number): RankTableDivision[] =>
      Array.from({ length: count }, (_, i) => division(`d${i}`, `Group ${i}`))
    const numbers = (count: number): Record<string, FieldRanks> =>
      Object.fromEntries(
        Array.from({ length: count }, (_, i) => [
          `d${i}`,
          { f1: i + 1, f2: i + 1 }
        ])
      )
    const note =
      'Only the six highest numbers in use are told apart when scheduling.'
    await mount(<Table divisions={many(6)} first={numbers(6)} />)
    expect(text()).not.includes(note)
    await unmount()
    await mount(<Table divisions={many(7)} first={numbers(7)} />)
    expect(text()).includes(note)
  })
})
