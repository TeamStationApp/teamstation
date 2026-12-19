import { expect } from 'chai'
import { describe, it } from 'mocha'

import { resizePlan, webHeightStyle } from './GameRuleHeight'
import { gameRuleMotion } from './gameRuleMotion'

describe('Game Rules motion', () => {
  it('moves what follows a change, and only fades under Reduce Motion', () => {
    const full = gameRuleMotion(false)
    expect(full.layout).not.equals(undefined)
    expect(full.entering).not.equals(undefined)
    expect(full.exiting).not.equals(undefined)
    const reduced = gameRuleMotion(true)
    expect(reduced.layout).equals(undefined)
    expect(reduced.entering).not.equals(undefined)
    expect(reduced.exiting).not.equals(undefined)
    expect(reduced.travel).equals(undefined)
    expect(reduced.replacing).not.equals(undefined)
  })

  it('travels by its origin alone, taking its new size at once', () => {
    const travel = gameRuleMotion(false).travel!
    const values: Parameters<typeof travel>[0] = {
      currentOriginX: 0,
      currentOriginY: 100,
      currentGlobalOriginX: 0,
      currentGlobalOriginY: 100,
      currentWidth: 390,
      currentHeight: 40,
      currentBorderRadius: 0,
      targetOriginX: 0,
      targetOriginY: 300,
      targetGlobalOriginX: 0,
      targetGlobalOriginY: 300,
      targetWidth: 390,
      targetHeight: 400,
      targetBorderRadius: 0,
      windowWidth: 402,
      windowHeight: 874
    }
    const moved = travel(values)
    expect(moved.initialValues).deep.equals({
      originX: 0,
      originY: 100,
      width: 390,
      height: 400
    })
    expect(Object.keys(moved.animations)).deep.equals(['originX', 'originY'])
  })

  it('on a phone resizes a card by its height alone, holding its origin', () => {
    const resize = gameRuleMotion(false).resizeLayout!
    const values: Parameters<typeof resize>[0] = {
      currentOriginX: 0,
      currentOriginY: 120,
      currentGlobalOriginX: 0,
      currentGlobalOriginY: 120,
      currentWidth: 370,
      currentHeight: 56,
      currentBorderRadius: 0,
      targetOriginX: 0,
      targetOriginY: 120,
      targetGlobalOriginX: 0,
      targetGlobalOriginY: 120,
      targetWidth: 370,
      targetHeight: 170,
      targetBorderRadius: 0,
      windowWidth: 402,
      windowHeight: 874
    }
    const resized = resize(values)
    expect(resized.initialValues).deep.equals({
      originX: 0,
      originY: 120,
      width: 370,
      height: 56
    })
    expect(Object.keys(resized.animations)).deep.equals(['height'])
    expect(gameRuleMotion(true).resizeLayout).equals(undefined)
  })

  it('on the web transitions a card to its measured height in CSS', () => {
    expect(webHeightStyle(null)).equals(undefined)
    expect(webHeightStyle({ height: 308, delayMs: 140, ms: 250 })).deep.equals({
      height: 308,
      transitionProperty: 'height',
      transitionDuration: '250ms',
      transitionDelay: '140ms',
      transitionTimingFunction: 'cubic-bezier(0.33, 1, 0.68, 1)'
    })
  })

  it('resizes over the travel, a shrink after the leaving rows fade, and snaps under Reduce Motion', () => {
    const full = gameRuleMotion(false).resize
    expect(full).deep.equals({ ms: 250, shrinkDelayMs: 140 })
    expect(resizePlan(234, 356, full)).deep.equals({ delayMs: 0, ms: 250 })
    expect(resizePlan(356, 308, full)).deep.equals({ delayMs: 140, ms: 250 })
    const reduced = gameRuleMotion(true).resize
    expect(resizePlan(234, 356, reduced)).deep.equals({ delayMs: 0, ms: 0 })
    expect(resizePlan(356, 308, reduced)).deep.equals({ delayMs: 90, ms: 0 })
  })
})
