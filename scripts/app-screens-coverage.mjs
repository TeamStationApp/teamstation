// Changed-line coverage of `src/app` from the unit tier alone, so it opens no
// database, store or outside socket:
//
//   TS_COVERAGE_BASE=$(git merge-base origin/develop HEAD) \
//     npm run coverage.changed.appScreens
//
// Every unit-tier app suite (`src/app/**/*.test.ts` and `*.test.tsx`, as
// scripts/testTiers.mjs classes them) runs alone, in a mocha process of its
// own with the unit tier's guard, as the unit runner (run-unit-tests.mjs)
// runs it: a `.test.tsx` bundled by build-scoring-tests.mjs, which resolves
// it as the web build does (react-native → react-native-web, the native
// stubs and the list stand-in, with source maps), and a `.test.ts` through
// sucrase. Each suite's V8 coverage is remapped to `src/app` by c8 with
// `--exclude-after-remap` as soon as it ends, and merged into
// coverage/appScreens/coverage-final.json; then changed-line-check.cjs holds
// the lines changed since TS_COVERAGE_BASE to 90%, each file and the total.
// A renamed file counts only its edited lines. Any failing suite fails the
// run.
//
// TS_TEST_JOBS sets how many suites run at once (one less than the cores, by
// default).
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { availableParallelism } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { appFiles, specFiles, tierOptions } from './testTiers.mjs'

const base = process.env.TS_COVERAGE_BASE
if (base == null || base === '')
  throw new Error('Set TS_COVERAGE_BASE to the branch base (git merge-base)')
const jobs = Number(
  process.env.TS_TEST_JOBS ?? Math.max(1, availableParallelism() - 1)
)
if (!Number.isInteger(jobs) || jobs < 1)
  throw new Error(`Expected TS_TEST_JOBS to be a count, got ${jobs}`)

const started = Date.now()
const report = resolve('coverage/appScreens')
const bundles = resolve('lib/appScreens-tests')
for (const dir of [report, bundles]) {
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
}

const app = path => path.startsWith('src/app/')
const suites = [
  ...specFiles('unit').filter(app),
  ...appFiles('unit').filter(app)
].sort()
const unit = tierOptions(['--tier', 'unit'])

const require = createRequire(import.meta.url)
const { createCoverageMap } = require('istanbul-lib-coverage')
const { nativeExcludes } = require('./app-native-excludes.cjs')
const map = createCoverageMap({})

