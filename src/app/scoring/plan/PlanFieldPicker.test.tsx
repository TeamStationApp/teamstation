import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { GestureResponderEvent } from 'react-native'

import type { PlanCell } from '../../../common/gamePlan'
import { preferMotion, restoreMotion } from '../../../test/heldSheets'
import { onSteadyClock } from '../../../test/steadyClock'
import { ThemeProvider } from '../../theme/ThemeContext'
import { DEFENSE_LOCATIONS, TEN_FIELDER_LOCATIONS } from '../DefensiveField'
import type { Position } from '../scoringTypes'
import { ALL_POSITIONS, POSITIONS } from '../scoringTypes'
import {
  CHIP_HEIGHT,
  CHIP_SLIDE,
  CHIP_WIDTH,
  FIELD_ART,
  PICKER_FIELD_HEIGHT,
  PICKER_LOCATIONS,
  pickerFieldWidth,
  pickerLocations,
  PlanFieldPicker,
  targetRect
} from './PlanFieldPicker'
import {
  ENLARGED_LIFT,
  ENLARGED_SCALE,
  type PickerTarget,
  type PlanPoint
} from './planGesture'
import { PLAN_PICKER_WIDTH } from './planLayout'

let root: Root | undefined
let host: HTMLDivElement | undefined
afterEach(async () => {
  await act(async () => {
    root?.unmount()
  })
  root = undefined
  host?.remove()
  host = undefined
  restoreMotion()
})

interface Calls {
  picked: PlanCell[]
  held: Array<[PlanCell, PlanPoint]>
  ended: number
}
async function mount(
  over: PlanCell | null = null,
  width?: number,
  positions: readonly Position[] = POSITIONS
): Promise<Calls> {
  const calls: Calls = { picked: [], held: [], ended: 0 }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <ThemeProvider>
        <PlanFieldPicker
          title="Assign: Babe Ruth #3 (Inn 2)"
          positions={positions}
          value="C"
          over={over}
          {...(width == null ? {} : { width })}
          onPick={value => calls.picked.push(value)}
          onClose={() => undefined}
          onHold={(target, point) => calls.held.push([target, point])}
          onHoldEnd={() => {
            calls.ended++
          }}
        />
      </ThemeProvider>
    )
  })
  return calls
}
const byId = (id: string): HTMLElement =>
  document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!
/** A style's length in points. */
const px = (node: Element, name: 'left' | 'top' | 'width' | 'height'): number =>
  parseFloat(getComputedStyle(node)[name])
/** Where a position's chip sits on the field, in points. */
const chipAt = (position: string): { x: number; y: number } => {
  const wrapper = byId(`Plan pick ${position}`).parentElement!
  return { x: px(wrapper, 'left'), y: px(wrapper, 'top') }
}
/** A field place in points, on the full-width card's field. */
const points = ([x, y]: readonly [number, number]): [number, number] => [
  (pickerFieldWidth(PLAN_PICKER_WIDTH) * x) / 100,
  (PICKER_FIELD_HEIGHT * y) / 100
]

