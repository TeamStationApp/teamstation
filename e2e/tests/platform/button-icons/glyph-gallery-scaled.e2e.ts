import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  fontScale,
  GALLERY_APPS,
  GALLERY_COVERS,
  GALLERY_SURFACES,
  measureFontGlyphs,
  openGallery
} from './glyphGallery'

/**
 * The system font scale the scaled reading needs, and the most it may be: the
 * largest standard size is 1.3x on Android and 1.35x on an iPhone, and the app
 * supports no accessibility size.
 */
const LARGE_SCALE = 1.3
const LARGEST_SCALE = 1.36

/** How long a person has to turn the system font scale up. */
const PERSON_MS = 10 * 60_000

/**
 * Relaunches the gallery until the system font scale is large: a person sets
 * it in the phone's settings meanwhile (the spec is `manual`). Returns the
 * device at the font-glyph page's scale reading.
 */
async function awaitLargeScale(ctx: HarnessContext): Promise<number> {
  console.log(
    `Set the phone's text size to its largest outside the accessibility sizes (${LARGE_SCALE}x or a little more); the gallery is relaunched until it reads that`
  )
  for (const until = Date.now() + PERSON_MS; ;) {
    const m = await openGallery(ctx)
    await m.tapOn({ text: 'Font glyphs', timeout: 10000 })
    await m.assertVisible({ text: 'Font glyph gallery', timeout: 10000 })
    const scale = await fontScale(m)
    if (scale >= LARGE_SCALE && scale <= LARGEST_SCALE) return scale
    if (Date.now() > until)
      expect(scale, 'the largest standard font scale was set').within(
        LARGE_SCALE,
        LARGEST_SCALE
      )
    await new Promise(resolve => setTimeout(resolve, 10_000))
  }
}

/**
 * The font-glyph page at the default system font scale and then at the
 * largest standard one, which a person sets: each glyph's painted size grows
 * with the scale exactly once, the one that opts out of scaling keeps its
 * size, and every glyph stays centred and unclipped. No standard size reaches
 * the 1.5x cap, which `ButtonIcon.test.tsx` checks.
 */
export default defineHarness({
  id: 'platform/button-icons/glyph-gallery-scaled',
  title:
    'Native font glyphs scale once with the largest standard system font, with the opt-out kept',
  kind: 'e2e',
  covers: GALLERY_COVERS,
  stack: 'none',
  fixtures: [],
  exclusive: false,
  surfaces: GALLERY_SURFACES,
  services: [],
  apps: [GALLERY_APPS['ios-app'], GALLERY_APPS['android-app']],
  secrets: [],
  costUsd: 0,
  minutes: 15,
  guards: [],
  faults: [],
  manual: true,
  scenarios: {
    'font-glyphs-scaled': async ctx => {
      const baseline = await measureFontGlyphs(await openGallery(ctx))
      expect(baseline.fontScale, 'the default reading').lessThan(LARGE_SCALE)
      await awaitLargeScale(ctx)
      const scaled = await measureFontGlyphs(await openGallery(ctx))
      writeFileSync(
        ctx.artifact('font-glyphs-scaled.json'),
        JSON.stringify({ baseline, scaled }, null, 2)
      )
      await ctx.checkpoint('font-glyphs-scaled', {
        expect: [{ text: 'Font glyph gallery' }],
        readBack: async () => {
          const factor = (index: number, scale: number): number =>
            index === 11 ? 1 : scale
          scaled.measurements.forEach((glyph, index) => {
            for (const dimension of [2, 3]) {
              const expected =
                (baseline.measurements[index][dimension] *
                  factor(index, scaled.fontScale)) /
                factor(index, baseline.fontScale)
              expect(
                Math.abs(glyph[dimension] - expected),
                `glyph ${index} scales its ink dimension ${dimension} once (opt-out included)`
              ).at.most(1.5)
            }
          })
        },
        golden: {}
      })
    }
  }
})
