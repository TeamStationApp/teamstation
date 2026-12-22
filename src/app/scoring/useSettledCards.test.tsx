import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import React, { act, useMemo, useRef } from 'react'
import { flushSync } from 'react-dom'
import { Platform, Text, View } from 'react-native'
import Animated, { useAnimatedStyle } from 'react-native-reanimated'

import { mount, preferMotion, settle, unmount } from '../../test/gameFormDom'
import { onSteadyClock } from '../../test/steadyClock'
import { useEasedNumber } from '../components/useEasedNumber'
import { useMotionPreference } from '../components/useMotionPreference'
import { SettledWidth } from './SettledList'
import { SettledListContext, useSettledCards } from './useSettledCards'

/** Where the page lays out each card, by name; the list is at 100, 200. */
const places: Record<string, { x: number; y: number }> = {}
const LIST = { x: 100, y: 200 }

/** How far from its place a card is drawn: its offset and its translation. */
const shift = (node: {
  style: Pick<CSSStyleDeclaration, 'transform' | 'left' | 'top'>
}): { x: number; y: number } => {
  const { transform, left, top } = node.style
  const part = (axis: string): number =>
    Number(
      new RegExp(`translate${axis}\\((-?[\\d.e-]+)px\\)`).exec(
        transform
      )?.[1] ?? 0
    )
  return {
    x: part('X') + (left === '' ? 0 : Number.parseFloat(left)),
    y: part('Y') + (top === '' ? 0 : Number.parseFloat(top))
  }
}

let ends: Record<string, () => void> = {}
/** How long drawing cards more than once has taken. */
let late = 0
let redraw: (next: { atOnce?: boolean; still?: boolean }) => void

function Card({
  name,
  still
}: {
  name: string
  still?: boolean
}): React.ReactElement {
  const { measured, style, end, offset } = useSettledCards({ still })
  ends[name] = end
  // Drawing a card once more in the same change takes a slow page its time.
  const last = useRef(offset)
  if (last.current !== offset) {
    last.current = offset
    late += 40
  }
  return (
    <Animated.View ref={measured} testID={name} style={style}>
      <Text>{name}</Text>
    </Animated.View>
  )
}

function List(): React.ReactElement {
  const list = useRef<React.ComponentRef<typeof View>>(null)
  const [{ atOnce = false, still = false }, set] = React.useState<{
    atOnce?: boolean
    still?: boolean
  }>({})
  redraw = set
  useMotionPreference()
  const settled = useMemo(() => ({ list, atOnce }), [atOnce])
  // Something else the same change eases, as the selector does its width.
  const width = useEasedNumber(pending == null ? 0 : 1)
  const beside = useAnimatedStyle(() => ({ width: width.value * 100 }))
  return (
    <SettledListContext.Provider value={settled}>
      <View ref={list} testID="list">
        {Object.keys(places).map(name => (
          <Card key={name} name={name} still={still} />
        ))}
        <Animated.View testID="beside" style={beside} />
      </View>
    </SettledListContext.Provider>
  )
}

const card = (name: string): HTMLElement =>
  document.querySelector(`[data-testid="${name}"]`)!

/** Lays the cards out anew in the commit that draws them again. */
async function arrange(
  next: Record<string, { x: number; y: number }>,
  how: { atOnce?: boolean; still?: boolean } = {}
): Promise<void> {
  await act(async () => {
    // As the hook reads it: the old place as it draws, the new once it has.
    pending = next
    redraw({ ...how })
  })
}
let pending: Record<string, { x: number; y: number }> | undefined

/** What Reanimated draws of a card. */
type Eased = Pick<CSSStyleDeclaration, 'transform' | 'opacity'>

/** What a card looks like now: where in its list, and how opaque. */
const look = (
  name: string,
  { transform, opacity }: Eased = card(name).style
): { x: number; y: number; opacity: number } => {
  const { left, top } = card(name).style
  const by = shift({ style: { transform, left, top } })
  return {
    x: places[name].x + by.x,
    y: places[name].y + by.y,
    opacity: opacity === '' ? 1 : Number(opacity)
  }
}

/**
 * `arrange`, answering what each card looks like as its commit is first
 * drawn on a phone: what React committed, with what Reanimated drew before
 * it. The UI thread hears of the shared values a commit sets only after it has
 * mounted that commit; here Reanimated would have drawn them already.
 */
async function firstLook(
  next: Record<string, { x: number; y: number }>,
  how: { atOnce?: boolean; still?: boolean } = {}
): Promise<Record<string, ReturnType<typeof look>>> {
  let looks: Record<string, ReturnType<typeof look>> = {}
  const eased = new Map<string, Eased>(
    Object.keys(next).map(name => {
      const { transform, opacity } = card(name).style
      return [name, { transform, opacity }]
    })
  )
  await act(async () => {
    pending = next
    flushSync(() => {
      redraw({ ...how })
    })
    looks = Object.fromEntries(
      Object.keys(next).map(name => [name, look(name, eased.get(name))])
    )
  })
  return looks
}