describe('the game plan picker', function () {
  it('is 15% narrower than its old 320 points, its field in the art’s own 3:2', async function () {
    expect(PLAN_PICKER_WIDTH).equals(0.85 * 320)
    await mount()
    expect(px(byId('Plan field picker'), 'width')).equals(0.85 * 320)
    expect(pickerFieldWidth(PLAN_PICKER_WIDTH) / PICKER_FIELD_HEIGHT).equals(
      360 / 240
    )
  })

  it('puts P on the mound, and C, the outfield and nothing else where the Defense tab does', async function () {
    expect(PICKER_LOCATIONS.P).deep.equals(FIELD_ART.mound)
    for (const position of ['C', 'LF', 'CF', 'RF'] as const)
      expect(PICKER_LOCATIONS[position]).deep.equals(
        DEFENSE_LOCATIONS[position]
      )
    await mount()
    const [x, y] = points(FIELD_ART.mound)
    expect(chipAt('P')).deep.equals({
      x: x - CHIP_WIDTH / 2,
      y: y - CHIP_HEIGHT / 2
    })
  })

  it('slides 1B and 2B up and left along the path from first to second, and 3B and SS up and right from third, by half a chip’s diagonal', async function () {
    expect(CHIP_SLIDE).closeTo(Math.hypot(44, 26) / 2, 1e-9)
    expect(CHIP_SLIDE).closeTo(25.6, 0.1)
    for (const [positions, from] of [
      [['1B', '2B'], FIELD_ART.first],
      [['3B', 'SS'], FIELD_ART.third]
    ] as const) {
      const [pathX, pathY] = points(FIELD_ART.second).map(
        (end, axis) => end - points(from)[axis]
      )
      for (const position of positions) {
        const [oldX, oldY] = points(DEFENSE_LOCATIONS[position])
        const [newX, newY] = points(PICKER_LOCATIONS[position])
        const [dx, dy] = [newX - oldX, newY - oldY]
        expect(Math.hypot(dx, dy), position).closeTo(CHIP_SLIDE, 1e-9)
        // Along the path, toward second base: up, and in from its side.
        expect(dx * pathY - dy * pathX, position).closeTo(0, 1e-9)
        expect(dx * pathX + dy * pathY, position).greaterThan(0)
        expect(dy, position).lessThan(0)
        expect(Math.sign(dx), position).equals(
          from === FIELD_ART.first ? -1 : 1
        )
      }
    }
    // A narrower card's field slides them as far, in its own percent.
    const narrow = pickerLocations(200, PICKER_FIELD_HEIGHT)
    const [x1, y1] = DEFENSE_LOCATIONS['1B']
    const [x2, y2] = narrow['1B']
    expect(
      Math.hypot(
        ((x2 - x1) * 200) / 100,
        ((y2 - y1) * PICKER_FIELD_HEIGHT) / 100
      )
    ).closeTo(CHIP_SLIDE, 1e-9)
    // Drawn where the table puts them.
    await mount()
    for (const position of ['1B', '2B', '3B', 'SS']) {
      const [x, y] = points(
        PICKER_LOCATIONS[position as keyof typeof PICKER_LOCATIONS]
      )
      const at = chipAt(position)
      expect(at.x, position).closeTo(x - CHIP_WIDTH / 2, 0.01)
      expect(at.y, position).closeTo(y - CHIP_HEIGHT / 2, 0.01)
    }
  })

  it('draws the held or hovered target’s box half as large again, its bottom three quarters of a box above it, taking no touches', async function () {
    await mount('SS')
    const enlarged = byId('Plan pick enlarged')
    expect(enlarged.textContent).equals('SS')
    expect(getComputedStyle(enlarged).pointerEvents).equals('none')
    const width = px(enlarged, 'width')
    const height = px(enlarged, 'height')
    expect(width).equals(ENLARGED_SCALE * CHIP_WIDTH)
    expect(height).equals(ENLARGED_SCALE * CHIP_HEIGHT)
    // The chip in the card's coordinates, inside its border: past its
    // padding, and its title row and gap.
    const chip = chipAt('SS')
    const chipLeft = 10 + chip.x
    const chipTop = 10 + 28 + 8 + chip.y
    expect(px(enlarged, 'left') + width / 2).closeTo(
      chipLeft + CHIP_WIDTH / 2,
      0.01
    )
    expect(px(enlarged, 'top') + height).closeTo(
      chipTop - ENLARGED_LIFT * CHIP_HEIGHT,
      0.01
    )
    // Over the card's edge, it is kept inside the card.
    await act(async () => {
      root!.unmount()
    })
    host!.remove()
    await mount('CF')
    expect(px(byId('Plan pick enlarged'), 'top')).equals(0)
    await act(async () => {
      root!.unmount()
    })
    host!.remove()
    await mount('')
    const bench = byId('Plan pick enlarged')
    expect(bench.textContent).equals('Bench')
    expect(px(bench, 'left') + px(bench, 'width')).at.most(
      PLAN_PICKER_WIDTH - 2
    )
  })

  it('writes a tapped target, and reports a hold and its release, with no enlarged box until then', async function () {
    const calls = await mount()
    expect(document.querySelector('[data-testid="Plan pick enlarged"]')).equals(
      null
    )
    await act(async () => {
      byId('Plan pick LF').click()
    })
    expect(calls.picked).deep.equals(['LF'])
    const props = (id: string): Record<string, unknown> => {
      const node = byId(id)
      const key = Object.keys(node).find(each =>
        each.startsWith('__reactFiber$')
      )!
      let fiber = Reflect.get(node, key) as {
        memoizedProps: Record<string, unknown>
        return: unknown
      } | null
      while (fiber != null && fiber.memoizedProps.onLongPress == null)
        fiber = fiber.return as typeof fiber
      return fiber!.memoizedProps
    }
    const bench = props('Plan pick bench')
    expect(bench.delayLongPress).equals(300)
    await act(async () => {
      ;(bench.onLongPress as (event: GestureResponderEvent) => void)(
        // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
        { nativeEvent: { pageX: 12, pageY: 34 } } as GestureResponderEvent
      )
      ;(bench.onPressOut as () => void)()
    })
    expect(calls.held).deep.equals([['', { x: 12, y: 34 }]])
    expect(calls.ended).equals(1)
  })

  describe('with a short fielder', function () {
    const TEN = ALL_POSITIONS.slice(0, 10)

    it('keeps every outfield chip apart from every other chip on the 272- and 240-point cards', function () {
      for (const cardWidth of [PLAN_PICKER_WIDTH, 240]) {
        const fieldWidth = pickerFieldWidth(cardWidth)
        const locations = pickerLocations(
          fieldWidth,
          PICKER_FIELD_HEIGHT,
          TEN_FIELDER_LOCATIONS
        )
        const rects = TEN.map(position => ({
          position,
          ...targetRect(position, fieldWidth, locations)
        }))
        // The ten move only the outfield; the infield's chips are the nine's
        // (SS and 2B already touch on the narrow card).
        const outfield = new Set(['SF', 'CF', 'LF', 'RF'])
        for (const a of rects.filter(rect => outfield.has(rect.position)))
          for (const b of rects)
            if (a !== b)
              expect(
                a.x + a.width <= b.x ||
                  b.x + b.width <= a.x ||
                  a.y + a.height <= b.y ||
                  b.y + b.height <= a.y,
                `${a.position} and ${b.position} on ${cardWidth}`
              ).equals(true)
      }
    })

    it('draws SF and CF on the ten-fielder places, and the nine on PICKER_LOCATIONS as before', async function () {
      expect(
        pickerLocations(
          pickerFieldWidth(PLAN_PICKER_WIDTH),
          PICKER_FIELD_HEIGHT
        )
      ).deep.equals(PICKER_LOCATIONS)
      await mount(null, undefined, TEN)
      for (const position of ['SF', 'CF'] as const) {
        const [x, y] = points(TEN_FIELDER_LOCATIONS[position])
        expect(chipAt(position)).deep.equals({
          x: x - CHIP_WIDTH / 2,
          y: y - CHIP_HEIGHT / 2
        })
      }
    })
  })
})

