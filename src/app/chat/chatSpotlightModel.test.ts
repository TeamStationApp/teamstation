import { expect } from 'chai'
import { describe, it } from 'mocha'

import { spotlightLayout } from './chatSpotlightModel'

type Options = Parameters<typeof spotlightLayout>[0]

/** A 384 dp wide phone with a 24 dp status bar, as the Galaxy S23 is. */
const phone: Options = {
  frame: { x: 0, y: 0, width: 384, height: 800 },
  safe: { top: 24, right: 0, bottom: 0, left: 0 },
  preview: 200,
  panel: 289,
  reactions: 48,
  gap: 8,
  maxWidth: 448,
  mine: true,
  minimumPanel: 48
}

/** The keyboard's top edge that leaves `band` dp above it, below the safe top. */
const leaving = (options: Options, band: number): number =>
  options.frame.y + options.safe.top + band

/** The bottom of the actions panel, in the overlay's coordinates. */
const panelBottom = (result: ReturnType<typeof spotlightLayout>): number =>
  result.top + result.panelTop + result.panel

describe('spotlightLayout', function () {
  it('U1 gives every action of the S23 band its room and the preview the rest', function () {
    const options = { ...phone, keyboardTop: leaving(phone, 417) }
    const result = spotlightLayout(options)
    expect(result.compact).equals(false)
    expect(result.panel).equals(289)
    expect(result.preview).equals(401 - 289 - 56 - 8)
    expect(result.top).at.least(24 + 8)
    expect(panelBottom(result)).at.most(24 + 417 - 8)
  })

  it('U2 no longer caps a panel that fits at 55% of the band', function () {
    for (let band = 300; band <= 900; band += 25) {
      const options = {
        ...phone,
        frame: { x: 0, y: 0, width: 384, height: 1000 },
        keyboardTop: leaving(phone, band),
        panel: band * 0.6
      }
      const result = spotlightLayout(options)
      expect(result.compact, String(band)).equals(false)
      expect(result.panel, String(band)).equals(options.panel)
      expect(result.panel, String(band)).greaterThan((band - 16) * 0.55)
      expect(panelBottom(result), String(band)).at.most(24 + band - 8)
    }
  })

  it('U3 gives a taller keyboard all the room left and leaves the panel to scroll', function () {
    const options = { ...phone, keyboardTop: leaving(phone, 360) }
    const result = spotlightLayout(options)
    // 360 less the gaps, the reactions and their gap, the preview's minimum
    // (half the minimum panel) and its gap.
    const room = 360 - 16 - 48 - 8 - 24 - 8
    expect(result.compact).equals(false)
    expect(result.panel).equals(room)
    expect(result.panel).lessThan(options.panel)
    expect(result.preview).equals(24)
    expect(result.top).at.least(24 + 8)
    expect(panelBottom(result)).at.most(24 + 360 - 8)
  })

  it('U4 keeps the largest text inside short bands, compact below its threshold', function () {
    const threshold = 16 + 65 + 32.5 + 48 + 8 + 8
    for (let band = 0; band <= 260; band += 4) {
      const options = {
        ...phone,
        minimumPanel: 65,
        keyboardTop: leaving(phone, band)
      }
      const result = spotlightLayout(options)
      expect(result.compact, String(band)).equals(band < threshold)
      expect(result.top, String(band)).at.least(24)
      expect(panelBottom(result), String(band)).at.most(24 + band)
      if (result.compact) {
        expect(result.panel, String(band)).equals(band)
        expect(result.preview, String(band)).equals(0)
        expect(result.reactions, String(band)).equals(0)
      } else expect(result.panel, String(band)).at.least(65)
    }
  })

  it('U5 gives small content its minimum panel and a short preview in full', function () {
    const result = spotlightLayout({
      ...phone,
      minimumPanel: 44,
      panel: 20,
      preview: 15,
      keyboardTop: leaving(phone, 417)
    })
    expect(result.compact).equals(false)
    expect(result.panel).equals(44)
    expect(result.preview).equals(15)
  })

  it('U6 counts no reaction gap without reactions', function () {
    const result = spotlightLayout({
      ...phone,
      minimumPanel: 44,
      reactions: 0,
      panel: 2000,
      keyboardTop: leaving(phone, 417)
    })
    expect(result.previewTop).equals(0)
    expect(result.reactions).equals(0)
    // The band less its gaps, the minimum preview and the preview's gap.
    expect(result.panel).equals(401 - 22 - 8)
    expect(result.preview).equals(22)
  })

  it('U7 lays out ordinary content with no keyboard as before', function () {
    const result = spotlightLayout({
      frame: { x: 0, y: 0, width: 390, height: 844 },
      safe: { top: 44, right: 0, bottom: 34, left: 0 },
      preview: 120,
      panel: 224,
      reactions: 48,
      gap: 8,
      maxWidth: 448,
      mine: false
    })
    expect(result.compact).equals(false)
    expect(result.panel).equals(224)
    expect(result.preview).equals(120)
    expect(result.reactions).equals(48)
    expect(result.panelTop).equals(48 + 8 + 120 + 8)
  })

  it('U8 keeps the controls inside the band and the actions first at every height', function () {
    const frame = { x: 0, y: 0, width: 390, height: 1000 }
    const safe = { top: 20, right: 0, bottom: 10, left: 0 }
    const gap = 8
    for (let available = 0; available <= 900; available += 7)
      for (const panel of [100, 289, 600])
        for (const preview of [20, 400, 2000])
          for (const minimumPanel of [44, 65])
            for (const reactions of [0, 48])
              for (const mine of [true, false]) {
                const label = JSON.stringify({
                  available,
                  panel,
                  preview,
                  minimumPanel,
                  reactions,
                  mine
                })
                const result = spotlightLayout({
                  frame,
                  safe,
                  keyboardTop: safe.top + available,
                  source: { x: 40, y: 300, width: 200, height: 90 },
                  preview,
                  panel,
                  reactions,
                  gap,
                  maxWidth: 448,
                  mine,
                  minimumPanel
                })
                expect(result.top, label).at.least(safe.top)
                expect(panelBottom(result), label).at.most(safe.top + available)
                expect(result.left, label).at.least(safe.left)
                expect(result.left + result.width, label).at.most(
                  frame.width - safe.right
                )
                expect(result.panel, label).at.least(0)
                expect(result.preview, label).at.least(0)
                if (result.compact) continue
                const minimumPreview = Math.min(preview, minimumPanel / 2)
                const room =
                  available -
                  2 * gap -
                  reactions -
                  (reactions > 0 ? gap : 0) -
                  minimumPreview -
                  gap
                expect(result.panel, label).equals(
                  Math.min(Math.max(minimumPanel, panel), room)
                )
                expect(result.preview, label).at.least(minimumPreview)
              }
  })
})
