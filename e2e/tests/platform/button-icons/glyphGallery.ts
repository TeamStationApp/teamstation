import { expect } from 'chai'

import type { HarnessContext } from '../../../core/spec'

/**
 * The native glyph gallery fixture app (`src/test/buttonIcons.gallery.native.tsx`,
 * built by `scripts/build-button-icons-native.mjs <platform> gallery`): named
 * button icons on circular targets, at default and large sizes, the text
 * advances they keep, and a page of font glyphs that reports the system font
 * scale. Painted ink is measured against the targets from a second capture
 * with the artwork hidden (`src/test/buttonIconPixels.ts`).
 */

export const GALLERY_APPS = {
  'ios-app': 'button-icons-gallery-ios',
  'android-app': 'button-icons-gallery-android'
} as const

/** The named icons on the gallery's targets. */
export const GALLERY_NAMES = ['home', 'menu', 'reply', 'more', 'check', 'pin']

/** What the font-glyph page's measurement expects: twelve 64-point targets. */
export const FONT_TARGETS = {
  targets: 12,
  measured: 12,
  diameter: 64,
  dimensions: true
}

export const GALLERY_COVERS = [
  'src/app/components/ButtonIcon.tsx',
  'src/app/components/iconText.native.ts',
  'src/app/components/iconCodepoints.ts',
  'src/test/buttonIcons.gallery.native.tsx'
]

export const GALLERY_SURFACES = {
  'ios-app': {
    devices: [
      { role: 'phone', needs: ['ios-phone'], simulator: 'allowed' as const }
    ]
  },
  'android-app': {
    devices: [
      {
        role: 'phone',
        needs: ['android-phone'],
        simulator: 'allowed' as const
      }
    ]
  }
}

/** Launches the gallery app fresh on the phone, at its first page. */
export async function openGallery(ctx: HarnessContext): Promise<any> {
  const kind = GALLERY_APPS[ctx.surface as keyof typeof GALLERY_APPS]
  const appId = ctx.app(kind)
  const m = await ctx.attach('phone', { appId })
  await m.launchApp({ appId, stopApp: true })
  await m.assertVisible({ text: 'Icon gallery', timeout: 30000 })
  return m
}

/** The screen as a PNG, once it has settled. */
export async function screenshot(m: any): Promise<Buffer> {
  await m.waitForAnimationToEnd().catch(() => undefined)
  return Buffer.from(await m.screenshot())
}

/**
 * The screen with the artwork hidden, for the targets' geometry, then the
 * artwork shown again.
 */
export async function geometryCapture(m: any): Promise<Buffer> {
  await m.tapOn({ text: 'Hide artwork', timeout: 10000 })
  await m.assertVisible({ text: 'Show artwork', timeout: 10000 })
  const png = await screenshot(m)
  await m.tapOn({ text: 'Show artwork', timeout: 10000 })
  await m.assertVisible({ text: 'Hide artwork', timeout: 10000 })
  return png
}

/** The button labels the hierarchy marks disabled. */
export function disabledButtons(value: unknown): string[] {
  if (value == null || typeof value !== 'object') return []
  if (Array.isArray(value)) return value.flatMap(disabledButtons)
  const node = value as Record<string, unknown>
  return [
    ...(node.type === 'Button' &&
    node.enabled === false &&
    typeof node.text === 'string'
      ? [node.text]
      : []),
    ...Object.values(node).flatMap(disabledButtons)
  ]
}

/** The font scale the font-glyph page reports. */
export async function fontScale(m: any): Promise<number> {
  const hierarchy = JSON.stringify(await m.hierarchy())
  const scale = Number(/Font scale: ([0-9.]+)/.exec(hierarchy)?.[1])
  expect(Number.isFinite(scale), 'the native font scale is reported').equals(
    true
  )
  return scale
}

/** Opens the font-glyph page and measures its glyphs: the scale and each glyph's offsets and size. */
export async function measureFontGlyphs(
  m: any
): Promise<{ fontScale: number; measurements: number[][] }> {
  await m.tapOn({ text: 'Font glyphs', timeout: 10000 })
  await m.assertVisible({ text: 'Font glyph gallery', timeout: 10000 })
  const scale = await fontScale(m)
  const { assertButtonIconCenters } =
    await import('../../../../src/test/buttonIconPixels')
  const shown = await screenshot(m)
  const measurements = assertButtonIconCenters(
    shown,
    await geometryCapture(m),
    FONT_TARGETS
  )
  return { fontScale: scale, measurements }
}
