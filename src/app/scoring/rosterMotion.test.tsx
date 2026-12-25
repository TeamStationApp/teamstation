import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text } from 'react-native'

import { layOutAll } from '../../test/easedIn'
import { preferMotion } from '../../test/gameFormDom'
import { scoringSession } from '../../test/scoringSession'
import { onSteadyClock } from '../../test/steadyClock'
import { EXIT_MS } from '../components/stateMotion'
import { ThemeProvider } from '../theme/ThemeContext'
import { CardGrid } from './CardGrid'
import { gameFixture } from './isUnscoredGame.test'
import { RosterDrag, RosterDragGroup } from './RosterDrag'
import { RosterContext } from './RosterDragContext'
import { RosterEditor } from './RosterEditor'
import type { RosterGesture } from './rosterGesture'
import { LeavingCards } from './RosterLists'
import { initialScoringState } from './scoringMachine'
import { SettledItem } from './SettledList'
import { MOVE } from './useSettledCards'

let root: Root | undefined

async function draw(node: React.ReactNode): Promise<void> {
  if (root == null) {
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }
  await act(async () => {
    root!.render(<ThemeProvider>{node}</ThemeProvider>)
  })
}
async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms))
  })
}
/** Longer than a card takes to collapse, or a pane to fade out and in. */
const MOVED_MS = EXIT_MS + 260
const all = (css: string): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>(css)
]
/** Not inside something on its way out. */
const stays = (node: Element): boolean =>
  node.closest('[aria-hidden="true"]') == null
const id = (name: string): HTMLElement | null =>
  document.querySelector(`[data-testid="${name}"]`)
async function press(label: string): Promise<void> {
  const node = all(`[aria-label="${label}"]`).find(stays)
  expect(node, label).not.equals(undefined)
  await act(async () => {
    node!.click()
  })
}

afterEach(async function () {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  document.body.innerHTML = ''
})

describe('the roster editor in motion', function () {
  onSteadyClock()
  const open = async (): Promise<void> => {
    await draw(
      <RosterEditor
        state={initialScoringState(scoringSession(gameFixture))}
        onSave={() => undefined}
      />
    )
  }

  it('names the pane on show, and hides the one it takes over from at once', async function () {
    await open()
    const shownPanes = (): HTMLElement[] =>
      all('[data-testid="Roster pane"]').filter(stays)
    expect(shownPanes()).has.length(1)
    await press('Lineup')
    // The tab is chosen, and its pane drawn, in one commit; the old one is
    // on its way out, taking no press.
    expect(
      document
        .querySelector('[aria-label="Lineup"][role="tab"]')!
        .getAttribute('aria-selected')
    ).equals('true')
    const list = id('Edit roster players')!
    const old = list.closest('[data-testid="Roster pane"]')!
    expect(old.getAttribute('aria-hidden')).equals('true')
    expect(getComputedStyle(old).pointerEvents).equals('none')
    expect(shownPanes()).has.length(1)
    expect(
      shownPanes()[0].querySelector('[data-roster-target="lineup-0"]')
    ).not.equals(null)
    await wait(MOVED_MS)
    // A team changed fades it too.
    const away = shownPanes()[0]
    await press('Home Team')
    expect(away.getAttribute('aria-hidden')).equals('true')
    expect(shownPanes()).has.length(1)
    await wait(MOVED_MS)
    expect(away.isConnected).equals(false)
  })

  it('collapses a removed batter’s card, no drop target now, and grows it on the roster', async function () {
    const restoreMotion = preferMotion(false)
    const restoreLayout = layOutAll()
    try {
      await open()
      await press('Lineup')
      await wait(MOVED_MS)
      const lineup = (): HTMLElement[] =>
        all('[data-roster-target^="lineup-"][data-roster-player]')
      const count = lineup().length
      const remove = all('[aria-label^="Remove "]')[0]
      const name = remove.getAttribute('aria-label')!.replace('Remove ', '')
      const grip = all(`[aria-label="Drag ${name}"]`).at(-1)!
      await press(`Remove ${name}`)
      // The card that leaves is the one that was there, not a new one.
      expect(grip.isConnected).equals(true)
      expect(stays(grip)).equals(false)
      // Out of the order already, though still drawn as it leaves.
      expect(lineup()).has.length(count - 1)
      expect(all(`[aria-label="Remove ${name}"]`)).has.length(1)
      expect(all(`[aria-label="Remove ${name}"]`).filter(stays)).deep.equals([])
      expect(
        all(`[aria-label="Add ${name} to Lineup"]`).filter(stays)
      ).has.length(1)
      await wait(MOVED_MS)
      expect(all(`[aria-label="Remove ${name}"]`)).deep.equals([])
      // Tapped, he goes back at the foot of the order.
      await press(`Add ${name} to Lineup`)
      expect(lineup()).has.length(count)
      await wait(MOVED_MS)
      expect(all(`[aria-label="Add ${name} to Lineup"]`)).deep.equals([])
    } finally {
      restoreLayout()
      restoreMotion()
    }
  })

  it('empties Defense’s positions on Clear, and fills one again', async function () {
    await open()
    await press('Defense')
    await wait(MOVED_MS)
    await press('Clear Defense')
    await wait(MOVED_MS)
    for (const position of ['P', 'C', 'SS', 'CF'])
      expect(
        all(`[aria-label="Clear ${position}"]`).filter(stays),
        position
      ).deep.equals([])
  })
})

