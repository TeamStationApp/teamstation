// Run the changed feature suites on one source revision. Browser scenarios may
// contribute their original-source Istanbul maps in a directory keyed by the
// same coverageSource value. A map from an older checkout never contributes.
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import lines from './changed-line-coverage.cjs'
import { coverageSource } from './coverage-source.mjs'
import { isIntegration, tierOptions } from './testTiers.mjs'

const mode = process.argv[2]
const sourcePaths = [
  'src',
  'scripts',
  'e2e',
  'package.json',
  'package-lock.json'
]
const fingerprint = coverageSource(sourcePaths)
const root = resolve('coverage/assessments-draft')
const browserDirectory = join(root, 'browser', fingerprint)
if (mode === 'browser-directory') {
  mkdirSync(browserDirectory, { recursive: true })
  console.log(browserDirectory)
  process.exit(0)
}
if (mode !== 'unit' && mode !== 'combined')
  throw new Error('Choose unit, combined or browser-directory.')
const combined = mode === 'combined'
const minimum = combined ? 95 : 90
const report = join(root, mode)
mkdirSync(report, { recursive: true })
const temp = mkdtempSync(join(report, 'v8-'))
const require = createRequire(import.meta.url)
const { createCoverageMap } = require('istanbul-lib-coverage')

function git(...args) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  })
}
function run(command, args, env = process.env) {
  execFileSync(command, args, { stdio: 'inherit', env })
}
const base = git(
  'merge-base',
  process.env.TS_COVERAGE_BASE ?? 'origin/develop',
  'HEAD'
).trim()
const untracked = git(
  'ls-files',
  '-z',
  '--others',
  '--exclude-standard',
  '--',
  'src'
)
  .split('\0')
  .filter(Boolean)
const files = [
  ...new Set([
    ...git(
      'diff',
      '--name-only',
      '--diff-filter=ACMR',
      '-z',
      base,
      '--',
      'src'
    ).split('\0'),
    ...untracked
  ])
].filter(path => path && existsSync(path))
const testFile = /\.(?:test|spec|integration|e2e)\./
const paths = files.filter(
  path =>
    /\.tsx?$/.test(path) &&
    !testFile.test(path) &&
    !path.startsWith('src/test/') &&
    !path.startsWith('src/server/dev/fixtures/') &&
    !path.endsWith('.d.ts')
)
const specs = new Set(files.filter(path => /\.test\.tsx?$/.test(path)))
for (const path of paths) {
  const test = path.replace(/(\.tsx?)$/, '.test$1')
  if (existsSync(test)) specs.add(test)
}
for (const tier of combined ? ['unit', 'integration'] : ['unit']) {
  const selected = [...specs].filter(
    path => isIntegration(path) === (tier === 'integration')
  )
  if (selected.length === 0) continue
  const options = tierOptions(['--tier', tier])
  const args = [
    '--timeout',
    '180000',
    '--exit',
    '-r',
    'sucrase/register',
    '-r',
    './src/test/scoringDomSetup.cjs',
    ...options.require.flatMap(name => ['-r', name])
  ]
  const ui = selected.filter(path => path.endsWith('.tsx'))
  if (ui.length > 0) {
    const bundle = join('lib', 'assessment-draft-' + tier + '.cjs')
    run(process.execPath, [
      'scripts/build-scoring-tests.mjs',
      '--output=' + bundle,
      ...ui.map(path => '--spec=' + path)
    ])
    args.push(bundle)
  }
  args.push(...selected.filter(path => path.endsWith('.ts')))
  run('node_modules/.bin/mocha', args, {
    ...options.env,
    NODE_V8_COVERAGE: temp
  })
}
// c8 uses local original paths when resolving the inline maps of the app bundles.
for (const filename of readdirSync(temp)) {
  const path = join(temp, filename)
  const data = JSON.parse(readFileSync(path, 'utf8'))
  for (const map of Object.values(data['source-map-cache'] ?? {})) {
    if (map.data?.sources)
      map.data.sources = map.data.sources.map(value =>
        value.startsWith('file://') ? fileURLToPath(value) : value
      )
  }
  writeFileSync(path, JSON.stringify(data))
}
run('node_modules/.bin/c8', [
  'report',
  '--temp-directory',
  temp,
  '--reports-dir',
  report,
  '--reporter=json',
  '--exclude-after-remap',
  ...paths.flatMap(path => ['--include', path])
])
const map = createCoverageMap(
  JSON.parse(readFileSync(join(report, 'coverage-final.json'), 'utf8'))
)
if (combined && existsSync(browserDirectory)) {
  for (const file of readdirSync(browserDirectory).filter(name =>
    name.endsWith('.json')
  ))
    map.merge(JSON.parse(readFileSync(join(browserDirectory, file), 'utf8')))
}
if (fingerprint !== coverageSource(sourcePaths))
  throw new Error(
    'The sources changed during coverage collection. Rerun on one revision.'
  )
const counted = map.toJSON()
const changes = lines.changedLines(
  git('diff', '--unified=0', base, '--', ...paths)
)
const counts = {}
for (const path of paths) {
  const source = readFileSync(path, 'utf8')
  const executable = lines.executableLines(path, source)
  if (untracked.includes(path)) changes[path] = executable
  if (executable.size === 0) {
    delete changes[path]
    continue
  }
  if (changes[path] != null)
    changes[path] = new Set(
      [...changes[path]].filter(line => executable.has(line))
    )
  const record = counted[resolve(path)] ?? counted[path]
  if (record == null) continue
  const hits = lines.istanbulCounts(record)
  counts[path] = Object.fromEntries(
    [...executable].map(line => [line, hits[line] ?? 0])
  )
}
const result = lines.lineReportFromCounts(changes, counts, () => true, {
  min: minimum,
  perFileMin: combined ? minimum : undefined
})
writeFileSync(
  join(report, 'changed-lines.json'),
  JSON.stringify(
    { revision: git('rev-parse', 'HEAD').trim(), fingerprint, ...result },
    null,
    2
  )
)
for (const [path, measured] of Object.entries(result.files)) {
  console.log(
    path,
    measured.covered.length +
      '/' +
      (measured.covered.length + measured.uncovered.length),
    'uncovered',
    measured.uncovered.join(',')
  )
}
console.log(
  mode,
  result.percent.toFixed(2) + '%',
  result.covered + '/' + result.total,
  'missing instrumentation:',
  result.missing.join(', ')
)
if (!result.pass || result.total === 0) process.exitCode = 1
