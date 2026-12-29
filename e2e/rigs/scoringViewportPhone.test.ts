import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { MaestroDevice } from '../core/maestro'
import {
  bandMatchesFoot,
  drawnMenu,
  foldSafariToolbar,
  footColours,
  grassRows,
  hideSafariToolbar,
  nativeFooterRows,
  safariToolbarShown
} from './scoringViewportPhone'

describe('web viewport screenshot calibration', function () {
  for (const [
    direction,
    width,
    height,
    nativeMenuY,
    visible,
    screenshot,
    expected
  ] of [
    ['portrait', 393, 852, 67, 695, { width: 1178, height: 2556 }, 100],
    ['landscape', 852, 393, 118, 283, { width: 2556, height: 1178 }, 0]
  ] as const) {
    it(
      'samples only the native bottom band in Safari ' + direction,
      async function () {
        const tree = {
          type: 'Application',
          bounds: { x: 0, y: 0, width, height },
          children: [
            {
              text: 'Open scoring menu',
              bounds: { x: 0, y: nativeMenuY, width: 48, height: 48 }
            }
          ]
        }
        const phone: Pick<MaestroDevice, 'hierarchy'> = {
          hierarchy: async () => tree
        }
        expect(
          await nativeFooterRows(phone, screenshot, {
            width,
            top: 0,
            bottom: visible,
            menu: { top: 8, height: 48 }
          })
        ).equals(expected)
      }
    )
  }
})

describe('drawnMenu', function () {
  // An iPhone on iOS 27 with Safari's Top toolbar hidden.
  const reading = { top: 0, bottom: 749, menu: { top: 8 } }
  const phone = (
    menuY?: number,
    type = 'Application'
  ): Pick<MaestroDevice, 'hierarchy'> => ({
    hierarchy: async () => ({
      type,
      bounds: { x: 0, y: 0, width: 393, height: 852 },
      children:
        menuY == null
          ? []
          : [
              {
                text: 'Open scoring menu',
                bounds: { x: 8, y: menuY, width: 48, height: 48 }
              }
            ]
    })
  })
  const failure = async (
    ...input: Parameters<typeof drawnMenu>
  ): Promise<string | undefined> =>
    await drawnMenu(...input).then(
      () => undefined,
      (error: unknown) => (error as Error).message
    )

  it('agrees where the page is drawn in its place', async () => {
    expect(await drawnMenu(phone(111), reading)).deep.equals({
      y: 111,
      expected: 111
    })
  })

  it('tells a page drawn too high from one that only reads as in place', async () => {
    expect(await drawnMenu(phone(8), reading)).deep.equals({
      y: 8,
      expected: 111
    })
  })

  it('fails with no screen, no button or no reading of the button', async () => {
    const message = 'Cannot place the scoring menu’s button on the screen'
    expect(await failure(phone(111, 'Other'), reading)).equals(message)
    expect(await failure(phone(), reading)).equals(message)
    expect(await failure(phone(111), { top: 0, bottom: 749 })).equals(message)
  })
})

describe('safariToolbarShown', function () {
  const phone = (id: string, height: number): any => ({
    hierarchy: async () => ({
      type: 'Application',
      children: [{ id, bounds: { x: 90, y: 770, width: 48, height } }]
    })
  })

  it('goes by the Page Menu button, drawn', async () => {
    expect(await safariToolbarShown(phone('PageFormatMenuButton', 48))).equals(
      true
    )
    expect(await safariToolbarShown(phone('PageFormatMenuButton', 0))).equals(
      false
    )
    expect(await safariToolbarShown(phone('TabBarItemTitle', 48))).equals(false)
  })
})

