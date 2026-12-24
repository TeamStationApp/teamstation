import { expect } from 'chai'
import { readFileSync } from 'fs'
import { describe, it } from 'mocha'
import { join } from 'path'

import { iconCodepoints } from './iconCodepoints'

/**
 * The phone font is a subset. A name added to `IconName` and not rebuilt into
 * it draws as the word itself, which is how the dictation button showed
 * "MIC" across the control.
 */
describe('the phone icon font', function () {
  const source = readFileSync(join(__dirname, 'Icon.tsx'), 'utf8')
  const block = /export type IconName =([\s\S]*?)\n\n/.exec(source)
  const names =
    block == null
      ? []
      : [...block[1].matchAll(/'([a-z_0-9]+)'/g)].map(match => match[1])
  const font = readFileSync(
    join(__dirname, '../assets/fonts/MaterialSymbolsOutlined.ttf')
  ).toString('latin1')

  it('carries a glyph for every icon the app names, including the microphone', function () {
    expect(names).includes('mic')
    expect(names).includes('mic_off')
    const seen = new Set<number>()
    for (const name of names) {
      const stored = String.fromCharCode(name.length) + name
      expect(font.includes(stored), name).equals(true)
      const codepoint = iconCodepoints[name as keyof typeof iconCodepoints]
      expect(codepoint, name).to.be.a('number')
      expect(seen.has(codepoint), name).equals(false)
      seen.add(codepoint)
    }
  })

  it('maps the draft and results icons share_windows, undo and sports_score to glyphs the font has', function () {
    const bytes = readFileSync(
      join(__dirname, '../assets/fonts/MaterialSymbolsOutlined.ttf')
    )
    const glyphs = cmapGlyphs(bytes)
    for (const name of ['share_windows', 'undo', 'sports_score'] as const) {
      expect(names, name).includes(name)
      // Its ligature is in the font, and its codepoint draws a glyph.
      expect(font.includes(String.fromCharCode(name.length) + name), name).eq(
        true
      )
      const glyph = glyphs(iconCodepoints[name])
      expect(glyph, name).greaterThan(0)
    }
    expect(iconCodepoints.share_windows).eq(0xf613)
    expect(iconCodepoints.undo).eq(0xe166)
    expect(iconCodepoints.sports_score).eq(0xf06e)
  })
})

/**
 * The glyph a codepoint draws, by the font's Unicode `cmap` subtable
 * (format 4 or 12); 0, `.notdef`, where it has none.
 */
function cmapGlyphs(font: Buffer): (codepoint: number) => number {
  const tables = font.readUInt16BE(4)
  let cmap = -1
  for (let at = 0; at < tables; at++) {
    const record = 12 + at * 16
    if (font.toString('latin1', record, record + 4) === 'cmap')
      cmap = font.readUInt32BE(record + 8)
  }
  if (cmap < 0) throw Error('No cmap table')
  const subtables: number[] = []
  for (let at = 0; at < font.readUInt16BE(cmap + 2); at++) {
    const record = cmap + 4 + at * 8
    const platform = font.readUInt16BE(record)
    const encoding = font.readUInt16BE(record + 2)
    if (platform === 0 || (platform === 3 && [1, 10].includes(encoding)))
      subtables.push(cmap + font.readUInt32BE(record + 4))
  }
  return codepoint => {
    for (const table of subtables) {
      const format = font.readUInt16BE(table)
      if (format === 12) {
        const groups = font.readUInt32BE(table + 12)
        for (let at = 0; at < groups; at++) {
          const group = table + 16 + at * 12
          const start = font.readUInt32BE(group)
          const end = font.readUInt32BE(group + 4)
          if (codepoint >= start && codepoint <= end)
            return font.readUInt32BE(group + 8) + codepoint - start
        }
      } else if (format === 4) {
        const segments = font.readUInt16BE(table + 6) / 2
        const ends = table + 14
        const starts = ends + segments * 2 + 2
        const deltas = starts + segments * 2
        const offsets = deltas + segments * 2
        for (let at = 0; at < segments; at++) {
          const end = font.readUInt16BE(ends + at * 2)
          const start = font.readUInt16BE(starts + at * 2)
          if (codepoint < start || codepoint > end) continue
          const delta = font.readInt16BE(deltas + at * 2)
          const offset = font.readUInt16BE(offsets + at * 2)
          if (offset === 0) return (codepoint + delta) & 0xffff
          const glyph = font.readUInt16BE(
            offsets + at * 2 + offset + (codepoint - start) * 2
          )
          return glyph === 0 ? 0 : (glyph + delta) & 0xffff
        }
      }
    }
    return 0
  }
}
