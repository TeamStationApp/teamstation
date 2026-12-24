import { expect } from 'chai'
import { describe, it } from 'mocha'
import { PerspectiveCamera } from 'three'

import { projectBases } from '../field/baseProjection'
import { applyFieldCamera } from '../field/cameraModel'
import type { BaseProjection } from '../field/fieldTypes'
import { choiceDecisionFrame, homeDecisionFrame } from './runnerControlLayout'

const projection: BaseProjection = {
  width: 1200,
  height: 900,
  bases: [
    { x: 600, y: 700 },
    { x: 900, y: 500 },
    { x: 600, y: 300 },
    { x: 300, y: 500 }
  ],
  heads: [
    { x: 600, y: 650 },
    { x: 900, y: 450 },
    { x: 600, y: 250 },
    { x: 300, y: 450 }
  ],
  feet: [
    { x: 600, y: 750 },
    { x: 900, y: 550 },
    { x: 600, y: 350 },
    { x: 300, y: 550 }
  ]
}
describe('runner-relative decision placement', function () {
  it('puts second above the head, third left, first right', function () {
    const second = choiceDecisionFrame(projection, 2)
    expect(second.left + second.width / 2).equals(600)
    expect(second.top + 44).lessThan(250)
    const third = choiceDecisionFrame(projection, 3)
    expect(third.left + third.width).lessThan(300)
    expect(third.top + 48).equals(500)
    const first = choiceDecisionFrame(projection, 1)
    expect(first.left).greaterThan(900)
    expect(first.top + 48).equals(500)
  })
  it('reuses the home-on-a-hit frame, including Back and anchor-only calls', function () {
    expect(choiceDecisionFrame(projection, 4)).deep.equals(
      homeDecisionFrame(projection, null, false)
    )
    expect(homeDecisionFrame(projection, null, true)!.top).lessThan(
      homeDecisionFrame(projection, null, false)!.top
    )
    expect(homeDecisionFrame(undefined, null, false)).equals(undefined)
    expect(
      homeDecisionFrame(undefined, { x: 200, y: 400 }, false)
    ).deep.includes({ left: 232, top: 352, width: 68 })
    expect(homeDecisionFrame(undefined, { x: 200, y: 400 }, true)!.top).equals(
      326
    )
  })
  it('keeps repeated home decisions separate near home', function () {
    const first = choiceDecisionFrame(projection, 4, 0, 2)
    const second = choiceDecisionFrame(projection, 4, 1, 2)
    expect(Math.abs(second.top - first.top)).equals(52)
  })
  for (const [width, height] of [
    [874, 292],
    [568, 320],
    [402, 579]
  ])
    it(`separates complete rectangles and three home arrivals at ${width}x${height}`, function () {
      const camera = new PerspectiveCamera()
      applyFieldCamera(camera, {
        width,
        height,
        view: 'home',
        zoom: 1,
        tilt: 0,
        heightOffset: 33,
        bottomExtension: 112
      })
      const view = projectBases(camera, width, height)
      const distinct = [2, 3, 4].map(to => ({
        ...choiceDecisionFrame(view, to),
        height: to === 2 ? 44 : 96
      }))
      const homes = [0, 1, 2].map(slot => ({
        ...choiceDecisionFrame(view, 4, slot, 3),
        height: 44
      }))
      for (const frames of [distinct, homes])
        for (const [index, frame] of frames.entries()) {
          expect(frame.left).at.least(8)
          expect(frame.left + frame.width).at.most(width - 8)
          expect(frame.top).at.least(8)
          expect(frame.top + frame.height).at.most(height - 128)
          for (const other of frames.slice(index + 1))
            expect(
              frame.left + frame.width <= other.left ||
                other.left + other.width <= frame.left ||
                frame.top + frame.height <= other.top ||
                other.top + other.height <= frame.top
            ).equals(true)
        }
    })
  it('keeps the home and above-second hit targets apart in short landscape fields', function () {
    const view: BaseProjection = {
      ...projection,
      width: 874,
      height: 292,
      bases: [{ x: 437, y: 120 }, ...projection.bases.slice(1)],
      heads: [
        { x: 437, y: 105 },
        { x: 510, y: 90 },
        { x: 437, y: 110 },
        { x: 365, y: 90 }
      ]
    }
    const home = choiceDecisionFrame(view, 4)
    const second = choiceDecisionFrame(view, 2)
    expect(home.left).at.least(second.left + second.width + 8)
    expect(home).deep.equals(homeDecisionFrame(view, null, false))
  })
  it('bounds pairs to narrow viewports and accepts older projection callers', function () {
    for (const width of [320, 402, 844])
      for (const height of [292, 579]) {
        const view: BaseProjection = {
          width,
          height,
          bases: [
            { x: 1, y: 9999 },
            { x: 9999, y: -1 },
            { x: 2, y: 0 },
            { x: -1, y: 9999 }
          ]
        }
        for (const to of [1, 2, 3, 4]) {
          const frame = choiceDecisionFrame(view, to, 2)
          expect(frame.left).at.least(8)
          expect(frame.left + frame.width).at.most(width - 8)
          expect(frame.top).at.least(8)
          expect(frame.top + (to === 2 ? 44 : 96)).at.most(height - 8)
        }
      }
  })
  // A 1-2-3 asks the runners on second and third at once, three buttons
  // each. Where the row over second and the column at third stand by
  // themselves was measured at each window's size.
  for (const [width, height, secondTop, thirdTop, thirdFeet] of [
    [320, 568, 197, 223.5, 106],
    [360, 640, 239, 277.7, 108.2],
    [375, 553, 188.2, 212.2, 132.4],
    [375, 667, 254.6, 298, 110.5],
    [390, 664, 252.9, 295.8, 118.6],
    [412, 915, 300.4, 351.2, 117.2],
    [667, 375, 81.8, 76.1, 290],
    [844, 390, 91, 87.8, 380]
  ])
    it(`keeps third's three buttons clear of second's at ${width}x${height}`, function () {
      const centre = { x: width / 2, y: height / 2 }
      const second = { x: width / 2, y: secondTop + 52 }
      const third = { x: thirdFeet, y: thirdTop + 74 }
      const spots = [centre, { x: width - 40, y: third.y }, second, third]
      const view: BaseProjection = { width, height, bases: spots }
      const row = choiceDecisionFrame(view, 2, 0, 1, 3)
      const column = choiceDecisionFrame(view, 3, 0, 1, 3, 3)
      expect(row.top).closeTo(secondTop, 1e-9)
      expect(
        column.left + column.width + 8 <= row.left + 1e-9 ||
          column.top >= row.top + 44 + 8 - 1e-9
      ).equals(true)
      expect(column.left).at.least(8)
      expect(column.top + 148).at.most(height - 128)
      // With nobody asked at second it stands where it did.
      const alone = choiceDecisionFrame(view, 3, 0, 1, 3)
      expect(alone.top).closeTo(thirdTop, 1e-9)
      expect(choiceDecisionFrame(view, 3, 0, 1, 3, 2)).deep.equals(alone)
    })
  it('keeps first and home clear of three buttons at second too', function () {
    const view: BaseProjection = {
      width: 800,
      height: 400,
      bases: [
        { x: 400, y: 160 },
        { x: 420, y: 160 },
        { x: 400, y: 150 },
        { x: 100, y: 160 }
      ],
      heads: [0, 1, 2, 3].map(() => ({ x: 400, y: 150 }))
    }
    const row = choiceDecisionFrame(view, 2, 0, 1, 3)
    for (const to of [1, 4])
      expect(
        choiceDecisionFrame(view, to, 0, 1, 3, 3).left,
        `to ${to}`
      ).at.least(row.left + row.width + 8)
  })
  it('stays beside a row of three where there is no room beside or under it', function () {
    const view: BaseProjection = {
      width: 300,
      height: 320,
      bases: [150, 260, 150, 60].map(x => ({ x, y: 150 }))
    }
    const column = choiceDecisionFrame(view, 3, 0, 1, 3, 3)
    expect(column.left).equals(8)
    expect(column.top + 148).at.most(view.height - 128)
  })
  it('sizes and clamps a three-button Safe, Out and Back frame as one', function () {
    const second = choiceDecisionFrame(projection, 2, 0, 1, 3)
    expect(second.width).equals(68 * 3 + 16)
    expect(second.left + second.width / 2).equals(600)
    const third = choiceDecisionFrame(projection, 3, 0, 1, 3)
    expect(third.width).equals(68)
    expect(third.left + third.width).lessThan(300)
    const home = choiceDecisionFrame(projection, 4, 0, 1, 3)
    expect(home).deep.equals(homeDecisionFrame(projection, null, true))
    // A narrow field keeps the whole column and row on screen.
    const narrow: BaseProjection = { ...projection, width: 240, height: 320 }
    for (const to of [1, 2, 3, 4]) {
      const frame = choiceDecisionFrame(narrow, to, 0, 1, 3)
      const tall = to % 4 === 2 ? 44 : 44 * 3 + 16
      expect(frame.left).gte(8)
      expect(frame.left + frame.width).lte(narrow.width - 8 + 1e-9)
      expect(frame.top).gte(8)
      expect(frame.top + (to === 4 ? 0 : tall)).lte(narrow.height - 8 + 1e-9)
    }
  })
})
