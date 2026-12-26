import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AccessibilityInfo, Platform, Text } from 'react-native'

import { MOVE_MS, REDUCED_MS, STALL_MS } from '../components/stateMotion'
import { resetMotionPreference } from '../components/useMotionPreference'
import { ThemeProvider } from '../theme/ThemeContext'
import { RosterDrag, RosterDragGroup } from './RosterDrag'
import { type RosterPageScroll, useRosterGesture } from './RosterDragContext'
import type { RosterGesture } from './rosterGesture'

/** Each row 40 tall, 56 apart, from the top left of the window. */
const rowAt = (index: number): DOMRect => {
  const rect: Pick<DOMRect, 'x' | 'y' | 'left' | 'top' | 'width' | 'height'> = {
    x: 0,
    y: index * 56,
    left: 0,
    top: index * 56,
    width: 100,
    height: 40
  }
  return rect as DOMRect
}

interface Frame {
  /** The card drawn over the list, if one is, and how strongly. */
  over?: { x: number; y: number; opacity: number; held: boolean }
  /** How strongly the first row's own card is drawn in its slot. */
  slot: number
}

describe('a roster card on its way back', function () {
  let root: Root | undefined
  let engine: RosterGesture
  let drops: string[]
  const query = Object.getOwnPropertyDescriptor(
    AccessibilityInfo,
    'isReduceMotionEnabled'
  )

  const wait = async (ms: number): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  }
  const overlay = (): HTMLElement | null =>
    document.querySelector(
      '[data-testid="Roster dragged card"],[data-testid="Roster returning card"]'
    )
  const row = (index: number): HTMLElement =>
    document.querySelector(`[data-roster-target="lineup-${index}"]`)!
  const read = (): Frame => {
    const node = overlay()
    const card = row(0).querySelector<HTMLElement>('[data-testid="card 0"]')!
    let slot = 1
    for (
      let at: HTMLElement | null = card;
      at != null && at !== row(0);
      at = at.parentElement
    )
      if (at.style.opacity !== '') slot *= Number(at.style.opacity)
    if (node == null) return { slot }
    const move = (axis: 'X' | 'Y'): number =>
      Number(
        new RegExp(`translate${axis}\\((-?[\\d.e-]+)px\\)`).exec(
          node.style.transform
        )?.[1]
      )
    return {
      over: {
        x: move('X'),
        y: move('Y'),
        opacity: Number(node.style.opacity),
        held: node.dataset.testid === 'Roster dragged card'
      },
      slot
    }
  }
  /** What is drawn on every frame until no card is over the list. */
  const film = async (most = 1000): Promise<Frame[]> => {
    const frames: Frame[] = [read()]
    const until = Date.now() + most
    while (overlay() != null && Date.now() < until) {
      await act(async () => {
        await new Promise(resolve => requestAnimationFrame(resolve))
      })
      frames.push(read())
    }
    return frames
  }

  async function mount({
    reduced = false,
    page
  }: { reduced?: boolean; page?: RosterPageScroll } = {}): Promise<void> {
    AccessibilityInfo.isReduceMotionEnabled = async () => reduced
    resetMotionPreference()
    drops = []
    function Rows(): React.ReactElement {
      engine = useRosterGesture()
      return (
        <>
          {[0, 1].map(index => (
            <RosterDrag
              key={index}
              playerId={index + 1}
              targetId={`lineup-${index}`}
              insertion="row"
              onDropPlayer={(id, edge) =>
                drops.push(`${id} ${String(edge)} ${index}`)
              }
            >
              <Text testID={`card ${index}`}>{`Card ${index}`}</Text>
            </RosterDrag>
          ))}
        </>
      )
    }
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <RosterDragGroup pageScroll={page}>
            <Rows />
          </RosterDragGroup>
        </ThemeProvider>
      )
    })
    for (const index of [0, 1])
      row(index).getBoundingClientRect = () => rowAt(index)
    await wait(20)
  }
  const source = (index = 0): string => [...engine.sources.keys()][index]
  /** Lifts the first card by (10, 10) and takes it to `x`, `y`. */
  const drag = async (x: number, y: number): Promise<void> => {
    await act(async () => {
      engine.begin(1, 'One', { x: 10, y: 10 }, source())
      await engine.move({ x, y })
    })
    await wait(200)
  }

  beforeEach(function () {
    resetMotionPreference()
  })
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
    document.body.innerHTML = ''
    if (query != null)
      Object.defineProperty(AccessibilityInfo, 'isReduceMotionEnabled', query)
    resetMotionPreference()
  })

  it('travels from the finger to its place, never drawn twice, and is drawn there in the frame it lands', async function () {
    await mount()
    await drag(310, 410)
    expect(read().over).includes({ x: 300, y: 400, held: true })
    await act(async () => {
      await engine.release({ x: 310, y: 410 })
    })
    const frames = await film()
    expect(drops).deep.equals([])
    const moving = frames.slice(0, -1)
    expect(moving.length).greaterThan(4)
    // From where it was let go, and always nearer to its place.
    expect(moving[0].over!.y).greaterThan(300)
    let last = 401
    for (const { over, slot } of moving) {
      expect(over).includes({ opacity: 1, held: false })
      expect(over!.y).within(0, last)
      last = over!.y
      // Not seen in its slot while it is drawn on its way.
      expect(slot).lessThan(0.02)
    }
    expect(moving.some(({ over }) => over!.y > 5 && over!.y < 300)).equals(true)
    expect(last).lessThan(1)
    expect(frames.at(-1)).deep.equals({ slot: 1 })
  })

  it('cross-fades to its place under Reduce Motion', async function () {
    await mount({ reduced: true })
    await drag(310, 410)
    await act(async () => {
      await engine.release({ x: 310, y: 410 })
    })
    const frames = await film()
    const moving = frames.slice(0, -1)
    expect(moving.length).greaterThan(2)
    for (const { over, slot } of moving) {
      expect(over).includes({ x: 300, y: 400 })
      // The two together are one card at most.
      expect(over!.opacity + slot).within(0.7, 1.3)
    }
    expect(moving.some(({ slot }) => slot > 0.05 && slot < 0.95)).equals(true)
    await wait(REDUCED_MS)
    expect(read()).deep.equals({ slot: 1 })
  })

  it('cross-fades with motion on where its list has scrolled its place away', async function () {
    await mount()
    const held = engine.sources.get(source())!
    engine.sources.set(source(), {
      ...held,
      clip: async () => ({ x: 0, y: 100, width: 100, height: 300 })
    })
    await drag(310, 410)
    await act(async () => {
      engine.cancel()
    })
    const frames = await film()
    for (const { over } of frames.slice(0, -1))
      expect(over).includes({ x: 300, y: 400 })
    expect(frames.at(-1)!.over).equals(undefined)
  })

  for (const reduced of [false, true])
    it(`is held at once when picked up on its way${reduced ? ' under Reduce Motion' : ', and eases to the finger'}`, async function () {
      await mount({ reduced })
      await drag(310, 410)
      await act(async () => {
        await engine.release({ x: 310, y: 410 })
      })
      await wait(40)
      const node = overlay()
      expect(node).not.equals(null)
      const { y } = read().over!
      await act(async () => {
        engine.begin(1, 'One', { x: 10, y: 10 }, source())
      })
      expect(engine.active?.id).equals(1)
      // The same view goes on, from where it is drawn.
      expect(overlay()).equals(node)
      await wait(20)
      const turned = read()
      expect(turned.over!.held).equals(true)
      expect(turned.slot).equals(0)
      if (!reduced) expect(turned.over!.y).within(1, y)
      await wait(MOVE_MS + 120)
      expect(read()).deep.equals({
        over: { x: 0, y: 0, opacity: 1, held: true },
        slot: 0
      })
      // The end of the first return lands nothing now, and the card follows
      // and drops as any other.
      await act(async () => {
        await engine.move({ x: 50, y: 30 })
      })
      await wait(30)
      expect(read().over).includes({ x: 40, y: 20 })
      await act(async () => {
        await engine.release({ x: 50, y: 30 })
      })
      expect(drops).deep.equals(['1 after 1'])
      expect(overlay()).equals(null)
      await wait(30)
      expect(read()).deep.equals({ slot: 1 })
    })

  it('lands at once on a valid drop', async function () {
    await mount()
    await drag(50, 5)
    await act(async () => {
      await engine.release({ x: 50, y: 5 })
    })
    expect(drops).deep.equals(['1 before 1'])
    expect(read()).deep.equals({ slot: 1 })
  })

  it('goes on beside another card lifted meanwhile', async function () {
    await mount()
    await drag(310, 410)
    await act(async () => {
      await engine.release({ x: 310, y: 410 })
    })
    await act(async () => {
      engine.begin(2, 'Two', { x: 10, y: 66 }, source(1))
    })
    expect(
      document.querySelector('[data-testid="Roster returning card"]')
        ?.textContent
    ).equals('Card 0')
    await wait(MOVE_MS + 200)
    expect(
      document.querySelector('[data-testid="Roster returning card"]')
    ).equals(null)
    expect(overlay()?.textContent).equals('Card 1')
    expect(read().slot).equals(1)
  })

  it('is drawn in its list again though its end never comes, and with its group gone goes nowhere', async function () {
    await mount()
    await drag(310, 410)
    // A page whose frames have stopped, as a hidden one's do.
    const frame = globalThis.requestAnimationFrame
    globalThis.requestAnimationFrame = () => 0
    try {
      await act(async () => {
        engine.cancel()
      })
      expect(overlay()).not.equals(null)
      await wait(MOVE_MS + STALL_MS + 60)
      expect(overlay()).equals(null)
    } finally {
      globalThis.requestAnimationFrame = frame
    }
    await act(async () => {
      root!.unmount()
    })
    root = undefined
    expect(engine.carries).equals(false)
    expect(engine.returning.size).equals(0)
  })

  it('works out its course on the UI thread in the phone apps', async function () {
    const platform = Platform as { OS: string }
    const previous = platform.OS
    await mount()
    await drag(310, 410)
    platform.OS = 'ios'
    try {
      await act(async () => {
        await engine.release({ x: 310, y: 410 })
      })
      const frames = await film()
      expect(frames.length).greaterThan(4)
      expect(
        frames.some(({ over }) => over != null && over.y > 5 && over.y < 395)
      ).equals(true)
      expect(frames.at(-1)).deep.equals({ slot: 1 })
    } finally {
      platform.OS = previous
    }
  })
})
