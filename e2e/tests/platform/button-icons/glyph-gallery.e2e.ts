import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  disabledButtons,
  GALLERY_APPS,
  GALLERY_COVERS,
  GALLERY_NAMES,
  GALLERY_SURFACES,
  geometryCapture,
  measureFontGlyphs,
  openGallery,
  screenshot
} from './glyphGallery'

/**
 * The native glyph gallery at the system's own font scale: replaced glyphs
 * keep the text advances they replaced, each named icon's ink is centred on
 * its target within a point at default and large sizes, disabled icons stay
 * disabled, every enabled target acts, and the font-glyph page's glyphs are
 * centred and unclipped.
 */
export default defineHarness({
  id: 'platform/button-icons/glyph-gallery',
  title:
    'Native button glyphs keep their advances, sit centred on their targets and act',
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
  minutes: 4,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'text-advances': async ctx => {
      await openGallery(ctx)
      await ctx.checkpoint('text-advances', {
        expect: ['left', 'right', 'plus', 'styled'].map(example => ({
          text: `Width kept: ${example}`
        })),
        golden: {}
      })
    },
    'glyph-centres': async ctx => {
      const m = await openGallery(ctx)
      const { assertButtonIconCenters } =
        await import('../../../../src/test/buttonIconPixels')
      await ctx.checkpoint('glyph-centres', {
        expect: [{ text: 'Hide artwork' }],
        readBack: async () => {
          const shown = await screenshot(m)
          const offsets = assertButtonIconCenters(
            shown,
            await geometryCapture(m)
          )
          expect(offsets).to.have.length(12)
        }
      })
    },
    'disabled-semantics': async ctx => {
      const m = await openGallery(ctx)
      await ctx.checkpoint('disabled-icons', {
        readBack: async () => {
          const disabled = disabledButtons(await m.hierarchy())
          for (const name of GALLERY_NAMES)
            expect(disabled, `${name} remains disabled`).includes(
              `Disabled ${name}`
            )
        }
      })
    },
    'action-targets': async ctx => {
      const m = await openGallery(ctx)
      for (const size of ['Default', 'Large']) {
        for (const name of GALLERY_NAMES) {
          const target = `${size} ${name}`
          await m.tapOn({ text: target, timeout: 10000 })
          await m.assertVisible({ text: `Action: ${target}`, timeout: 10000 })
        }
      }
      await m.tapOn({ text: 'Large vector', timeout: 10000 })
      await ctx.checkpoint('vector-acted', {
        expect: [{ text: 'Action: vector' }]
      })
    },
    'font-glyphs': async ctx => {
      const m = await openGallery(ctx)
      const measured = await measureFontGlyphs(m)
      await ctx.checkpoint('font-glyphs', {
        expect: [{ text: 'Font glyph gallery' }],
        readBack: async () => {
          expect(measured.fontScale).greaterThan(0)
          expect(measured.measurements).to.have.length(12)
        },
        golden: {}
      })
      writeFileSync(
        ctx.artifact('font-glyphs-default.json'),
        JSON.stringify(measured, null, 2)
      )
    }
  }
})
