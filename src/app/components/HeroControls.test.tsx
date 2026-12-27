import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act } from 'react'
import { Dimensions } from 'react-native'

import { copyOf } from '../../test/fadingCopy'
import {
  type FrameClock,
  installFrameClock,
  realFramesDone
} from '../../test/frameClock'
import {
  motionSwitch,
  mount,
  preferMotion,
  redraw,
  unmount
} from '../../test/gameFormDom'
import { heightOf, layOutInside } from '../../test/miniLayout'
import { fakeWindowSize } from '../../test/windowSize'
import type { Follow } from './FollowButton'
import { HeroControls, type HeroControlsProps } from './HeroControls'

const follow: Follow = {
  shown: true,
  following: true,
  asking: false,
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
/** The kind pill, and the place where it is beside it. */
const level = (): HTMLElement => stack().firstElementChild as HTMLElement
const slot = (): HTMLElement => byId('slide-slot')
const gears = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>('[aria-label="Team settings"]')
]
const style = (node: Element): CSSStyleDeclaration => getComputedStyle(node)
const px = (value: string): number => {
  const read = parseFloat(value)
  return Number.isNaN(read) ? 0 : read
}
/** The words of each of a view's children that shows any, in order. */
const words = (node: HTMLElement): string[] =>
  [...node.children]
    .map(child => child.textContent ?? '')
    .filter(drawn => drawn !== '')
const leaf = (label: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('[dir="auto"]')].find(
    node => node.textContent === label
  )
/** The box under the kind pill that a pill is in. */
const boxOf = (label: string): HTMLElement =>
  [...stack().children].find(child =>
    child.contains(leaf(label)!)
  ) as HTMLElement

