import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import {
  RosterCardSlot,
  rosterSlotCardStyle,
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
      outOfFlow: false,
      height: 'auto',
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
        outOfFlow: true,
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

  it('keeps a division row in the flow at its own height, closing only the row lifted', async function () {
    // At rest, whether or not its list is sorted, nothing is measured.
    for (const player of [undefined, 3])
      expect(layout(null, { target: 'division-2', player })).deep.equals({
        animated: true,
        outOfFlow: false,
        height: 'auto',
        marginTop: 0,
        marginBottom: 0,
        opacity: 1,
        duration: 0
      })
    expect(
      layout(lifted(), { source: 'held', target: 'division-2', player: 3 })
    ).includes({ outOfFlow: false, height: 0, opacity: 0, duration: 160 })
    const engine = new RosterGesture(() => undefined)
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    let draws = 0
    function Row(): React.ReactElement {
      draws++
      return <span>10U</span>
    }
    await act(async () => {
      root!.render(
        <RosterContext.Provider value={engine}>
          <RosterCardSlot source="a" target="division-0" player={1}>
            <Row />
          </RosterCardSlot>
        </RosterContext.Provider>
      )
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 60))
    })
    const slot = host.firstElementChild as HTMLElement
    const view = slot.firstElementChild as HTMLElement
    expect(slot.style.height).equals('auto')
    expect(view.style.position).not.equals('absolute')
    // Drawn once: no measure comes back to draw it again.
    expect(draws).equals(1)
    // Lifted, it closes from the height it was lifted at.
    await act(async () => {
      engine.preview = lifted({ source: 'a' })
      for (const listen of engine.listeners) listen(engine.preview)
    })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 60))
    })
    const closing = parseFloat(slot.style.height)
    expect(closing).within(0, card.height)
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 300))
    })
    expect(slot.style.height).equals('0px')
    // Dropped, it stands at its card's own height at once.
    await act(async () => {
      engine.preview = null
      for (const listen of engine.listeners) listen(null)
      await new Promise(resolve => setTimeout(resolve, 60))
    })
    expect(host.firstElementChild).equals(slot)
    expect(slot.style.height).equals('auto')
    expect(view.style.opacity).equals('1')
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