describe('roster cards settle', function () {
  onSteadyClock()
  let restore: () => void
  const proto = window.HTMLElement.prototype
  beforeEach(function () {
    for (const name of Object.keys(places)) Reflect.deleteProperty(places, name)
    Object.assign(places, { Judge: { x: 0, y: 0 }, Ohtani: { x: 0, y: 64 } })
    ends = {}
    pending = undefined
    // Each card is read once as it is drawn, then once after the commit.
    const reads = new Map<string, number>()
    Object.defineProperty(proto, 'getBoundingClientRect', {
      configurable: true,
      value(this: HTMLElement) {
        const name = this.dataset.testid ?? ''
        if (name === 'list') return { ...LIST, width: 300, height: 400 }
        if (!(name in places)) return { x: 0, y: 0, width: 0, height: 0 }
        const count = (reads.get(name) ?? 0) + 1
        if (pending == null) reads.delete(name)
        else reads.set(name, count)
        const at = pending != null && count > 1 ? pending[name] : places[name]
        if (pending != null && count > 1) places[name] = pending[name]
        const by = shift(this)
        return {
          x: LIST.x + at.x + by.x,
          y: LIST.y + at.y + by.y,
          width: 140,
          height: 48
        }
      }
    })
    cleared = () => {
      reads.clear()
      pending = undefined
    }
  })
  let cleared: () => void
  afterEach(async function () {
    await unmount()
    Reflect.deleteProperty(proto, 'getBoundingClientRect')
    restore()
  })
  async function draw(reduced = false): Promise<void> {
    restore = preferMotion(reduced)
    await mount(<List />)
    // Drawn again, now that the setting has been heard.
    await arrange({ ...places })
    cleared()
  }
  const swapped = { Judge: { x: 0, y: 64 }, Ohtani: { x: 0, y: 0 } }

  it('starts each card from its old place in the commit, and eases it home', async function () {
    await draw()
    expect(shift(card('Judge'))).deep.equals({ x: 0, y: 0 })
    await arrange(swapped)
    cleared()
    expect(shift(card('Judge')).y).lessThan(-20)
    expect(shift(card('Ohtani')).y).greaterThan(20)
    await settle(60)
    expect(shift(card('Judge')).y)
      .greaterThan(-64)
      .and.lessThan(0)
    await settle(300)
    expect(shift(card('Judge')).y).equals(0)
    expect(shift(card('Ohtani')).y).equals(0)
  })

  it('moves on both axes, into the other column', async function () {
    await draw()
    await arrange({ Judge: { x: 0, y: 0 }, Ohtani: { x: 150, y: 0 } })
    cleared()
    const from = shift(card('Ohtani'))
    expect(from.x).lessThan(-20)
    expect(from.y).greaterThan(5)
    expect(shift(card('Judge')), 'never moved').deep.equals({ x: 0, y: 0 })
    await settle(400)
    expect(shift(card('Ohtani'))).deep.equals({ x: 0, y: 0 })
  })

  it('goes on from where it is part-way through a move', async function () {
    await draw()
    await arrange({ Judge: { x: 0, y: 200 }, Ohtani: places.Ohtani })
    cleared()
    await settle(30)
    const midway = 200 + shift(card('Judge')).y
    expect(midway).greaterThan(0).and.lessThan(200)
    await arrange({ Judge: { x: 0, y: 0 }, Ohtani: places.Ohtani })
    cleared()
    // Seen where it was, give or take a frame of its move.
    expect(shift(card('Judge')).y)
      .greaterThan(0)
      .and.lessThan(200)
    await settle(400)
    expect(shift(card('Judge')).y).equals(0)
  })

  it('settles at once on a drop, in a still card, and when a drag begins', async function () {
    await draw()
    await arrange(swapped, { atOnce: true })
    cleared()
    await settle(30)
    expect(shift(card('Judge')).y).equals(0)
    await arrange(
      { Judge: { x: 0, y: 0 }, Ohtani: { x: 0, y: 64 } },
      { still: true }
    )
    cleared()
    expect(shift(card('Judge')).y).equals(0)
    Object.assign(places, {
      Judge: { x: 0, y: 0 },
      Ohtani: { x: 0, y: 64 }
    })
    await arrange(swapped)
    cleared()
    await act(async () => {
      for (const end of Object.values(ends)) end()
    })
    await settle(40)
    expect(shift(card('Judge')).y).equals(0)
  })

  /** What a card's own style lays out and moves: nothing, at rest. */
  const styled = (name: string): Record<string, string> => {
    const { left, top, transform } = card(name).style
    return { left, top, transform }
  }
  const AT_REST = {
    left: '',
    top: '',
    transform: 'translateX(0px) translateY(0px)'
  }

  it('is a translation alone on the web, from the first draw to none at rest', async function () {
    await draw()
    /** What the page holds as React's commit ends, before any frame. */
    const drawn = async (
      next: typeof swapped
    ): Promise<Record<string, ReturnType<typeof look>>> => {
      let looks: Record<string, ReturnType<typeof look>> = {}
      await act(async () => {
        pending = next
        flushSync(() => {
          redraw({})
        })
        looks = { Judge: look('Judge'), Ohtani: look('Ohtani') }
        // And once all is done that is due before one.
        for (let turn = 0; turn < 20; turn++) await Promise.resolve()
        for (const name of ['Judge', 'Ohtani'])
          expect(look(name).y, name).closeTo(looks[name].y, 0.5)
      })
      cleared()
      return looks
    }
    expect(await drawn(swapped)).deep.equals({
      Judge: { x: 0, y: 0, opacity: 1 },
      Ohtani: { x: 0, y: 64, opacity: 1 }
    })
    expect(styled('Judge')).includes({ left: '', top: '' })
    await settle(60)
    const midway = look('Judge').y
    expect(midway).greaterThan(0).and.lessThan(64)
    // A second move cuts it short, and it goes on from there.
    const again = await drawn({
      Judge: { x: 0, y: 200 },
      Ohtani: { x: 0, y: 0 }
    })
    expect(again.Judge.y).closeTo(midway, 0.5)
    await settle(400)
    expect(look('Judge')).deep.equals({ x: 0, y: 200, opacity: 1 })
    for (const name of ['Judge', 'Ohtani'])
      expect(styled(name), name).deep.equals(AT_REST)
  })

  it('leaves nothing on a card that faded in at its place with Reduce Motion', async function () {
    await draw(true)
    await arrange(swapped)
    cleared()
    expect(look('Judge')).deep.equals({ x: 0, y: 64, opacity: 0 })
    await settle(300)
    expect(look('Judge')).deep.equals({ x: 0, y: 64, opacity: 1 })
    expect(styled('Judge')).deep.equals(AT_REST)
  })

  it('sets off with everything else its change eases, however slowly the page draws', async function () {
    await draw()
    const now = performance.now.bind(performance)
    late = 0
    performance.now = () => now() + late
    try {
      await arrange(swapped)
      // Still arranged: what is beside them eases on.
      for (let at = 0; at < 6; at++) {
        // Longer than a frame, so that each has drawn at least one more.
        await settle(20)
        const done = parseFloat(card('beside').style.width) / 100
        if (at === 0) expect(done).greaterThan(0).and.lessThan(1)
        expect(1 + shift(card('Judge')).y / 64).closeTo(done, 0.01)
        expect(1 - shift(card('Ohtani')).y / 64).closeTo(done, 0.01)
      }
    } finally {
      performance.now = now
    }
  })

  describe('as a phone first draws the commit', function () {
    const was = Platform.OS
    beforeEach(function () {
      Platform.OS = 'android'
    })
    afterEach(function () {
      Platform.OS = was
    })

    it('draws every card where it stood, then eases it', async function () {
      await draw()
      expect(await firstLook(swapped)).deep.equals({
        Judge: { x: 0, y: 0, opacity: 1 },
        Ohtani: { x: 0, y: 64, opacity: 1 }
      })
      cleared()
      await settle(60)
      expect(look('Judge').y).greaterThan(0).and.lessThan(64)
      await settle(400)
      expect(look('Judge')).deep.equals({ x: 0, y: 64, opacity: 1 })
      expect(look('Ohtani')).deep.equals({ x: 0, y: 0, opacity: 1 })
      // Again, from an offset that stays: on both axes.
      expect(
        await firstLook({ Judge: { x: 150, y: 0 }, Ohtani: { x: 0, y: 0 } })
      ).deep.equals({
        Judge: { x: 0, y: 64, opacity: 1 },
        Ohtani: { x: 0, y: 0, opacity: 1 }
      })
      cleared()
      await settle(400)
      expect(look('Judge')).deep.equals({ x: 150, y: 0, opacity: 1 })
    })

    it('goes on from where it is as a second move cuts the first short', async function () {
      await draw()
      await arrange({ Judge: { x: 0, y: 200 }, Ohtani: places.Ohtani })
      cleared()
      await settle(60)
      const { y } = look('Judge')
      expect(y).greaterThan(1).and.lessThan(199)
      const next = await firstLook({
        Judge: { x: 0, y: 0 },
        Ohtani: places.Ohtani
      })
      cleared()
      // On the nearest pixel.
      expect(next.Judge.y).closeTo(y, 0.5)
      await settle(400)
      expect(look('Judge')).deep.equals({ x: 0, y: 0, opacity: 1 })
    })

    it('stays where it is as a drag begins, and lands at once as it drops', async function () {
      await draw()
      await arrange(swapped)
      cleared()
      await settle(400)
      await act(async () => {
        for (const end of Object.values(ends)) end()
        expect(look('Judge').y).equals(64)
      })
      await settle(40)
      expect(look('Judge').y).equals(64)
      const home = { Judge: { x: 0, y: 0 }, Ohtani: { x: 0, y: 64 } }
      const dropped = await firstLook(home, { atOnce: true })
      cleared()
      expect(dropped.Judge.y).equals(0)
      expect(dropped.Ohtani.y).equals(64)
      await settle(40)
      expect(look('Judge').y).equals(0)
    })

    it('is never whole at its new place before it fades in there, with Reduce Motion', async function () {
      await draw(true)
      expect(await firstLook(swapped)).deep.equals({
        Judge: { x: 0, y: 0, opacity: 1 },
        Ohtani: { x: 0, y: 64, opacity: 1 }
      })
      cleared()
      const seen: Array<ReturnType<typeof look>> = []
      for (let frame = 0; frame < 20; frame++) {
        seen.push(look('Judge'))
        await settle(16)
      }
      const there = seen.filter(({ y }) => y === 64)
      // Where it stood, or in its new place: nothing between.
      for (const { y } of seen) expect(y).to.be.oneOf([0, 64])
      expect(there[0].opacity).lessThan(0.9)
      expect(there.at(-1)!.opacity).equals(1)
    })
  })

  it('fades a card in at its new place with Reduce Motion on', async function () {
    await draw(true)
    await arrange(swapped)
    cleared()
    expect(shift(card('Judge')).y).equals(0)
    expect(Number(card('Judge').style.opacity)).lessThan(0.9)
    await settle(300)
    expect(card('Judge').style.opacity).equals('1')
    expect(shift(card('Judge')).y).equals(0)
  })
})