describe('HeroControls', function () {
  let restoreMotion: () => void
  let restoreWindow: () => void
  beforeEach(() => {
    restoreMotion = preferMotion(false)
    restoreWindow = fakeWindowSize({ width: 390 })
  })
  afterEach(async () => {
    await unmount()
    restoreMotion()
    restoreWindow()
  })

  it('draws the place, the kind and the gear in one row from the top, evenly spaced', async function () {
    await mount(controls({ place: '1st Place', placeBeside: true }))
    expect([...row().children]).deep.equals([stack(), slot()])
    expect(words(level())).deep.equals(['1st Place', 'Team'])
    const drawn = style(row())
    expect(drawn.flexDirection).equals('row')
    expect(drawn.alignItems).equals('flex-start')
    expect(drawn.alignSelf).equals('flex-start')
    expect(drawn.flexShrink).equals('0')
    const between = px(
      style(copyOf(leaf('1st Place')!).view.firstElementChild!).paddingRight
    )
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
      // Nothing shows before the kind, and nothing spreads or stretches them.
      expect(heightOf(level().firstElementChild!)).equals(0)
      expect(words(row())[0]).equals(held.join(''))
      const drawn = style(stack())
      expect(drawn.alignItems).equals('flex-end')
      expect(drawn.alignSelf).not.equals('stretch')
      expect(drawn.justifyContent).not.equals('space-between')
      for (const node of [row(), stack()])
        expect(px(style(node).columnGap) + px(style(node).rowGap)).equals(0)
      for (const label of held.slice(1)) {
        // The box reaches further left than its pill, which is at its right.
        const box = boxOf(label)
        expect(style(box).alignSelf).equals('stretch')
        expect(style(box).marginLeft).equals('-64px')
        expect(style(box.firstElementChild!).paddingLeft).equals('64px')
        const { view } = copyOf(leaf(label)!)
        expect(style(view.parentElement!).alignSelf).equals('flex-end')
        expect(px(style(view.firstElementChild!).paddingTop)).equals(4)
      }
      for (const under of [...stack().children].slice(1))
        if (under.textContent === '') expect(heightOf(under)).equals(0)
      await unmount()
    }
  })

  it('puts the place under the kind pill where the pane is too narrow for the text size, for the gear to stay on the card', async function () {
    const saved = Object.getOwnPropertyDescriptor(Dimensions, 'get')!
    const get = Dimensions.get.bind(Dimensions)
    try {
      for (const [width, fontScale, beside] of [
        [320, 1, false],
        [360, 1, true],
        [360, 1.353, false],
        [375, 1.353, true],
        [393, 1.786, false],
        [1024, 3.118, true]
      ] as const) {
        Object.defineProperty(Dimensions, 'get', {
          configurable: true,
          value: (key: Parameters<typeof Dimensions.get>[0]) => ({
            ...get(key),
            width,
            fontScale
          })
        })
        await mount(controls({ place: '1st Place', placeBeside: true }))
        const at = `${width} at ${fontScale}`
        expect(level().contains(leaf('1st Place')!), at).equals(beside)
        expect(words(stack()), at).deep.equals(
          beside ? ['1st PlaceTeam'] : ['Team', '1st Place']
        )
        await unmount()
      }
    } finally {
      Object.defineProperty(Dimensions, 'get', saved)
    }
  })

  it('takes no room for a gear nobody has, and draws none', async function () {
    await mount(controls({ shown: false }))
    expect(px(slot().style.width)).equals(0)
    // No taller than the tile, which its row has anyway.
    expect(px(slot().style.height)).equals(36)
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
      expect(words(level())[0]).equals('2nd Place')
      clock!.restore()
      await unmount()
      const replaced = await run({ shown: false, follow }, {})
      settled(replaced.rooms, 40)
      expect(words(stack())).deep.equals(['Team'])
    })
  })

  describe('as the place and Follow come and go', function () {
    let clock: FrameClock | undefined
    let laid: ReturnType<typeof layOutInside> | undefined
    beforeEach(() => {
      laid = layOutInside(row)
    })
    afterEach(() => {
      clock?.restore()
      laid?.restore()
      clock = laid = undefined
    })
    /**
     * Redraws as given, and reads the pill's fade and its box's height in the
     * render itself and on every frame until all is at rest.
     */
    async function run(
      label: string,
      from: Drawn,
      to: Drawn
    ): Promise<{ opacities: number[]; heights: number[] }> {
      await mount(controls(from))
      await laid!.tell()
      const box = leaf(label) == null ? undefined : boxOf(label)
      await act(realFramesDone)
      clock = installFrameClock(performance.now())
      await redraw(controls(to))
      const pill = leaf(label)!
      const under = box ?? boxOf(label)
      const opacities: number[] = []
      const heights: number[] = []
      for (let frame = 0; frame < 20; frame++) {
        if (pill.isConnected) {
          const copy = copyOf(pill)
          opacities.push(copy.opacity)
          expect(copy.leaving, `frame ${frame}`).equals(box != null)
          if (copy.leaving) {
            // Out of the flow, at its right edge, in the width it had.
            expect(copy.view.style.width).equals('100px')
            expect(style(copy.view).right).equals('0px')
          }
        }
        if (under != null) heights.push(heightOf(under))
        await act(async () => {
          clock!.advance(16)
        })
      }
      return { opacities, heights }
    }
    it('stands with what it has at the first draw', async function () {
      clock = installFrameClock(performance.now())
      await mount(controls({ shown: false, place: '1st Place', follow }))
      for (const label of ['1st Place', 'Following']) {
        expect(copyOf(leaf(label)!).opacity).equals(1)
        expect(heightOf(boxOf(label))).greaterThan(20)
      }
      await unmount()
      await mount(controls({ place: '1st Place', placeBeside: true }))
      expect(copyOf(leaf('1st Place')!).opacity).equals(1)
      expect(slot().style.width).equals('48px')
      expect(slot().style.opacity).equals('1')
    })

    const midway = (reads: number[], low: number, high: number): number =>
      reads.filter(read => read > low && read < high).length

    it('fades the place beside the kind pill in and out where it stands', async function () {
      const placed = { place: '1st Place', placeBeside: true }
      const came = await run('1st Place', { placeBeside: true }, placed)
      expect(came.opacities[0]).equals(0)
      expect(midway(came.opacities, 0, 1)).greaterThan(3)
      expect(came.opacities.at(-1)).equals(1)
      clock!.restore()
      await unmount()
      await mount(controls(placed))
      await laid!.tell()
      const pill = leaf('1st Place')!
      await redraw(controls({ placeBeside: true }))
      const copy = copyOf(pill)
      expect(copy.leaving).equals(true)
      expect(copy.view.style.width).equals('100px')
      expect(style(copy.view).right).equals('0px')
      // From the top, however short its box gets as it leaves.
      expect(style(copy.view).top).equals('0px')
      expect(copy.view.style.bottom).equals('')
    })

    it('keeps a place that leaves beside the kind pill, whatever comes under it', async function () {
      const place = '1st Place'
      await mount(controls({ place, placeBeside: true }))
      await laid!.tell()
      const pill = leaf(place)!
      await redraw(controls({ place, shown: false }))
      expect(copyOf(pill).leaving).equals(true)
      expect(level().contains(pill)).equals(true)
      expect(level().contains(leaf('Team')!)).equals(true)
      expect(
        [...stack().children].filter(child => child.textContent === place)
      ).length(1)
    })

    it('changes the row’s height one way as the gear and Follow change places', async function () {
      const visitor = { shown: false, follow }
      const manager = { follow: { ...follow, shown: false } }
      for (const [from, to] of [
        [visitor, manager],
        [manager, visitor]
      ]) {
        await mount(controls(from))
        await laid!.tell()
        await act(realFramesDone)
        clock = installFrameClock(performance.now())
        const tall = [heightOf(row())]
        await redraw(controls(to))
        for (let frame = 0; frame < 20; frame++) {
          tall.push(heightOf(row()))
          await act(async () => {
            clock!.advance(16)
          })
        }
        const way = Math.sign(tall.at(-1)! - tall[0])
        expect(way).equals(from === visitor ? -1 : 1)
        for (const [at, height] of tall.entries())
          if (at > 0)
            expect((height - tall[at - 1]) * way, `frame ${at}`).at.least(-0.5)
        clock.restore()
        await unmount()
      }
    })

    it('takes the row to its tile’s height over the whole slide, with nothing in the gear’s place', async function () {
      for (const shown of [false, true]) {
        await mount(controls({ shown: !shown }))
        await laid!.tell()
        await act(realFramesDone)
        clock = installFrameClock(performance.now())
        await redraw(controls({ shown }))
        const tall: number[] = []
        for (let frame = 0; frame < 20; frame++) {
          tall.push(heightOf(row()))
          await act(async () => {
            clock!.advance(16)
          })
        }
        expect([tall[0], tall.at(-1)]).deep.equals(shown ? [36, 48] : [48, 36])
        expect(midway(tall, 36.2, 47.8), `shown ${shown}`).greaterThan(3)
        for (const [at, height] of tall.entries())
          if (at > 0)
            expect(Math.abs(height - tall[at - 1]), `frame ${at}`).lessThan(6)
        clock.restore()
        await unmount()
      }
    })

    it('goes to its settled height at once for a Follow still asked for, however late it comes', async function () {
      const asked = { ...follow, following: undefined, asking: true }
      const failed = { ...asked, asking: false }
      for (const [answer, at] of [
        [follow, 1],
        [follow, 15],
        [failed, 1],
        [failed, 15]
      ] as Array<[Follow, number]>) {
        await mount(controls({ follow: { ...follow, shown: false } }))
        await laid!.tell()
        await act(realFramesDone)
        clock = installFrameClock(performance.now())
        const tall = [heightOf(row())]
        await redraw(controls({ shown: false, follow: asked }))
        for (let frame = 0; frame < 40; frame++) {
          if (frame === at)
            await redraw(controls({ shown: false, follow: answer }))
          tall.push(heightOf(row()))
          await act(async () => {
            clock!.advance(16)
          })
        }
        // The gear's 48; the kind pill, the gap and Follow's 36; a card's tile, for the pill alone.
        expect(tall[0]).equals(48)
        expect(tall.at(-1)).equals(answer === follow ? 60 : 36)
        // One way for a Follow that comes; for none, up and then down.
        const top =
          answer === follow
            ? tall.length - 1
            : tall.lastIndexOf(Math.max(...tall))
        if (at === 15) expect(tall[at]).closeTo(60, 0.5)
        for (const [index, height] of tall.entries()) {
          if (index === 0) continue
          const step = (height - tall[index - 1]) * (index <= top ? 1 : -1)
          expect(step, `frame ${index}`).at.least(-0.5)
          expect(step, `frame ${index}`).at.most(27)
        }
        clock.restore()
        await unmount()
      }
    })

    it('goes to the height of a place alone where no answer for Follow came', async function () {
      const failed = { ...follow, following: undefined }
      const place = '1st Place'
      await mount(controls({ place, follow: { ...failed, shown: false } }))
      await laid!.tell()
      await act(realFramesDone)
      clock = installFrameClock(performance.now())
      await redraw(
        controls({ place, shown: false, follow: { ...failed, asking: true } })
      )
      const run = async (): Promise<number> => {
        for (let frame = 0; frame < 40; frame++)
          await act(async () => {
            clock!.advance(16)
          })
        return heightOf(slot())
      }
      // The kind pill 20, the place and its gap 28, Follow and its gap 40.
      expect(await run()).closeTo(88, 0.5)
      await redraw(controls({ place, shown: false, follow: failed }))
      expect(await run()).closeTo(48, 0.5)
    })

    it('opens the row and the slot in one frame with Reduce Motion on', async function () {
      restoreMotion()
      restoreMotion = preferMotion(true)
      await mount(controls({ shown: false }))
      clock = installFrameClock(performance.now())
      for (const shown of [true, false]) {
        await redraw(controls({ shown }))
        const open = shown ? 1 : 0
        expect(px(row().style.paddingLeft)).equals(40 * open)
        expect(px(row().style.marginLeft)).equals(-40 * open)
        expect(px(slot().style.width)).equals(48 * open)
        expect(px(slot().style.height)).equals(shown ? 48 : 36)
      }
    })

    it('keeps a gear that came with Reduce Motion on as it is turned off', async function () {
      restoreMotion()
      restoreMotion = preferMotion(true)
      const turn = motionSwitch()
      await mount(controls({ shown: false }))
      await redraw(controls())
      await act(realFramesDone)
      await turn(false)
      await act(realFramesDone)
      expect(px(row().style.paddingLeft)).equals(40)
      expect(px(row().style.marginLeft)).equals(-40)
      expect(px(slot().style.width)).equals(48)
      expect(px(slot().style.height)).equals(48)
      expect(px(slot().style.marginLeft)).equals(-8)
    })

    const visitor = { shown: false, follow }
    const unknown = { ...follow, following: undefined, asking: true }
    for (const [what, label, without, held] of [
      [
        'a member’s place',
        '2nd Place',
        { shown: false },
        { shown: false, place: '2nd Place' }
      ],
      [
        'a place above Follow',
        '2nd Place',
        visitor,
        { ...visitor, place: '2nd Place' }
      ],
      ['Follow', 'Following', { shown: false, follow: unknown }, visitor]
    ] as Array<[string, string, Drawn, Drawn]>)
      it(`grows ${what} under the kind pill as it fades in, and shrinks it away`, async function () {
        const came = await run(label, without, held)
        expect(came.opacities[0]).equals(0)
        expect(came.opacities.at(-1)).equals(1)
        expect(came.heights[0]).lessThan(1)
        const whole = came.heights.at(-1)!
        expect(whole).greaterThan(20)
        expect(midway(came.heights, 1, whole - 1)).greaterThan(3)
        expect(came.heights).deep.equals(
          [...came.heights].sort((a, b) => a - b)
        )
        clock!.restore()
        await unmount()
        const went = await run(label, held, without)
        expect(midway(went.opacities, 0, 1)).greaterThan(3)
        expect(went.heights[0]).closeTo(whole, 1)
        expect(went.heights.at(-1)).lessThan(1)
        expect(leaf(label)).equals(undefined)
      })
  })
})
