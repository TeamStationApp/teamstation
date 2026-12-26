import assert from 'node:assert/strict'

import { describe, it } from 'mocha'

import { framingDragSize, framingGain } from './framingDrag'

describe('native framing drag', () => {
  it('sizes the first drag as before: the distance plus the slop, within bounds', () => {
    assert.equal(
      framingDragSize({ remaining: 150, minimum: 20, maximum: 509, slop: 10 }),
      160
    )
    assert.equal(
      framingDragSize({ remaining: -150, minimum: 20, maximum: 509, slop: 10 }),
      160
    )
    assert.equal(
      framingDragSize({ remaining: 2, minimum: 20, maximum: 509, slop: 10 }),
      20
    )
    assert.equal(
      framingDragSize({ remaining: 900, minimum: 20, maximum: 509, slop: 10 }),
      509
    )
    assert.equal(
      framingDragSize({ remaining: 30, minimum: 48, maximum: 66, slop: 0 }),
      48
    )
  })

  it('shortens the next drag on a phone whose reader moves farther than the drag', () => {
    // The failing iPhone: a 180 pt drag (170 after slop) moved the reader 330 pt.
    const previous = { size: 170, moved: 330 }
    const size = framingDragSize({
      remaining: 300,
      minimum: 20,
      maximum: 509,
      slop: 10,
      previous
    })
    assert.ok(Math.abs((size - 10) * framingGain(previous) - 300) < 1)
  })

  it('lands a target that a fixed-gain drag overshot both ways', () => {
    // Simulates a reader moving 1.94 pt per effective point toward a 269 pt
    // window 300 pt away; the measured gain lands it within three drags.
    const gain = 330 / 170
    const window = { from: -134, to: 135 }
    let offset = 300
    let previous: { size: number; moved: number } | undefined
    let drags = 0
    while (offset < window.from || offset > window.to) {
      assert.ok(drags < 3, 'lands within three drags')
      const size = framingDragSize({
        remaining: offset,
        minimum: 20,
        maximum: 509,
        slop: 10,
        previous
      })
      const moved = (size - 10) * gain
      offset -= Math.sign(offset) * moved
      previous = { size: size - 10, moved }
      drags++
    }
  })

  it('keeps a near-stalled Pixel drag at its unscaled length', () => {
    // run-20261223-225611-27749: a 444 pt effective drag moved the reader 25 px;
    // the next drag must not grow to the band's maximum.
    assert.equal(
      framingDragSize({
        remaining: 400,
        minimum: 20,
        maximum: 1488,
        slop: 21,
        previous: { size: 444, moved: 25 }
      }),
      421
    )
  })

  it('bounds the gain so a stall or a fling cannot run away', () => {
    assert.equal(framingGain(undefined), 1)
    assert.equal(framingGain({ size: 100, moved: 0 }), 1)
    assert.equal(framingGain({ size: 0, moved: 50 }), 1)
    assert.equal(framingGain({ size: 10, moved: 1000 }), 4)
    // A reader that moved less than the drag never lengthens the next one.
    assert.equal(framingGain({ size: 1000, moved: 10 }), 1)
    assert.equal(framingGain({ size: 444, moved: 25 }), 1)
    // A stalled reader keeps the gain at 1, so the next drag is never shorter than the minimum.
    assert.equal(
      framingDragSize({
        remaining: 5,
        minimum: 20,
        maximum: 509,
        slop: 10,
        previous: { size: 200, moved: 0 }
      }),
      20
    )
  })
})
