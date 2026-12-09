// Measure a supplementary workload before passing its printed receipt to
// coverage.tabBar -- --supplement FILE. Every run writes into a fresh directory.
// See e2e/README.md for integration and XCTest examples.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { coverageBase } from './ios-app-banner-source.cjs'
import {
  jsCounts,
  jsIncludes,
  measured,
  readJson,
  sourceStamp,
  verifyNodeSources
} from './tab-bar-line-gates.mjs'
import { measureNative } from './tab-bar-native-coverage.mjs'

const [mode, ...args] = process.argv.slice(2)
if (!['node', 'xctest'].includes(mode) || !args.length)
  throw new Error('Supply node COMMAND or xctest TEST-ID…')
const source = sourceStamp()
const reports = resolve('coverage/tabBar')
mkdirSync(reports, { recursive: true })
const dir = mkdtempSync(join(reports, mode + '-'))
let counts
if (mode === 'node') {
  execFileSync(
    resolve('node_modules/.bin/c8'),
    [
      '--reporter=json',
      '--reports-dir',
      dir,
      '--temp-directory',
      join(dir, 'v8'),
      '--exclude-after-remap',
      ...jsIncludes.flatMap(scope => ['--include', scope]),
      ...args
    ],
    { stdio: 'inherit' }
  )
  counts = jsCounts(readJson(join(dir, 'coverage-final.json')))
  const raw = join(dir, 'v8')
  verifyNodeSources(
    counts,
    readdirSync(raw)
      .filter(name => /^coverage-.*\.json$/.test(name))
      .map(name => readJson(join(raw, name)))
  )
} else {
  counts = measureNative(coverageBase(), dir, args)
}
if (sourceStamp() !== source)
  throw new Error('Source changed during coverage collection')
const kind = mode === 'xctest' ? 'native' : 'js'
const receipt = join(dir, 'measured.json')
writeFileSync(receipt, JSON.stringify(measured(kind, source, counts)), {
  flag: 'wx'
})
console.log(receipt)
