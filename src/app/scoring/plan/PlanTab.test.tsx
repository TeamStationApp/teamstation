import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { GestureResponderEvent, ViewProps } from 'react-native'

import type { LineupPlayer } from '../../../common/api'
import {
  DEFAULT_PLAN_INNINGS,
  type GamePlan,
  type PlanCell
} from '../../../common/gamePlan'
import { BASEBALL_GAME_RULES } from '../../../common/gameRules/forGame'
import { EMPTY_PLAN_SAME_DAY } from '../../../common/planWarnings'
import {
  DEFAULT_PLAYING_TIME_RULES,
  type PlayingTimeRules
} from '../../../common/playingTimeRules'
import { expectEases } from '../../../test/easedIn'
import {
  endModalAnimations,
  preferMotion,
  restoreMotion
} from '../../../test/heldSheets'
import { ipride } from '../../../test/softballRules'
import { drawnFrom, raised, stackCards } from '../../../test/stackedCards'
import { onSteadyClock, steadily } from '../../../test/steadyClock'
import {
  createModalPresence,
  ModalPresenceProvider
} from '../../components/modalPresence'
import { ThemeProvider } from '../../theme/ThemeContext'
import { PLAN_REFUSAL_MS } from './PlanCell'
import {
  PICKER_LOCATIONS,
  pickerFieldWidth,
  targetRect
} from './PlanFieldPicker'
import {
  PLAN_COLUMN_WIDTH,
  PLAN_MAX_WIDTH,
  PLAN_PICKER_WIDTH,
  PLAN_PLAYER_WIDTH,
  PLAN_REFERENCE_WIDTH,
  PLAN_SLOT_WIDTH,
  planColumnWidth,
  planPickerTop
} from './planLayout'
import { type PlanContext, PlanTab } from './PlanTab'

const LINEUP: LineupPlayer[] = [
  { gumboId: 101, fullName: 'Babe Ruth', jersey: '3' },
  { gumboId: 102, fullName: 'Lou Gehrig', jersey: '4' },
  { gumboId: 103, fullName: 'Willie Mays', jersey: '24' }
]
/** Another batter, for one who comes into the order. */
const PLAYERS: LineupPlayer[] = [
  ...LINEUP,
  { gumboId: 104, fullName: 'Ted Williams', jersey: '9' }
]
const blank = (innings = 6): PlanCell[] =>
  Array.from({ length: innings }, () => '' as const)
const PLAN: GamePlan = {
  enabled: false,
  innings: 6,
  rows: LINEUP.map(player => ({ player, cells: blank() }))
}
const NO_RULES: PlanContext = {
  rules: null,
  gameRules: BASEBALL_GAME_RULES.rules,
  sameDay: EMPTY_PLAN_SAME_DAY,
  status: 'scheduled'
}
const ruled = (
  rules: Partial<PlayingTimeRules>,
  context: Partial<PlanContext> = {}
): PlanContext => ({
  ...NO_RULES,
  rules: { ...DEFAULT_PLAYING_TIME_RULES, ...rules },
  ...context
})

let root: Root | undefined
let host: HTMLDivElement | undefined
let latest: GamePlan
let order: number[]
/** Changes the tab from outside, as dictation, Cancel and a redraw do. */
let redraw: (next: {
  ids?: number[]
  plan?: GamePlan
  /** As a redraw of the editor in place. */
  again?: boolean
}) => void
/** How often the sheet read a batter's name, which each drawing of it does. */
let nameReads = 0
afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  host?.remove()
  host = undefined
  restoreMotion()
})

/**
 * The tab as the editor holds it: the plan and the batting order in state,
 * a dropped or moved player put where the Lineup tab would put him.
 */
function Harness({
  plan,
  context,
  os,
  locked
}: {
  plan: GamePlan
  context: PlanContext
  os: string
  locked?: boolean
}): React.ReactElement {
  const [shown, setShown] = useState(plan)
  const [ids, setIds] = useState([1, 2, 3])
  const [redraws, setRedraws] = useState(0)
  latest = shown
  order = ids
  redraw = next => {
    if (next.ids != null) setIds(next.ids)
    if (next.plan != null) setShown(next.plan)
    if (next.again === true) setRedraws(count => count + 1)
  }
  const move = (id: number, index: number): void => {
    setIds(held => {
      const next = held.filter(each => each !== id)
      next.splice(Math.max(0, Math.min(index, next.length)), 0, id)
      return next
    })
  }
  return (
    <PlanTab
      plan={shown}
      batters={ids.map(id => ({
        id,
        player: PLAYERS[id - 1],
        get name() {
          nameReads++
          return PLAYERS[id - 1].fullName
        },
        jersey: PLAYERS[id - 1].jersey
      }))}
      context={context}
      onChange={setShown}
      onDrop={(id, index, edge) => {
        const from = ids.indexOf(id)
        const to = index + (edge === 'after' ? 1 : 0)
        move(id, from < to ? to - 1 : to)
      }}
      onReorder={(id, delta) => {
        move(id, ids.indexOf(id) + delta)
      }}
      redraws={redraws}
      locked={locked}
      os={os}
    />
  )
}

async function settle(times = 3): Promise<void> {
  for (let i = 0; i < times; i++)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0))
    })
}
async function mount({
  plan = PLAN,
  context = NO_RULES,
  os = 'web',
  locked
}: {
  plan?: GamePlan
  context?: PlanContext
  os?: string
  locked?: boolean
} = {}): Promise<void> {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  const presence = createModalPresence()
  await act(async () => {
    root!.render(
      <ModalPresenceProvider presence={presence}>
        <ThemeProvider>
          <Harness plan={plan} context={context} os={os} locked={locked} />
        </ThemeProvider>
      </ModalPresenceProvider>
    )
  })
  // jsdom lays out nothing: the tab is told its size.
  await act(async () => {
    const tab = byId<
      HTMLElement & { __reactLayoutHandler: (event: unknown) => void }
    >('Plan tab')!
    tab.__reactLayoutHandler({
      nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 800 } }
    })
  })
  await settle()
}
const byId = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
  document.querySelector<T>(`[data-testid="${id}"]`)
const cell = (row: number, inning: number): HTMLElement =>
  byId(`Plan cell ${row}-${inning}`)!
/** What a web cell shows: its value, or the letter being typed into it. */
const shown = (row: number, inning: number): string =>
  String(cell(row, inning).textContent)
const lit = (row: number, inning: number): boolean =>
  cell(row, inning).getAttribute('aria-selected') === 'true'
const grid = (): HTMLElement => byId('Plan grid')!
const cells = (): PlanCell[][] => latest.rows.map(row => row.cells)
const picker = (): HTMLElement | null => byId('Plan field picker')
async function press(element: HTMLElement | null): Promise<void> {
  expect(element).not.equals(null)
  await act(async () => {
    element!.click()
  })
  await settle()
}
/** A key pressed on the grid, which holds the focus for its cells. */
async function key(
  name: string,
  modifiers: { metaKey?: boolean; ctrlKey?: boolean } = {}
): Promise<KeyboardEvent> {
  const event = new window.KeyboardEvent('keydown', {
    key: name,
    bubbles: true,
    cancelable: true,
    ...modifiers
  })
  await act(async () => {
    grid().dispatchEvent(event)
  })
  await settle(1)
  return event
}
/** A clipboard event on the grid, whose clipboard holds `text`. */
async function clipboard(
  type: 'copy' | 'paste',
  text = ''
): Promise<{ event: Event; copied: string[] }> {
  const copied: string[] = []
  const event = new window.Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: {
      getData: (kind: string) => (kind === 'text' ? text : ''),
      setData: (kind: string, value: string) => {
        copied.push(`${kind}:${value}`)
      }
    }
  })
  await act(async () => {
    grid().dispatchEvent(event)
  })
  await settle(1)
  return { event, copied }
}
/** Nothing the sheet draws is a text field, and no text is selected. */
function expectNoTextField(): void {
  expect(document.activeElement).equals(grid())
  expect(document.querySelector('[data-testid="Plan tab"] input')).equals(null)
  expect(String(window.getSelection())).equals('')
  // A collapsed selection in the grid aims Chromium's copy and paste at it.
  expect(window.getSelection()!.anchorNode).equals(grid())
}
interface Fiber {
  memoizedProps: Record<string, unknown>
  return: Fiber | null
}
/** The nearest component props above a node that hold `name`. */
function propsWith(node: Element, name: string): Record<string, unknown> {
  const key = Object.keys(node).find(each => each.startsWith('__reactFiber$'))!
  let fiber = Reflect.get(node, key) as Fiber | null
  while (fiber != null && fiber.memoizedProps[name] == null)
    fiber = fiber.return
  expect(fiber, name).not.equals(null)
  return fiber!.memoizedProps
}
const touch = (x: number, y: number): GestureResponderEvent =>
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  ({ nativeEvent: { pageX: x, pageY: y } }) as GestureResponderEvent
/** A box where jsdom, which lays nothing out, is told a node is drawn. */
const box = (x: number, y: number, width: number, height: number): DOMRect =>
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  ({
    x,
    y,
    left: x,
    top: y,
    width,
    height,
    right: x + width,
    bottom: y + height
  }) as DOMRect
/** Where the picker's card rests in the window. */
const CARD = { x: 100, y: 50 }
/** Lays the picker's card out there. */
function placeTargets(): void {
  picker()!.parentElement!.getBoundingClientRect = () =>
    box(CARD.x, CARD.y, PLAN_PICKER_WIDTH, 300)
}
/** A finger on the middle of a target of that card, or `off` it by points. */
function over(target: PlanCell, off = 0): GestureResponderEvent {
  const at = targetRect(
    target,
    pickerFieldWidth(PLAN_PICKER_WIDTH),
    PICKER_LOCATIONS
  )
  return touch(
    CARD.x + 1 + at.x + at.width / 2 + off,
    CARD.y + 1 + at.y + at.height / 2 + off
  )
}
async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}
/** Lets a sheet that is closing finish its slide or fade. */
async function sheetsGone(): Promise<void> {
  for (let i = 0; i < 2; i++) {
    await act(async () => {
      endModalAnimations()
    })
    await settle()
  }
}

/** Replaces a property for a test, answering how to put it back. */
function replaced(target: object, key: string, value: unknown): () => void {
  const was = Object.getOwnPropertyDescriptor(target, key)
  Object.defineProperty(target, key, {
    configurable: true,
    writable: true,
    value
  })
  return () => {
    if (was == null) Reflect.deleteProperty(target, key)
    else Object.defineProperty(target, key, was)
  }
}

