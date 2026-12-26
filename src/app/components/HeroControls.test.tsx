import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'

import {
  type FrameClock,
  installFrameClock,
  realFramesDone
} from '../../test/frameClock'
import { mount, preferMotion, redraw, unmount } from '../../test/gameFormDom'
import type { Follow } from './FollowButton'
import { HeroControls, type HeroControlsProps } from './HeroControls'

const follow: Follow = {
  shown: true,
  following: true,
  busy: false,
  press: () => undefined,
  name: 'Demo Hawks'
}

type Drawn = Partial<Omit<HeroControlsProps, 'gear'>> & {
  shown?: boolean
  onPress?: () => void
}
const controls = ({
  shown = true,
  onPress,
  ...rest
}: Drawn = {}): React.ReactElement => (
  <HeroControls
    testID="controls"
    kind="Team"
    {...rest}
    gear={{ shown, label: 'Team settings', onPress, testID: 'gear' }}
  />
)

const byId = (id: string): HTMLElement =>
  document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!
const row = (): HTMLElement => byId('controls')
const stack = (): HTMLElement => byId('hero-stack')
const slot = (): HTMLElement => byId('slide-slot')
const gears = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>('[aria-label="Team settings"]')
]
const style = (node: Element): CSSStyleDeclaration => getComputedStyle(node)
const px = (value: string): number => {
  const read = parseFloat(value)
  return Number.isNaN(read) ? 0 : read
}
/** The words of each of a view's children, in order. */
const words = (node: HTMLElement): string[] =>
  [...node.children].map(child => child.textContent ?? '')