describe('roster cards settle to a new width', function () {
  onSteadyClock()
  let restore: () => void
  afterEach(async function () {
    await unmount()
    restore()
  })
  let arrange: (arrangement: string) => void
  function Arranged(): React.ReactElement {
    const [arrangement, set] = React.useState('column')
    arrange = set
    return (
      <SettledWidth arrangement={arrangement}>
        <Text testID="contents">Away</Text>
      </SettledWidth>
    )
  }
  const box = (): HTMLElement =>
    document.querySelector<HTMLElement>('[data-testid="contents"]')!
      .parentElement!
  const width = (): number => parseFloat(box().style.width)
  /** The room it is given, as the browser tells it. */
  async function room(wide: number): Promise<void> {
    await act(async () => {
      const outer = box().parentElement as HTMLElement & {
        __reactLayoutHandler: (event: unknown) => void
      }
      outer.__reactLayoutHandler({
        nativeEvent: { layout: { x: 0, y: 0, width: wide, height: 40 } }
      })
    })
  }
  async function draw(reduced: boolean): Promise<void> {
    restore = preferMotion(reduced)
    await mount(<Arranged />)
    expect(box().style.width, 'all of its room').equals('100%')
    await room(800)
    await settle(30)
    expect(width()).equals(800)
  }

  it('eases to its new room and back as the arrangement changes', async function () {
    await draw(false)
    for (const [arrangement, from, to] of [
      ['row', 800, 400],
      ['column', 400, 800]
    ] as const) {
      await act(async () => {
        arrange(arrangement)
      })
      expect(width(), 'drawn at the old width').equals(from)
      await room(to)
      await settle(48)
      expect(width())
        .greaterThan(Math.min(from, to))
        .and.lessThan(Math.max(from, to))
      expect(box().style.opacity).equals('1')
      // Its height alone changes, as captions in it leave: it eases on.
      await room(to)
      await settle(17)
      expect(width())
        .greaterThan(Math.min(from, to))
        .and.lessThan(Math.max(from, to))
      await settle(300)
      expect(width()).equals(to)
    }
  })

  it('takes the room a resized window leaves at once', async function () {
    await draw(false)
    await room(600)
    await settle(17)
    expect(width()).equals(600)
  })

  it('only fades in at its new width with Reduce Motion', async function () {
    await draw(true)
    await act(async () => {
      arrange('row')
    })
    await room(400)
    await settle(48)
    expect(width()).equals(400)
    expect(Number(box().style.opacity)).greaterThan(0).and.lessThan(1)
    await settle(300)
    expect(box().style.opacity).equals('1')
  })
})
