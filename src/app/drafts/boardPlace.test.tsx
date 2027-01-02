import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { useInsertionEffect } from 'react'
import { Platform } from 'react-native'

import { mount, redraw, settle, unmount } from '../../test/gameFormDom'
import { onSteadyClock } from '../../test/steadyClock'
import { ENTER_MS, STALL_MS } from '../components/stateMotion'
import type { RosterPageScroll } from '../scoring/RosterDragContext'
import { BoardPlace, type PlacedBoard } from './boardPlace'

/** The page's top edge in the window, under the header. */
const EDGE = 56
const HOLD_MS = ENTER_MS + STALL_MS

/** Where a block begins and ends in the page, whatever its offset. */
type Span = [from: number, to: number]

let scroller: HTMLElement
let content: HTMLElement
let blocks: Map<string, { node: HTMLElement; span: Span }>
let observers: Array<{ tell: () => void; live: boolean }>

const inWindow = ([from, to]: Span): DOMRect =>
  ({
    top: EDGE + from - scroller.scrollTop,
    bottom: EDGE + to - scroller.scrollTop,
    height: to - from
  }) as unknown as DOMRect

/** What a block is drawn inside of. */
const holderOf = (id: string): string | undefined =>
  id.startsWith('draft-pool-row-') || id === 'draft-pool-available-rows'
    ? 'draft-pool-table'
    : id === 'pills'
      ? 'draft-pick-history'
      : id === 'draft-turn-block' || id === 'draft-commands'
        ? 'draft-started-block'
        : undefined

/** Draws the page's blocks: a pool row in its table, the pills in the history. */
function place(spans: Record<string, Span>): void {
  scroller.replaceChildren()
  content = document.createElement('div')
  content.getBoundingClientRect = () => inWindow([0, 3000])
  scroller.append(content)
  blocks = new Map()
  for (const [id, span] of Object.entries(spans)) {
    const node = document.createElement('div')
    if (id === 'pills') node.setAttribute('role', 'tablist')
    else node.setAttribute('data-testid', id)
    const block = { node, span: [...span] as Span }
    node.getBoundingClientRect = () => inWindow(block.span)
    const holder = blocks.get(holderOf(id) ?? '')?.node ?? content
    holder.append(node)
    blocks.set(id, block)
  }
}

/** Tells the page's observers that something on it has changed its height. */
function resized(): void {
  for (const { tell, live } of observers) if (live) tell()
}

/** A block is now `by` px further down the page. */
function push(id: string, by: number): void {
  const block = blocks.get(id)!
  block.span = [block.span[0] + by, block.span[1] + by]
  resized()
}

/** A block has closed, or opened, to `height` px; what is below it moves with it. */
function resize(id: string, height: number): void {
  const { span } = blocks.get(id)!
  const [from, to] = span
  const by = from + height - to
  for (const [other, block] of blocks)
    if (other !== id && block.span[0] >= to)
      block.span = [block.span[0] + by, block.span[1] + by]
  span[1] += by
  resized()
}

/** The row of a player who goes is drawn anew as it starts to close. */
function drawnAnew(id: string): void {
  const block = blocks.get(id)!
  const node = block.node.cloneNode() as HTMLElement
  node.getBoundingClientRect = () => inWindow(block.span)
  block.node.replaceWith(node)
  block.node = node
}

/** A started draft's board with these players picked, one of them undone. */
const boardOf = (
  version: number,
  picked: string[] = [],
  unavailablePlayerIds?: string[]
): PlacedBoard => ({
  version,
  unavailablePlayerIds,
  picks: [...picked, 'undone'].map(playerId => ({
    id: 'pick-' + playerId,
    turn: 1,
    teamId: 'hawks',
    playerId,
    actorId: 'ada',
    proxy: false,
    at: '2027-03-01T00:00:00.000Z',
    undoneAt: playerId === 'undone' ? '2027-03-01T00:01:00.000Z' : null,
    undoneBy: null
  }))
})

/** Tells `target` of an event of the person's, with what it says of itself. */
function tell(type: string, target: EventTarget, says: object = {}): void {
  target.dispatchEvent(
    Object.assign(new window.Event(type, { bubbles: true }), says)
  )
}

