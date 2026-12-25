import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'
import { Platform } from 'react-native'
import {
  makeMutable,
  ReduceMotion,
  type SharedValue,
  withDelay,
  withSequence,
  withTiming
} from 'react-native-reanimated'

import { TURN_IN, TURN_OUT } from './presenceMotion'
import { beginTurn, inTurn } from './turnClock'

const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!
const on = (value: string): void => {
  Object.defineProperty(Platform, 'OS', { ...os, value })
}
const wait = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}
/** A view's opacity, which goes from 1 to 0 as part of a turn. */
const leaving = (): SharedValue<number> => {
  const opacity = makeMutable(1)
  opacity.value = inTurn(
    withTiming(0, { duration: 40, reduceMotion: ReduceMotion.Never })
  )
  return opacity
}

describe('a turn', () => {
  beforeEach(async () => {
    on('ios')
    // Past any turn a test before this began.
    await wait(100)
  })
  afterEach(() => {
    Object.defineProperty(Platform, 'OS', os)
  })

  it('has a view wait where it stands until it begins', async () => {
    const opacity = leaving()
    await wait(60)
    expect(opacity.value).equals(1)
    beginTurn()
    await wait(80)
    expect(opacity.value).equals(0)
  })

  it('has a view that goes and comes again stand whole until then', async () => {
    const short = { duration: 40, reduceMotion: ReduceMotion.Never }
    const opacity = makeMutable(1)
    opacity.value = inTurn(
      withSequence(
        ReduceMotion.Never,
        withTiming(0, short),
        withTiming(1, short)
      )
    )
    await wait(60)
    expect(opacity.value).equals(1)
    beginTurn()
    await wait(40)
    expect(opacity.value).lessThan(1)
    await wait(120)
    expect(opacity.value).equals(1)
  })

  it('is begun by a move seen in a layout, unless that is part of one just begun', async () => {
    const alone = leaving()
    beginTurn(true)
    await wait(80)
    expect(alone.value).equals(0)
    await wait(100)
    beginTurn()
    await wait(45)
    beginTurn(true)
    const joins = leaving()
    await wait(20)
    // By the first one's clock it is over.
    expect(joins.value).equals(0)
  })

  it('begun by the next render takes along the views that one moves, though a layout of the last was only just seen', async () => {
    const never = { reduceMotion: ReduceMotion.Never }
    // The hero moves, its render holding up the report of its layout, and the
    // plays come as its page is on its way back.
    beginTurn()
    await wait(80)
    beginTurn(true)
    await wait(50)
    const opacity = makeMutable(1)
    const place = makeMutable(0)
    opacity.value = inTurn(
      withSequence(
        ReduceMotion.Never,
        withTiming(0, { duration: 70, ...never }),
        withTiming(1, { duration: 90, ...never })
      )
    )
    place.value = inTurn(
      withDelay(
        70,
        withTiming(1, { duration: 0, ...never }),
        never.reduceMotion
      )
    )
    await wait(5)
    // None of its way out is spent before it is drawn.
    expect(opacity.value).greaterThan(0.5)
    await wait(30)
    const began = performance.now()
    beginTurn()
    const seen: Array<{ after: number; opacity: number; place: number }> = []
    while (performance.now() - began < 220) {
      seen.push({
        after: performance.now() - began,
        opacity: opacity.value,
        place: place.value
      })
      await wait(4)
    }
    // Out with all else that turn moves, and in its new place only then.
    const moved = seen.find(each => each.place === 1)!
    expect(moved.after).within(55, 125)
    for (const each of seen) if (each.after < 45) expect(each.place).equals(0)
    expect(Math.min(...seen.map(each => each.opacity))).lessThan(0.3)
    expect(opacity.value).equals(1)
  })

  it('takes along a view drawn just after it began, from its beginning', async () => {
    beginTurn()
    await wait(50)
    const opacity = leaving()
    await wait(25)
    expect(opacity.value).equals(0)
  })

  it('is not waited for long, nor taken for one long over', async () => {
    beginTurn()
    await wait(100)
    const opacity = leaving()
    await wait(60)
    expect(opacity.value).equals(1)
    await wait(200)
    expect(opacity.value).equals(0)
  })

  it('is none on the web', async () => {
    on('web')
    beginTurn()
    const opacity = leaving()
    await wait(60)
    expect(opacity.value).equals(1)
    await wait(180)
    expect(opacity.value).equals(0)
  })

  it('takes out what goes before it brings in what comes', async () => {
    const [out, into] = [TURN_OUT, TURN_IN].map(motion => {
      const { initialValues, animations } = motion()
      const opacity = makeMutable(Number(initialValues.opacity))
      opacity.value = animations.opacity as unknown as number
      return opacity
    })
    beginTurn()
    let together = 0
    for (let frame = 0; frame < 30; frame++) {
      if (out.value > 0 && into.value > 0) together++
      await wait(8)
    }
    expect(together).equals(0)
    expect([out.value, into.value]).deep.equals([0, 1])
  })
})