describe('the game plan tab', function () {
  it('lists the lineup in batting order, name then jersey, under six inning columns and a plus', async function () {
    await mount()
    const players = [1, 2, 3].map(
      row => byId(`Plan player ${row}`)!.textContent
    )
    expect(players).deep.equals([
      'Babe Ruth #3',
      'Lou Gehrig #4',
      'Willie Mays #24'
    ])
    const headers = [
      ...document.querySelectorAll('[data-testid^="Plan inning "]')
    ]
    expect(headers.map(node => node.textContent)).deep.equals([
      '1',
      '2',
      '3',
      '4',
      '5',
      '6'
    ])
    // Each inning is one column of two characters' width.
    expect(PLAN_COLUMN_WIDTH).equals(28)
    for (const node of [headers[0], cell(1, 1).parentElement!])
      expect(getComputedStyle(node).width).equals(`${PLAN_COLUMN_WIDTH}px`)
    // The innings scroll sideways with no scrollbar track drawn under them.
    expect(
      getComputedStyle(byId('Plan innings')!).getPropertyValue(
        'scrollbar-width'
      )
    ).equals('none')
    await press(byId('Plan add inning'))
    expect(latest.innings).equals(7)
    expect(cells().map(row => row.length)).deep.equals([7, 7, 7])
    expect(byId('Plan inning 7')).not.equals(null)
    expect(cell(3, 7)).not.equals(null)
  })

  it('makes an inning column two characters wide on a phone, growing with the window to three times that', function () {
    expect(PLAN_REFERENCE_WIDTH * 3).equals(PLAN_MAX_WIDTH)
    expect(
      [0, 375, 402, 834, 1024, 1206, 1920].map(planColumnWidth)
    ).deep.equals([28, 28, 28, 58, 71, 84, 84])
  })

  it('grows the inning columns with the window, up to three times a phone’s, and stops the tab at 1206 points', async function () {
    const widths = (): string[] =>
      [byId('Plan inning 1')!, cell(1, 1).parentElement!].map(
        node => getComputedStyle(node).width
      )
    const sized = async (width: number): Promise<void> => {
      Object.defineProperty(document.documentElement, 'clientWidth', {
        configurable: true,
        get: () => width
      })
      await act(async () => {
        window.dispatchEvent(new window.Event('resize'))
      })
      await settle()
    }
    try {
      await sized(402)
      await mount()
      expect(widths()).deep.equals(['28px', '28px'])
      await sized(1024)
      expect(widths()).deep.equals(['71px', '71px'])
      expect(byId('Plan add inning')!.style.width).equals('71px')
      await sized(1920)
      expect(widths()).deep.equals(['84px', '84px'])
      expect(getComputedStyle(byId('Plan tab')!).maxWidth).equals('1206px')
      expect(getComputedStyle(byId('Plan tab')!).alignSelf).equals('center')
    } finally {
      delete (document.documentElement as unknown as Record<string, unknown>)
        .clientWidth
      await act(async () => {
        window.dispatchEvent(new window.Event('resize'))
      })
    }
  })

  it('opens a new plan with five innings, and a player column an inning wider, each name a non-selectable ticker', async function () {
    await mount({
      plan: {
        enabled: false,
        innings: DEFAULT_PLAN_INNINGS,
        rows: LINEUP.map(player => ({ player, cells: blank(5) }))
      }
    })
    expect(
      [...document.querySelectorAll('[data-testid^="Plan inning "]')].map(
        node => node.textContent
      )
    ).deep.equals(['1', '2', '3', '4', '5'])
    expect(byId('Plan cell 1-5')).not.equals(null)
    expect(byId('Plan cell 1-6')).equals(null)
    // 24 for the slot and 164 for the player: 160 before, and one inning more.
    expect(PLAN_PLAYER_WIDTH).equals(136 + PLAN_COLUMN_WIDTH)
    let column: HTMLElement | null = byId('Plan player 1')
    while (
      column != null &&
      getComputedStyle(column).borderRightWidth !== '1px'
    )
      column = column.parentElement
    expect(getComputedStyle(column!).width).equals(
      `${PLAN_SLOT_WIDTH + PLAN_PLAYER_WIDTH}px`
    )
    expect(PLAN_SLOT_WIDTH + PLAN_PLAYER_WIDTH).equals(188)
    const ticker = byId('Plan player 1')!.querySelector<HTMLElement>(
      '[data-testid="ticker-text"]'
    )!
    expect(ticker.getAttribute('aria-label')).equals('Babe Ruth #3')
    const text = ticker.querySelector<HTMLElement>(
      '[data-testid="ticker-text-content"]'
    )!
    expect(text.textContent).equals('Babe Ruth #3')
    // A mouse drag of the row selects no text.
    expect(getComputedStyle(text).userSelect).equals('none')
  })

  it('draws the sixth inning of a plan saved with six as an added one', async function () {
    await mount()
    const red = getComputedStyle(
      byId('Plan clear')!.querySelector('[dir="auto"]')!
    ).color
    const number = byId('Plan inning 6')!
    expect(number.getAttribute('role')).equals('button')
    expect(number.getAttribute('aria-label')).equals('Delete inning 6')
    expect(
      getComputedStyle(number.querySelector('[dir="auto"]')!).color
    ).equals(red)
    expect(byId('Plan inning 5')!.getAttribute('role')).not.equals('button')
  })

  it('stops adding innings at twelve', async function () {
    await mount({
      plan: {
        ...PLAN,
        innings: 12,
        rows: PLAN.rows.map(row => ({ ...row, cells: blank(12) }))
      }
    })
    expect(byId('Plan inning 12')).not.equals(null)
    expect(byId('Plan add inning')).equals(null)
  })

  it('highlights a clicked web cell, with no text field focused and nothing selected, opens the picker, and writes what is picked there', async function () {
    await mount({
      plan: {
        ...PLAN,
        rows: PLAN.rows.map((row, at) =>
          at === 0 ? { ...row, cells: ['P', 'C', '', '', '', ''] } : row
        )
      }
    })
    expect(picker()).equals(null)
    // The grid is the one tab stop; no cell is.
    expect(grid().getAttribute('tabindex')).equals('0')
    expect(cell(1, 2).getAttribute('tabindex')).equals('-1')
    await press(cell(1, 2))
    expectNoTextField()
    expect(lit(1, 2)).equals(true)
    expect(lit(1, 1)).equals(false)
    expect(shown(1, 2)).equals('C')
    expect(cell(1, 2).getAttribute('aria-label')).equals(
      'Babe Ruth, inning 2, C'
    )
    expect(picker()!.textContent).includes('Assign: Babe Ruth #3 (Inn 2)')
    // The cell's own value is lit there.
    expect(byId('Plan pick C')!.getAttribute('aria-selected')).equals('true')
    expect(byId('Plan pick CF')!.getAttribute('aria-selected')).equals('false')
    await press(byId('Plan pick CF'))
    expect(cells()[0]).deep.equals(['P', 'CF', '', '', '', ''])
    expect(picker()).equals(null)
    // The keys come back to the grid, the cell still highlighted.
    expectNoTextField()
    expect(lit(1, 2)).equals(true)
    // Picked again, the cell's own value takes it off.
    await press(cell(1, 2))
    await press(byId('Plan pick CF'))
    expect(cells()[0][1]).equals('')
    // Bench blanks the cell, and is lit for a blank one; the close button
    // leaves the cell alone.
    await press(cell(1, 1))
    expect(byId('Plan pick bench')!.getAttribute('aria-selected')).equals(
      'false'
    )
    await press(byId('Plan pick bench'))
    expect(cells()[0][0]).equals('')
    await press(cell(1, 3))
    expect(byId('Plan pick bench')!.getAttribute('aria-selected')).equals(
      'true'
    )
    await press(byId('Plan pick bench'))
    expect(cells()[0][2]).equals('')
    await press(cell(1, 4))
    await press(byId('Plan picker close'))
    expect(picker()).equals(null)
    expect(cells()[0][3]).equals('')
    expectNoTextField()
    // Escape closes it too, and keeps the highlight.
    await press(cell(1, 4))
    expect(picker()).not.equals(null)
    await key('Escape')
    expect(picker()).equals(null)
    expect(lit(1, 4)).equals(true)
    expectNoTextField()
  })

  it('moves the web highlight with the arrow keys, held at the sheet’s edges, closing the picker', async function () {
    await mount()
    // Tabbed to, with nothing highlighted, an arrow starts at the first
    // cell.
    await act(async () => {
      grid().focus()
    })
    await key('Enter')
    await key('Delete')
    expect(
      cells()
        .flat()
        .every(each => each === '')
    ).equals(true)
    await key('ArrowDown')
    expect(lit(1, 1)).equals(true)
    await press(cell(2, 2))
    expect(picker()).not.equals(null)
    const right = await key('ArrowRight')
    // The arrow moves the highlight, not the sheet's scroll.
    expect(right.defaultPrevented).equals(true)
    expect(lit(2, 3)).equals(true)
    expect(lit(2, 2)).equals(false)
    expect(picker()).equals(null)
    for (const [name, times, row, inning] of [
      ['ArrowUp', 3, 1, 3],
      ['ArrowRight', 9, 1, 6],
      ['ArrowDown', 5, 3, 6],
      ['ArrowLeft', 9, 3, 1]
    ] as const) {
      for (let at = 0; at < times; at++) await key(name)
      expect(lit(row, inning), name).equals(true)
    }
    expect(
      document.querySelectorAll(
        '[data-testid^="Plan cell "][aria-selected="true"]'
      )
    ).has.length(1)
    expectNoTextField()
    // Nothing was written on the way.
    expect(
      cells()
        .flat()
        .every(each => each === '')
    ).equals(true)
  })

  it('writes a position from its first key on the web, in either case, staying in the highlight; C waits for an F; other keys do nothing', async function () {
    await mount()
    const table: Array<[string, PlanCell]> = [
      ['1', '1B'],
      ['2', '2B'],
      ['3', '3B'],
      ['s', 'SS'],
      ['L', 'LF'],
      ['r', 'RF'],
      ['D', 'DH'],
      ['e', 'EH'],
      ['p', 'P']
    ]
    for (const [at, [name, value]] of table.entries()) {
      const [row, inning] = [(at % 3) + 1, Math.floor(at / 3) + 1]
      await press(cell(row, inning))
      expect(picker()).not.equals(null)
      const typed = await key(name)
      expect(typed.defaultPrevented).equals(true)
      expect(cells()[row - 1][inning - 1], name).equals(value)
      expect(shown(row, inning)).equals(value)
      // Written at once: no edit is left open, the picker closes, and the
      // cell stays highlighted.
      expect(byId(`Plan cell ${row}-${inning} caret`)).equals(null)
      expect(picker()).equals(null)
      expect(lit(row, inning)).equals(true)
      expectNoTextField()
    }
    // C then F is CF. C alone shows, with a caret, while the plan keeps
    // the cell's old value.
    await press(cell(1, 4))
    await key('c')
    expect(shown(1, 4)).equals('C')
    expect(byId('Plan cell 1-4 caret')).not.equals(null)
    expect(cells()[0][3]).equals('')
    expect(picker()).equals(null)
    await key('f')
    expect(cells()[0][3]).equals('CF')
    expect(byId('Plan cell 1-4 caret')).equals(null)
    // C then Enter, Tab, an arrow or leaving the grid is C.
    await key('C')
    await key('Enter')
    expect(cells()[0][3]).equals('C')
    await key('ArrowDown')
    await key('c')
    // Tab writes it and keeps the focus, and the highlight, on the grid.
    expect((await key('Tab')).defaultPrevented).equals(true)
    expect(cells()[1][3]).equals('C')
    expect(lit(2, 4)).equals(true)
    // With nothing being typed, Tab leaves the grid as usual, and nothing
    // stays lit, wherever the focus lands.
    expect((await key('Tab')).defaultPrevented).equals(false)
    expect(lit(2, 4)).equals(false)
    await press(cell(2, 4))
    await key('Escape')
    await key('ArrowDown')
    await key('c')
    await key('ArrowRight')
    expect(cells()[2][3]).equals('C')
    expect(lit(3, 5)).equals(true)
    await key('c')
    await act(async () => {
      grid().blur()
    })
    await settle()
    expect(cells()[2][4]).equals('C')
    expect(lit(3, 5)).equals(false)
    // Escape drops a C being typed; Backspace there benches.
    await press(cell(1, 1))
    await key('c')
    await key('Escape')
    expect(shown(1, 1)).equals('1B')
    expect(cells()[0][0]).equals('1B')
    await key('c')
    await key('Backspace')
    expect(cells()[0][0]).equals('')
    // X, Q, F and a dash start nothing: nothing changes, and nothing is
    // refused.
    await press(cell(2, 1))
    for (const name of ['x', 'Q', 'f', '-', 'Shift'])
      expect((await key(name)).defaultPrevented, name).equals(name.length === 1)
    expect(cells()[1][0]).equals('2B')
    expect(byId('Plan refusal')!.textContent).equals('')
    // A key held with Command or Control is the browser's.
    const command = await key('s', { metaKey: true })
    expect(command.defaultPrevented).equals(false)
    await key('d', { ctrlKey: true })
    expect(cells()[1][0]).equals('2B')
    // After C, a key that makes nothing with it is refused in red, and the
    // C waits on.
    await key('c')
    await key('x')
    expect(shown(2, 1)).equals('C')
    expect(byId('Plan refusal')!.textContent).includes('CX is not a position')
    await wait(200)
    expect(getComputedStyle(cell(2, 1)).borderTopColor).equals(
      'rgb(248, 113, 113)'
    )
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, PLAN_REFUSAL_MS + 50))
    })
    await wait(200)
    expect(getComputedStyle(cell(2, 1)).borderTopColor).not.equals(
      'rgb(248, 113, 113)'
    )
    await key('f')
    expect(cells()[1][0]).equals('CF')
  })

  it('pastes a whole value into the highlighted web cell, refuses anything else, copies its value and benches it on Delete, all without a text field', async function () {
    await mount({
      plan: {
        ...PLAN,
        rows: PLAN.rows.map((row, at) =>
          at === 0 ? { ...row, cells: ['P', '', '', '', '', ''] } : row
        )
      }
    })
    await press(cell(2, 3))
    const pasted = await clipboard('paste', 'ss')
    expect(pasted.event.defaultPrevented).equals(true)
    expect(cells()[1][2]).equals('SS')
    // Written whole, with no edit opened: the cell stays highlighted.
    expect(lit(2, 3)).equals(true)
    expect(byId('Plan cell 2-3 caret')).equals(null)
    expect(picker()).equals(null)
    expectNoTextField()
    // The clipboard's text is trimmed.
    await clipboard('paste', ' lf\n')
    expect(cells()[1][2]).equals('LF')
    // X, a dash and SSS are refused in red, the value kept.
    for (const text of ['X', '-', 'SSS']) {
      const refused = await clipboard('paste', text)
      expect(refused.event.defaultPrevented, text).equals(true)
      expect(cells()[1][2], text).equals('LF')
      expect(byId('Plan refusal')!.textContent).includes(
        `${text} is not a position`
      )
      await wait(200)
      expect(getComputedStyle(cell(2, 3)).borderTopColor).equals(
        'rgb(248, 113, 113)'
      )
    }
    // Copy takes the highlighted cell's value, blank or not.
    const copied = await clipboard('copy')
    expect(copied.event.defaultPrevented).equals(true)
    expect(copied.copied).deep.equals(['text/plain:LF'])
    await key('ArrowLeft')
    expect((await clipboard('copy')).copied).deep.equals(['text/plain:'])
    await key('ArrowUp')
    await key('ArrowLeft')
    expect((await clipboard('copy')).copied).deep.equals(['text/plain:P'])
    // Pasted two cells away, the value lands there.
    await key('ArrowRight')
    await key('ArrowRight')
    await clipboard('paste', 'P')
    expect(cells()[0]).deep.equals(['P', '', 'P', '', '', ''])
    // A paste over a C being typed drops the C.
    await key('c')
    await clipboard('paste', 'dh')
    expect(cells()[0][2]).equals('DH')
    expect(byId('Plan cell 1-3 caret')).equals(null)
    // Delete and Backspace bench.
    await key('Delete')
    expect(cells()[0][2]).equals('')
    await key('ArrowLeft')
    await key('ArrowLeft')
    await key('Backspace')
    expect(cells()[0][0]).equals('')
    expectNoTextField()
    // With nothing highlighted, the clipboard is the browser's.
    await act(async () => {
      grid().blur()
    })
    await settle()
    expect((await clipboard('copy')).event.defaultPrevented).equals(false)
    expect((await clipboard('paste', 'P')).event.defaultPrevented).equals(false)
    expect(cells()[0][0]).equals('')
  })

  it('closes the web picker and drops the highlight when focus leaves the grid and the picker, and keeps both moving between cells', async function () {
    await mount()
    await press(cell(1, 1))
    await press(cell(2, 2))
    expect(picker()!.textContent).includes('(Inn 2)')
    expect(lit(2, 2)).equals(true)
    // Focus on the picker keeps both.
    await act(async () => {
      byId('Plan pick CF')!.focus()
    })
    await settle()
    expect(picker()).not.equals(null)
    expect(lit(2, 2)).equals(true)
    await act(async () => {
      byId('Plan help')!.focus()
    })
    await settle()
    expect(picker()).equals(null)
    expect(lit(2, 2)).equals(false)
  })

  it('closes the picker, and forgets the highlight and what is typed, as another lineup is drawn in the rows', async function () {
    await mount()
    await press(cell(2, 1))
    await key('c')
    expect(shown(2, 1)).equals('C')
    await act(async () => {
      redraw({ ids: [2, 1, 3], again: true })
    })
    await settle()
    expect(lit(2, 1)).equals(false)
    // The C typed for whoever stood second is written for nobody.
    await act(async () => {
      grid().blur()
    })
    await settle()
    expect(cells()).deep.equals(PLAN.rows.map(row => row.cells))
    await press(cell(2, 1))
    expect(picker()).not.equals(null)
    await act(async () => {
      redraw({ ids: [1, 2, 3], again: true })
    })
    await wait(300)
    expect(picker()).equals(null)
  })

  it('draws nothing for its size or its scroll but while the picker is open', async function () {
    await mount()
    const tab = byId<
      HTMLElement & { __reactLayoutHandler: (event: unknown) => void }
    >('Plan tab')!
    const eased = async (scrolls: number[]): Promise<number> => {
      const before = nameReads
      for (const height of [790, 780, 770])
        await act(async () => {
          tab.__reactLayoutHandler({
            nativeEvent: { layout: { x: 0, y: 0, width: 400, height } }
          })
        })
      let page = byId('Plan help row')!
      while (getComputedStyle(page).overflowY !== 'auto')
        page = page.parentElement!
      for (const y of scrolls) {
        await act(async () => {
          page.scrollTop = y
          page.dispatchEvent(new window.Event('scroll'))
        })
        await wait(20)
      }
      return nameReads - before
    }
    expect(await eased([4, 8, 12])).equals(0)
    await press(cell(2, 1))
    const top = (): string => {
      let place = picker()!
      while (place.style.top === '') place = place.parentElement!
      return place.style.top
    }
    const stood = top()
    expect(await eased([16, 20, 24])).greaterThan(0)
    expect(parseFloat(top())).equals(parseFloat(stood) - 12)
  })

  it('draws only the cells a key or a pick changes', async function () {
    // A node drawn again is given new props, whatever is in them.
    const drawn = (node: HTMLElement): unknown =>
      Reflect.get(
        node,
        Object.keys(node).find(each => each.startsWith('__reactProps$'))!
      )
    await mount()
    await press(cell(1, 1))
    await wait(300)
    const [typed, still] = [cell(1, 1), cell(3, 3)].map(drawn)
    await key('c')
    expect(shown(1, 1)).equals('C')
    expect(drawn(cell(1, 1))).not.equals(typed)
    expect(drawn(cell(3, 3))).equals(still)
  })

  it('has no hover handler on a web cell', async function () {
    await mount()
    const input = cell(1, 1)
    const key = Object.keys(input).find(each =>
      each.startsWith('__reactProps$')
    )!
    const props = Reflect.get(input, key) as Record<string, unknown>
    for (const name of [
      'onMouseEnter',
      'onMouseOver',
      'onMouseLeave',
      'onPointerEnter',
      'onPointerOver',
      'onPointerLeave'
    ])
      expect(props[name], name).equals(undefined)
  })

  it('opens the picker on a phone’s tap and writes the position a second tap chooses', async function () {
    await mount({ os: 'ios' })
    const tapped = byId('Plan cell 2-4')!
    expect(tapped.tagName).not.equals('INPUT')
    await press(tapped)
    expect(picker()!.textContent).includes('Assign: Lou Gehrig #4 (Inn 4)')
    await press(byId('Plan pick LF'))
    expect(cells()[1][3]).equals('LF')
    expect(picker()).equals(null)
    expect(byId('Plan cell 2-4')!.getAttribute('aria-label')).equals(
      'Lou Gehrig, inning 4, LF'
    )
  })

  it('assigns on a phone by holding a cell and letting go over a position, and changes nothing let go elsewhere', async function () {
    await mount({ os: 'ios' })
    const root = byId('Plan tab')!
    const responder = (): ViewProps => propsWith(root, 'onResponderMove')
    const hold = async (row: number, inning: number): Promise<void> => {
      const props = propsWith(
        byId(`Plan cell ${row}-${inning}`)!,
        'onLongPress'
      )
      await act(async () => {
        ;(props.onLongPress as (event: GestureResponderEvent) => void)(
          touch(20, 400)
        )
      })
      await settle()
      placeTargets()
    }
    await hold(3, 2)
    expect(picker()!.textContent).includes('(Inn 2)')
    // Once held, the root takes the finger's moves.
    expect(responder().onMoveShouldSetResponderCapture!(touch(30, 380))).equals(
      true
    )
    await act(async () => {
      responder().onResponderGrant!(touch(30, 380))
      responder().onResponderMove!(touch(60, 380))
      responder().onResponderMove!(over('CF'))
    })
    await settle()
    await act(async () => {
      responder().onResponderMove!(over('CF'))
    })
    await settle()
    // The target under the finger is lit, once its border has eased.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 300))
    })
    expect(byId('Plan pick CF')!.style.borderTopWidth).equals('2px')
    await act(async () => {
      responder().onResponderRelease!(over('CF'))
    })
    await settle()
    expect(cells()[2][1]).equals('CF')
    expect(picker()).equals(null)
    // Let go off the picture: unchanged, and the picker closes.
    await hold(3, 2)
    await act(async () => {
      responder().onResponderGrant!(touch(30, 380))
      responder().onResponderMove!(touch(30, 600))
    })
    await act(async () => {
      responder().onResponderRelease!(touch(30, 600))
    })
    await settle()
    expect(cells()[2][1]).equals('CF')
    expect(picker()).equals(null)
    // Let go where it held, with no move: the picker stays for a tap.
    await hold(1, 1)
    const out = propsWith(byId('Plan cell 1-1')!, 'onPressOut')
    await act(async () => {
      ;(out.onPressOut as () => void)()
    })
    await settle()
    expect(responder().onMoveShouldSetResponderCapture!(touch(0, 0))).equals(
      false
    )
    expect(picker()).not.equals(null)
    expect(cells()[0][0]).equals('')
  })

  it('moves a row with every inning’s cell when its player is moved', async function () {
    await mount({
      plan: {
        ...PLAN,
        rows: [
          { player: LINEUP[0], cells: ['P', 'P', '', '', '', ''] },
          { player: LINEUP[1], cells: ['C', 'C', 'C', '', '', ''] },
          { player: LINEUP[2], cells: ['CF', '', 'LF', '', '', ''] }
        ]
      }
    })
    // The keyboard's move: grab Mays, up two, drop.
    const mays = document.querySelector<HTMLElement>(
      '[aria-label="Reorder Willie Mays"]'
    )!
    const key = async (name: string): Promise<void> => {
      await act(async () => {
        mays.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: name, bubbles: true })
        )
      })
    }
    await key('Enter')
    await key('ArrowUp')
    await key('ArrowUp')
    await key('Enter')
    await settle()
    expect(order).deep.equals([3, 1, 2])
    expect(byId('Plan player 1')!.textContent).equals('Willie Mays #24')
    expect([1, 2, 3].map(inning => shown(1, inning))).deep.equals([
      'CF',
      '',
      'LF'
    ])
    expect([1, 2, 3].map(inning => shown(3, inning))).deep.equals([
      'C',
      'C',
      'C'
    ])
    // A drag of a player row onto another's lower half.
    const rows = [
      ...document.querySelectorAll<HTMLElement>('[data-roster-target^="plan-"]')
    ]
    rows.forEach((row, at) => {
      row.getBoundingClientRect = () => box(24, 100 + at * 44, 136, 43)
    })
    const pointer = async (type: string, y: number): Promise<void> => {
      const event = new window.MouseEvent(type, {
        bubbles: true,
        clientX: 60,
        clientY: y,
        button: 0
      })
      Object.defineProperties(event, {
        pointerType: { value: 'mouse' },
        pointerId: { value: 1 }
      })
      await act(async () => {
        rows[0].dispatchEvent(event)
        await new Promise(resolve => setTimeout(resolve, 0))
      })
    }
    // The sheet's scroll area, which clips where a row can be dropped.
    byId('Plan sheet area')!.getBoundingClientRect = () => box(0, 0, 400, 600)
    rows[0].setPointerCapture = () => undefined
    rows[0].hasPointerCapture = () => false
    await pointer('pointerdown', 120)
    await pointer('pointermove', 160)
    await pointer('pointermove', 225)
    await pointer('pointerup', 225)
    await settle()
    expect(order).deep.equals([1, 2, 3])
    expect(byId('Plan player 3')!.textContent).equals('Willie Mays #24')
    expect([1, 2, 3].map(inning => shown(3, inning))).deep.equals([
      'CF',
      '',
      'LF'
    ])
  })

  it(
    'sends a batter of a locked lineup back from his own row, and not from another’s',
    steadily(async () => {
      await mount({ locked: true })
      const rows = [
        ...document.querySelectorAll<HTMLElement>(
          '[data-roster-target^="plan-"]'
        )
      ]
      rows.forEach((row, at) => {
        row.getBoundingClientRect = () => box(24, 100 + at * 44, 136, 43)
      })
      byId('Plan sheet area')!.getBoundingClientRect = () => box(0, 0, 400, 600)
      rows[0].setPointerCapture = () => undefined
      rows[0].hasPointerCapture = () => false
      const goesBack = async (end: number): Promise<boolean> => {
        for (const [type, y] of [
          ['pointerdown', 120],
          ['pointermove', 160],
          ['pointermove', end],
          ['pointerup', end]
        ] as const) {
          const event = new window.MouseEvent(type, {
            bubbles: true,
            clientX: 60,
            clientY: y,
            button: 0
          })
          Object.defineProperties(event, {
            pointerType: { value: 'mouse' },
            pointerId: { value: 1 }
          })
          await act(async () => {
            rows[0].dispatchEvent(event)
            // A frame apart, as a hand moves.
            await new Promise(resolve => setTimeout(resolve, 16))
          })
        }
        return byId('Roster returning card') != null
      }
      expect(await goesBack(125)).equals(true)
      expect(order).deep.equals([1, 2, 3])
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 400))
      })
      expect(byId('Roster returning card')).equals(null)
      expect(await goesBack(210)).equals(false)
      expect(order).deep.equals([2, 1, 3])
    })
  )

  it('has no toggle: a plan is on while a cell holds a position', async function () {
    await mount()
    expect(byId('Plan toggle row')).equals(null)
    expect(document.body.textContent).not.includes('Enable per-inning')
    expect(document.querySelector('[role="switch"]')).equals(null)
    await press(cell(1, 2))
    await key('p')
    expect(latest.enabled).equals(true)
    // DH bats without fielding: no position, so still off once P is gone.
    await press(cell(2, 2))
    await key('d')
    await press(cell(1, 2))
    await key('Delete')
    expect(cells()[1][1]).equals('DH')
    expect(latest.enabled).equals(false)
  })

  it('offers SF and counts it on for a ten-fielder team, and neither for Baseball', async function () {
    await mount({ os: 'ios', context: { ...NO_RULES, gameRules: ipride() } })
    await press(byId('Plan cell 1-1'))
    expect(byId('Plan pick SF')).not.equals(null)
    await press(byId('Plan pick SF'))
    expect(cells()[0][0]).equals('SF')
    expect(latest.enabled).equals(true)
    await act(async () => {
      root?.unmount()
    })
    host?.remove()
    await mount({ os: 'ios' })
    await press(byId('Plan cell 1-1'))
    expect(byId('Plan pick LF')).not.equals(null)
    expect(byId('Plan pick SF')).equals(null)
  })

  it('takes SF typed and pasted for a ten-fielder team, and names it in a refusal', async function () {
    await mount({ context: { ...NO_RULES, gameRules: ipride() } })
    await press(cell(2, 1))
    await key('s')
    await key('f')
    expect(cells()[1][0]).equals('SF')
    await press(cell(2, 2))
    await clipboard('paste', 'sf')
    expect(cells()[1][1]).equals('SF')
    await clipboard('paste', 'X')
    expect(byId('Plan refusal')!.textContent).includes('RF, SF, DH')
  })

  it('refuses SF for a Baseball team, and does not name it', async function () {
    await mount()
    await press(cell(2, 2))
    await clipboard('paste', 'SF')
    expect(cells()[1][1]).equals('')
    expect(byId('Plan refusal')!.textContent).includes('SF is not a position')
    expect(byId('Plan refusal')!.textContent).not.includes('RF, SF')
  })

  it('lists SF among a ten-fielder inning’s missing positions', async function () {
    await mount({
      context: ruled({}, { gameRules: ipride() }),
      plan: {
        ...PLAN,
        rows: [
          { player: LINEUP[0], cells: ['SS', '', '', '', '', ''] },
          { player: LINEUP[1], cells: ['', '', '', '', '', ''] },
          { player: LINEUP[2], cells: ['', '', '', '', '', ''] }
        ]
      }
    })
    expect(byId('Plan position missing 1')?.textContent).equals(
      'Inning 1 is missing players for positions: P, C, 1B, 2B, 3B, LF, CF, RF, and SF'
    )
  })

  it('warns in yellow and red, and judges again as a cell changes and as a player moves', async function () {
    await mount({
      context: ruled({
        defensivePlayingTime: true,
        measuredIn: 'outs',
        enforceSittingLimits: true
      }),
      plan: {
        ...PLAN,
        rows: [
          { player: LINEUP[0], cells: ['1B', '', '', '', '', ''] },
          { player: LINEUP[1], cells: ['LF', '', '', '', '', ''] },
          { player: LINEUP[2], cells: ['CF', 'CF', '', '', '', ''] }
        ]
      }
    })
    const listed = (): string[] =>
      [...document.querySelectorAll('[data-testid^="Plan warning "]')].map(
        node => String(node.getAttribute('data-testid'))
      )
    // Ruth's and Gehrig's six outs are still reachable in the innings not
    // planned yet: yellow; nothing red yet.
    expect(listed()).deep.equals(['Plan warning yellow defensivePlayingTime'])
    // Planning the third inning without them is a second sit, which breaks
    // Max Sits at once, before any save.
    await press(cell(3, 3))
    await key('c')
    await key('Enter')
    expect(listed()).deep.include('Plan warning red maxSitsPerGame')
    const red = byId('Plan warning red maxSitsPerGame')!
    expect(red.textContent).includes('Babe Ruth, Lou Gehrig')
    expect(red.getAttribute('aria-label')).match(/^Red warning: /)
    // Under the sheet, which Clear is above.
    const warnings = byId('Plan warnings')!
    expect(
      byId('Plan sheet')!.compareDocumentPosition(warnings) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).not.equals(0)
    expect(
      byId('Plan clear')!.compareDocumentPosition(byId('Plan sheet')!) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).not.equals(0)
    // Gehrig moved above Ruth: the warning names him first.
    const gehrig = document.querySelector<HTMLElement>(
      '[aria-label="Reorder Lou Gehrig"]'
    )!
    for (const name of ['Enter', 'ArrowUp', 'Enter'])
      await act(async () => {
        gehrig.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: name, bubbles: true })
        )
      })
    await settle()
    expect(byId('Plan warning red maxSitsPerGame')!.textContent).includes(
      'Lou Gehrig, Babe Ruth'
    )
  })

  it('lists each inning’s missing and doubled positions under the sheet, before the warnings, and reds a doubled cell', async function () {
    await mount({
      context: ruled({}),
      plan: {
        ...PLAN,
        rows: [
          { player: LINEUP[0], cells: ['SS', 'EH', '', '', '', ''] },
          { player: LINEUP[1], cells: ['SS', 'EH', '', '', '', ''] },
          { player: LINEUP[2], cells: ['', '', '', '', '', ''] }
        ]
      }
    })
    const text = (id: string): string | null => byId(id)?.textContent ?? null
    expect(text('Plan position missing 1')).equals(
      'Inning 1 is missing players for positions: P, C, 1B, 2B, 3B, LF, CF, and RF'
    )
    expect(text('Plan position duplicate 1')).equals(
      'Inning 1 has multiple players assigned to SS'
    )
    // Two EHs are no duplicate; inning 2 still fields nobody.
    expect(text('Plan position missing 2')).equals(
      'Inning 2 is missing players for positions: P, C, 1B, 2B, 3B, SS, LF, CF, and RF'
    )
    expect(byId('Plan position duplicate 2')).equals(null)
    // An inning with nothing assigned has no error.
    expect(byId('Plan position missing 3')).equals(null)
    // No line names the players of a doubled position any more.
    expect(document.body.textContent).not.includes('Two players at')
    // Under the sheet, then the warnings.
    const errors = byId('Plan position errors')!
    expect(
      byId('Plan sheet')!.compareDocumentPosition(errors) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).not.equals(0)
    expect(
      errors.compareDocumentPosition(byId('Plan warnings')!) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).not.equals(0)
    // The doubled cells are the errors' red; EH and the others are not.
    const colour = (node: Element): string =>
      getComputedStyle(node.querySelector('[dir="auto"]') ?? node).color
    const red = colour(byId('Plan position duplicate 1')!)
    expect(colour(cell(1, 1))).equals(red)
    expect(colour(cell(2, 1))).equals(red)
    expect(colour(cell(1, 2))).not.equals(red)
    expect(colour(cell(3, 1))).not.equals(red)
    // Clear is that red too, and Help the sheet's bright link blue.
    expect(colour(byId('Plan clear')!)).equals(red)
    expect(colour(byId('Plan help')!)).equals('rgb(165, 216, 255)')
    // Fixed, the line and the colour go at once.
    await press(cell(2, 1))
    await key('c')
    await key('Enter')
    expect(byId('Plan position duplicate 1')).equals(null)
    expect(text('Plan position missing 1')).equals(
      'Inning 1 is missing players for positions: P, 1B, 2B, 3B, LF, CF, and RF'
    )
    expect(colour(cell(1, 1))).not.equals(red)
  })

  it('judges a final game that stopped short on the innings it played', async function () {
    await mount({
      context: { ...NO_RULES, status: 'final', playedInnings: 1 },
      plan: {
        ...PLAN,
        rows: [
          { player: LINEUP[0], cells: ['P', 'SS', '', '', '', ''] },
          { player: LINEUP[1], cells: ['C', 'SS', '', '', '', ''] },
          { player: LINEUP[2], cells: ['1B', '', '', '', '', ''] }
        ]
      }
    })
    // Inning 2 was never played: no lines for it, and no red cells.
    expect(byId('Plan position missing 1')).not.equals(null)
    expect(byId('Plan position duplicate 2')).equals(null)
    expect(byId('Plan position missing 2')).equals(null)
    const colour = (node: Element): string =>
      getComputedStyle(node.querySelector('[dir="auto"]') ?? node).color
    expect(colour(cell(1, 2))).equals(colour(cell(1, 1)))
  })

  it('reds a doubled cell on a phone too, and shows no errors for an empty plan', async function () {
    await mount({ os: 'ios' })
    expect(byId('Plan position errors')).equals(null)
    await act(async () => {
      root!.unmount()
    })
    root = undefined
    host!.remove()
    await mount({
      os: 'ios',
      plan: {
        ...PLAN,
        rows: [
          { player: LINEUP[0], cells: ['DH', '', '', '', '', ''] },
          { player: LINEUP[1], cells: ['DH', '', '', '', '', ''] },
          { player: LINEUP[2], cells: ['P', '', '', '', '', ''] }
        ]
      }
    })
    expect(byId('Plan position duplicate 1')!.textContent).equals(
      'Inning 1 has multiple players assigned to DH'
    )
    const colour = (node: Element): string =>
      getComputedStyle(node.querySelector('[dir="auto"]') ?? node).color
    const red = colour(byId('Plan position duplicate 1')!)
    expect(colour(cell(1, 1))).equals(red)
    expect(colour(cell(3, 1))).not.equals(red)
  })

  it('puts blue Share and Print pills last, which share and print a PDF of the plan as shown, named for its game', async function () {
    const made: Blob[] = []
    const clicked: HTMLAnchorElement[] = []
    let refuse = false
    const restore = [
      replaced(URL, 'createObjectURL', (blob: Blob): string => {
        if (refuse) throw new Error('No room')
        made.push(blob)
        return `blob:plan-${made.length}`
      }),
      replaced(URL, 'revokeObjectURL', () => undefined),
      replaced(
        window.HTMLAnchorElement.prototype,
        'click',
        function (this: HTMLAnchorElement) {
          clicked.push(this)
        }
      )
    ]
    try {
      await mount({
        context: ruled(
          {},
          {
            document: { team: 'Hosts', opponent: 'Owls', date: '2027-04-11' }
          }
        ),
        plan: {
          ...PLAN,
          rows: [
            { player: LINEUP[0], cells: ['SS', 'P', '', '', '', ''] },
            { player: LINEUP[1], cells: ['SS', '', '', '', '', ''] },
            { player: LINEUP[2], cells: ['C', '', '', '', '', ''] }
          ]
        }
      })
      const share = byId('Plan share')!
      const print = byId('Plan print')!
      expect(share.textContent).equals('Share')
      expect(print.textContent).equals('Print')
      expect(share.getAttribute('aria-label')).equals(
        'Share the game plan as a PDF'
      )
      expect(print.getAttribute('aria-label')).equals('Print the game plan')
      // Last: after the errors and the warnings, Share left of Print.
      const follows = (a: Element, b: Element): boolean =>
        (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
      expect(
        follows(byId('Plan position errors')!, byId('Plan warnings')!)
      ).equals(true)
      expect(follows(byId('Plan warnings')!, share)).equals(true)
      expect(follows(share, print)).equals(true)
      // Blue pills with white words and white artwork.
      for (const pill of [share, print]) {
        expect(getComputedStyle(pill).backgroundColor).equals(
          'rgb(21, 101, 192)'
        )
        expect(
          getComputedStyle(pill.querySelector('[dir="auto"]')!).color
        ).equals('rgb(255, 255, 255)')
        expect(pill.querySelector('path')!.getAttribute('stroke')).equals(
          '#ffffff'
        )
      }
      const pdfText = async (blob: Blob): Promise<string> =>
        new TextDecoder().decode(await blob.arrayBuffer())
      await press(share)
      await settle()
      expect(clicked.map(link => link.download)).deep.equals([
        'Hosts-game-plan-2027-04-11.pdf'
      ])
      const shared = await pdfText(made[0])
      expect(shared.startsWith('%PDF-1.4')).equals(true)
      expect(shared).includes('(Hosts game plan - Owls - 2027-04-11) Tj')
      for (const name of ['Babe Ruth #3', 'Lou Gehrig #4', 'Willie Mays #24'])
        expect(shared).includes(`(${name}) Tj`)
      await press(print)
      await settle()
      const frame = document.querySelector('iframe')!
      expect(frame.getAttribute('src')).equals('blob:plan-2')
      expect(frame.title).equals('Hosts-game-plan-2027-04-11.pdf')
      expect(await pdfText(made[1])).equals(shared)
      expect(byId('Plan document failed')).equals(null)
      // A second press while the first is still opening does nothing.
      await press(print)
      await settle()
      expect(made).has.length(2)
      expect(document.querySelectorAll('iframe')).has.length(1)
      // The frame loads and is asked to print, which ends the hand-off.
      let printed = 0
      Object.defineProperty(frame, 'contentWindow', {
        configurable: true,
        value: {
          focus: () => undefined,
          print: () => {
            printed++
          }
        }
      })
      await act(async () => {
        frame.dispatchEvent(new window.Event('load'))
      })
      await settle()
      expect(printed).equals(1)
      // A PDF that cannot be handed off says so, until the next press.
      refuse = true
      await press(print)
      await settle()
      expect(byId('Plan document failed')!.textContent).equals(
        "Couldn't make the game plan PDF."
      )
      refuse = false
      await press(share)
      await wait(300)
      expect(byId('Plan document failed')).equals(null)
      frame.remove()
    } finally {
      for (const back of restore) back()
      for (const frame of document.querySelectorAll('iframe')) frame.remove()
    }
  })

  it('measures the pressed pill on a phone, for its sheet to open from', async function () {
    const made: Blob[] = []
    const restore = replaced(URL, 'createObjectURL', (blob: Blob): string => {
      made.push(blob)
      return 'blob:plan'
    })
    try {
      await mount({ os: 'ios' })
      const print = byId('Plan print')!
      let measured = 0
      print.getBoundingClientRect = () => {
        measured++
        return box(210, 778, 100, 44)
      }
      await press(print)
      for (let i = 0; i < 10 && made.length === 0; i++)
        await new Promise(resolve => setTimeout(resolve, 20))
      await settle()
      expect(measured).greaterThan(0)
      expect(made).has.length(1)
    } finally {
      restore()
      for (const frame of document.querySelectorAll('iframe')) frame.remove()
    }
  })

  it('names the PDF a game plan when the game is not known', async function () {
    const made: Blob[] = []
    const restore = replaced(URL, 'createObjectURL', (blob: Blob): string => {
      made.push(blob)
      return 'blob:plan'
    })
    try {
      await mount()
      await press(byId('Plan print'))
      await settle()
      expect(document.querySelector('iframe')!.title).equals('game-plan.pdf')
      expect(new TextDecoder().decode(await made[0].arrayBuffer())).includes(
        '(Game plan) Tj'
      )
    } finally {
      restore()
      for (const frame of document.querySelectorAll('iframe')) frame.remove()
    }
  })

  it('says a team with rules has nothing to warn of, and shows nothing for one with none', async function () {
    await mount({ context: ruled({}) })
    expect(byId('Plan warnings')!.textContent).equals(
      'No playing-time warnings.'
    )
    await act(async () => {
      root!.unmount()
    })
    root = undefined
    host!.remove()
    await mount()
    expect(byId('Plan warnings')).equals(null)
  })

  it('asks before clearing: Cancel keeps the plan, Clear blanks every cell', async function () {
    const filled: GamePlan = {
      enabled: true,
      innings: 7,
      rows: LINEUP.map(player => ({
        player,
        cells: ['P', 'C', '1B', '2B', '3B', 'SS', 'LF']
      }))
    }
    await mount({ plan: filled })
    await press(byId('Plan clear'))
    const sheet = document.querySelector<HTMLElement>(
      '[aria-label="Clear the whole plan?"]'
    )!
    expect(sheet.textContent).includes('Clear the whole plan?')
    // Red Clear first, the blue Cancel beneath it.
    const actions = [
      ...sheet.querySelectorAll<HTMLElement>('[role="button"]')
    ].map(node => String(node.textContent))
    expect(actions).deep.equals(['Clear', 'Cancel'])
    await press(
      [...sheet.querySelectorAll<HTMLElement>('[role="button"]')].find(
        node => node.textContent === 'Cancel'
      )!
    )
    await sheetsGone()
    expect(
      document.querySelector('[aria-label="Clear the whole plan?"]')
    ).equals(null)
    expect(latest).deep.equals({ ...filled, rows: latest.rows })
    expect(cells()[0]).deep.equals(['P', 'C', '1B', '2B', '3B', 'SS', 'LF'])
    await press(byId('Plan clear'))
    await press(byId('Plan clear confirm'))
    await settle()
    expect(cells()).deep.equals([blank(7), blank(7), blank(7)])
    // Empty, the plan is off; the innings stay.
    expect(latest.enabled).equals(false)
    expect(latest.innings).equals(7)
  })

  it('puts a blue Help left of a red Clear above the sheet, with no Clear below it, and Help slides up the tab’s help', async function () {
    await mount()
    const row = byId('Plan help row')!
    const help = byId('Plan help')!
    const clear = byId('Plan clear')!
    expect(row.contains(help) && row.contains(clear)).equals(true)
    expect(help.getAttribute('aria-label')).equals('Plan help')
    expect(help.textContent).equals('Help')
    expect(clear.textContent).equals('Clear')
    expect(
      help.compareDocumentPosition(clear) & Node.DOCUMENT_POSITION_FOLLOWING
    ).not.equals(0)
    expect(
      row.compareDocumentPosition(byId('Plan sheet')!) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).not.equals(0)
    // One Clear: none under the sheet.
    expect(document.querySelectorAll('[data-testid="Plan clear"]')).has.length(
      1
    )
    const color = (node: HTMLElement): string =>
      getComputedStyle(node.querySelector('[dir="auto"]') ?? node).color
    expect(color(help)).not.equals(color(clear))
    const sheetText = (): HTMLElement | null =>
      document.querySelector<HTMLElement>('[data-testid="Help sheet text"]')
    expect(sheetText()).equals(null)
    await press(help)
    expect(sheetText()!.textContent).equals(
      'Tap and hold a player to drag them to a new batting order. Tap or hold an inning slot to set a player’s position.'
    )
    await press(
      document.querySelector<HTMLElement>('[aria-label="Dismiss sheet"]')
    )
    await sheetsGone()
    expect(sheetText()).equals(null)
  })

  it('draws an added inning’s number in red, and deletes that inning only once confirmed', async function () {
    const filled: GamePlan = {
      enabled: true,
      innings: 8,
      rows: LINEUP.map(player => ({
        player,
        cells: ['P', 'C', '1B', '2B', '3B', 'SS', 'LF', 'RF']
      }))
    }
    await mount({ plan: filled })
    const red = getComputedStyle(
      byId('Plan clear')!.querySelector('[dir="auto"]')!
    ).color
    const number = (inning: number): HTMLElement =>
      byId(`Plan inning ${inning}`)!
    // A plan opens with five innings: the sixth on is added.
    for (const inning of [1, 5]) {
      expect(number(inning).getAttribute('role'), `${inning}`).not.equals(
        'button'
      )
      expect(
        getComputedStyle(number(inning).querySelector('[dir="auto"]')!).color
      ).not.equals(red)
    }
    for (const inning of [6, 7, 8]) {
      expect(number(inning).getAttribute('role')).equals('button')
      expect(number(inning).getAttribute('aria-label')).equals(
        `Delete inning ${inning}`
      )
      expect(
        getComputedStyle(number(inning).querySelector('[dir="auto"]')!).color
      ).equals(red)
    }
    // Inning 1's number does nothing.
    await press(number(1))
    expect(document.querySelector('[aria-label="Delete inning 1?"]')).equals(
      null
    )
    await press(number(7))
    const sheet = document.querySelector<HTMLElement>(
      '[aria-label="Delete inning 7?"]'
    )!
    expect(sheet.textContent).includes('Delete inning 7?')
    // Red Delete first, the blue Cancel beneath it.
    const actions = (): HTMLElement[] => [
      ...document
        .querySelector('[aria-label="Delete inning 7?"]')!
        .querySelectorAll<HTMLElement>('[role="button"]')
    ]
    expect(actions().map(node => String(node.textContent))).deep.equals([
      'Delete',
      'Cancel'
    ])
    await press(actions().find(node => node.textContent === 'Cancel')!)
    await sheetsGone()
    expect(document.querySelector('[aria-label="Delete inning 7?"]')).equals(
      null
    )
    expect(latest.innings).equals(8)
    await press(number(7))
    await press(byId('Plan delete inning confirm'))
    await settle()
    // Inning 8 moves up to be inning 7.
    expect(latest.innings).equals(7)
    expect(cells()[0]).deep.equals(['P', 'C', '1B', '2B', '3B', 'SS', 'RF'])
    expect(byId('Plan inning 8')).equals(null)
    expect(latest.enabled).equals(true)
  })

  it('closes the picker, changing nothing, on a tap outside it on a phone and a click outside it on the web', async function () {
    await mount({ os: 'ios' })
    await press(byId('Plan cell 2-3'))
    expect(picker()).not.equals(null)
    await press(byId('Plan picker backdrop'))
    expect(picker()).equals(null)
    expect(cells()[1][2]).equals('')
    await act(async () => {
      root!.unmount()
    })
    root = undefined
    host!.remove()
    await mount()
    expect(byId('Plan picker backdrop')).equals(null)
    await press(cell(2, 3))
    expect(picker()).not.equals(null)
    // A press on another cell, or on the picker, keeps it.
    for (const inside of [cell(1, 1), picker()!]) {
      await act(async () => {
        inside.dispatchEvent(new window.Event('pointerdown', { bubbles: true }))
      })
      await settle()
      expect(picker()).not.equals(null)
    }
    await act(async () => {
      byId('Plan help row')!.dispatchEvent(
        new window.Event('pointerdown', { bubbles: true })
      )
    })
    await settle()
    expect(picker()).equals(null)
    expect(cells()[1][2]).equals('')
    // The click that follows a closing press, on a tab outside the sheet,
    // closes the picker only: the tab never sees it. A later click does.
    const tab = document.createElement('button')
    document.body.appendChild(tab)
    let clicked = 0
    tab.addEventListener('click', () => {
      clicked++
    })
    const clickTab = async (): Promise<MouseEvent> => {
      const click = new window.MouseEvent('click', {
        bubbles: true,
        cancelable: true
      })
      await act(async () => {
        tab.dispatchEvent(click)
      })
      return click
    }
    const pressTab = async (button: number): Promise<void> => {
      await act(async () => {
        tab.dispatchEvent(
          new window.MouseEvent('pointerdown', { bubbles: true, button })
        )
      })
      await settle()
    }
    try {
      // A right press outside closes the picker too, but no click follows
      // it, so the next real click is not stopped.
      await press(cell(2, 3))
      await pressTab(2)
      expect(picker()).equals(null)
      expect((await clickTab()).defaultPrevented).equals(false)
      expect(clicked).equals(1)
      clicked = 0
      await press(cell(2, 3))
      expect(picker()).not.equals(null)
      await pressTab(0)
      expect(picker()).equals(null)
      expect((await clickTab()).defaultPrevented).equals(true)
      expect(clicked).equals(0)
      expect((await clickTab()).defaultPrevented).equals(false)
      expect(clicked).equals(1)
      // Nor is a click stopped that comes long after its press, or lands
      // elsewhere.
      for (const late of [true, false]) {
        await press(cell(2, 3))
        await pressTab(0)
        if (late) {
          const now = Date.now
          Date.now = () => now() + 1001
          try {
            await clickTab()
          } finally {
            Date.now = now
          }
        } else
          await act(async () => {
            document.body.click()
          })
      }
      expect(clicked).equals(2)
    } finally {
      tab.remove()
    }
  })

  it('assigns on a phone by holding a picker position, whose enlarged box shows and follows the finger, and writes where it lets go', async function () {
    await mount({ os: 'ios' })
    const root = byId('Plan tab')!
    const responder = (): ViewProps => propsWith(root, 'onResponderMove')
    const enlarged = (): HTMLElement | null => byId('Plan pick enlarged')
    const hold = async (target: string): Promise<void> => {
      const props = propsWith(byId(`Plan pick ${target}`)!, 'onLongPress')
      await act(async () => {
        ;(props.onLongPress as (event: GestureResponderEvent) => void)(
          over('CF')
        )
      })
      await settle()
    }
    const letGo = async (target: string): Promise<void> => {
      const props = propsWith(byId(`Plan pick ${target}`)!, 'onPressOut')
      await act(async () => {
        ;(props.onPressOut as () => void)()
      })
      await settle()
    }
    // A plain tap shows no enlarged box.
    await press(byId('Plan cell 1-2'))
    placeTargets()
    expect(enlarged()).equals(null)
    // Held where it is and let go: written.
    await hold('CF')
    expect(enlarged()!.textContent).equals('CF')
    expect(getComputedStyle(enlarged()!).pointerEvents).equals('none')
    await letGo('CF')
    expect(cells()[0][1]).equals('CF')
    expect(picker()).equals(null)
    expect(enlarged()).equals(null)
    // Held on CF, then carried by the root down to LF: the box follows.
    await press(byId('Plan cell 2-2'))
    placeTargets()
    await hold('CF')
    await act(async () => {
      responder().onResponderGrant!(over('CF', 2))
    })
    await letGo('CF')
    // The first move measures the targets, the second finds LF under it.
    for (let move = 0; move < 2; move++) {
      await act(async () => {
        responder().onResponderMove!(over('LF'))
      })
      await settle()
    }
    expect(enlarged()!.textContent).equals('LF')
    await act(async () => {
      responder().onResponderRelease!(over('LF'))
    })
    await settle()
    expect(cells()[1][1]).equals('LF')
    expect(picker()).equals(null)
    expect(enlarged()).equals(null)
    // The cell's own position, held and let go, takes it off, as a tap on
    // it does.
    await press(byId('Plan cell 1-2'))
    placeTargets()
    await hold('CF')
    await letGo('CF')
    expect(cells()[0][1]).equals('')
    expect(picker()).equals(null)
  })

  it('gives the web’s keys back to the grid after a picker position is held and let go', async function () {
    await mount()
    await press(cell(1, 2))
    placeTargets()
    const target = byId('Plan pick CF')!
    await act(async () => {
      ;(
        propsWith(target, 'onLongPress').onLongPress as (
          event: GestureResponderEvent
        ) => void
      )(over('CF'))
    })
    await settle()
    await act(async () => {
      target.focus()
      ;(propsWith(target, 'onPressOut').onPressOut as () => void)()
    })
    await settle()
    expect(cells()[0][1]).equals('CF')
    expect(picker()).equals(null)
    expect(document.activeElement).equals(grid())
    // The next key reaches the highlighted cell.
    await key('s')
    expect(cells()[0][1]).equals('SS')
  })

  it('judges a final game that stopped short on the innings it played', async function () {
    const plan: GamePlan = {
      ...PLAN,
      rows: [
        { player: LINEUP[0], cells: ['', '', '', '', 'P', 'P'] },
        { player: LINEUP[1], cells: ['C', 'C', 'C', 'C', 'C', 'C'] },
        { player: LINEUP[2], cells: ['CF', 'CF', 'CF', 'CF', 'CF', 'CF'] }
      ]
    }
    const red = (): string[] =>
      [...document.querySelectorAll('[data-testid^="Plan warning red"]')].map(
        node => String(node.textContent)
      )
    await mount({
      plan,
      context: ruled(
        { defensivePlayingTime: true, measuredIn: 'outs' },
        { status: 'inProgress', playedInnings: 4 }
      )
    })
    expect(red()).deep.equals([])
    await act(async () => {
      root!.unmount()
    })
    root = undefined
    host!.remove()
    await mount({
      plan,
      context: ruled(
        { defensivePlayingTime: true, measuredIn: 'outs' },
        { status: 'final', playedInnings: 4 }
      )
    })
    expect(red()).deep.equals(['Cannot reach 6 defensive outs: Babe Ruth'])
  })
})