/** Presses `key` on the page. */
function press(key: string, on: EventTarget = document): void {
  tell('keydown', on, { key })
}

/** What the commit of a board changes after `BoardPlace`, which comes first. */
function Commits({ now }: { now: (() => void) | undefined }): null {
  useInsertionEffect(() => now?.(), [now])
  return null
}

function Board({
  version,
  board = version === undefined ? undefined : boardOf(version),
  children
}: {
  version?: number
  board?: PlacedBoard
  children?: React.ReactNode
}): React.ReactElement {
  const page = {
    scrollProps: { ref: { current: { getScrollableNode: () => scroller } } }
  } as unknown as RosterPageScroll
  return (
    <>
      <BoardPlace page={page} board={board} />
      {children}
    </>
  )
}

describe('where a draft page stands as its board changes', function () {
  onSteadyClock()
  const real = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver')
  const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
  beforeEach(function () {
    observers = []
    scroller = document.createElement('div')
    scroller.getBoundingClientRect = () =>
      ({ top: EDGE, bottom: 800 }) as unknown as DOMRect
    Object.defineProperty(scroller, 'scrollHeight', { value: 3000 })
    Object.defineProperty(scroller, 'clientHeight', { value: 744 })
    document.body.append(scroller)
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      value: class {
        private readonly mine: { tell: () => void; live: boolean }
        constructor(tell: () => void) {
          this.mine = { tell, live: true }
          observers.push(this.mine)
        }

        observe(): void {}

        disconnect(): void {
          this.mine.live = false
        }
      }
    })
  })
  afterEach(async function () {
    await unmount()
    scroller.remove()
    Object.defineProperty(Platform, 'OS', os)
    if (real == null) Reflect.deleteProperty(globalThis, 'ResizeObserver')
    else Object.defineProperty(globalThis, 'ResizeObserver', real)
  })
  /** Whether the browser is told to leave the page where it is. */
  const held = (): boolean => content.style.overflowAnchor === 'none'
  /** The page's own blocks, the pool under them and the settings last. */
  const BOARD: Record<string, Span> = {
    'draft-advisory': [20, 90],
    'draft-started-block': [100, 300],
    'draft-turn-block': [100, 240],
    'draft-commands': [250, 300],
    'draft-your-turn-motion': [300, 400],
    'draft-pool-table': [600, 900],
    'draft-pool-row-1': [640, 700],
    'draft-pool-row-2': [700, 760],
    'draft-pick-history': [920, 1280],
    pills: [950, 1000],
    'draft-settings': [1300, 1800]
  }
  const change = async (
    offset: number,
    before = boardOf(1),
    after = boardOf(2),
    commits?: () => void
  ): Promise<void> => {
    place(BOARD)
    scroller.scrollTop = offset
    await mount(
      <Board board={before}>
        <Commits now={undefined} />
      </Board>
    )
    expect(held()).eq(false)
    await redraw(
      <Board board={after}>
        <Commits now={commits} />
      </Board>
    )
    expect(held()).eq(true)
    // The page itself is not told: the browser would go back to what it kept.
    expect(scroller.style.overflowAnchor).eq('')
  }

  for (const [what, offset] of [
    ['the commands', 280],
    ['the your-turn card', 390]
  ] as Array<[string, number]>)
    it(`keeps its offset with ${what} at the top edge`, async function () {
      await change(offset)
      push('draft-pool-table', -80)
      expect(scroller.scrollTop).eq(offset)
      await settle(HOLD_MS + 50)
      expect(held()).eq(false)
    })

  for (const shows of [3, 20, 40, 60])
    it(`moves what is below the your-turn card by the ${shows} px of it that show as it goes`, async function () {
      const offset = 400 - shows
      await change(offset)
      const table = blocks.get('draft-pool-table')!.node
      const at = (): number => table.getBoundingClientRect().top
      const from = at()
      const went: number[] = []
      for (const height of [75, 50, 25, 0]) {
        resize('draft-your-turn-motion', height)
        went.push(Math.round((from - at()) * 1000) / 1000)
      }
      expect(went).deep.eq([0.25, 0.5, 0.75, 1].map(part => part * shows))
      expect(scroller.scrollTop).closeTo(offset - (100 - shows), 0.001)
    })

  it('keeps its offset as the whole card goes, and as it comes back in sight', async function () {
    await change(280)
    resize('draft-your-turn-motion', 0)
    expect(scroller.scrollTop).eq(280)
    await redraw(<Board version={3} />)
    resize('draft-your-turn-motion', 100)
    expect(scroller.scrollTop).eq(280)
  })

  for (const [what, offset] of [
    ['the turn', 200],
    ['the commands', 280],
    ['the card', 360],
    ['the pool’s first row', 650],
    ['the history’s rows', 1010]
  ] as Array<[string, number]>)
    it(`moves nothing on the screen for a notice past the edge: ${what} at the top edge`, async function () {
      await change(offset)
      resize('draft-advisory', 0)
      expect(scroller.scrollTop).eq(offset - 70)
      resize('draft-advisory', 110)
      expect(scroller.scrollTop).eq(offset + 40)
    })

  it('keeps its offset at its top, where a notice opens in sight', async function () {
    await change(10)
    resize('draft-advisory', 110)
    expect(scroller.scrollTop).eq(10)
  })

  it('moves nothing by what the commit itself puts past the edge', async function () {
    await change(1010, boardOf(1, ['old']), boardOf(2, ['old', '1']), () => {
      // Of many picks read at once, those past the tenth come at full height.
      blocks.get('draft-settings')!.span = [1620, 2120]
    })
    resized()
    expect(scroller.scrollTop).eq(1330)
    expect(observers.map(one => one.live)).deep.eq([true])
  })

  it('passes over a pool row nobody sees, in a list that has yet to open', async function () {
    await change(905, boardOf(1, ['1']), boardOf(2), () => {
      const node = document.createElement('div')
      node.setAttribute('data-testid', 'draft-pool-row-far')
      node.getBoundingClientRect = () => inWindow([880, 2400])
      blocks.get('draft-pool-table')!.node.append(node)
    })
    // The list opens over what is on the screen.
    push('draft-settings', 1500)
    expect(scroller.scrollTop).eq(2405)
  })

  it('passes over one whose box goes on below the list that clips it', async function () {
    place({ ...BOARD, 'draft-pool-row-3': [905, 980] })
    scroller.scrollTop = 890
    await mount(<Board version={1} />)
    await redraw(<Board version={2} />)
    push('draft-settings', 300)
    expect(scroller.scrollTop).eq(1190)
  })

  for (const [what, offset, still] of [
    ['the pool’s table, under Sort’s row,', 400, 'draft-pool-table'],
    ['the table with its first row at the edge', 640, 'draft-pool-table'],
    ['the first row on the screen', 650, 'draft-pool-row-1'],
    ['the next one once that is past the edge', 700, 'draft-pool-row-2'],
    [
      'what is under the picks with the last row past the edge',
      800,
      'draft-settings'
    ],
    ['what is under the picks with no history there', 900, 'draft-settings']
  ] as Array<[string, number, string]>)
    it(`keeps ${what} in place`, async function () {
      await change(offset)
      push(still, 44)
      expect(scroller.scrollTop).eq(offset + 44)
      await settle(HOLD_MS + 50)
      expect(held()).eq(false)
      push(still, 44)
      expect(scroller.scrollTop).eq(offset + 44)
    })

  const ONE = boardOf(1, ['old'])
  const TWO = boardOf(2, ['old', '1'])
  for (const [what, offset, before, after, still] of [
    ['its heading in view, for a pick', 905, ONE, TWO, 'draft-pick-history'],
    [
      'its pills across the edge, for a pick',
      975,
      ONE,
      TWO,
      'draft-pick-history'
    ],
    [
      'its heading in view, for an undo',
      905,
      boardOf(1, ['old', '1']),
      boardOf(2, ['old']),
      'draft-pick-history'
    ],
    ['only its rows in view', 1010, ONE, TWO, 'draft-settings'],
    [
      'the first pick opening it',
      905,
      boardOf(1),
      boardOf(2, ['1']),
      'draft-settings'
    ],
    [
      'the only pick undone closing it',
      905,
      boardOf(1, ['1']),
      boardOf(2),
      'draft-settings'
    ]
  ] as Array<[string, number, PlacedBoard, PlacedBoard, string]>)
    it(`with the pool past the edge keeps the ${still === 'draft-settings' ? 'settings' : 'history'} in place: ${what}`, async function () {
      await change(offset, before, after)
      // What is above it closes and what is below it moves on its own.
      for (const id of ['draft-pick-history', 'draft-settings'])
        push(id, id === still ? -64 : 30)
      expect(scroller.scrollTop).eq(offset - 64)
    })

  for (const [what, offset, before, after, goes, still] of [
    ['a picked player’s', 650, ONE, TWO, '1', 'draft-pool-row-2'],
    [
      'an undone pick’s',
      650,
      boardOf(1, ['old', '1']),
      boardOf(2, ['old']),
      '1',
      'draft-pool-row-2'
    ],
    [
      'an unavailable player’s',
      650,
      boardOf(1),
      boardOf(2, [], ['1']),
      '1',
      'draft-pool-row-2'
    ],
    [
      'the last one’s, so the history',
      700,
      ONE,
      boardOf(2, ['old', '2']),
      '2',
      'draft-pick-history'
    ]
  ] as Array<[string, number, PlacedBoard, PlacedBoard, string, string]>)
    it(`keeps what stays in place, not the first row on the screen: ${what}`, async function () {
      await change(offset, before, after)
      drawnAnew('draft-pool-row-' + goes)
      push(still, -150)
      expect(scroller.scrollTop).eq(offset - 150)
      expect(observers.map(one => one.live)).deep.eq([true])
    })

  it('does not take a row for one that stays while it still closes from the change before', async function () {
    await change(650, ONE, TWO)
    await settle(90)
    await redraw(<Board board={boardOf(3, ['old', '1', 'far'])} />)
    drawnAnew('draft-pool-row-1')
    push('draft-pool-row-2', -40)
    expect(scroller.scrollTop).eq(610)
    // Once that has ended, a row that came back is there to stay.
    await settle(HOLD_MS + 50)
    scroller.scrollTop = 650
    await redraw(<Board board={boardOf(4, ['old', '1'])} />)
    push('draft-pool-row-1', 44)
    expect(scroller.scrollTop).eq(694)
  })

  it('keeps an empty pool’s table in place', async function () {
    place({ 'draft-pool-table': [600, 900] })
    scroller.scrollTop = 650
    await mount(<Board version={1} />)
    await redraw(<Board version={2} />)
    push('draft-pool-table', -30)
    expect(scroller.scrollTop).eq(620)
  })

  it('tells the browser before a view after it leaves, which reads where it stands', async function () {
    place(BOARD)
    scroller.scrollTop = 650
    const seen: boolean[] = []
    const leaves = (): (() => void) => () => {
      seen.push(held())
    }
    await mount(
      <Board version={1}>
        <div>
          <i ref={leaves} />
        </div>
      </Board>
    )
    await redraw(
      <Board version={2}>
        <div />
      </Board>
    )
    expect(seen).deep.eq([true])
  })

  it('only keeps the browser from moving a page with nothing under the picks', async function () {
    place({ 'draft-pool-table': [0, 500] })
    scroller.scrollTop = 600
    await mount(<Board version={1} />)
    await redraw(<Board version={2} />)
    expect(held()).eq(true)
    expect(observers).deep.eq([])
  })

  it('gives way to a scroll of the person’s own, and does not take it back', async function () {
    await change(1000)
    // A key's or a flick's, under way as the board changed.
    scroller.scrollTop = 960
    push('draft-settings', 64)
    expect(scroller.scrollTop).eq(960)
    expect(observers.map(one => one.live)).deep.eq([false])
    // The browser is still told to leave it, until the change has eased.
    expect(held()).eq(true)
    await settle(HOLD_MS + 50)
    expect(held()).eq(false)
  })

  for (const [what, offset, id] of [
    [
      'the table, with the words of an empty one under',
      630,
      'draft-pool-table'
    ],
    ['the history, with those words across', 660, 'draft-pick-history']
  ] as Array<[string, number, string]>)
    it(`keeps ${what} the top edge, as its player comes back`, async function () {
      place({
        'draft-pool-table': [600, 700],
        'draft-pool-available-rows': [640, 700],
        'draft-pick-history': [720, 1080],
        pills: [750, 800],
        'draft-settings': [1100, 1600]
      })
      scroller.scrollTop = offset
      await mount(<Board board={boardOf(1, ['old', '1'])} />)
      await redraw(<Board board={boardOf(2, ['old'])} />)
      push(id, 52)
      expect(scroller.scrollTop).eq(offset + 52)
    })

  /** Whether the page still keeps a row in place once `act` has been told. */
  const keepsAfter = async (
    act: (row: HTMLElement) => void
  ): Promise<boolean> => {
    await change(700)
    act(blocks.get('draft-pool-row-2')!.node)
    push('draft-pool-row-2', -40)
    const kept = scroller.scrollTop === 660
    expect(observers.map(one => one.live)).deep.eq([kept])
    await unmount()
    observers = []
    return kept
  }
  const field = (row: HTMLElement): HTMLElement => {
    const input = document.createElement('input')
    row.append(input)
    return input
  }
  const touch = (x: number, y: number): object => ({
    touches: [{ clientX: x, clientY: y }]
  })

  for (const [what, act] of [
    [
      'a press',
      row => {
        tell('pointerdown', row)
      }
    ],
    [
      'a tap',
      row => {
        tell('touchstart', row, touch(40, 300))
      }
    ],
    [
      'a finger across the table',
      row => {
        tell('touchstart', row, touch(40, 300))
        tell('touchmove', row, touch(10, 302))
      }
    ],
    [
      'a wheel across the table',
      row => {
        tell('wheel', row, { deltaX: 30, deltaY: 0 })
      }
    ],
    [
      'a letter',
      () => {
        press('a')
      }
    ],
    ...[' ', 'ArrowDown', 'ArrowUp', 'Home', 'End'].map(
      (key): [string, (row: HTMLElement) => void] => [
        `“${key}” typed in a field`,
        row => {
          press(key, field(row))
        }
      ]
    ),
    [
      'a space that presses a button',
      row => {
        row.setAttribute('role', 'button')
        press(' ', row)
      }
    ]
  ] as Array<[string, (row: HTMLElement) => void]>)
    it(`goes on through what scrolls nothing: ${what}`, async function () {
      expect(await keepsAfter(act)).eq(true)
    })

  for (const [what, act] of [
    [
      'a key',
      () => {
        press('PageUp')
      }
    ],
    [
      'a space',
      row => {
        press(' ', row)
      }
    ],
    [
      'Page Down in a field',
      row => {
        press('PageDown', field(row))
      }
    ],
    [
      'a wheel',
      row => {
        tell('wheel', row, { deltaX: 0, deltaY: 30 })
      }
    ],
    [
      'a finger up the page',
      row => {
        tell('touchstart', row, touch(40, 300))
        tell('touchmove', row, touch(38, 280))
      }
    ],
    [
      'a finger on it since before the change',
      row => {
        tell('touchmove', row, touch(40, 300))
        tell('touchmove', row, touch(40, 290))
      }
    ],
    [
      'the page’s scrollbar',
      () => {
        tell('pointerdown', scroller)
      }
    ]
  ] as Array<[string, (row: HTMLElement) => void]>)
    it(`gives way to what scrolls, before the page has moved: ${what}`, async function () {
      expect(await keepsAfter(act)).eq(false)
    })

  it('starts anew for a change made while it holds, and lets go with the page', async function () {
    await change(1000)
    await settle(HOLD_MS - 400)
    await redraw(<Board version={3} />)
    expect(observers.map(one => one.live)).deep.eq([false, true])
    await settle(600)
    expect(held()).eq(true)
    await unmount()
    expect(held()).eq(false)
    expect(observers.map(one => one.live)).deep.eq([false, false])
  })

  it('does nothing for a draft that starts, for the same board, or on a phone', async function () {
    place(BOARD)
    await mount(<Board />)
    await redraw(<Board version={1} />)
    await redraw(<Board version={1} />)
    expect(held()).eq(false)
    Object.defineProperty(Platform, 'OS', { ...os, value: 'ios' })
    await redraw(<Board version={2} />)
    expect(held()).eq(false)
  })
})
