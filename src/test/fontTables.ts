/** Reads a TrueType font file's own tables, for tests that hold the app to its fonts. */

/** Where the table named `tag` starts in the file. */
function tableAt(font: Buffer, tag: string): number {
  const tables = font.readUInt16BE(4)
  for (let at = 0; at < tables; at++) {
    const record = 12 + at * 16
    if (font.toString('latin1', record, record + 4) === tag)
      return font.readUInt32BE(record + 8)
  }
  throw Error(`No ${tag} table`)
}

/** A font's line, in em: how far it reaches above and below the baseline. */
export function fontLine(font: Buffer): { ascent: number; descent: number } {
  const em = font.readUInt16BE(tableAt(font, 'head') + 18)
  const hhea = tableAt(font, 'hhea')
  return {
    ascent: font.readInt16BE(hhea + 4) / em,
    descent: -font.readInt16BE(hhea + 6) / em
  }
}

/** The box around a glyph's ink, in em from its origin on the baseline, up positive. */
export interface InkBox {
  left: number
  bottom: number
  right: number
  top: number
}

/** The ink box of each glyph, by its index; undefined for one that draws nothing. */
export function glyphInk(font: Buffer): (glyph: number) => InkBox | undefined {
  const head = tableAt(font, 'head')
  const em = font.readUInt16BE(head + 18)
  const longOffsets = font.readInt16BE(head + 50) === 1
  const loca = tableAt(font, 'loca')
  const glyf = tableAt(font, 'glyf')
  const offset = (glyph: number): number =>
    longOffsets
      ? font.readUInt32BE(loca + glyph * 4)
      : font.readUInt16BE(loca + glyph * 2) * 2
  return glyph => {
    if (offset(glyph) === offset(glyph + 1)) return undefined
    const at = glyf + offset(glyph)
    const [left, bottom, right, top] = [2, 4, 6, 8].map(
      field => font.readInt16BE(at + field) / em
    )
    return { left, bottom, right, top }
  }
}

/**
 * The glyph a codepoint draws, by the font's Unicode `cmap` subtable
 * (format 4 or 12); 0, `.notdef`, where it has none.
 */
export function cmapGlyphs(font: Buffer): (codepoint: number) => number {
  const cmap = tableAt(font, 'cmap')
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