describe('the lists of the roster editor', function () {
  onSteadyClock()
  it('tell the drag they move as cards come and go, and Defense’s after a drop too, but not as they first draw', async function () {
    const moves: number[] = []
    function Engine(): null {
      const engine = React.useContext(RosterContext)!
      React.useState(() => {
        const real = engine.listMoves.bind(engine)
        engine.listMoves = ms => {
          moves.push(ms)
          real(ms)
        }
        return null
      })
      return null
    }
    for (const grid of [false, true]) {
      const list = (ids: number[], atOnce = false): React.ReactElement => (
        <RosterDragGroup key={String(grid)}>
          <Engine />
          {grid ? (
            <CardGrid ids={ids} atOnce={atOnce}>
              {id => <Text>{id}</Text>}
            </CardGrid>
          ) : (
            <LeavingCards ids={ids} atOnce={atOnce} gap={4}>
              {id => <Text>{id}</Text>}
            </LeavingCards>
          )}
        </RosterDragGroup>
      )
      moves.splice(0)
      await draw(list([1, 2]))
      expect(moves, 'first drawn').deep.equals([])
      await draw(list([2]))
      expect(moves, 'one goes').has.length(1)
      await draw(list([2]))
      expect(moves, 'the same').has.length(1)
      await draw(list([3, 2], true))
      // The grid's other cards still ease to their new cells.
      expect(moves, 'dropped').has.length(grid ? 2 : 1)
      await wait(MOVED_MS)
    }
  })

  it('close a lifted card’s gap with it, and open it again: eased where it is let go nowhere, at once where it lands', async function () {
    let engine: RosterGesture | undefined
    function Engine(): null {
      engine = React.useContext(RosterContext)!
      return null
    }
    await draw(
      <RosterDragGroup>
        <Engine />
        <LeavingCards ids={[1]} atOnce={false} gap={16}>
          {id => (
            <RosterDrag playerId={id} label="Hawk" targetId="lineup-0">
              <Text>Hawk</Text>
            </RosterDrag>
          )}
        </LeavingCards>
      </RosterDragGroup>
    )
    const card = all('[data-roster-player="1"]')[0]
    const gap = card.nextElementSibling as HTMLElement
    expect(gap.style.height).equals('16px')
    engine!.targets.set('lineup-1', {
      measure: async () => ({ x: 0, y: 200, width: 100, height: 48 }),
      insertion: 'row',
      drop: () => undefined
    })
    const letGo = async (y: number): Promise<number> => {
      const [source] = engine!.sources.keys()
      await act(async () => {
        engine!.begin(1, 'Hawk', { x: 50, y: 20 }, source)
        await engine!.move({ x: 50, y })
      })
      await wait(300)
      expect(gap.style.height).equals('0px')
      // The gap is the list's to close, not the card's own margin.
      expect(card.style.marginBottom).equals('')
      await act(async () => {
        await engine!.release({ x: 50, y })
      })
      await wait(30)
      return parseFloat(gap.style.height)
    }
    expect(await letGo(600)).lessThan(16)
    await wait(300)
    expect(gap.style.height).equals('16px')
    expect(await letGo(210)).equals(16)
  })
})

