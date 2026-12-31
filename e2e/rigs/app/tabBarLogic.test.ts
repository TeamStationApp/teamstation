import { expect } from 'chai'
import { describe, it } from 'mocha'
import { PNG } from 'pngjs'

import { tsBallpark } from '../../../src/app/theme/tsBallpark'
import {
  assertNormalNavigation,
  assertOpaqueNavigation,
  type Box,
  chatTabPixelCount,
  luminance,
  navigationPaint,
  rgb
} from './tabBarLogic'

/** A PNG of `width` by `height` pixels, each painted by `paint`. */
function png(
  width: number,
  height: number,
  paint: (x: number, y: number) => string
): Buffer {
  const image = new PNG({ width, height })
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const [r, g, b] = rgb(paint(x, y))
      const at = 4 * (y * width + x)
      image.data[at] = r
      image.data[at + 1] = g
      image.data[at + 2] = b
      image.data[at + 3] = 255
    }
  return PNG.sync.write(image)
}

/** A 100 by 50 point window at twice the scale, two tabs side by side. */
const FRAME: Box = { x: 0, y: 0, width: 100, height: 50 }
const SELECTED: Box = { x: 0, y: 0, width: 50, height: 50 }
const INACTIVE: Box = { x: 50, y: 0, width: 50, height: 50 }

interface TabPaint {
  paper: string
  ink: string
}

/**
 * The bar's screenshot: each tab's own paper, with a solid stroke of its ink
 * in the middle of its icon band and of its label band.
 */
function bar(selected: TabPaint, inactive: TabPaint): Buffer {
  return png(200, 100, (x, y) => {
    const tab = x < 100 ? selected : inactive
    const column = x % 100
    const stroke =
      column >= 40 &&
      column < 60 &&
      ((y >= 30 && y < 40) || (y >= 70 && y < 80))
    return stroke ? tab.ink : tab.paper
  })
}

const OPAQUE = bar(
  {
    paper: tsBallpark.navOpaqueSelectedColor,
    ink: tsBallpark.navOpaqueActiveColor
  },
  {
    paper: tsBallpark.navOpaqueBackgroundColor,
    ink: tsBallpark.navOpaqueInactiveColor
  }
)
/** UIKit's own selection gray under reduced transparency. */
const SYSTEM_OPAQUE = bar(
  { paper: '#E5E5EA', ink: tsBallpark.navOpaqueActiveColor },
  {
    paper: tsBallpark.navOpaqueBackgroundColor,
    ink: tsBallpark.navOpaqueInactiveColor
  }
)
/** Glass: a tinted platter that is not the opaque theme's. */
const TRANSLUCENT = bar(
  { paper: '#D0D8E0', ink: tsBallpark.navTabActiveColor },
  { paper: '#E8ECEF', ink: tsBallpark.navTabInactiveColor }
)
/** The mounted bar with reduced transparency off. */
const NORMAL = bar(
  { paper: tsBallpark.navSelectedColor, ink: tsBallpark.navTabActiveColor },
  {
    paper: tsBallpark.navOpaqueBackgroundColor,
    ink: tsBallpark.navTabInactiveColor
  }
)

const paint = (shot: Buffer): ReturnType<typeof navigationPaint> =>
  navigationPaint(shot, FRAME, SELECTED, INACTIVE)

