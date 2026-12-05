// A bundled test's generated code and its source map come from the same build.
// Keep its records out of c8, which also credits lines with no generated mapping.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { TraceMap } from '@jridgewell/trace-mapping'
import istanbul from 'istanbul-lib-coverage'

import { mappedExecutedLines } from './mapped-execution.mjs'

/** V8 nests blocks and functions. The innermost range supplies the count. */
function executedRanges(functions) {
  const ranges = functions
    .flatMap(fn => fn.ranges)
    .sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset)
  const stack = []
  const executed = []
  let start = 0
  function finish(end) {
    if (start < end && stack.at(-1)?.count > 0) {
      if (executed.at(-1)?.end === start) executed.at(-1).end = end
      else executed.push({ start, end })
    }
    start = end
  }
  for (const range of ranges) {
    while (stack.length && stack.at(-1).endOffset <= range.startOffset) {
      finish(stack.at(-1).endOffset)
      stack.pop()
    }
    finish(range.startOffset)
    stack.push(range)
  }
  while (stack.length) {
    finish(stack.at(-1).endOffset)
    stack.pop()
  }
  return executed
}

/** Pin the bytes immediately after the build, before the tests execute. */
export function captureTestBundle(path, paths) {
  const text = readFileSync(path, 'utf8')
  const rawMap = readFileSync(path + '.map', 'utf8')
  const map = JSON.parse(rawMap)
  const absolutePaths = map.sources.map(name =>
    resolve(dirname(path), map.sourceRoot ?? '', name)
  )
  const originals = absolutePaths.map((name, index) => {
    const original = relative(process.cwd(), name)
    if (!paths.includes(original)) return undefined
    if (map.sourcesContent[index] !== readFileSync(name, 'utf8'))
      throw Error('Bundled original differs from checkout: ' + original)
    return original
  })
  return {
    path,
    url: pathToFileURL(resolve(path)).href,
    text,
    rawMap,
    map,
    absolutePaths,
    originals
  }
}

export function nodeBundleEvidence(rawDirectory, directDirectory, bundle) {
  const files = istanbul.createCoverageMap({})
  if (
    bundle !== undefined &&
    (readFileSync(bundle.path, 'utf8') !== bundle.text ||
      readFileSync(bundle.path + '.map', 'utf8') !== bundle.rawMap)
  )
    throw Error(
      'Test bundle or source map changed during execution: ' + bundle.path
    )
  const trace = bundle === undefined ? undefined : new TraceMap(bundle.map)
  let measured = false
  for (const name of readdirSync(rawDirectory)) {
    const data = JSON.parse(readFileSync(join(rawDirectory, name), 'utf8'))
    data.result = data.result.filter(script => {
      if (bundle === undefined || script.url !== bundle.url) return true
      const { url, text: bundleText, map, originals } = bundle
      const recorded = data['source-map-cache']?.[url]
      if (
        recorded?.data?.mappings !== map.mappings ||
        !recorded.data.sources.every(
          (value, i) =>
            (value.startsWith('file://') ? fileURLToPath(value) : value) ===
            bundle.absolutePaths[i]
        ) ||
        recorded.data.sources.length !== bundle.absolutePaths.length ||
        JSON.stringify(recorded.lineLengths) !==
          JSON.stringify(bundleText.split('\n').map(line => line.length)) ||
        script.functions[0]?.ranges[0]?.endOffset !== bundleText.length
      )
        throw Error(
          'Node did not execute the measured bundle: ' + basename(bundle.path)
        )
      const mapped = mappedExecutedLines(
        { text: bundleText, ranges: executedRanges(script.functions) },
        trace,
        originals
      )
      for (const [index, file] of mapped.entries()) {
        if (file === undefined) continue
        // Tree-shaken original lines have no mapped position to execute.
        for (const [i, line] of map.sourcesContent[index]
          .split('\n')
          .entries()) {
          const n = i + 1
          if (file.statementMap[n] !== undefined) continue
          file.statementMap[n] = {
            start: { line: n, column: 0 },
            end: { line: n, column: line.length }
          }
          file.s[n] = 0
        }
        files.addFileCoverage(file)
      }
      measured = true
      return false
    })
    if (bundle !== undefined && data['source-map-cache'])
      delete data['source-map-cache'][bundle.url]
    for (const sm of Object.values(data['source-map-cache'] ?? {})) {
      if (sm.data?.sources)
        sm.data.sources = sm.data.sources.map(value =>
          value.startsWith('file://') ? fileURLToPath(value) : value
        )
    }
    writeFileSync(join(directDirectory, name), JSON.stringify(data))
  }
  if (bundle !== undefined && !measured)
    throw Error('Missing V8 records for ' + bundle.path)
  return files
}
