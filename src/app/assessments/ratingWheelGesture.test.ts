import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { RatingDefinition } from '../../common/assessmentRubric'
import {
  directEntryOnRelease,
  dragIndex,
  gestureAxis,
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
  })
  it('snaps left toward maximum and right toward N/A', () => {
    expect(dragIndex(touch, 68, 30, 12)).eq(2)
    expect(dragIndex(touch, 60, 30, 12)).eq(3)
    expect(dragIndex(touch, 180, 30, 12)).eq(0)
    expect(dragIndex(touch, -400, 30, 12)).eq(12)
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
