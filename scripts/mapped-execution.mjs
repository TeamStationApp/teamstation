import { decodedMappings } from '@jridgewell/trace-mapping'
import istanbul from 'istanbul-lib-coverage'

/**
 * Credit an original line only when a mapped generated position executed.
 * @param {{text:string, ranges: ReadonlyArray<{start:number,end:number}>}} entry
 * @param {import('@jridgewell/trace-mapping').TraceMap} map
 * @param {Array<string|undefined>} sourcePaths
 * @returns {Array<import('istanbul-lib-coverage').FileCoverage|undefined>}
 */
export function mappedExecutedLines(entry, map, sourcePaths) {
  const files = sourcePaths.map(path =>
    path == null ? undefined : istanbul.createFileCoverage(path)
  )
  const originals = sourcePaths.map((path, i) => {
    if (path == null) return undefined
    const content = map.sourcesContent?.[i]
    if (content == null)
      throw new Error('Missing mapped source content: ' + path)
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
      // Both runtimes supply ordered, disjoint, half-open ranges with V8 hits.
      while (range < entry.ranges.length && entry.ranges[range].end <= offset)
        range++
      const line = originalLine + 1
      file.statementMap[line] ??= {
        start: { line, column: 0 },
        end: { line, column: originals[source][originalLine].length }
      }
      const hit =
        range < entry.ranges.length && entry.ranges[range].start <= offset
      file.s[line] = Math.max(file.s[line] ?? 0, Number(hit))
    }
  }
  return files
}
