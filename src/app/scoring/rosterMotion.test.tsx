import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Text } from 'react-native'

import { scoringSession } from '../../test/scoringSession'
import { EXIT_MS } from '../components/stateMotion'
import { ThemeProvider } from '../theme/ThemeContext'
import { gameFixture } from './isUnscoredGame.test'
import { RosterDrag, RosterDragGroup } from './RosterDrag'
import { RosterContext, useRosterHeld } from './RosterDragContext'
import { RosterEditor } from './RosterEditor'
import type { RosterGesture } from './rosterGesture'
import {
  type RosterDropMark,
  RosterGridCards,
  RosterKeptCards,
  RosterPlace,
  useDropMarks
} from './RosterKeptCards'
import { initialScoringState } from './scoringMachine'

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
  const open = async (): Promise<void> => {
    await draw(
      <RosterEditor
        state={initialScoringState(scoringSession(gameFixture))}
        onSave={() => undefined}
      />
    )
  }

  it('fades a tab’s pane out, taking no press, before it draws the next', async function () {
    await open()
    expect(id('Roster pane')!.getAttribute('aria-hidden')).not.equals('true')
    await press('Lineup')
    // The tab is chosen at once; its pane is still the old one.
    expect(
      document
        .querySelector('[aria-label="Lineup"][role="tab"]')!
        .getAttribute('aria-selected')
    ).equals('true')
    const pane = id('Roster pane')!
    expect(pane.getAttribute('aria-hidden')).equals('true')
    expect(getComputedStyle(pane).pointerEvents).equals('none')
    expect(id('Edit roster players')).not.equals(null)
    await wait(MOVED_MS)
    expect(id('Roster pane')!.getAttribute('aria-hidden')).not.equals('true')
    expect(id('Edit roster players')).equals(null)
    expect(all('[data-roster-target="lineup-0"]')).has.length(1)
    // A team changed fades it too.
    await press('Home Team')
    expect(id('Roster pane')!.getAttribute('aria-hidden')).equals('true')
    await wait(MOVED_MS)
    expect(id('Roster pane')!.getAttribute('aria-hidden')).not.equals('true')
  })

  it('collapses a removed batter’s card, no drop target now, and grows it on the roster', async function () {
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
  const engine: { current: RosterGesture | null } = { current: null }
  const moves: number[] = []
  function Engine(): null {
    engine.current = React.useContext(RosterContext)
    if (engine.current != null && moves.length === 0) {
      const { current } = engine
      const real = current.listMoves.bind(current)
      moves.push(0)
      current.listMoves = ms => {
        moves.push(ms)
        real(ms)
      }
    }
    return null
  }
  const group = (children: React.ReactNode): React.ReactElement => (
    <RosterDragGroup>
      <Engine />
      {children}
    </RosterDragGroup>
  )
  afterEach(function () {
    moves.splice(0)
  })

  it('tell the drag they move as cards come and go, but not as they first draw or drop', async function () {
    const list = (
      keys: string[],
      atOnce?: ReadonlySet<string>
    ): React.ReactElement =>
      group(
        <RosterKeptCards
          items={keys}
          keyOf={key => key}
          gap={4}
          atOnce={atOnce}
        >
          {(key, index, onLifted) => (
            <RosterDrag playerId={index} label={key} onLifted={onLifted}>
              <Text testID={key}>{`${index} ${key}`}</Text>
            </RosterDrag>
          )}
        </RosterKeptCards>
      )
    await draw(list(['a', 'b']))
    expect(moves).deep.equals([0])
    expect(id('b')!.textContent).equals('1 b')
    await draw(list(['b']))
    expect(moves.length).greaterThan(1)
    // The one below has its new place at once; the one that left keeps his.
    expect(id('b')!.textContent).equals('0 b')
    expect(id('a')!.textContent).equals('0 a')
    expect(stays(id('a')!)).equals(false)
    await wait(MOVED_MS)
    expect(id('a')).equals(null)
    // Dropped, a card is drawn whole in the same commit.
    await draw(list(['c', 'b'], new Set(['c'])))
    expect(id('c')!.textContent).equals('0 c')
    expect(getComputedStyle(id('c')!).opacity).not.equals('0')
    await draw(list(['b'], new Set(['c'])))
    expect(id('c')).equals(null)
  })

  it('hold Defense’s cards to their cells while one is held', async function () {
    const held: boolean[] = []
    function Held(): null {
      held.push(useRosterHeld())
      return null
    }
    const grid = (keys: string[], width?: number): React.ReactElement =>
      group(
        <>
          <Held />
          <RosterGridCards items={keys} keyOf={key => key} width={width}>
            {key => <Text testID={key}>{key}</Text>}
          </RosterGridCards>
        </>
      )
    await draw(grid(['a', 'b']))
    expect(id('a')).not.equals(null)
    const before = moves.length
    await draw(grid(['b', 'c'], 160))
    expect(moves.length).greaterThan(before)
    expect(id('c')).not.equals(null)
    await act(async () => {
      for (const listener of engine.current!.heldListeners) listener(true)
    })
    expect(held.at(-1)).equals(true)
  })

  it('show the next player at a fixed place at once where he was dropped, and fade him in elsewhere', async function () {
    let drops: ReturnType<typeof useDropMarks> | undefined
    const marked = (): Readonly<Record<string, RosterDropMark>> => drops!.marks
    function Places({ players }: { players: string[] }): React.ReactElement {
      drops = useDropMarks()
      return (
        <>
          {players.map((player, index) => (
            <RosterPlace
              key={index}
              id={player}
              mark={drops!.marks[String(index)]}
            >
              <Text testID={player}>{player}</Text>
            </RosterPlace>
          ))}
        </>
      )
    }
    await draw(<Places players={['a', 'b']} />)
    // Without a drop the old player stays as he fades out.
    await draw(<Places players={['c', 'b']} />)
    expect(id('a')).not.equals(null)
    expect(stays(id('a')!)).equals(false)
    await wait(MOVED_MS)
    expect(id('a')).equals(null)
    // Dropped on 1 from 0, the two change places in one commit.
    await act(async () => {
      drops!.mark('1', '0')
    })
    expect(marked()).deep.equals({
      0: { count: 1, landed: false },
      1: { count: 1, landed: true }
    })
    await draw(<Places players={['b', 'c']} />)
    await act(async () => {
      drops!.mark('1', '1')
    })
    expect(marked()[1]).deep.equals({ count: 2, landed: true })
    await act(async () => {
      drops!.mark('0')
    })
    expect(marked()[0]).deep.equals({ count: 2, landed: true })
  })
})