describe('HeroControls', function () {
  let restoreMotion: () => void
  beforeEach(() => {
    restoreMotion = preferMotion(false)
  })
  afterEach(async () => {
    await unmount()
    restoreMotion()
  })

  it('draws the place, the kind and the gear in one row from the top, evenly spaced', async function () {
    await mount(controls({ place: '1st Place', placeBeside: true }))
    expect(row().children).length(3)
    expect(words(row()).slice(0, 2)).deep.equals(['1st Place', 'Team'])
    expect(row().children[1]).equals(stack())
    expect(row().children[2]).equals(slot())
    const drawn = style(row())
    expect(drawn.flexDirection).equals('row')
    expect(drawn.alignItems).equals('flex-start')
    expect(drawn.alignSelf).equals('flex-start')
    expect(drawn.flexShrink).equals('0')
    const between = px(style(row().children[0]).paddingRight)
    expect(between).equals(8)
    // The gear's target, 48 square, over the pill by 8.
    expect(slot().style.width).equals('48px')
    expect(slot().style.height).equals('48px')
    expect(slot().style.alignSelf).equals('flex-start')
    expect(slot().style.marginLeft).equals('-8px')
    const [gear] = gears()
    const empty = 48 - px(style(gear.firstElementChild!).width)
    expect(empty).equals(16)
    // What shows between the kind and the disc is what is between two pills.
    expect(empty + px(slot().style.marginLeft)).equals(between)
    expect(px(style(stack()).paddingRight)).equals(0)
    expect(px(style(stack()).marginRight)).equals(0)
  })

  it('stacks the place and Follow under the kind at the right, with no gap for one that is absent', async function () {
    const placed = { place: '1st Place', shown: false }
    for (const [given, held] of [
      [{ shown: false }, ['Team']],
      [placed, ['Team', '1st Place']],
      [{ ...placed, follow }, ['Team', '1st Place', 'Following']],
      [{ shown: false, follow }, ['Team', 'Following']],
      [{ shown: false, follow: { ...follow, following: undefined } }, ['Team']],
      [{ shown: false, follow: { ...follow, shown: false } }, ['Team']]
    ] as Array<[Drawn, string[]]>) {
      await mount(controls(given))
      expect(words(stack())).deep.equals(held)
      // Nothing is before the stack, and nothing spreads or stretches it.
      expect(row().firstElementChild).equals(stack())
      const drawn = style(stack())
      expect(drawn.alignItems).equals('flex-end')
      expect(drawn.alignSelf).not.equals('stretch')
      expect(drawn.justifyContent).not.equals('space-between')
      for (const node of [row(), stack()])
        expect(px(style(node).columnGap) + px(style(node).rowGap)).equals(0)
      for (const under of [...stack().children].slice(1)) {
        expect(style(under).alignSelf).equals('flex-end')
        expect(px(style(under).paddingTop)).equals(4)
      }
      await unmount()
    }
  })

  it('takes no room for a gear nobody has, and draws none', async function () {
    await mount(controls({ shown: false }))
    expect(px(slot().style.width)).equals(0)
    expect(px(slot().style.height)).equals(0)
    expect(px(slot().style.marginLeft)).equals(0)
    expect(px(style(row()).paddingLeft)).equals(0)
    expect(px(row().style.marginLeft)).equals(0)
    expect(gears()).length(0)
    expect(document.querySelector('[role="button"]')).equals(null)
  })

  it('presses the gear once, on a target 48 square', async function () {
    let presses = 0
    await mount(
      controls({
        onPress: () => {
          presses++
        }
      })
    )
    const [gear] = gears()
    expect(byId('gear').contains(gear)).equals(true)
    expect(style(gear).width).equals('48px')
    expect(style(gear).height).equals('48px')
    await act(async () => {
      gear.click()
    })
    expect(presses).equals(1)
    // A card whose gear has nothing to open yet takes the press.
    await redraw(controls())
    await act(async () => {
      gears()[0].click()
    })
    expect(presses).equals(1)
  })

  describe('as the gear comes and goes', function () {
    let clock: FrameClock | undefined
    afterEach(() => {
      clock?.restore()
      clock = undefined
    })
    /** What the gear adds to the row: its padding, its margin and the slot. */
    const room = (): number =>
      px(style(row()).paddingLeft) +
      px(row().style.marginLeft) +
      px(slot().style.width) +
      px(slot().style.marginLeft)
    /**
     * Redraws as given and steps to the end, reading the room in the render
     * itself and on every frame, with `midway` drawn part-way through.
     */
    async function run(
      from: Drawn,
      to: Drawn,
      midway: Drawn = to
    ): Promise<{ rooms: number[]; widths: number[] }> {
      await mount(controls(from))
      await act(realFramesDone)
      clock = installFrameClock(performance.now())
      await redraw(controls(to))
      const rooms = [room()]
      const widths = [px(slot().style.width)]
      for (let frame = 0; frame < 20; frame++) {
        if (frame === 5) {
          await redraw(controls(midway))
          rooms.push(room())
        }
        await act(async () => {
          clock!.advance(16)
        })
        rooms.push(room())
        widths.push(px(slot().style.width))
      }
      return { rooms, widths }
    }
    function settled(rooms: number[], at: number): void {
      for (const [index, read] of rooms.entries())
        expect(read, `reading ${index}`).closeTo(at, 0.01)
    }
    /** The slot slid, from one end to the other. */
    function slid(widths: number[], from: number, to: number): void {
      expect(widths[0]).equals(from)
      expect(widths.at(-1)).equals(to)
      expect(widths.some(width => width > 1 && width < 47)).equals(true)
    }

    it('is as wide as it ends up on every frame, both ways', async function () {
      const place = { place: '1st Place', placeBeside: true }
      const came = await run({ ...place, shown: false }, place)
      settled(came.rooms, 40)
      slid(came.widths, 0, 48)
      clock!.restore()
      await unmount()
      const went = await run(place, { ...place, shown: false })
      settled(went.rooms, 0)
      slid(went.widths, 48, 0)
      expect(gears()).length(0)
    })

    it('counts a place that joins part-way, and a Follow the gear replaces', async function () {
      const joined = await run(
        { shown: false, placeBeside: true },
        { placeBeside: true },
        { placeBeside: true, place: '2nd Place' }
      )
      settled(joined.rooms, 40)
      expect(words(row())[0]).equals('2nd Place')
      clock!.restore()
      await unmount()
      const replaced = await run({ shown: false, follow }, {})
      settled(replaced.rooms, 40)
      expect(words(stack())).deep.equals(['Team'])
    })
  })
})
