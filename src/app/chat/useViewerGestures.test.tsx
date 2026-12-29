import { expect } from 'chai'
import { describe, it } from 'mocha'
import type { SharedValue } from 'react-native-reanimated'

import {
  allowed,
  fingersLand,
  goTo,
  type GripContext,
  moveBegins,
  moveEnds,
  moves,
  pinchBegins,
  pinchEnds,
  pinchMoves,
  swipeEnds,
  swipes,
  tapsTwice
} from './useViewerGestures'

/**
 * A value that says what it is sent to: an ease is over at once, and every
 * value it was given is kept.
 */
function value<T>(first: T): SharedValue<T> & { given: T[] } {
  const given: T[] = [first]
  return {
    given,
    get value() {
      return given.at(-1)!
    },
    set value(next: T) {
      const eased = next as unknown as {
        toValue?: T
        callback?: (done: boolean) => void
      }
      if (
        typeof next === 'function' ||
        (typeof next === 'object' &&
          next != null &&
          'onFrame' in (next as object))
      )
        ends.push(eased)
      else given.push(next)
    }
  } as unknown as SharedValue<T> & { given: T[] }
}
let ends: unknown[] = []

function context(over: Partial<GripContext> = {}): GripContext {
  ends = []
  return {
    grip: {
      zoom: value(1),
      panX: value(0),
      panY: value(0),
      aim: value(1),
      dragX: value(0),
      dragY: value(0),
      seen: value(1),
      paging: value(true),
      start: value<GripContext['grip']['start']['value']>({
        zoom: 1,
        centre: { x: 0, y: 0 },
        focal: { x: 0, y: 0 },
        pinching: false
      })
    },
    rest: {
      x: value(195),
      y: value(380),
      width: value(390),
      height: value(260)
    },
    window: { width: 390, height: 844 },
    reduced: false,
    ...over
  }
}

describe('the gestures of a full-screen photo', () => {
  it('turns paging off as a second finger lands, before the photo has changed', () => {
    const on = context()
    expect(fingersLand(on, 1)).equals(false)
    expect(on.grip.paging.value).equals(true)
    expect(fingersLand(on, 2)).equals(true)
    expect(on.grip.paging.value).equals(false)
    expect(on.grip.zoom.value).equals(1)
    // Lifted again without a pinch, the page turns again.
    expect(pinchEnds(on)).equals(1)
    expect(on.grip.paging.value).equals(true)
  })

  it('enlarges about the fingers’ middle, and goes along with them', () => {
    const on = context()
    fingersLand(on, 2)
    pinchBegins(on, { x: 100, y: 300 })
    pinchMoves(on, 2, { x: 100, y: 300 })
    expect(on.grip.zoom.value).equals(2)
    expect([on.grip.panX.value, on.grip.panY.value]).deep.equals([95, 80])
    pinchMoves(on, 2, { x: 110, y: 295 })
    expect([on.grip.panX.value, on.grip.panY.value]).deep.equals([105, 75])
    pinchMoves(on, 99, { x: 100, y: 300 })
    expect(on.grip.zoom.value).equals(4)
    expect(pinchEnds(on)).equals(4)
    expect(on.grip.aim.value).equals(4)
    expect(on.grip.paging.value, 'enlarged, no page turns').equals(false)
  })

  it('comes to rest at its fitted size when let go below it', () => {
    const on = context()
    pinchBegins(on, { x: 100, y: 300 })
    pinchMoves(on, 0.6, { x: 100, y: 300 })
    expect(on.grip.zoom.value).equals(0.8)
    expect(pinchEnds(on)).equals(1)
    expect(on.grip.aim.value).equals(1)
    expect(ends, 'its size and both sides ease back').has.length(3)
  })

  it('goes to 2.5 at the point tapped twice, and back', () => {
    const on = context()
    expect(tapsTwice(on, { x: 100, y: 380 })).equals(2.5)
    expect(on.grip.aim.value).equals(2.5)
    expect(on.grip.paging.value).equals(false)
    expect(tapsTwice(on, { x: 100, y: 380 })).equals(1)
  })

  it('never brings an enlarged photo’s edge inside the window', () => {
    const on = context()
    expect(allowed(on, 1, { x: 9, y: 9 })).deep.equals({ x: 195, y: 380 })
    // 975 wide and 650 high: only its width is longer than the window.
    expect(allowed(on, 2.5, { x: 5000, y: 0 })).deep.equals({
      x: 487.5,
      y: 380
    })
    expect(allowed(on, 2.5, { x: -5000, y: 0 }).x).equals(390 - 487.5)
  })

  it('moves an enlarged photo by one finger, which past its edge it follows a third of the way', () => {
    const on = context()
    on.grip.zoom.value = 2.5
    on.grip.aim.value = 2.5
    moveBegins(on)
    moves(on, { x: 100, y: 0 })
    expect(on.grip.panX.value).equals(100)
    moves(on, { x: 322.5, y: 30 })
    expect(on.grip.panX.value).closeTo(292.5 + 10, 0.001)
    expect(on.grip.panY.value).equals(10)
    moveEnds(on, { x: 0, y: 0 })
    expect(ends).has.length(3)
    // Two fingers have it: one of them moves nothing more.
    pinchBegins(on, { x: 0, y: 0 })
    const before = on.grip.panX.value
    moveBegins(on)
    moves(on, { x: 5, y: 5 })
    moveEnds(on, { x: 0, y: 0 })
    expect(on.grip.panX.value).equals(before)
  })

  it('follows a swipe down, and closes from there or goes back', () => {
    const on = context()
    swipes(on, { x: 20, y: 90 })
    expect([on.grip.dragX.value, on.grip.dragY.value]).deep.equals([20, 90])
    swipes(on, { x: 20, y: -30 })
    expect(on.grip.dragY.value, 'never up').equals(0)
    swipes(on, { x: 20, y: 110 })
    expect(swipeEnds(on, 121, 0, false, false)).equals(true)
    expect(ends, 'it stays where it is').has.length(0)
    expect(swipeEnds(on, 40, 900, false, false)).equals(true)
    expect(swipeEnds(on, 119, 0, false, false)).equals(false)
    expect(ends).has.length(2)
    expect(swipeEnds(on, 300, 0, true, false), 'taken by the system').equals(
      false
    )
  })

  it('with Reduce Motion fades to its place, but for a player on Android, which is placed', () => {
    const on = context({ reduced: true })
    swipes(on, { x: 20, y: 60 })
    expect(swipeEnds(on, 60, 0, false, false)).equals(false)
    expect(on.grip.dragY.value, 'faded out first').equals(60)
    expect(ends).has.length(1)
    expect(swipeEnds(on, 60, 0, false, true)).equals(false)
    expect([on.grip.dragX.value, on.grip.dragY.value]).deep.equals([0, 0])
    goTo(on, 2.5, { x: 0, y: 0 })
    expect(on.grip.zoom.value, 'no size between').equals(1)
  })
})
