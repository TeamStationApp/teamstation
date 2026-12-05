import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, dirname, relative, resolve } from 'node:path'

import { type EncodedSourceMap, TraceMap } from '@jridgewell/trace-mapping'
import istanbul from 'istanbul-lib-coverage'
import type { Page } from 'puppeteer'

import {
  assessmentSource,
  browserEvidence,
  mappedSourceHashes,
  readBrowserBuild,
  verifyBrowserScript
} from '../../scripts/assessment-browser-evidence.mjs'
import { mappedExecutedLines } from '../../scripts/mapped-execution.mjs'

/** Convert the actual browser's executed bundle ranges to original application files. */
export async function recordBrowserCoverage(
  pages: Page[],
  origin: string,
  output: string,
  sourceMapRoot = resolve('dist'),
  assessmentRoot = resolve(output).startsWith(
    resolve('coverage/assessments-draft/browser') + '/'
  )
    ? process.cwd()
    : undefined
): Promise<void> {
  const require = createRequire(resolve('package.json'))
  const convert = require('v8-to-istanbul') as (
    file: string,
    offset: number,
    sources: unknown
  ) => {
    load: () => Promise<void>
    applyCoverage: (functions: unknown) => void
    toIstanbul: () => Record<string, unknown>
  }
  const coverage = istanbul.createCoverageMap({})
  const source =
    assessmentRoot == null ? undefined : assessmentSource(assessmentRoot)
  const build =
    source == null ? undefined : readBrowserBuild(sourceMapRoot, source)
  const assets: Record<string, { script: string; map: string }> = {}
  const originals: Record<string, string> = {}
  for (const page of pages) {
    for (const script of await page.coverage.stopJSCoverage()) {
      if (
        !script.url.startsWith(origin + '/app-') ||
        script.rawScriptCoverage == null
      )
        continue
      const generated = resolve(
        sourceMapRoot,
        basename(new URL(script.url).pathname)
      )
      const map = await readFile(generated + '.map', 'utf8')
      if (process.env.TS_TAB_COVERAGE_WEB_DIR === sourceMapRoot) {
        // Fingerprints come from the collector's fresh local build. Verify
        // both the executing script and the map used to attribute its lines.
        const hashes = JSON.parse(
          process.env.TS_TAB_COVERAGE_ASSETS ?? '{}'
        ) as Record<string, string>
        const hash = (text: string): string =>
          createHash('sha256').update(text).digest('hex')
        if (
          hash(script.text) !== hashes[basename(generated)] ||
          hash(map) !== hashes[basename(generated) + '.map']
        )
          throw new Error(
            'Browser code or source map differs from the local coverage build'
          )
      }
      const parsed = JSON.parse(map)
      if (build != null && assessmentRoot != null) {
        const name = basename(generated)
        assets[name] = verifyBrowserScript(build, name, script.text, map)
        const hashes = mappedSourceHashes(generated, parsed, assessmentRoot)
        Object.assign(originals, hashes)
        const paths = parsed.sources.map((entry: string) => {
          const path = relative(
            assessmentRoot,
            resolve(dirname(generated), parsed.sourceRoot ?? '', entry)
          )
          return Object.hasOwn(hashes, path) ? path : undefined
        })
        const mapped = mappedExecutedLines(
          script,
          new TraceMap(parsed as EncodedSourceMap),
          paths
        )
        for (const file of mapped) {
          if (file != null) coverage.addFileCoverage(file)
        }
        continue
      }
      const converter = convert(generated, 0, {
        source: script.text,
        sourceMap: {
          sourcemap: parsed
        }
      })
      await converter.load()
      converter.applyCoverage(script.rawScriptCoverage.functions)
      coverage.merge(
        converter.toIstanbul() as Parameters<typeof coverage.merge>[0]
      )
    }
  }
  await mkdir(dirname(output), { recursive: true })
  const data = coverage.toJSON()
  const report =
    source == null
      ? data
      : browserEvidence(source, assets, originals, data, assessmentRoot)
  await writeFile(output, JSON.stringify(report))
}

/**
 * Counts JS coverage on every page a harness opens, across the pages it
 * closes, for one `recordBrowserCoverage` at the end. A page's counts are
 * taken as it closes, and its bundle text is kept once per script URL.
 */
export function browserCoverageCollector(origin: string): {
  track: (page: Page) => Promise<void>
  record: (output: string) => Promise<void>
} {
  type Entry = Awaited<ReturnType<Page['coverage']['stopJSCoverage']>>[number]
  const texts = new Map<string, string>()
  const entries: Entry[] = []
  const counting = new Set<Page>()
  const stop = async (page: Page): Promise<void> => {
    if (!counting.delete(page)) return
    for (const entry of await page.coverage.stopJSCoverage()) {
      if (!entry.url.startsWith(origin + '/app-')) continue
      const previous = texts.get(entry.url)
      const text = previous === entry.text ? previous : entry.text
      texts.set(entry.url, text)
      entries.push({ ...entry, text })
    }
  }
  return {
    track: async page => {
      await page.coverage.startJSCoverage({
        resetOnNavigation: false,
        includeRawScriptCoverage: true
      })
      counting.add(page)
      const close = page.close.bind(page)
      page.close = async options => {
        await stop(page).catch(() => undefined)
        await close(options)
      }
    },
    record: async output => {
      for (const page of [...counting]) await stop(page).catch(() => undefined)
      const counted = {
        coverage: { stopJSCoverage: async () => await Promise.resolve(entries) }
      } as unknown as Page
      await recordBrowserCoverage([counted], origin, output)
    }
  }
}
