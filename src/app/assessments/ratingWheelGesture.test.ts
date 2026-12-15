import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { RatingDefinition } from '../../common/assessmentRubric'
import {
  decayDistance,
  directEntryOnRelease,
  dragIndex,
  gestureAxis,
  landingVelocity,
  numberLook,
  restIndex,
  rubberBand,
  wheelCells,
  type WheelTouch
} from '../components/wheelTouch'
import { wheelIndex, wheelLimit, wheelValue } from './ratingWheelGesture'

const touch: WheelTouch = {
  x: 80,
  y: 20,
  time: 1000,
  centered: true,
  index: 2,
  axis: null
}

describe('horizontal assessment rating wheel', () => {
  it('opens direct entry on a stationary centered release at exactly 100 ms', () => {
    expect(directEntryOnRelease(touch, 80, 20, 1099)).eq(false)
    expect(directEntryOnRelease(touch, 80, 20, 1100)).eq(true)
    expect(directEntryOnRelease(touch, 81, 21, 1200)).eq(true)
    expect(
      directEntryOnRelease({ ...touch, centered: false }, 80, 20, 1200)
    ).eq(false)
  })
  it('cancels a hold permanently on scroll or drag, even when the finger returns to its start', () => {
    expect(gestureAxis(touch, 85, 21)).eq('horizontal')
    expect(gestureAxis(touch, 81, 25)).eq('vertical')
    for (const axis of ['vertical', 'horizontal'] as const) {
      expect(directEntryOnRelease({ ...touch, axis }, 80, 20, 1250)).eq(false)
      expect(gestureAxis({ ...touch, axis }, 90, 70)).eq(axis)
    }
    expect(directEntryOnRelease(touch, 80, 25, 1200)).eq(false)
    // A touch that only stopped a gliding wheel never opens entry.
    expect(directEntryOnRelease({ ...touch, moving: true }, 80, 20, 1200)).eq(
      false
    )
  })
  it('snaps a drag on the 40 pt pitch, left toward maximum and right toward N/A', () => {
    expect(dragIndex(touch, 61, 12)).eq(2)
    expect(dragIndex(touch, 60, 12)).eq(3)
    expect(dragIndex(touch, 0, 12)).eq(4)
    expect(dragIndex(touch, 140, 12)).eq(1)
    expect(dragIndex(touch, 180, 12)).eq(0)
    expect(dragIndex(touch, -400, 12)).eq(12)
    // From N/A, a drag right stays there and a drag left reaches the minimum.
    const none = { ...touch, index: 0 }
    expect(dragIndex(none, 200, 12)).eq(0)
    expect(dragIndex(none, 50, 12)).eq(1)
    // A touch that caught a gliding wheel starts between numbers.
    expect(dragIndex({ ...touch, index: 2.4 }, 80, 12)).eq(2)
    expect(dragIndex({ ...touch, index: 2.6 }, 80, 12)).eq(3)
  })
  it('projects a release on UIKit deceleration, snaps it to a number and clamps it to the scale', () => {
    // 0.998 a millisecond: a release at 1000 points a second carries ~500.
    expect(decayDistance(1000)).closeTo(499.5, 0.1)
    expect(decayDistance(-1000)).closeTo(-499.5, 0.1)
    expect(landingVelocity(decayDistance(737))).closeTo(737, 1e-9)
    expect(restIndex(80, 0, 12)).eq(2)
    expect(restIndex(80, 100, 12)).eq(3)
    expect(restIndex(80, 1000, 12)).eq(12)
    expect(restIndex(80, -150, 12)).eq(0)
    expect(restIndex(-90, 0, 12)).eq(0)
    // A finger moving left at 300 points a second turns toward the maximum.
    expect(dragIndex(touch, 80, 12, -300)).eq(6)
    expect(dragIndex(touch, 80, 12, 300)).eq(0)
    expect(dragIndex({ ...touch, index: 0 }, 80, 12, 2000)).eq(0)
  })
  it('resists a drag past either end, more the further it goes', () => {
    expect(rubberBand(100, 12, 280)).eq(100)
    expect(rubberBand(0, 12, 280)).eq(0)
    expect(rubberBand(480, 12, 280)).eq(480)
    const near = rubberBand(-40, 12, 280)
    const far = rubberBand(-400, 12, 280)
    expect(near).within(-40, -1)
    expect(far).within(-280, near)
    expect(far - near).above(-360)
    expect(rubberBand(520, 12, 280) - 480).closeTo(-near, 1e-9)
  })
  it('sizes seven numbers on a phone and five on a narrower screen, and dims them away from the centre', () => {
    expect(wheelCells(320, 16)).eq(7)
    expect(wheelCells(1440, 16)).eq(7)
    expect(wheelCells(311, 16)).eq(5)
    expect(numberLook(0, 3)).deep.eq({ scale: 1, opacity: 1 })
    expect(numberLook(-3, 3).scale).closeTo(0.7, 1e-9)
    expect(numberLook(3, 3).opacity).closeTo(0.35, 1e-9)
    expect(numberLook(9, 3)).deep.eq(numberLook(3, 3))
    expect(numberLook(1.5, 3).scale).closeTo(0.85, 1e-9)
  })
  it('distinguishes N/A, zero and decimal increments relative to each minimum', () => {
    const row: RatingDefinition = {
      id: 'arm',
      letter: 'A',
      name: 'Arm',
      description: '',
      type: 'integer',
      minimum: 0,
      maximum: 4
    }
    expect(wheelLimit(row)).eq(5)
    expect(wheelIndex(row, null)).eq(0)
    expect(wheelValue(row, 0)).eq(null)
    expect(wheelValue(row, 1)).eq(0)
    expect(wheelValue(row, 5)).eq(4)
    const decimals = {
      ...row,
      type: 'decimal' as const,
      minimum: -0.05,
      maximum: 0.27
    }
    expect(wheelLimit(decimals)).eq(4)
    for (const [i, value] of [-0.05, 0.05, 0.15, 0.25].entries()) {
      expect(wheelValue(decimals, i + 1)).eq(value)
      expect(wheelIndex(decimals, value)).eq(i + 1)
    }
  })
})
