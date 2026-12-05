import { decodedMappings, type TraceMap } from '@jridgewell/trace-mapping'
import istanbul, { type FileCoverage } from 'istanbul-lib-coverage'

import type { Page } from '../core/web'

type JSCoverageEntry = Awaited<
  ReturnType<Page['coverage']['stopJSCoverage']>
>[number]

/** Credit an original line only when a mapped position ran in Chromium. */
export function browserLines(
  entry: JSCoverageEntry,
  map: TraceMap,
  sourcePaths: Array<string | undefined>
): Array<FileCoverage | undefined> {
  const files = sourcePaths.map(path =>
    path == null ? undefined : istanbul.createFileCoverage(path)
  )
  const originals = sourcePaths.map((path, i) => {
    if (path == null) return undefined
    const content = map.sourcesContent?.[i]
    if (content == null)
      throw new Error('Missing browser source content: ' + path)
    return content.split('\n')
  })
  const starts = [0]
  for (const newline of entry.text.matchAll(/\n/g))
    starts.push(newline.index + 1)
  let range = 0
  for (const [generatedLine, segments] of decodedMappings(map).entries()) {
    for (const segment of segments) {
      if (segment.length === 1) continue
      const [column, source, originalLine] = segment
      const file = files[source]
      if (file == null) continue
      const offset = starts[generatedLine] + column
      // Puppeteer supplies ordered, disjoint, half-open ranges with V8 hits.
      while (range < entry.ranges.length && entry.ranges[range].end <= offset)
        range++
      const line = originalLine + 1
      file.statementMap[line] ??= {
        start: { line, column: 0 },
        end: { line, column: originals[source]![originalLine].length }
      }
      const hit =
        range < entry.ranges.length && entry.ranges[range].start <= offset
      file.s[line] = Math.max(file.s[line] ?? 0, Number(hit))
    }
  }
  return files
}