describe('the tab bar paint checks', function () {
  it('reads each tab’s paper, ink and contrast, icon then label', function () {
    const parts = paint(OPAQUE)
    expect(parts).length(4)
    expect(parts[0].paper).deep.equals(rgb(tsBallpark.navOpaqueSelectedColor))
    expect(parts[0].ink).deep.equals(rgb(tsBallpark.navOpaqueActiveColor))
    expect(parts[3].paper).deep.equals(rgb(tsBallpark.navOpaqueBackgroundColor))
    expect(parts[3].ink).deep.equals(rgb(tsBallpark.navOpaqueInactiveColor))
    expect(parts[2].contrast).greaterThan(3)
    expect(luminance(rgb('#FFFFFF'))).closeTo(1, 1e-9)
    expect(luminance(rgb('#000000'))).equals(0)
  })

  it('passes the opaque theme bar, for the capsule and for UIKit', function () {
    assertOpaqueNavigation(paint(OPAQUE), false)
    assertOpaqueNavigation(paint(SYSTEM_OPAQUE), true)
  })

  it('refuses a translucent bar as opaque', function () {
    expect(() => {
      assertOpaqueNavigation(paint(TRANSLUCENT), false)
    }).throws('The inactive tab has no opaque theme platter')
  })

  it('refuses the wrong selection fill', function () {
    expect(() => {
      assertOpaqueNavigation(paint(SYSTEM_OPAQUE), false)
    }).throws('The selection pill has the wrong opaque fill')
    expect(() => {
      assertOpaqueNavigation(paint(OPAQUE), true)
    }).not.throws()
    const unfilled = bar(
      {
        paper: tsBallpark.navOpaqueBackgroundColor,
        ink: tsBallpark.navOpaqueActiveColor
      },
      {
        paper: tsBallpark.navOpaqueBackgroundColor,
        ink: tsBallpark.navOpaqueInactiveColor
      }
    )
    expect(() => {
      assertOpaqueNavigation(paint(unfilled), true)
    }).throws('Missing the UIKit selection pill')
  })

  it('refuses lost tints and low contrast', function () {
    const untinted = bar(
      { paper: tsBallpark.navOpaqueSelectedColor, ink: '#000000' },
      {
        paper: tsBallpark.navOpaqueBackgroundColor,
        ink: tsBallpark.navOpaqueInactiveColor
      }
    )
    expect(() => {
      assertOpaqueNavigation(paint(untinted), false)
    }).throws('The selected icon lost the app tint')
    const faint = bar(
      {
        paper: tsBallpark.navOpaqueSelectedColor,
        ink: tsBallpark.navOpaqueActiveColor
      },
      { paper: tsBallpark.navOpaqueBackgroundColor, ink: '#000000' }
    )
    expect(() => {
      assertOpaqueNavigation(paint(faint), false)
    }).throws('The inactive icon lost its high-contrast tint')
    const parts = paint(OPAQUE)
    parts[1] = { ...parts[1], contrast: 2.5 }
    expect(() => {
      assertOpaqueNavigation(parts, false)
    }).throws('selected label contrast 2.5 falls below 3:1')
  })

  it('tells the mounted bar from the opaque one', function () {
    assertNormalNavigation(paint(NORMAL), paint(OPAQUE))
    expect(() => {
      assertNormalNavigation(paint(OPAQUE), paint(OPAQUE))
    }).throws('The mounted selected pill kept its opaque surface')
    const kept = bar(
      { paper: tsBallpark.navSelectedColor, ink: tsBallpark.navTabActiveColor },
      {
        paper: tsBallpark.navOpaqueBackgroundColor,
        ink: tsBallpark.navOpaqueInactiveColor
      }
    )
    expect(() => {
      assertNormalNavigation(paint(kept), paint(OPAQUE))
    }).throws('The mounted inactive icon kept its high-contrast tint')
  })

  it('refuses a bar with no light surface or no solid stroke', function () {
    const dark = bar(
      { paper: '#202020', ink: '#000000' },
      { paper: '#202020', ink: '#000000' }
    )
    expect(() => paint(dark)).throws(
      'The light TeamStation platter has no visible surface'
    )
    const blank = bar(
      { paper: '#FFFFFF', ink: '#FFFFFF' },
      { paper: '#FFFFFF', ink: '#FFFFFF' }
    )
    expect(() => paint(blank)).throws(
      'Missing a dark foreground stroke in the icon'
    )
  })
})

describe('the Chat tab pixel count', function () {
  const chat: Box = { x: 60, y: 10, width: 20, height: 30 }

  it('counts no badge on a light tab', function () {
    const shot = png(200, 100, () => '#F4F4F4')
    expect(chatTabPixelCount(shot, FRAME, chat)).deep.equals({
      red: 0,
      lightFraction: 1
    })
  })

  it('counts a red badge in square points', function () {
    // A 10 by 10 pixel badge at twice the scale: 25 square points.
    const shot = png(200, 100, (x, y) =>
      x >= 140 && x < 150 && y >= 20 && y < 30 ? '#FF3B30' : '#F4F4F4'
    )
    const counted = chatTabPixelCount(shot, FRAME, chat)
    expect(counted.red).equals(25)
    expect(counted.lightFraction).closeTo(2300 / 2400, 1e-9)
  })

  it('ignores a badge outside the Chat frame', function () {
    const shot = png(200, 100, (x, y) =>
      x < 20 && y < 20 ? '#FF3B30' : '#F4F4F4'
    )
    expect(chatTabPixelCount(shot, FRAME, chat).red).equals(0)
  })
})
