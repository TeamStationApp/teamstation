import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const { appExcludes } = createRequire(import.meta.url)(
  './changed-coverage-excludes.cjs'
)

// Line coverage of the app files this branch changes. The gate reads
// `git diff origin/master...HEAD`, or the diff from `TS_COVERAGE_BASE` when
// that is set (a branch built on another unmerged one, or on develop), so it
// runs after the milestone is committed.
const temp = resolve('coverage/uiFixes/tmp')
rmSync(resolve('coverage/uiFixes'), { recursive: true, force: true })
mkdirSync(temp, { recursive: true })

for (const step of [
  ['scripts/chatCryptoBuild.mjs', 'node', 'wasm'],
  ['scripts/build-scoring-tests.mjs']
]) {
  const build = spawnSync('node', step, { stdio: 'inherit' })
  if (build.status !== 0) process.exit(build.status ?? 1)
}

const test = spawnSync(
  'node_modules/.bin/mocha',
  [
    // Counting every line slows the suite, and mocha would idle for ever on
    // the handles a server test leaves open.
    '--timeout',
    '60000',
    '--exit',
    '-r',
    'sucrase/register',
    '-r',
    './src/test/scoringDomSetup.cjs',
    '--extension',
    'ts',
    '--spec',
    'src/**/*.test.ts',
    '--spec',
    'lib/scoring-tests.cjs',
    '--ignore',
    '**/node_modules/**'
  ],
  { stdio: 'inherit', env: { ...process.env, NODE_V8_COVERAGE: temp } }
)

// Node caches multi-source bundle maps as file URLs. c8 compares filesystem
// paths before resolving each source, otherwise marking every bundled
// function covered. Normalize map identifiers, never counters.
for (const file of readdirSync(temp)) {
  const path = resolve(temp, file)
  const data = JSON.parse(readFileSync(path, 'utf8'))
  for (const map of Object.values(data['source-map-cache'] ?? {})) {
    if (map.data?.sources != null)
      map.data.sources = map.data.sources.map(source =>
        source.startsWith('file://') ? fileURLToPath(source) : source
      )
  }
  writeFileSync(path, JSON.stringify(data))
}

const report = spawnSync(
  'node_modules/.bin/c8',
  [
    'report',
    '--reporter=json',
    '--reports-dir',
    'coverage/uiFixes',
    '--exclude',
    '**/*.test.*',
    '--exclude',
    '**/*.integration.ts',
    '--exclude',
    '**/*.models.ts',
    '--exclude',
    '**/*.e2e.ts',
    '--exclude',
    'src/test/**',
    '--exclude-after-remap'
  ],
  { stdio: 'inherit', env: { ...process.env, NODE_V8_COVERAGE: temp } }
)

const check = spawnSync(
  'node',
  [
    'scripts/changed-line-check.cjs',
    ...(process.env.TS_COVERAGE_BASE
      ? ['--base', process.env.TS_COVERAGE_BASE]
      : []),
    '--coverage',
    'coverage/uiFixes/coverage-final.json',
    '--ext',
    '.ts',
    '--ext',
    '.tsx',
    ...appExcludes().flatMap(glob => ['--exclude', glob]),
    'src/app'
  ],
  { stdio: 'inherit' }
)

if (test.status !== 0) process.exit(test.status ?? 1)
if (report.status !== 0) process.exit(report.status ?? 1)
process.exit(check.status ?? 1)
