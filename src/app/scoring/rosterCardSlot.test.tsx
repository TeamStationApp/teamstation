import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { preferMotion } from '../../test/gameFormDom'
import {
  RosterCardSlot,
  rosterSlotCardStyle,
  rosterSlotLayout,
  rosterSlotStart,
  useRosterOpening
} from './RosterCardSlot'
import { RosterContext } from './RosterDragContext'
import { RosterGesture, type RosterPreview } from './rosterGesture'
import { ROSTER_CARD_GAP } from './rosterLayout'
import {
  type RosterChange,
  RosterTapContext,
  type RosterTaps
} from './rosterTap'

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

  it('starts each slot of a change where it was, and only fades with Reduce Motion', function () {
    const change: RosterChange = {
      moves: [
        { kind: 'swap', slot: 'lineup-1' },
        { kind: 'fill', slot: 'lineup-2', room: 4 },
        { kind: 'open', slot: 'bench-5' },
        { kind: 'close', slot: 'bench-end', room: 74 }
      ],
      done: false
    }
    const start = (
      id: string | undefined,
      reduced = false
    ): ReturnType<typeof rosterSlotStart> =>
      rosterSlotStart(change, id, reduced, 64)
    expect(start('lineup-1')).deep.equals({ opacity: 0 })
    expect(start('lineup-2')).deep.equals({ marginBottom: 68 })
    expect(start('bench-5')).deep.equals({ opacity: 0, height: 0 })
    expect(start('bench-end')).deep.equals({ marginTop: 74 })
    expect(start('lineup-3')).equals(null)
    expect(start(undefined)).equals(null)
    // Nothing travels: a list whose cards change places fades in whole.
    for (const id of ['lineup-3', 'bench-5', 'bench-6'])
      expect(start(id, true)).deep.equals({ opacity: 0 })
    // A card in another's place moves nothing else.
    const swap: RosterChange = { moves: [change.moves[0]], done: false }
    expect(rosterSlotStart(swap, 'lineup-1', true)).deep.equals({ opacity: 0 })
    expect(rosterSlotStart(swap, 'lineup-3', true)).equals(null)
    // One drawn before the slot was there is not its own.
    expect(
      rosterSlotStart({ ...change, done: true }, 'lineup-1', false)
    ).equals(null)
  })

  /** Slots by their target, or on the bench by their player, over changes. */
  const drawn = async (
    taps: Partial<RosterTaps> = {}
  ): Promise<{
    host: HTMLElement
    held: RosterTaps
    draw: (change: RosterChange | null, ...ids: string[]) => void
    slot: (id: string) => HTMLElement
    frames: (read: () => string) => Promise<number[]>
    engine: RosterGesture
  }> => {
    const engine = new RosterGesture(() => undefined)
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const held: RosterTaps = {
      change: null,
      cardHeight: { current: 58 },
      heights: new Map(),
      contents: new Map(),
      room: { current: 0 },
      ...taps
    }
    // The slots already there have heard that motion is wanted.
    await act(async () => {
      root!.render(
        <RosterContext.Provider value={engine}>
          <RosterCardSlot source="first">First</RosterCardSlot>
        </RosterContext.Provider>
      )
      await Promise.resolve()
    })
    return {
      host,
      held,
      engine,
      draw: (change, ...ids) => {
        act(() => {
          root!.render(
            <RosterContext.Provider value={engine}>
              <RosterTapContext.Provider value={{ ...held, change }}>
                {ids.map((id, index) => (
                  <div key={id} data-slot={id}>
                    <RosterCardSlot
                      source={id}
                      target={id.startsWith('bench') ? undefined : id}
                      player={
                        id.startsWith('bench')
                          ? Number(id.split('-')[1])
                          : index + 1
                      }
                    >
                      <span>{id}</span>
                    </RosterCardSlot>
                  </div>
                ))}
              </RosterTapContext.Provider>
            </RosterContext.Provider>
          )
        })
      },
      slot: id =>
        host.querySelector(`[data-slot="${id}"]`)!
          .firstElementChild as HTMLElement,
      frames: async read => {
        const seen: number[] = []
        await act(async () => {
          for (let frame = 0; frame < 30; frame++) {
            seen.push(parseFloat(read()))
            await new Promise(resolve => setTimeout(resolve, 10))
          }
        })
        return seen
      }
    }
  }
  const moving = (test: () => Promise<void>) => async () => {
    const restoreMotion = preferMotion(false)
    try {
      await test()
    } finally {
      restoreMotion()
    }
  }

  it(
    'first draws a slot that opens closed, on the bench as in the lineup',
    moving(async () => {
      for (const id of ['lineup-1', 'bench-4']) {
        const { draw, slot, frames } = await drawn()
        draw(null, 'lineup-0')
        draw(
          { moves: [{ kind: 'open', slot: id }], done: false },
          'lineup-0',
          id
        )
        const heights = await frames(() => slot(id).style.height)
        expect(heights[0]).equals(0)
        expect(heights.at(-1)).equals(id === 'bench-4' ? 48 : 58)
      }
    })
  )

  it(
    'gives back the room of what closed, or what a drag opened, from the first frame',
    moving(async () => {
      const { draw, slot, frames, held } = await drawn({
        room: { current: 64 }
      })
      draw(null, 'bench-4', 'lineup-0')
      draw(
        {
          moves: [
            { kind: 'close', slot: 'bench-4', room: 74 },
            { kind: 'fill', slot: 'lineup-0' }
          ],
          done: false
        },
        'bench-4',
        'lineup-0'
      )
      const filled: number[] = []
      const margins = await frames(() => {
        filled.push(parseFloat(slot('lineup-0').style.marginBottom))
        return slot('bench-4').style.marginTop
      })
      // From the commit itself, though both slots were there already.
      for (const [seen, room] of [
        [margins, 74],
        [filled, 64]
      ] as const) {
        expect(seen[0]).equals(room)
        for (let i = 1; i < seen.length; i++)
          expect(seen[i], 'it only closes').to.be.at.most(seen[i - 1])
      }
      expect(margins.at(-1)).equals(0)
      expect(parseFloat(slot('lineup-0').style.marginBottom)).equals(0)
      // Each slot is known by its own height and what it draws.
      expect([...held.heights]).deep.equals([
        ['bench-4', 48],
        ['lineup-0', 58]
      ])
      expect([...held.contents.keys()]).deep.equals(['bench-4', 'lineup-0'])
    })
  )

  it(
    'goes on closing while a phone reports the card’s height a hair apart',
    moving(async () => {
      const { draw, slot } = await drawn()
      const report = async (height: number): Promise<void> => {
        const card = slot('lineup-0').firstElementChild as HTMLElement & {
          __reactLayoutHandler: (event: unknown) => void
        }
        await act(async () => {
          card.__reactLayoutHandler({
            nativeEvent: { layout: { x: 0, y: 0, width: 160, height } }
          })
          await new Promise(resolve => setTimeout(resolve, 20))
        })
      }
      draw(null, 'lineup-0')
      await report(73.33334)
      draw(
        {
          moves: [{ kind: 'close', slot: 'lineup-0', room: 740 }],
          done: false
        },
        'lineup-0'
      )
      const room = (): number => parseFloat(slot('lineup-0').style.marginTop)
      // As the phone rounds the moving card's edges, then a line taller.
      for (const height of [73.33331, 73.33334, 73.33331, 90, 73.33334]) {
        await report(height)
        expect(room(), `after ${height}`).greaterThan(0)
      }
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 300))
      })
      expect(room()).equals(0)
      expect(parseFloat(slot('lineup-0').style.height)).closeTo(73.33, 0.5)
    })
  )

  it(
    'fades out what stood there, where it stood',
    moving(async () => {
      const { draw, slot } = await drawn()
      draw(null, 'lineup-0')
      const change: RosterChange = {
        moves: [
          { kind: 'close', slot: 'lineup-0', room: 74, was: <b>Gone</b> }
        ],
        done: false
      }
      draw(change, 'lineup-0')
      const gone = slot('lineup-0').lastElementChild as HTMLElement
      expect(gone.textContent).equals('Gone')
      expect(parseFloat(gone.style.top)).equals(-74)
      expect(gone.getAttribute('aria-hidden')).equals('true')
      expect(gone.style.opacity, 'drawn whole at first').equals('1')
      // Drawn again, it does not start over.
      draw(change, 'lineup-0')
      expect(slot('lineup-0').textContent).equals('lineup-0Gone')
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 600))
      })
      expect(slot('lineup-0').textContent).equals('lineup-0')
    })
  )

  it(
    'draws a moved slot as a new view, which a phone first draws where it starts',
    moving(async () => {
      const { draw, slot } = await drawn()
      draw(null, 'lineup-0', 'lineup-1')
      const [moved, still] = [slot('lineup-0'), slot('lineup-1')]
      const change: RosterChange = {
        moves: [{ kind: 'close', slot: 'lineup-0', room: 74 }],
        done: false
      }
      draw(change, 'lineup-0', 'lineup-1')
      const started = slot('lineup-0')
      expect(started).not.equals(moved)
      expect(slot('lineup-1'), 'left alone').equals(still)
      // Drawn, the change moves nothing again.
      change.done = true
      draw(change, 'lineup-0', 'lineup-1')
      expect(slot('lineup-0')).equals(started)
    })
  )

  it('keeps a card’s height while its list is hidden, for the next tab to open at', async function () {
    const { draw, slot, held } = await drawn()
    draw(null, 'lineup-0')
    const report = (width: number, height: number): void => {
      const card = slot('lineup-0').firstElementChild as HTMLElement & {
        __reactLayoutHandler: (event: unknown) => void
      }
      act(() => {
        card.__reactLayoutHandler({
          nativeEvent: { layout: { x: 0, y: 0, width, height } }
        })
      })
    }
    report(160, 54)
    report(0, 0)
    expect(held.heights.get('lineup-0')).equals(54)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 50))
    })
    expect(slot('lineup-0').style.height).equals('54px')
  })

  it('remembers the room a drag opened, by the height of the card dragged', async function () {
    const { draw, engine, held } = await drawn()
    draw(null, 'lineup-0')
    const preview = lifted({ target: 'lineup-0', edge: 'before' })
    act(() => {
      for (const listener of engine.listeners) listener(preview)
    })
    expect(held.room.current).equals(48 + ROSTER_CARD_GAP)
    act(() => {
      for (const listener of engine.listeners) listener(null)
    })
    expect(held.room.current, 'kept for the drop').equals(48 + ROSTER_CARD_GAP)
  })

  it('starts a card that takes another’s place at the height that one had', async function () {
    const { draw, slot } = await drawn({ heights: new Map([['lineup-0', 54]]) })
    draw(null, 'lineup-0', 'lineup-1')
    expect(slot('lineup-0').style.height).equals('54px')
    expect(slot('lineup-1').style.height).equals('58px')
  })

  it(
    'takes the card gap from an item while its slot opens, and only then',
    moving(async () => {
      await drawn()
      const seen: boolean[] = []
      function Item(): null {
        seen.push(useRosterOpening('bench-4'))
        return null
      }
      const held = {
        cardHeight: { current: 58 },
        heights: new Map(),
        contents: new Map(),
        room: { current: 0 }
      }
      const draw = (change: RosterChange | null): void => {
        act(() => {
          root!.render(
            <RosterTapContext.Provider value={{ ...held, change }}>
              <Item />
            </RosterTapContext.Provider>
          )
        })
      }
      draw({ moves: [{ kind: 'close', slot: 'bench-4' }], done: false })
      expect(seen.at(-1)).equals(false)
      draw({ moves: [{ kind: 'open', slot: 'bench-4' }], done: false })
      expect(seen.at(-1)).equals(true)
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 400))
      })
      expect(seen.at(-1)).equals(false)
    })
  )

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
              change: null,
              cardHeight: { current: 58 },
              heights: new Map(),
              contents: new Map(),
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