describe('hideSafariToolbar', function () {
  // Safari's page menu as iOS 27 lists it: a frame that clips a longer list.
  const FRAME = { x: 86, y: 299, width: 251, height: 520 }

  /** Safari with its page menu shut; `hideY` is where the menu lists Hide Toolbar. */
  class FakeSafari {
    open = false
    hidden = false
    swipes = 0
    taps: string[] = []

    constructor(
      public hideY: number,
      readonly scrolls = 230
    ) {}

    hierarchy = async (): Promise<unknown> => {
      const item = (id: string, y: number): unknown => ({
        type: 'Cell',
        bounds: { x: 86, y, width: 251, height: 42 },
        children: [
          {
            type: 'Button',
            id,
            bounds: { x: 86, y, width: 251, height: 42 }
          }
        ]
      })
      const screen = { x: 0, y: 0, width: 393, height: 852 }
      return {
        type: 'Application',
        bounds: screen,
        children: [
          {
            type: 'Button',
            id: 'MoreMenuButton',
            text: 'Page Menu',
            bounds: { x: 90, y: 770, width: 48, height: 48 }
          },
          ...(this.open
            ? [
                {
                  type: 'Other',
                  id: 'TabBarMoreMenu',
                  bounds: screen,
                  children: [
                    {
                      type: 'Other',
                      bounds: FRAME,
                      children: [
                        {
                          type: 'CollectionView',
                          bounds: { ...FRAME, height: 852 },
                          children: [
                            item('FindOnPage', this.hideY - 373),
                            item('HideToolbar', this.hideY)
                          ]
                        }
                      ]
                    }
                  ]
                }
              ]
            : [])
        ]
      }
    }

    tapOn = async ({ point }: { point: string }): Promise<void> => {
      this.taps.push(point)
      const y = Number(point.split(',')[1])
      if (!this.open) {
        this.open = true
        return
      }
      const inside = y >= FRAME.y && y < FRAME.y + FRAME.height
      this.hidden = inside && y >= this.hideY && y < this.hideY + 42
      this.open = false
    }

    swipe = async (): Promise<void> => {
      this.swipes++
      this.hideY -= this.scrolls
    }
  }
  const hide = async (safari: FakeSafari): Promise<void> => {
    await hideSafariToolbar(safari as unknown as MaestroDevice)
  }

  it('scrolls to an item on the screen but below the menu’s frame', async function () {
    this.timeout(10_000)
    const safari = new FakeSafari(829)
    await hide(safari)
    expect(safari.hidden).equals(true)
    expect(safari.swipes).equals(1)
    expect(safari.taps).deep.equals(['114,794', '212,620'])
  })

  it('scrolls to an item below the screen', async function () {
    this.timeout(10_000)
    const safari = new FakeSafari(892)
    await hide(safari)
    expect(safari.hidden).equals(true)
    expect(safari.swipes).equals(1)
  })

  it('taps an item the menu shows without a scroll', async function () {
    this.timeout(10_000)
    const safari = new FakeSafari(700)
    await hide(safari)
    expect(safari.hidden).equals(true)
    expect(safari.swipes).equals(0)
  })

  it('fails when the menu never shows the item', async function () {
    this.timeout(10_000)
    const safari = new FakeSafari(892, 0)
    const error = await hide(safari).then(
      () => undefined,
      (failure: unknown) => failure as Error
    )
    expect(error?.message).equals('Safari did not show the Hide Toolbar action')
    expect(safari.hidden).equals(false)
  })
})

describe('foldSafariToolbar', function () {
  const screen = { x: 0, y: 0, width: 393, height: 852 }
  /** Safari with these controls, whose page reports each height in turn. */
  const safari = (
    ids: string[],
    heights: number[]
  ): { phone: MaestroDevice; read: () => Promise<{ bottom: number }> } => ({
    phone: {
      hierarchy: async () => ({
        type: 'Application',
        bounds: screen,
        children: ids.map(id => ({
          id,
          bounds: { x: 110, y: 806, width: 173, height: 32 }
        }))
      }),
      tapOn: async () => {
        throw new Error('nothing to tap')
      }
    } as unknown as MaestroDevice,
    read: async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
      const bottom = heights.length > 1 ? heights.shift() : heights[0]
      return { bottom: bottom ?? 0 }
    }
  })

  it('waits for a page that hears late of the fold', async function () {
    const { phone, read } = safari([], [695, 695, 695, 735])
    await foldSafariToolbar(phone, read, 695)
  })

  it('leaves alone a bar already folded over a page still at its old height', async function () {
    this.timeout(10_000)
    const { phone, read } = safari(['TabBarItemTitle'], [695])
    await foldSafariToolbar(phone, read, 695)
  })

  it('fails on an open bar with no Page Menu button', async function () {
    this.timeout(10_000)
    const { phone, read } = safari(['TabBarItemTitle', 'ReloadButton'], [695])
    const error = await foldSafariToolbar(phone, read, 695).then(
      () => undefined,
      (failure: unknown) => failure as Error
    )
    expect(error?.message).equals('Safari did not show its Page Menu button')
  })
})