describe('the game plan picker’s place', function () {
  it('goes under the row it edits, else over it, else against the roomier edge', function () {
    const area = { areaTop: 40, areaBottom: 600, height: 262 }
    expect(planPickerTop({ ...area, rowTop: 80, rowBottom: 124 })).equals(128)
    expect(planPickerTop({ ...area, rowTop: 400, rowBottom: 444 })).equals(134)
    // Neither fits: the side with more room, kept inside the area.
    expect(
      planPickerTop({ ...area, areaBottom: 400, rowTop: 180, rowBottom: 224 })
    ).equals(138)
    expect(
      planPickerTop({ ...area, areaBottom: 400, rowTop: 220, rowBottom: 264 })
    ).equals(40)
  })
})

describe('the game plan tab, moving', function () {
  onSteadyClock()
  /** The rows' height in the window, and the names' order down it. */
  const ROW = 44
  const nameNodes = (): HTMLElement[] => [
    ...document.querySelectorAll<HTMLElement>('[data-testid^="Plan player "]')
  ]
  /** A batter's whole row in one pane, from a node in it. */
  const moving = (node: Element | null): HTMLElement => {
    let row: HTMLElement | undefined
    // The outermost: a name's own card, inside it, makes no move.
    for (let at = node as HTMLElement | null; at != null; at = at.parentElement)
      if (at.style.transform.includes('translateY')) row = at
    expect(row).not.equals(undefined)
    return row!
  }
  const translateOf = (node: HTMLElement): number =>
    Number(/translateY\((-?[\d.e-]+)(?:px)?\)/.exec(node.style.transform)![1])
  const offset = (node: Element | null): number => translateOf(moving(node))
  /** How far a batter's name and his innings stand from their place. */
  const offsets = (row: number): [number, number] => [
    offset(byId(`Plan player ${row}`)),
    offset(byId(`Plan cell ${row}-1`))
  ]
  let unplace: (() => void) | undefined
  /** Has the page stack the names' rows, each with its move drawn into it. */
  function laidOut(): void {
    const proto = window.HTMLElement.prototype
    Object.defineProperty(proto, 'getBoundingClientRect', {
      configurable: true,
      value(this: HTMLElement) {
        if (!this.style.transform.includes('translateY')) return box(0, 0, 0, 0)
        const at = nameNodes().findIndex(name => this.contains(name))
        return at < 0
          ? box(0, 0, 0, 0)
          : box(0, at * ROW + translateOf(this), 188, ROW)
      }
    })
    const parent = Object.getOwnPropertyDescriptor(proto, 'offsetParent')!
    const height = Object.getOwnPropertyDescriptor(proto, 'offsetHeight')!
    // What grows and shrinks is told a height to grow to.
    Object.defineProperty(proto, 'offsetParent', {
      configurable: true,
      get: () => document.body
    })
    Object.defineProperty(proto, 'offsetHeight', {
      configurable: true,
      get: () => ROW
    })
    unplace = () => {
      Reflect.deleteProperty(proto, 'getBoundingClientRect')
      Object.defineProperty(proto, 'offsetParent', parent)
      Object.defineProperty(proto, 'offsetHeight', height)
    }
  }
  afterEach(() => {
    unplace?.()
    unplace = undefined
  })
  const start = async (
    reduced: boolean,
    options: Parameters<typeof mount>[0] = {}
  ): Promise<void> => {
    preferMotion(reduced)
    await mount(options)
    await settle()
  }
  const change = async (next: Parameters<typeof redraw>[0]): Promise<void> => {
    await act(async () => {
      redraw(next)
    })
  }
  /** Watches every row to its rest: name and innings level throughout. */
  async function eases(from: number[]): Promise<void> {
    const read = (): Array<[number, number]> => [1, 2, 3].map(offsets)
    const first = read()
    // From where each stood, or a frame or two on from there.
    first.forEach(([name], at) => {
      expect(Math.sign(name)).equals(Math.sign(from[at]))
      expect(Math.abs(name)).at.most(Math.abs(from[at]))
    })
    let between = false
    for (let frame = 0; frame < 25; frame++) {
      for (const [name, innings] of read()) {
        expect(innings).equals(name)
        const far = Math.abs(name)
        if (
          far > 0.5 &&
          !from.some(each => Math.abs(far - Math.abs(each)) < 0.5)
        )
          between = true
      }
      await wait(16)
    }
    expect(between).equals(true)
    expect(read().flat().map(Math.abs)).deep.equals([0, 0, 0, 0, 0, 0])
  }
  const opacityOf = (node: Element): number => {
    let shown = 1
    for (
      let at: Element | null = node;
      at != null && at !== document.body;
      at = at.parentElement
    ) {
      const { opacity } = (at as HTMLElement).style
      if (opacity !== '') shown *= Number(opacity)
    }
    return shown
  }
  /** The box of a column that comes or goes, around its heading. */
  const columnBox = (node: Element | null): HTMLElement => node!.parentElement!

  it('eases a batter’s name and innings as one on a keyboard reorder, from outside, and both ways', async function () {
    laidOut()
    await start(false)
    const mays = document.querySelector<HTMLElement>(
      '[aria-label="Reorder Willie Mays"]'
    )!
    for (const name of ['Enter', 'ArrowUp', 'ArrowUp', 'Enter'])
      await act(async () => {
        mays.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: name, bubbles: true })
        )
      })
    // Mays comes up from third, past them both.
    expect(order).deep.equals([3, 1, 2])
    await eases([2 * ROW, -ROW, -ROW])
    // Dictation, Cancel and a redraw all hand the tab another order.
    await change({ ids: [2, 1, 3] })
    await eases([2 * ROW, 0, -2 * ROW])
    await change({ ids: [1, 3, 2] })
    await eases([ROW, ROW, -2 * ROW])
  })

  it('starts each row at its old place on a keyboard reorder and moves it once, whole', async function () {
    await start(false)
    const named = (): HTMLElement[] => [
      ...document.querySelectorAll<HTMLElement>('[data-roster-target^="plan-"]')
    ]
    unplace = stackCards(named, ROW)
    const mays = document.querySelector<HTMLElement>(
      '[aria-label="Reorder Willie Mays"]'
    )!
    for (const key of ['Enter', 'ArrowUp', 'ArrowUp', 'Enter'])
      act(() => {
        mays.dispatchEvent(
          new window.KeyboardEvent('keydown', { key, bubbles: true })
        )
      })
    expect(order).deep.equals([3, 1, 2])
    const from = [2 * ROW, -ROW, -ROW]
    let last = named().map(drawnFrom)
    expect(last, 'as the change is drawn').deep.equals(from)
    for (let frame = 0; frame < 30; frame++) {
      await wait(16)
      const now = named().map(drawnFrom)
      now.forEach((by, at) => {
        expect(Math.abs(by)).at.most(Math.abs(last[at]))
        if (by !== 0) expect(Math.sign(by)).equals(Math.sign(from[at]))
      })
      last = now
      // A name is half a row: raised alone, it would leave its innings beneath.
      expect(named().some(raised)).equals(false)
    }
    expect(last.map(Math.abs)).deep.equals([0, 0, 0])
  })

  it('draws a dropped row in its new place as the others ease, his innings back from dim', async function () {
    laidOut()
    await start(false)
    const drag = propsWith(byId('Plan player 1')!, 'onDropPlayer')
    await act(async () => {
      ;(drag.onDropPlayer as (id: number, edge: string) => void)(3, 'before')
    })
    expect(order).deep.equals([3, 1, 2])
    await eases([0, -ROW, -ROW])
  })

  it('dims a dragged row’s innings, and eases them back once it is dropped', async function () {
    laidOut()
    await start(false)
    const dim = (): number => opacityOf(byId('Plan cell 1-1')!)
    const name = byId('Plan player 1')!
    const pointer = async (type: string, y: number): Promise<void> => {
      const event = new window.MouseEvent(type, {
        bubbles: true,
        clientX: 20,
        clientY: y,
        button: 0
      })
      Object.defineProperties(event, {
        pointerType: { value: 'mouse' },
        pointerId: { value: 1 }
      })
      await act(async () => {
        name.dispatchEvent(event)
      })
    }
    expect(dim()).equals(1)
    await pointer('pointerdown', 10)
    await pointer('pointermove', 26)
    await wait(300)
    expect(dim()).closeTo(0.35, 0.001)
    await pointer('pointerup', 26)
    const back: number[] = []
    for (let frame = 0; frame < 25; frame++) {
      back.push(dim())
      await wait(16)
    }
    expect(back.some(each => each > 0.4 && each < 0.95)).equals(true)
    for (const [at, each] of back.slice(1).entries())
      expect(each).at.least(back[at])
    expect(dim()).equals(1)
  })

  it('fades a doubled position to red and back, on the web and on a phone', async function () {
    const doubled = (second: PlanCell): GamePlan => ({
      ...PLAN,
      enabled: true,
      rows: LINEUP.map((player, at) => ({
        player,
        cells: [at === 0 ? 'SS' : at === 1 ? second : '', ...blank(5)]
      }))
    })
    for (const os of ['web', 'ios']) {
      await start(false, { plan: doubled(''), os })
      const colors = (): string[] =>
        ([...cell(1, 1).children] as HTMLElement[]).map(
          layer =>
            getComputedStyle(layer.querySelector('[dir="auto"]') ?? layer).color
        )
      const [plain] = colors()
      await change({ plan: doubled('SS') })
      // The same words in red come as the plain ones go.
      const [came, went] = [...cell(1, 1).children] as HTMLElement[]
      expect([came, went].map(each => each.textContent)).deep.equals([
        'SS',
        'SS'
      ])
      const [red, old] = colors()
      expect(old).equals(plain)
      expect(red).not.equals(plain)
      await wait(50)
      for (const layer of [came, went])
        expect(Number(layer.style.opacity)).greaterThan(0).and.lessThan(1)
      await wait(300)
      expect(colors()).deep.equals([red])
      await change({ plan: doubled('') })
      expect(colors()).deep.equals([plain, red])
      await wait(300)
      expect(colors()).deep.equals([plain])
      await act(async () => {
        root?.unmount()
      })
      root = undefined
      host?.remove()
    }
  })

  it('grows “document failed” in and out', async function () {
    laidOut()
    let refuse = true
    const restore = [
      replaced(URL, 'createObjectURL', (): string => {
        if (refuse) throw new Error('No room')
        return 'blob:plan'
      }),
      replaced(URL, 'revokeObjectURL', () => undefined),
      replaced(window.HTMLAnchorElement.prototype, 'click', () => undefined)
    ]
    try {
      await start(false)
      await expectEases({
        find: () => byId('Plan document failed'),
        side: 'marginTop',
        gap: 12,
        show: async () => {
          await press(byId('Plan share'))
        },
        hide: async () => {
          refuse = false
          await press(byId('Plan share'))
        }
      })
    } finally {
      for (const back of restore) back()
    }
  })

  it('stops the rows where they belong as a press begins on a name, for a drag to measure', async function () {
    laidOut()
    await start(false)
    await change({ ids: [3, 1, 2] })
    expect(offsets(1)[0]).greaterThan(0)
    await act(async () => {
      byId('Plan player 1')!.dispatchEvent(
        new window.Event('pointerdown', { bubbles: true })
      )
    })
    expect(nameNodes().map(offset)).deep.equals([0, 0, 0])
    await wait(50)
    expect([1, 2, 3].flatMap(offsets)).deep.equals([0, 0, 0, 0, 0, 0])
  })

  it('brings and takes a batter in both panes at once, and cross-fades one who takes another’s place', async function () {
    laidOut()
    await start(false)
    const named = (name: string): Element[] =>
      [...document.querySelectorAll('[data-testid="ticker-text"]')].filter(
        node => node.getAttribute('aria-label') === name
      )
    const leavingCells = (name: string): Element[] => [
      ...document.querySelectorAll(
        `[aria-hidden="true"] [aria-label^="${name}, inning 1"]`
      )
    ]
    await change({ ids: [1, 2, 3, 4] })
    // Both panes start from nothing in the same commit.
    expect(opacityOf(byId('Plan player 4')!)).lessThan(1)
    expect(opacityOf(byId('Plan cell 4-1')!)).lessThan(1)
    await wait(400)
    expect(opacityOf(byId('Plan player 4')!)).equals(1)
    expect(opacityOf(byId('Plan cell 4-1')!)).equals(1)
    await change({ ids: [1, 2, 3] })
    expect(byId('Plan player 4')).equals(null)
    expect(byId('Plan cell 4-1')).equals(null)
    expect(named('Ted Williams #9')).has.length(1)
    expect(leavingCells('Ted Williams')).has.length(1)
    await wait(400)
    expect(named('Ted Williams #9')).has.length(0)
    expect(leavingCells('Ted Williams')).has.length(0)
    // Williams bats for Gehrig: one name goes as the other comes, there.
    await change({ ids: [1, 4, 3] })
    expect(byId('Plan player 2')!.textContent).equals('Ted Williams #9')
    const [gehrig] = named('Lou Gehrig #4')
    expect(gehrig.closest('[aria-hidden="true"]')).not.equals(null)
    expect(gehrig.closest('[data-roster-target^="plan-"]')).equals(null)
    expect(opacityOf(byId('Plan player 2')!)).lessThan(1)
    await wait(300)
    expect(named('Lou Gehrig #4')).has.length(0)
    expect(opacityOf(byId('Plan player 2')!)).equals(1)
  })

  it('cross-fades a cell’s changed value, and shows a typed letter at once', async function () {
    await start(false)
    await press(cell(1, 1))
    await key('c')
    // Typed: no layer of it is faded.
    expect(shown(1, 1)).equals('C')
    expect(cell(1, 1).querySelector('[aria-hidden="true"]')).equals(null)
    const plan = (value: PlanCell): GamePlan => ({
      ...PLAN,
      rows: PLAN.rows.map((row, at) =>
        at === 2 ? { ...row, cells: [value, ...blank(5)] } : row
      )
    })
    await change({ plan: plan('LF') })
    await wait(300)
    await change({ plan: plan('SS') })
    const [came, went] = [...cell(3, 1).children] as HTMLElement[]
    expect([came, went].map(node => node.textContent)).deep.equals(['SS', 'LF'])
    expect(went.getAttribute('aria-hidden')).equals('true')
    expect(getComputedStyle(went).pointerEvents).equals('none')
    // Both part-way at once, whichever frame of it a busy machine draws.
    const partWay = (): boolean =>
      [came, went].every(node => {
        const opacity = Number(node.style.opacity)
        return opacity > 0 && opacity < 1
      })
    for (let turn = 0; turn < 20 && !partWay(); turn++) await wait(5)
    expect(partWay()).equals(true)
    await wait(300)
    expect(shown(3, 1)).equals('SS')
    expect(Number(came.style.opacity)).equals(1)
    // Emptied, the old value alone fades, and nothing fades for the next.
    await change({ plan: plan('') })
    const [empty, gone] = [...cell(3, 1).children] as HTMLElement[]
    expect([empty, gone].map(node => node.textContent)).deep.equals(['', 'SS'])
    expect(empty.style.opacity).equals('')
    expect(gone.getAttribute('aria-hidden')).equals('true')
    await wait(300)
    await change({ plan: plan('LF') })
    expect([...cell(3, 1).children].map(node => node.textContent)).deep.equals([
      'LF'
    ])
  })

  it('eases a cell’s highlight and refusal on and off', async function () {
    await start(false)
    const fill = (): string => cell(2, 2).style.backgroundColor
    const outline = (): string => getComputedStyle(cell(2, 2)).borderTopColor
    const off = [fill(), outline()]
    await act(async () => {
      cell(2, 2).click()
    })
    await wait(60)
    const midway = [fill(), outline()]
    await wait(300)
    const on = [fill(), outline()]
    for (const at of [0, 1]) {
      expect(midway[at]).not.equals(off[at])
      expect(midway[at]).not.equals(on[at])
    }
    // What is no position is refused in red, for a moment.
    await clipboard('paste', 'X')
    await wait(200)
    expect(outline()).not.equals(on[1])
    await wait(PLAN_REFUSAL_MS)
    await wait(200)
    expect(outline()).equals(on[1])
    await act(async () => {
      cell(1, 1).click()
    })
    await wait(300)
    expect([fill(), outline()]).deep.equals(off)
  })

  it('eases an added inning’s column, and the one deleted from its own place, and the last ones on Cancel', async function () {
    await start(false, {
      plan: {
        ...PLAN,
        innings: 7,
        rows: PLAN.rows.map(row => ({
          ...row,
          cells: ['P', 'C', '1B', '2B', '3B', 'SS', 'LF']
        }))
      }
    })
    const saved = latest
    await act(async () => {
      byId('Plan add inning')!.click()
    })
    const boxes = (): HTMLElement[] =>
      [byId('Plan inning 8'), cell(1, 8).parentElement].map(columnBox)
    for (const node of boxes())
      expect(parseFloat(node.style.width)).lessThan(PLAN_COLUMN_WIDTH / 2)
    await wait(100)
    const [heading, below] = boxes().map(node => parseFloat(node.style.width))
    expect(heading).equals(below)
    expect(heading).greaterThan(0)
    expect(heading).lessThan(PLAN_COLUMN_WIDTH)
    await wait(300)
    for (const node of boxes()) expect(node.style.width).equals('auto')
    // Delete the sixth: its own column closes, and the seventh is the sixth.
    await press(byId('Plan inning 6'))
    await act(async () => {
      byId('Plan delete inning confirm')!.click()
    })
    // The question leaves as it was: nothing is waited for.
    expect(byId('Plan delete inning confirm')?.textContent).equals('Delete')
    await wait(60)
    const going = (): HTMLElement[] =>
      ([...grid().firstElementChild!.children] as HTMLElement[]).filter(
        node => node.getAttribute('aria-hidden') === 'true'
      )
    expect(going().map(node => node.textContent)).deep.equals(['6'])
    expect(going()[0].nextElementSibling!.textContent).includes('6')
    expect(parseFloat(going()[0].style.width)).lessThan(PLAN_COLUMN_WIDTH)
    expect(getComputedStyle(going()[0]).pointerEvents).equals('none')
    expect(shown(1, 6)).equals('LF')
    await wait(400)
    expect(going()).has.length(0)
    // Cancel puts back a plan with fewer: the last ones close.
    await change({
      plan: {
        ...saved,
        innings: 5,
        rows: saved.rows.map(row => ({ ...row, cells: row.cells.slice(0, 5) }))
      }
    })
    expect(going().map(node => node.textContent)).deep.equals(['6', '7'])
    await wait(400)
    expect(going()).has.length(0)
    expect(latest.innings).equals(5)
  })

  it('takes the + away at the most innings and brings it back, its column with it', async function () {
    const long = (innings: number): GamePlan => ({
      ...PLAN,
      innings,
      rows: LINEUP.map(player => ({ player, cells: blank(innings) }))
    })
    await start(false, { plan: long(11) })
    const plus = (): HTMLElement =>
      document.querySelector<HTMLElement>('[aria-label="Add inning"]')!
    await act(async () => {
      byId('Plan add inning')!.click()
    })
    expect(byId('Plan add inning')).equals(null)
    await wait(60)
    expect(plus().textContent).includes('+')
    expect(columnBox(plus()).getAttribute('aria-hidden')).equals('true')
    await wait(400)
    expect(grid().firstElementChild!.textContent).not.includes('+')
    await change({ plan: long(11) })
    expect(parseFloat(columnBox(byId('Plan add inning')).style.width)).lessThan(
      PLAN_COLUMN_WIDTH / 2
    )
    await wait(400)
    expect(columnBox(byId('Plan add inning')).style.width).equals('auto')
  })

  it('brings and takes each error and warning in a Reveal of its own, inside its list’s', async function () {
    laidOut()
    const error = (value: PlanCell, second: PlanCell = ''): GamePlan => ({
      ...PLAN,
      enabled: true,
      rows: LINEUP.map((player, at) => ({
        player,
        cells: [at === 0 ? value : '', at === 1 ? second : '', ...blank(4)]
      }))
    })
    await start(false, { context: ruled({}) })
    expect(byId('Plan position errors')).equals(null)
    await change({ plan: error('P') })
    const list = byId('Plan position errors')!
    // The list carries the tab's gap, taken back while it is closed.
    expect(list.parentElement!.style.paddingTop).equals('12px')
    expect(list.parentElement!.parentElement!.style.marginTop).equals('-12px')
    await wait(400)
    await change({ plan: error('P', 'C') })
    const second = byId('Plan position missing 2')!
    let line: HTMLElement = second
    while (line.parentElement !== list) line = line.parentElement!
    expect((line.firstElementChild as HTMLElement).style.paddingBottom).equals(
      '6px'
    )
    expect(opacityOf(second)).lessThan(1)
    await wait(400)
    expect(opacityOf(second)).equals(1)
    // Other words for an inning fade in over the old, on the same line.
    const words = second.textContent
    const lines = list.childElementCount
    await change({ plan: error('P', 'SS') })
    expect(list.childElementCount).equals(lines)
    expect(line.contains(byId('Plan position missing 2'))).equals(true)
    expect(byId('Plan position missing 2')!.textContent).not.equals(words)
    expect(list.textContent).includes(words)
    await wait(400)
    expect(list.textContent).not.includes(words)
    await change({ plan: PLAN })
    expect(list.isConnected).equals(true)
    await wait(400)
    expect(byId('Plan position errors')).equals(null)
    expect(byId('Plan warnings')!.textContent).equals(
      'No playing-time warnings.'
    )
  })

  it('sends the picker back to its cell as another’s comes, the one leaving taking no taps', async function () {
    await start(false, { os: 'ios' })
    await press(byId('Plan cell 1-1'))
    await wait(250)
    const first = picker()!
    expect(first.style.transform).equals('scale(1)')
    await act(async () => {
      byId('Plan cell 2-3')!.click()
    })
    expect(picker()).not.equals(first)
    expect(first.isConnected).equals(true)
    expect(getComputedStyle(first.parentElement!).pointerEvents).equals('none')
    const pressed = first.querySelector<HTMLElement>('[role="button"]')!
    await act(async () => {
      pressed.click()
    })
    expect(picker()!.textContent).includes('Lou Gehrig #4 (Inn 3)')
    expect(first.style.transformOrigin).not.equals(
      picker()!.style.transformOrigin
    )
    await wait(300)
    expect(first.isConnected).equals(false)
    // Closing it takes its backdrop at once.
    const second = picker()!
    await act(async () => {
      byId('Plan picker backdrop')!.click()
    })
    expect(byId('Plan picker backdrop')).equals(null)
    expect(second.isConnected).equals(true)
    await wait(300)
    expect(second.isConnected).equals(false)
  })

  it('keeps its help and its confirmation drawn, taking no taps, until they are gone', async function () {
    await start(false)
    const modal = (): HTMLElement | null =>
      document.querySelector<HTMLElement>('[aria-modal="true"]')
    const closes = async (dismiss: string): Promise<void> => {
      await press(
        document.querySelector<HTMLElement>(`[aria-label="${dismiss}"]`)
      )
      expect(modal()).not.equals(null)
      let untouched = false
      for (
        let at: HTMLElement | null = modal();
        at != null;
        at = at.parentElement
      )
        if (getComputedStyle(at).pointerEvents === 'none') untouched = true
      expect(untouched).equals(true)
      await sheetsGone()
      expect(modal()).equals(null)
    }
    await press(byId('Plan help'))
    await closes('Dismiss sheet')
    await press(byId('Plan clear'))
    await closes('Cancel confirmation')
  })
})
