import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { preferMotion } from '../../test/gameFormDom'
import {
  RosterCardSlot,
  rosterSlotCardStyle,
  rosterSlotLayout,
  rosterTapStart
} from './RosterCardSlot'
import { RosterContext } from './RosterDragContext'
import { RosterGesture, type RosterPreview } from './rosterGesture'
import { ROSTER_CARD_GAP } from './rosterLayout'
import { type RosterTap, RosterTapContext } from './rosterTap'

const card = { x: 0, y: 0, width: 160, height: 48 }
const lifted = (
  over: Partial<RosterPreview> = {}
): RosterPreview & { cardRect: typeof card } => ({
  x: 0,
  y: 0,
  label: 'Seven',
  source: 'held',
  cardRect: card,
  ...over
})
const layout = (
  preview: RosterPreview | null,
  slot: { source?: string; target?: string; player?: number } = {},
  reduced = false
): ReturnType<typeof rosterSlotLayout> =>
  rosterSlotLayout({
    preview,
    source: slot.source ?? 'other',
    target: slot.target,
    player: slot.player,
    height: 49,
    reduced
  })

let root: Root | undefined
afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  document.body.innerHTML = ''
})

describe('roster card slot', function () {
  it('closes a lifted card and opens one card and one gap on the lineup card under the pointer', function () {
    const source = layout(lifted(), { source: 'held', player: 7 })
    expect(source).includes({ height: 0, opacity: 0, duration: 160 })
    const before = layout(lifted({ target: 'lineup-3', edge: 'before' }), {
      target: 'lineup-3',
      player: 4
    })
    expect(before).includes({
      height: 49,
      marginTop: card.height + ROSTER_CARD_GAP,
      marginBottom: 0,
      opacity: 1
    })
    const after = layout(lifted({ target: 'lineup-3', edge: 'after' }), {
      target: 'lineup-3',
      player: 4
    })
    expect(after).includes({
      marginTop: 0,
      marginBottom: card.height + ROSTER_CARD_GAP
    })
    // The lifted card never opens a gap on itself, nor a non-lineup target.
    expect(
      layout(lifted({ target: 'lineup-3' }), {
        source: 'held',
        target: 'lineup-3',
        player: 7
      })
    ).includes({ height: 0, marginTop: 0, marginBottom: 0 })
    expect(
      layout(lifted({ target: 'defense-P' }), { target: 'defense-P' })
    ).includes({ marginTop: 0, marginBottom: 0 })
    expect(
      layout(lifted(), { source: 'held', player: 7 }, true).duration
    ).equals(0)
  })

  it('opens one row on the division row under the pointer, its rows abutting, and none on the roster', function () {
    const before = layout(lifted({ target: 'division-2', edge: 'before' }), {
      target: 'division-2',
      player: 3
    })
    expect(before).deep.equals({
      animated: true,
      height: 49,
      marginTop: card.height,
      marginBottom: 0,
      opacity: 1,
      duration: 160
    })
    const after = layout(lifted({ target: 'division-2', edge: 'after' }), {
      target: 'division-2',
      player: 3
    })
    expect(after).includes({
      marginTop: 0,
      marginBottom: card.height,
      duration: 160
    })
    // Another division row, not under the pointer, stays closed.
    expect(
      layout(lifted({ target: 'division-2' }), {
        target: 'division-0',
        player: 1
      })
    ).includes({ marginTop: 0, marginBottom: 0 })
    // The roster opens no gap.
    expect(layout(lifted({ target: 'roster' }), { target: 'roster' })).includes(
      { animated: false, marginTop: 0, marginBottom: 0 }
    )
    // The drop: no drag, so every division slot settles at once.
    expect(layout(null, { target: 'division-2', player: 3 })).includes({
      marginTop: 0,
      marginBottom: 0,
      duration: 0
    })
    expect(
      layout(lifted({ target: 'division-2' }), { target: 'division-2' }, true)
        .duration
    ).equals(0)
  })

  it('settles every slot at once at its measured height when there is no drag', function () {
    for (const slot of [
      { source: 'held', player: 7 },
      { target: 'lineup-3', player: 4 },
      { target: 'lineup-end' }
    ])
      expect(layout(null, slot)).deep.equals({
        animated: true,
        height: 49,
        marginTop: 0,
        marginBottom: 0,
        opacity: 1,
        duration: 0
      })
    // A preview that has not measured its card yet changes nothing.
    expect(
      layout(lifted({ cardRect: undefined }), { source: 'held', player: 7 })
    ).includes({ height: 49, opacity: 1 })
  })

  it('lays the card out of flow in an animated slot, and in flow where the slot does not animate', async function () {
    expect(rosterSlotCardStyle(true)).deep.equals({
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0
    })
    expect(rosterSlotCardStyle(false)).deep.equals({})
    expect(layout(null, { target: 'defense-P' }).animated).equals(false)
    expect(layout(null, { player: 3 }).animated).equals(true)
    const engine = new RosterGesture(() => undefined)
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <RosterContext.Provider value={engine}>
          <div data-slot="lineup">
            <RosterCardSlot source="a" target="lineup-0" player={1}>
              <span>One</span>
            </RosterCardSlot>
          </div>
          <div data-slot="defense">
            <RosterCardSlot source="b" target="defense-P">
              <span>Pitcher</span>
            </RosterCardSlot>
          </div>
        </RosterContext.Provider>
      )
    })
    const cardView = (slot: string): HTMLElement =>
      host.querySelector(`[data-slot="${slot}"]`)!.firstElementChild!
        .firstElementChild as HTMLElement
    expect(cardView('lineup').style.position).equals('absolute')
    expect(cardView('defense').style.position).not.equals('absolute')
    // A drag that lifts and drops the card leaves it visible in its slot.
    await act(async () => {
      engine.preview = lifted({ source: 'a' })
      for (const listen of engine.listeners) listen(engine.preview)
    })
    expect(cardView('lineup').style.opacity).equals('0')
    await act(async () => {
      engine.preview = null
      for (const listen of engine.listeners) listen(null)
    })
    expect(cardView('lineup').style.opacity).equals('1')
  })

  it('starts a tapped slot faded, closed or one card down, and only fades with Reduce Motion', function () {
    expect(rosterTapStart('swap', 58, false)).deep.equals({ opacity: 0 })
    expect(rosterTapStart('open', 58, false)).deep.equals({
      opacity: 0,
      height: 0
    })
    expect(rosterTapStart('close', 58, false)).deep.equals({
      marginTop: 58 + ROSTER_CARD_GAP
    })
    expect(rosterTapStart('fill', 58, false, 64)).deep.equals({
      marginBottom: 64
    })
    expect(rosterTapStart('fill', 58, true, 64)).deep.equals({})
    expect(rosterTapStart('open', 58, true)).deep.equals({ opacity: 0 })
    expect(rosterTapStart('close', 58, true)).deep.equals({})
  })

  it('moves only the slot a tap names, once', async function () {
    const engine = new RosterGesture(() => undefined)
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const tap = (target: string): RosterTap => ({
      kind: 'open',
      target,
      played: false
    })
    const elsewhere = tap('lineup-3')
    const here = tap('lineup-0')
    for (const last of [null, elsewhere, here])
      await act(async () => {
        root!.render(
          <RosterContext.Provider value={engine}>
            <RosterTapContext.Provider
              value={{
                tap: last,
                cardHeight: { current: 58 },
                heights: new Map(),
                room: { current: 0 }
              }}
            >
              <RosterCardSlot source="a" target="lineup-0" player={1}>
                <span>One</span>
              </RosterCardSlot>
            </RosterTapContext.Provider>
          </RosterContext.Provider>
        )
      })
    expect(elsewhere.played).equals(false)
    expect(here.played).equals(true)
    expect(host.textContent).equals('One')
  })

  it('opens a slot a tap adds from nothing, though it is new', async function () {
    const restoreMotion = preferMotion(false)
    try {
      const engine = new RosterGesture(() => undefined)
      const host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
      const list = (
        tap: RosterTap | null,
        ...cards: string[]
      ): React.ReactElement => (
        <RosterContext.Provider value={engine}>
          <RosterTapContext.Provider
            value={{
              tap,
              cardHeight: { current: 58 },
              heights: new Map(),
              room: { current: 64 }
            }}
          >
            {cards.map((name, index) => (
              <div key={name} data-slot={name}>
                <RosterCardSlot
                  source={name}
                  target={`lineup-${index}`}
                  player={index + 1}
                >
                  <span>{name}</span>
                </RosterCardSlot>
              </div>
            ))}
          </RosterTapContext.Provider>
        </RosterContext.Provider>
      )
      // The slots already there have heard that motion is wanted.
      await act(async () => {
        root!.render(list(null, 'a'))
        await Promise.resolve()
      })
      act(() => {
        root!.render(
          list({ kind: 'open', target: 'lineup-1', played: false }, 'a', 'b')
        )
      })
      const slot = host.querySelector('[data-slot="b"]')!
        .firstElementChild as HTMLElement
      const heights: number[] = []
      await act(async () => {
        for (let frame = 0; frame < 30; frame++) {
          heights.push(parseFloat(slot.style.height))
          await new Promise(resolve => setTimeout(resolve, 10))
        }
      })
      expect(heights[0], 'it is first drawn closed').equals(0)
      expect(heights.at(-1), 'and ends at its height').equals(58)
    } finally {
      restoreMotion()
    }
  })

  it('first draws a dropped card with the room below it that the drag opened', async function () {
    const restoreMotion = preferMotion(false)
    try {
      const engine = new RosterGesture(() => undefined)
      const host = document.createElement('div')
      document.body.append(host)
      root = createRoot(host)
      const list = (
        source: string,
        tap: RosterTap | null
      ): React.ReactElement => (
        <RosterContext.Provider value={engine}>
          <RosterTapContext.Provider
            value={{
              tap,
              cardHeight: { current: 58 },
              heights: new Map(),
              room: { current: 64 }
            }}
          >
            <RosterCardSlot
              key={source}
              source={source}
              target="lineup-0"
              player={1}
            >
              <span>{source}</span>
            </RosterCardSlot>
          </RosterTapContext.Provider>
        </RosterContext.Provider>
      )
      await act(async () => {
        root!.render(list('empty', null))
        await Promise.resolve()
      })
      act(() => {
        root!.render(
          list('dropped', { kind: 'fill', target: 'lineup-0', played: false })
        )
      })
      const slot = host.firstElementChild as HTMLElement
      const margins: number[] = []
      await act(async () => {
        for (let frame = 0; frame < 30; frame++) {
          margins.push(parseFloat(slot.style.marginBottom))
          await new Promise(resolve => setTimeout(resolve, 10))
        }
      })
      expect(margins[0]).equals(64)
      for (let i = 1; i < margins.length; i++)
        expect(margins[i], 'it only closes').to.be.at.most(margins[i - 1])
      expect(margins.at(-1)).equals(0)
    } finally {
      restoreMotion()
    }
  })

  it('remembers the room a drag opened, by the height of the card dragged', async function () {
    const engine = new RosterGesture(() => undefined)
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const taps = {
      tap: null,
      cardHeight: { current: 58 },
      heights: new Map<string, number>(),
      room: { current: 0 }
    }
    await act(async () => {
      root!.render(
        <RosterContext.Provider value={engine}>
          <RosterTapContext.Provider value={taps}>
            <RosterCardSlot source="one" target="lineup-0" player={1}>
              <span>One</span>
            </RosterCardSlot>
          </RosterTapContext.Provider>
        </RosterContext.Provider>
      )
    })
    const preview = lifted({ target: 'lineup-0', edge: 'before' })
    act(() => {
      for (const listener of engine.listeners) listener(preview)
    })
    expect(taps.room.current).equals(48 + ROSTER_CARD_GAP)
    act(() => {
      for (const listener of engine.listeners) listener(null)
    })
    expect(taps.room.current, 'kept for the drop').equals(48 + ROSTER_CARD_GAP)
  })

  it('starts a card that takes another’s place at the height that one had', async function () {
    const engine = new RosterGesture(() => undefined)
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const taps = {
      tap: null,
      cardHeight: { current: 58 },
      heights: new Map([['lineup-0', 54]]),
      room: { current: 0 }
    }
    await act(async () => {
      root!.render(
        <RosterContext.Provider value={engine}>
          <RosterTapContext.Provider value={taps}>
            <RosterCardSlot source="new" target="lineup-0" player={1}>
              <span>One</span>
            </RosterCardSlot>
            <RosterCardSlot source="added" target="lineup-1" player={2}>
              <span>Two</span>
            </RosterCardSlot>
          </RosterTapContext.Provider>
        </RosterContext.Provider>
      )
    })
    expect(
      [...host.children].map(slot => (slot as HTMLElement).style.height)
    ).deep.equals(['54px', '58px'])
    expect([...taps.heights]).deep.equals([
      ['lineup-0', 54],
      ['lineup-1', 58]
    ])
  })

  it('leaves the card’s fade alone while a drag moves over it', async function () {
    const engine = new RosterGesture(() => undefined)
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const shown = <span>One</span>
    await act(async () => {
      root!.render(
        <RosterContext.Provider value={engine}>
          <RosterTapContext.Provider
            value={{
              tap: null,
              cardHeight: { current: 58 },
              heights: new Map(),
              room: { current: 0 }
            }}
          >
            <RosterCardSlot source="a" target="lineup-0" player={1}>
              {shown}
            </RosterCardSlot>
          </RosterTapContext.Provider>
        </RosterContext.Provider>
      )
    })
    // The props React last rendered the fade with: the outermost component
    // in the slot that holds the card as its child. The same object means the
    // fade was not rendered again.
    interface Fiber {
      return: Fiber | null
      type: unknown
      memoizedProps: { children?: unknown } | null
    }
    const fadeProps = (): unknown => {
      const span = host.querySelector('span')!
      const key = Object.keys(span).find(name =>
        name.startsWith('__reactFiber$')
      )!
      let fiber = (span as unknown as Record<string, Fiber | null>)[key]
      let found: unknown
      while (fiber != null && fiber.type !== RosterCardSlot) {
        if (fiber.memoizedProps?.children === shown) found = fiber.memoizedProps
        fiber = fiber.return
      }
      return found
    }
    const before = fadeProps()
    expect(before).not.equals(undefined)
    for (const x of [1, 2, 3])
      await act(async () => {
        engine.preview = lifted({ x })
        for (const listen of engine.listeners) listen(engine.preview)
      })
    expect(fadeProps()).equals(before)
  })

  it('opens the slot a fielder was dragged out of as a new view, so the 0 height his drag wrote is gone (N2)', async function () {
    const engine = new RosterGesture(() => undefined)
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const shortstop = (player?: number): React.ReactElement => (
      <RosterContext.Provider value={engine}>
        <div data-slot="SS">
          <RosterCardSlot source="ss" target="defense-SS" player={player}>
            <div style={{ height: 46 }}>SS</div>
          </RosterCardSlot>
        </div>
      </RosterContext.Provider>
    )
    await act(async () => {
      root!.render(shortstop(6))
    })
    const slot = (): HTMLElement =>
      host.querySelector('[data-slot="SS"]')!.firstElementChild as HTMLElement
    engine.sources.set('ss', {
      measure: async () => ({ x: 0, y: 0, width: 100, height: 46 }),
      content: null
    })
    // 2B takes him, and SS is left with nobody, in the release's own commit.
    engine.targets.set('defense-2B', {
      measure: async () => ({ x: 200, y: 0, width: 100, height: 46 }),
      drop: () => {
        root!.render(shortstop())
      }
    })
    await act(async () => {
      engine.begin(6, 'Lindor', { x: 50, y: 20 }, 'ss')
      await engine.move({ x: 250, y: 20 })
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 300))
    })
    const lifted = slot()
    expect(lifted.style.height).equals('0px')
    await act(async () => {
      expect(await engine.release({ x: 250, y: 20 })).equals(true)
    })
    // A phone keeps the height Reanimated last wrote on a view while the
    // view lives, whatever its style says after: the vacated slot must be
    // a view no drag has closed, holding its card in flow.
    const vacated = slot()
    expect(vacated).not.equals(lifted)
    expect(vacated.style.height).equals('')
    expect(
      (vacated.firstElementChild as HTMLElement).style.position
    ).not.equals('absolute')
    expect(vacated.textContent).equals('SS')
  })
})