/** Runs a command to its end: its exit code and what it printed. */
async function run(command, args, env = process.env) {
  const child = spawn(command, args, {
    env,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const output = []
  child.stdout.on('data', chunk => output.push(chunk))
  child.stderr.on('data', chunk => output.push(chunk))
  const [status, signal] = await once(child, 'close')
  return {
    code: status ?? (signal == null ? 1 : 128),
    output: Buffer.concat(output).toString('utf8')
  }
}

/**
 * Node caches multi-source bundle maps as file URLs. c8's exclusion callback
 * compares filesystem paths before resolving each source, otherwise marking
 * every bundled function covered. Normalize map identifiers, never counters.
 */
function normalizeSourceMaps(dir) {
  for (const file of readdirSync(dir)) {
    const path = resolve(dir, file)
    const data = JSON.parse(readFileSync(path, 'utf8'))
    for (const cached of Object.values(data['source-map-cache'] ?? {}))
      if (cached.data?.sources != null)
        cached.data.sources = cached.data.sources.map(source =>
          source.startsWith('file://') ? fileURLToPath(source) : source
        )
    writeFileSync(path, JSON.stringify(data))
  }
}

/** One suite: bundled when it is a `.test.tsx`, run, remapped and merged. */
async function measure(path, index) {
  const temp = resolve(report, 'tmp', String(index))
  const out = resolve(report, 'suites', String(index))
  mkdirSync(temp, { recursive: true })
  let spec = path
  if (path.endsWith('.tsx')) {
    spec = resolve(bundles, `${index}.cjs`)
    const built = await run(process.execPath, [
      'scripts/build-scoring-tests.mjs',
      `--spec=${path}`,
      `--output=${spec}`
    ])
    if (built.code !== 0) {
      rmSync(temp, { recursive: true, force: true })
      return built
    }
  }
  const tested = await run(
    process.execPath,
    [
      'node_modules/mocha/bin/mocha.js',
      '--timeout',
      '60000',
      '--exit',
      '-r',
      'sucrase/register',
      '-r',
      './src/test/scoringDomSetup.cjs',
      ...unit.require.flatMap(module => ['-r', module]),
      spec
    ],
    { ...unit.env, NODE_V8_COVERAGE: temp }
  )
  normalizeSourceMaps(temp)
  const remapped = await run('node_modules/.bin/c8', [
    'report',
    '--temp-directory',
    temp,
    '--reporter=json',
    '--reports-dir',
    out,
    '--exclude-after-remap',
    '--include',
    'src/app/**',
    '--exclude',
    '**/*.test.*',
    '--exclude',
    '**/*.e2e.*'
  ])
  if (remapped.code === 0)
    map.merge(
      JSON.parse(readFileSync(resolve(out, 'coverage-final.json'), 'utf8'))
    )
  for (const dir of [temp, out]) rmSync(dir, { recursive: true, force: true })
  if (spec !== path)
    for (const file of [spec, `${spec}.map`]) rmSync(file, { force: true })
  return tested.code !== 0 ? tested : remapped
}

const failed = []
// The largest first, so no long suite starts last.
const queue = suites
  .map((path, index) => ({ path, index, bytes: statSync(path).size }))
  .sort((a, b) => b.bytes - a.bytes)
let done = 0
await Promise.all(
  Array.from({ length: Math.min(jobs, queue.length) }, async () => {
    for (let next = queue.shift(); next != null; next = queue.shift()) {
      const begun = Date.now()
      const result = await measure(next.path, next.index)
      done++
      const secs = Math.round((Date.now() - begun) / 1000)
      const mark = result.code === 0 ? 'ok' : `exit ${result.code}`
      process.stdout.write(
        `[${done}/${suites.length}] ${next.path}: ${mark}, ${secs} s\n`
      )
      if (result.code !== 0) {
        failed.push(next.path)
        process.stdout.write(result.output)
      }
    }
  })
)
for (const dir of [bundles, resolve(report, 'tmp'), resolve(report, 'suites')])
  rmSync(dir, { recursive: true, force: true })
writeFileSync(
  resolve(report, 'coverage-final.json'),
  JSON.stringify(map.toJSON())
)

const check = await run(process.execPath, [
  'scripts/changed-line-check.cjs',
  '--base',
  base,
  '--coverage',
  'coverage/appScreens/coverage-final.json',
  '--min',
  '90',
  '--ext',
  '.ts',
  '--ext',
  '.tsx',
  // The files scripts/app-changed-coverage.mjs leaves out, for its reasons: a
  // native twin runs on a phone, never under jsdom, and its specs run in the
  // native bundles; the barrel resolves to its implementations; and the rest
  // are types only, or TurboModule specs only codegen and the phone load.
  ...nativeExcludes().flatMap(glob => ['--exclude', glob]),
  ...[
    '**/*.native.ts',
    '**/*.native.spec.tsx',
    '**/*.native.spec.ts',
    'src/app/components/index.ts',
    'src/app/field/fieldTypes.ts',
    'src/app/replay/narrationPlayerTypes.ts',
    'src/app/walkup/NativeWalkUpMusic.ts',
    'src/app/scoring/NativeCueSounds.ts',
    'src/app/components/glassViewProps.ts',
    'src/app/stream/streamFooterProps.ts',
    'src/app/theme/types.ts',
    'src/app/tess/tessTypes.ts',
    'src/app/**/Native*.ts',
    'src/app/chat/chatVideoProps.ts',
    'src/app/chat/screenEngine.ts'
  ].flatMap(path => ['--exclude', path]),
  'src/app'
])
process.stdout.write(check.output)
const minutes = ((Date.now() - started) / 60000).toFixed(1)
process.stdout.write(
  `\n${suites.length} app suites, ${failed.length} failed, in ${minutes} min\n`
)
for (const path of failed) process.stdout.write(`failed: ${path}\n`)
process.exit(failed.length === 0 && check.code === 0 ? 0 : 1)