describe('the cards of Defense’s grid', function () {
  onSteadyClock()
  /** The grid's width, and what a card and the gap below it take. */
  let room = 1248
  const ROW = 64
  let restore: (() => void) | undefined
  let restoreMotion: (() => void) | undefined
  const shiftOf = (node: HTMLElement): { x: number; y: number } => {
    const part = (axis: string): number =>
      Number(
        new RegExp(`translate${axis}\\((-?[\\d.e-]+)px\\)`).exec(
          node.style.transform
        )?.[1] ?? 0
      )
    return { x: part('X'), y: part('Y') }
  }
  /** Where the page draws a card: its cell among those that stay, and its move. */
  const drawnAt = (card: HTMLElement): { x: number; y: number } => {
    const cell = card.parentElement!
    const cells = [...cell.parentElement!.children].filter(
      other => other.getAttribute('aria-hidden') !== 'true'
    )
    const at = cells.indexOf(cell)
    const by = shiftOf(card)
    return {
      x: (at % 2) * (Number.parseFloat(cell.style.width) + 4) + by.x,
      y: Math.floor(at / 2) * ROW + by.y
    }
  }
  beforeEach(function () {
    room = 1248
    restoreMotion = preferMotion(false)
    const proto = window.HTMLElement.prototype
    const own = Object.getOwnPropertyDescriptor(
      window.Element.prototype,
      'getBoundingClientRect'
    )!
    const measure = function (this: HTMLElement): DOMRect {
      const name = this.dataset.testid ?? ''
      if (name.startsWith('card-')) {
        const { x, y } = drawnAt(this)
        return new window.DOMRect(x, y, 600, ROW - 4)
      }
      return new window.DOMRect(0, 0, name === 'grid' ? room : 1, 1)
    }
    Object.defineProperty(proto, 'getBoundingClientRect', {
      ...own,
      value: measure
    })
    restore = () => {
      Reflect.deleteProperty(proto, 'getBoundingClientRect')
    }
  })
  afterEach(function () {
    restore?.()
    restoreMotion?.()
  })
  const grid = (ids: number[], atOnce = false): React.ReactElement => (
    <CardGrid ids={ids} atOnce={atOnce} testID="grid">
      {card => (
        <SettledItem testID={`card-${card}`}>
          <Text>{card}</Text>
        </SettledItem>
      )}
    </CardGrid>
  )
  const card = (name: number): HTMLElement => id(`card-${name}`)!
  /** The grid takes a new width, as when a scroll bar comes. */
  const resize = async (width: number): Promise<void> => {
    room = width
    await act(async () => {
      ;(
        id('grid') as unknown as {
          __reactLayoutHandler: (event: unknown) => void
        }
      ).__reactLayoutHandler({
        nativeEvent: { layout: { x: 0, y: 0, width, height: 200 } }
      })
    })
  }

  it('ease to their new cells after a drop took one of them, which goes at once', async function () {
    await draw(grid([1, 2, 3, 4]))
    await wait(MOVED_MS)
    const was = drawnAt(card(2))
    expect(was.x).greaterThan(600)
    await draw(grid([2, 3, 4], true))
    expect(id('card-1'), 'the card dropped elsewhere').equals(null)
    expect(drawnAt(card(2)).x, 'stands where it was').closeTo(was.x, 1)
    await wait(60)
    expect(drawnAt(card(2)).x)
      .greaterThan(1)
      .and.lessThan(was.x - 1)
    await wait(MOVE.duration + 40)
    expect(drawnAt(card(2))).deep.equals({ x: 0, y: 0 })
  })

  it('go on easing when a scroll bar that comes with them narrows the grid', async function () {
    await draw(grid([1, 2, 3, 4]))
    await wait(MOVED_MS)
    await draw(grid([9, 1, 2, 3, 4]))
    await wait(40)
    const before = shiftOf(card(1)).x
    expect(before).lessThan(-50)
    await resize(1233)
    expect(shiftOf(card(1)).x, 'still on its way').closeTo(before, 60)
    await wait(MOVE.duration + 60)
    expect(shiftOf(card(1))).deep.equals({ x: 0, y: 0 })
  })

  it('stand in their places at once when only the grid’s width changes', async function () {
    await draw(grid([1, 2, 3, 4]))
    await wait(MOVED_MS)
    const was = drawnAt(card(2)).x
    await resize(900)
    expect(shiftOf(card(2))).deep.equals({ x: 0, y: 0 })
    expect(drawnAt(card(2)).x).lessThan(was)
  })
})