describe('the game plan picker, moving', function () {
  onSteadyClock()
  const wait = async (ms: number): Promise<void> => {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, ms))
    })
  }
  let gone = 0
  let picked = 0
  const measure: React.RefObject<(() => Promise<PickerTarget[]>) | null> = {
    current: null
  }
  const draw = async (
    shown: boolean,
    over: PlanCell | null = null
  ): Promise<void> => {
    if (root == null) {
      host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
    }
    await act(async () => {
      root!.render(
        <ThemeProvider>
          <PlanFieldPicker
            positions={POSITIONS}
            title="Assign: Babe Ruth #3 (Inn 2)"
            value="C"
            over={over}
            shown={shown}
            origin={{ x: 40, y: -20 }}
            measureRef={measure}
            onGone={() => {
              gone++
            }}
            onPick={() => {
              picked++
            }}
            onClose={() => undefined}
          />
        </ThemeProvider>
      )
    })
  }
  const start = async (reduced: boolean): Promise<HTMLElement> => {
    gone = picked = 0
    preferMotion(reduced)
    // The answer is remembered: a card drawn after it starts from it.
    await draw(false)
    await wait(200)
    await act(async () => {
      root!.unmount()
    })
    root = undefined
    host!.remove()
    gone = 0
    await draw(true)
    return byId('Plan field picker')
  }
  const scale = (node: HTMLElement): number =>
    Number(/scale\(([\d.]+)\)/.exec(node.style.transform)![1])

  it('grows from its cell as it fades in, and goes back the same way, taking no taps', async function () {
    const card = await start(false)
    expect(scale(card)).lessThan(0.95)
    expect(Number(card.style.opacity)).lessThan(0.5)
    expect(card.style.transformOrigin).equals('40px -20px')
    await wait(250)
    expect(scale(card)).equals(1)
    expect(Number(card.style.opacity)).equals(1)
    await draw(false)
    expect(getComputedStyle(card.parentElement!).pointerEvents).equals('none')
    expect(measure.current).equals(null)
    await act(async () => {
      for (const button of card.querySelectorAll<HTMLElement>(
        '[role="button"]'
      ))
        button.click()
    })
    expect(picked).equals(0)
    await wait(50)
    expect(scale(card)).lessThan(1)
    expect(scale(card)).greaterThan(0.9)
    expect(gone).equals(0)
    await wait(200)
    expect(gone).equals(1)
    expect(scale(card)).equals(0.9)
    expect(Number(card.style.opacity)).equals(0)
  })

  it('reports its targets where they come to rest while it grows', async function () {
    const card = await start(false)
    card.parentElement!.getBoundingClientRect = () =>
      // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
      ({
        x: 100,
        y: 50,
        left: 100,
        top: 50,
        width: PLAN_PICKER_WIDTH,
        height: 300
      }) as DOMRect
    expect(scale(card)).lessThan(1)
    const targets = await measure.current!()
    expect(targets).has.length(12)
    for (const { value, rect } of targets) {
      const at = targetRect(
        value,
        pickerFieldWidth(PLAN_PICKER_WIDTH),
        PICKER_LOCATIONS
      )
      // Inside the card's border of 1.
      expect(rect).deep.equals({ ...at, x: 101 + at.x, y: 51 + at.y })
    }
  })

  it('only fades with Reduce Motion on', async function () {
    const card = await start(true)
    expect(scale(card)).equals(1)
    expect(Number(card.style.opacity)).lessThan(0.5)
    await wait(250)
    expect(Number(card.style.opacity)).equals(1)
    await draw(false)
    await wait(50)
    expect(scale(card)).equals(1)
    expect(Number(card.style.opacity)).lessThan(1)
    await wait(200)
    expect(gone).equals(1)
  })

  it('eases a lit chip’s colors, and its enlarged copy in and out', async function () {
    await start(false)
    await wait(250)
    const fill = (): string => byId('Plan pick SS').style.backgroundColor
    const border = (): number =>
      parseFloat(byId('Plan pick SS').style.borderTopWidth)
    const off = fill()
    expect(border()).equals(1)
    await draw(true, 'SS')
    const enlarged = byId('Plan pick enlarged')
    const layer = enlarged.parentElement!
    expect(Number(layer.style.opacity)).lessThan(0.5)
    await wait(60)
    const midway = fill()
    expect(border()).greaterThan(1).and.lessThan(2)
    await wait(250)
    expect(border()).equals(2)
    expect(Number(layer.style.opacity)).equals(1)
    expect([off, fill()]).not.includes(midway)
    await draw(true)
    expect(enlarged.isConnected).equals(true)
    await wait(40)
    expect(border()).greaterThan(1).and.lessThan(2)
    await wait(210)
    expect(enlarged.isConnected).equals(false)
    expect(fill()).equals(off)
    expect(border()).equals(1)
  })
})
