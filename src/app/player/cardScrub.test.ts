import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  CARD_HIDE_MS,
  cardSeekTarget,
  mediaWindow,
  placeOnAngle
} from './cardScrub'
import { fromAnchors } from './wallMapping'

/** One minute of a recording, a 30 s outage, then another minute. */
const T0 = Date.parse('2026-10-19T18:00:00Z')
const angle = {
  spans: [
    [T0, T0 + 60_000],
    [T0 + 90_000, T0 + 150_000]
  ] as Array<[number, number]>,
  unplaceable: false,
  live: false
}
/** Its anchors: the gap closed, so the media runs straight on across it. */
const mapping = fromAnchors([
  [0, T0],
  [60_000, T0 + 90_000]
])

describe("the event card's scrub line", function () {
  it('seeks across the length of a recording no clock places', function () {
    const window = mediaWindow({ duration: 600, seekableEnd: null })
    expect(cardSeekTarget(0, window)).equals(0)
    expect(cardSeekTarget(0.5, window)).equals(300_000)
    expect(cardSeekTarget(1, window)).equals(600_000)
    expect(cardSeekTarget(1.4, window)).equals(600_000)
    expect(cardSeekTarget(-1, window)).equals(0)
  })

  it('seeks across what can be reached of a live one, and nowhere before it is known', function () {
    expect(
      cardSeekTarget(
        0.25,
        mediaWindow({ duration: Infinity, seekableEnd: 400 })
      )
    ).equals(100_000)
    expect(
      cardSeekTarget(
        0.25,
        mediaWindow({ duration: Number.NaN, seekableEnd: null })
      )
    ).equals(null)
  })

  it('turns a track position into a wall time across the game window, and then into the angle’s seconds', function () {
    // The window opens two minutes before the angle's first picture.
    const window = { fromMs: T0 - 120_000, toMs: T0 + 150_000 }
    const wallMs = cardSeekTarget((120_000 + 30_000) / 270_000, window)!
    expect(wallMs).equals(T0 + 30_000)
    expect(placeOnAngle(angle, wallMs, mapping.secAt)).deep.equals({
      kind: 'seek',
      wallMs,
      sec: 30
    })
    // After the outage, through the anchor after it: not the start plus
    // the wall time, which would be 30 s late.
    expect(placeOnAngle(angle, T0 + 100_000, mapping.secAt)).deep.equals({
      kind: 'seek',
      wallMs: T0 + 100_000,
      sec: 70
    })
  })

  it('parks a position in a hole, before the angle starts and after it ends', function () {
    expect(placeOnAngle(angle, T0 + 75_000, mapping.secAt)).deep.equals({
      kind: 'park',
      wallMs: T0 + 75_000,
      reason: 'hole'
    })
    expect(placeOnAngle(angle, T0 - 1000, mapping.secAt).kind).equals('park')
    expect(
      (placeOnAngle(angle, T0 - 1000, mapping.secAt) as { reason: string })
        .reason
    ).equals('beforeStart')
    expect(
      (placeOnAngle(angle, T0 + 151_000, mapping.secAt) as { reason: string })
        .reason
    ).equals('afterEnd')
  })

  it('seeks a live angle past the last picture the clock has read', function () {
    expect(
      placeOnAngle({ ...angle, live: true }, T0 + 155_000, mapping.secAt)
    ).deep.equals({ kind: 'seek', wallMs: T0 + 155_000, sec: 125 })
    // With no picture read yet, there is nothing to seek to.
    expect(
      placeOnAngle({ spans: [], unplaceable: false, live: true }, T0, () => 0)
    ).deep.equals({ kind: 'park', wallMs: T0, reason: 'beforeStart' })
  })

  it('parks where the mapping cannot say', function () {
    expect(placeOnAngle(angle, T0 + 10_000, () => null)).deep.equals({
      kind: 'park',
      wallMs: T0 + 10_000,
      reason: 'beforeStart'
    })
  })

  it('hides its controls two seconds on', function () {
    expect(CARD_HIDE_MS).equals(2000)
  })
})
