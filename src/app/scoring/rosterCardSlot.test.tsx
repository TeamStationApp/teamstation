import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act, Profiler } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { REDUCED_MS } from '../components/stateMotion'
import {
  ROSTER_AWAY_OPACITY,
  RosterCardSlot,
  rosterSlotCardStyle,
  rosterSlotDrag,
  rosterSlotLayout
} from './RosterCardSlot'
import { RosterContext } from './RosterDragContext'
import { RosterGesture, type RosterPreview } from './rosterGesture'
import { ROSTER_CARD_GAP } from './rosterLayout'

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
    // A draft's team order row opens room like a lineup card, on either side.
    expect(
      layout(lifted({ target: 'draft-team-2', edge: 'before' }), {
        target: 'draft-team-2',
        player: 4
      })
    ).includes({
      height: 49,
      marginTop: card.height + ROSTER_CARD_GAP,
      marginBottom: 0
    })
    expect(
      layout(lifted({ target: 'draft-team-2', edge: 'after' }), {
        target: 'draft-team-2',
        player: 4
      })
    ).includes({ marginTop: 0, marginBottom: card.height + ROSTER_CARD_GAP })
    // The lifted card never opens a gap on itself, nor any target other than
    // a lineup or a draft's team order.
    expect(
      layout(lifted({ target: 'lineup-3' }), {
        source: 'held',
        target: 'lineup-3',
        player: 7
      })
    ).includes({ height: 0, marginTop: 0, marginBottom: 0 })
    for (const target of ['defense-P', 'draft-pool-3', 'bench-1']) {
      const over = lifted({ target, edge: 'before' })
      expect(layout(over, { target })).includes({
        marginTop: 0,
        marginBottom: 0
      })
    }
    // As brief as a cross-fade under Reduce Motion, and never in one frame.
    expect(
      layout(lifted(), { source: 'held', player: 7 }, true).duration
    ).equals(REDUCED_MS)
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

  it('eases the slot of a card let go nowhere open again, and settles a dropped one at once', async function () {
    const engine = new RosterGesture(() => undefined)
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <RosterContext.Provider value={engine}>
          <RosterCardSlot source="a" target="lineup-0" player={1}>
            <span>One</span>
          </RosterCardSlot>
        </RosterContext.Provider>
      )
    })
    const slot = host.firstElementChild as HTMLElement
    const settle = async (ms: number): Promise<void> => {
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, ms))
      })
    }
    engine.sources.set('a', {
      measure: async () => ({ x: 0, y: 0, width: 100, height: 48 }),
      content: null
    })
    engine.targets.set('lineup-1', {
      measure: async () => ({ x: 0, y: 200, width: 100, height: 48 }),
      insertion: 'row',
      drop: () => undefined
    })
    const letGo = async (y: number): Promise<number> => {
      await act(async () => {
        engine.begin(1, 'One', { x: 50, y: 20 }, 'a')
        await engine.move({ x: 50, y })
      })
      await settle(300)
      expect(slot.style.height).equals('0px')
      await act(async () => {
        await engine.release({ x: 50, y })
      })
      await settle(30)
      return parseFloat(slot.style.height)
    }
    expect(await letGo(600)).lessThan(48)
    await settle(300)
    expect(slot.style.height).equals('48px')
    expect(await letGo(150)).equals(48)
  })

  it('keeps the view of a place cleared without a drag, so its content can cross-fade', async function () {
    const engine = new RosterGesture(() => undefined)
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const shortstop = async (player?: number): Promise<Element> => {
      await act(async () => {
        root!.render(
          <RosterContext.Provider value={engine}>
            <RosterCardSlot source="ss" target="defense-SS" player={player}>
              <div>{player ?? 'Unassigned'}</div>
            </RosterCardSlot>
          </RosterContext.Provider>
        )
      })
      return host.firstElementChild!
    }
    const filled = await shortstop(6)
    expect(await shortstop()).equals(filled)
    expect(filled.textContent).equals('Unassigned')
    expect(await shortstop(8)).equals(filled)
  })

  it('reads only what it draws of a drag: a move past other rows draws none of them', function () {
    const moved = (
      y: number,
      over: Partial<RosterPreview> = {}
    ): RosterPreview =>
      lifted({ y, target: 'draft-team-2', edge: 'after', ...over })
    // A row the drag is not about sees the same thing at every move.
    expect(rosterSlotDrag(moved(10), 'other', 'draft-team-5')).deep.equals(
      rosterSlotDrag(moved(90, { edge: 'before' }), 'other', 'draft-team-5')
    )
    expect(rosterSlotDrag(moved(10), 'other', 'draft-team-5')).deep.equals({
      live: true,
      collapsed: false,
      extent: 0
    })
    expect(rosterSlotDrag(moved(10), 'held', 'draft-team-0')).includes({
      collapsed: true,
      extent: 0
    })
    // A lineup target opens a gap, on the side the point is.
    expect(
      rosterSlotDrag(
        lifted({ target: 'lineup-1', edge: 'after' }),
        'other',
        'lineup-1'
      )
    ).deep.equals({
      live: true,
      collapsed: false,
      extent: card.height + ROSTER_CARD_GAP,
      edge: 'after'
    })
    // The team order row under the pointer opens one too, on its side.
    expect(rosterSlotDrag(moved(10), 'other', 'draft-team-2')).deep.equals({
      live: true,
      collapsed: false,
      extent: card.height + ROSTER_CARD_GAP,
      edge: 'after'
    })
    expect(
      rosterSlotDrag(moved(10, { edge: 'before' }), 'other', 'draft-team-2')
    ).deep.equals({
      live: true,
      collapsed: false,
      extent: card.height + ROSTER_CARD_GAP,
      edge: 'before'
    })
    expect(rosterSlotDrag(null, 'held', 'lineup-1')).deep.equals({
      live: false,
      collapsed: false,
      extent: 0
    })
  })

  it('keeps a card on its way back out of sight in its slot, yet there for a touch, until it is held or lands', function () {
    const away = rosterSlotDrag(null, 'held', 'lineup-1', true)
    expect(away).deep.equals({
      live: false,
      collapsed: false,
      extent: 0,
      away: true
    })
    // iOS gives no touch to a view drawn at less than 0.01.
    expect(ROSTER_AWAY_OPACITY).greaterThan(0.01)
    expect(ROSTER_AWAY_OPACITY).lessThan(0.02)
    expect(rosterSlotDrag(lifted(), 'held', 'lineup-1', true)).deep.equals(
      rosterSlotDrag(lifted(), 'held', 'lineup-1')
    )
  })

  it('draws a slot again at a lift and a drop, not at every move of the drag', async function () {
    const engine = new RosterGesture(() => undefined)
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    const commits = { held: 0, other: 0 }
    await act(async () => {
      root!.render(
        <RosterContext.Provider value={engine}>
          <Profiler
            id="held"
            onRender={() => {
              commits.held++
            }}
          >
            <RosterCardSlot source="held" target="draft-team-0" player={1}>
              <span>One</span>
            </RosterCardSlot>
          </Profiler>
          <Profiler
            id="other"
            onRender={() => {
              commits.other++
            }}
          >
            <RosterCardSlot source="other" target="draft-team-1" player={2}>
              <span>Two</span>
            </RosterCardSlot>
          </Profiler>
        </RosterContext.Provider>
      )
    })
    const publish = async (preview: RosterPreview | null): Promise<void> => {
      await act(async () => {
        engine.preview = preview
        for (const listen of engine.listeners) listen(preview)
      })
    }
    await publish(lifted({ y: 0, target: 'draft-team-3', edge: 'before' }))
    const lift = { ...commits }
    // Moves over rows other than these two, or over none, draw neither.
    for (let y = 1; y <= 20; y++)
      await publish(
        lifted({
          y,
          target: y % 2 === 0 ? 'draft-team-3' : undefined,
          edge: y % 3 === 0 ? 'after' : 'before'
        })
      )
    expect(commits).deep.equals(lift)
    // Moving onto a row opens room there: that row draws, once per side.
    await publish(lifted({ y: 21, target: 'draft-team-1', edge: 'before' }))
    const over = { ...commits }
    expect(over.other).greaterThan(lift.other)
    expect(over.held).equals(lift.held)
    await publish(lifted({ y: 22, target: 'draft-team-1', edge: 'before' }))
    expect(commits).deep.equals(over)
    await publish(null)
    expect(commits.held).greaterThan(lift.held)
    expect(commits.other).greaterThan(lift.other)
  })
})