const GRASS = [78, 121, 57]

describe('grassRows', function () {
  const png = { width: 1179 }

  it('is the page below the scorer, in the screenshot’s pixels', () => {
    expect(
      grassRows(png, { width: 393, bottom: 749, root: { bottom: 641 } })
    ).equals(324)
  })

  it('is 0 where the page ends at the scorer’s foot', () => {
    expect(
      grassRows(png, { width: 393, bottom: 641, root: { bottom: 641 } })
    ).equals(0)
  })

  it('fails on a reading without the scorer', () => {
    expect(() => grassRows(png, { width: 393, bottom: 641 })).throws(
      'The reading has no scorer'
    )
  })
})

describe('bandMatchesFoot', function () {
  // The app's own background, which showed above the scorer without its band.
  const CREAM = [246, 247, 240]
  const INK = [0, 0, 0]
  const BAND = 100
  /** A 100 by 200 screenshot whose band has `colourAt`, over grass. */
  const png = (
    colourAt: (x: number, y: number) => number[]
  ): { width: number; height: number; data: Uint8Array } => {
    const width = 100
    const height = 200
    const data = new Uint8Array(width * height * 4)
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++)
        data.set(
          [...(y < BAND ? colourAt(x, y) : GRASS), 255],
          4 * (width * y + x)
        )
    return { width, height, data }
  }

  it('matches a band of the foot’s colour', () => {
    const shade = [90, 130, 50]
    expect(
      bandMatchesFoot(
        png(() => shade),
        BAND,
        [INK, GRASS]
      )
    ).equals(true)
  })

  it('leaves room for a few rows of text at one edge', () => {
    const text = png((x, y) => (x < 20 && y >= 50 && y < 65 ? INK : GRASS))
    expect(bandMatchesFoot(text, BAND, [GRASS])).equals(true)
  })

  it('refuses another colour, over the whole band or half of it', () => {
    expect(
      bandMatchesFoot(
        png(() => CREAM),
        BAND,
        [GRASS]
      )
    ).equals(false)
    const half = png((_, y) => (y < 50 ? CREAM : GRASS))
    expect(bandMatchesFoot(half, BAND, [GRASS])).equals(false)
    const oneSide = png(x => (x > 50 ? CREAM : GRASS))
    expect(bandMatchesFoot(oneSide, BAND, [GRASS])).equals(false)
  })

  it('fails with nothing to compare', () => {
    const grass = png(() => GRASS)
    expect(() => bandMatchesFoot(grass, BAND, [])).throws(
      'There is no foot to compare with'
    )
    expect(() => bandMatchesFoot(grass, 0, [GRASS])).throws(
      'There is no band above the page to compare'
    )
  })
})

describe('footColours', function () {
  const PILL = [160, 200, 137]
  const INK = [0, 0, 0]
  /** A 100 by 200 screenshot whose rows, from the foot up, have these colours. */
  const png = (
    ...bands: Array<[rows: number, rgb: number[]]>
  ): { width: number; height: number; data: Uint8Array } => {
    const width = 100
    const height = 200
    const data = new Uint8Array(width * height * 4)
    let y = height - 1
    for (const [rows, rgb] of [...bands, [height, GRASS] as const])
      for (let n = 0; n < rows && y >= 0; n++, y--)
        for (let x = 0; x < width; x++)
          data.set([...rgb, 255], 4 * (width * y + x))
    return { width, height, data }
  }

  it('takes the background below a floating control that is taller than it', () => {
    expect(footColours(png([43, GRASS], [57, PILL]), 100)).deep.equals([
      GRASS,
      GRASS,
      GRASS,
      GRASS
    ])
  })

  it('shows a foot that is not the field’s colour', () => {
    expect(footColours(png([43, PILL]), 100)[0]).deep.equals(PILL)
  })

  it('passes over a mark at the very foot', () => {
    expect(footColours(png([6, INK], [40, GRASS]), 100)[0]).deep.equals(GRASS)
  })

  it('takes the longest run when none is long', () => {
    expect(footColours(png([4, INK], [6, PILL]), 10)[0]).deep.equals(PILL)
  })

  it('samples nothing when no rows are below the page', () => {
    expect(footColours(png(), 0)).deep.equals([])
  })
})
