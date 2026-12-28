// Google sign-in's coverage gate, over the lines under `src` this branch
// changes: `unit` runs the unit suites alone and asks 90%, `combined` adds the
// integration suites, merges their counters and asks 95%, each in every file
// and in total. The base is TS_COVERAGE_BASE, else where the branch left
// origin/develop. End-to-end runs are not instrumented and add nothing. A run
// whose source changes under it is refused, since its counters would belong to
// no one revision.
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { join, resolve } from 'node:path'

import istanbul from 'istanbul-lib-coverage'

import { normalizedCoverage } from './assessment-browser-evidence.mjs'
import {
  captureTestBundle,
  nodeBundleEvidence
} from './assessment-node-evidence.mjs'
import lines from './changed-line-coverage.cjs'
import { coverageSource } from './coverage-source.mjs'
import { isIntegration, tierOptions } from './testTiers.mjs'

const mode = process.argv[2]
if (mode !== 'unit' && mode !== 'combined')
  throw new Error('Choose unit or combined.')
const minimum = mode === 'combined' ? 95 : 90
const tiers = mode === 'combined' ? ['unit', 'integration'] : ['unit']

/** Suites that run changed code and are named for neither it nor the change. */
const ALSO = [
  'src/common/ids.test.ts',
  'src/common/observability/errors.test.ts',
  // Its server process is what runs src/server/index.ts.
  'src/server/serverStart.integration.test.ts'
]

const sources = () =>
  coverageSource(['src', 'scripts', 'package.json', 'package-lock.json'])
const fingerprint = sources()
const report = resolve('coverage/googleSignIn', mode)
rmSync(report, { recursive: true, force: true })
mkdirSync(report, { recursive: true })

function git(...args) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  })
}
function run(command, args, env = process.env) {
  execFileSync(command, args, { stdio: 'inherit', env })
}
const listed = text => text.split('\0').filter(Boolean)

// TS_COVERAGE_BASE is the fork point itself: a test machine's checkout has no
// history to find one in.
const base = (
  process.env.TS_COVERAGE_BASE
    ? git('rev-parse', '--verify', `${process.env.TS_COVERAGE_BASE}^{commit}`)
    : git('merge-base', 'origin/develop', 'HEAD')
).trim()
const untracked = listed(
  git('ls-files', '-z', '--others', '--exclude-standard', '--', 'src')
)
const files = [
  ...new Set([
    ...listed(
      git('diff', '--name-only', '--diff-filter=ACMR', '-z', base, '--', 'src')
    ),
    ...untracked
  ])
]

const isTest = path => /\.(?:test|spec|integration|models|e2e)\./.test(path)
/** What each mode answers for; the plan's exclusions, and no others. */
const paths = files.filter(
  path =>
    /\.tsx?$/.test(path) &&
    !isTest(path) &&
    !path.startsWith('src/test/') &&
    !path.startsWith('src/server/dev/fixtures/') &&
    !path.endsWith('.d.ts') &&
    // A drawing twin runs on a phone, as the app's own gate has it.
    !path.endsWith('.native.tsx') &&
    // No unit test starts the whole server.
    !(mode === 'unit' && path === 'src/server/index.ts')
)
const specs = new Set([
  ...files.filter(path => /\.test\.tsx?$/.test(path)),
  ...ALSO
])
for (const path of paths)
  for (const kind of ['.test', '.unit.test', '.integration.test'])
    for (const extension of ['.ts', '.tsx']) {
      const test = path.replace(/\.tsx?$/, kind + extension)
      if (existsSync(test)) specs.add(test)
    }

/** Runs one tier's suites, and gives back their counters by source file. */
function measure(tier) {
  const directory = join(report, tier)
  mkdirSync(directory)
  const raw = mkdtempSync(join(directory, 'v8-'))
  const direct = mkdtempSync(join(directory, 'direct-'))
  const selected = [...specs]
    .filter(path => isIntegration(path) === (tier === 'integration'))
    .sort()
  console.log(`${tier} suites:\n  ${selected.join('\n  ')}`)
  const options = tierOptions(['--tier', tier])
  const args = [
    '--timeout',
    '180000',
    '--exit',
    '-r',
    'sucrase/register',
    '-r',
    './src/test/scoringDomSetup.cjs',
    ...options.require.flatMap(name => ['-r', name]),
    ...selected.filter(path => path.endsWith('.ts'))
  ]
  // The app's own suites run from a bundle, as `npm test` runs them.
  const screens = selected.filter(path => path.endsWith('.tsx'))
  let bundle
  if (screens.length > 0) {
    const output = join('lib', `google-sign-in-${tier}.cjs`)
    run(process.execPath, [
      'scripts/build-scoring-tests.mjs',
      '--output=' + output,
      ...screens.map(path => '--spec=' + path)
    ])
    bundle = captureTestBundle(output, paths)
    args.push(output)
  }
  run('node_modules/.bin/mocha', args, {
    ...options.env,
    NODE_V8_COVERAGE: raw
  })
  const bundled = nodeBundleEvidence(raw, direct, bundle)
  run('node_modules/.bin/c8', [
    'report',
    '--temp-directory',
    direct,
    '--reports-dir',
    directory,
    '--reporter=json',
    '--exclude-after-remap',
    ...paths.flatMap(path => ['--include', path])
  ])
  const measured = normalizedCoverage(
    JSON.parse(readFileSync(join(directory, 'coverage-final.json'), 'utf8'))
  )
  measured.merge(bundled)
  return measured
}

const map = istanbul.createCoverageMap({})
for (const tier of tiers) map.merge(measure(tier).toJSON())
if (fingerprint !== sources())
  throw new Error(
    'The sources changed during coverage collection. Rerun on one revision.'
  )

// Executable lines come from the source, so a changed line no suite reached,
// or a file none loaded, is counted as missing rather than left out.
const changes = lines.changedLines(
  git('diff', '--unified=0', base, '--', ...paths)
)
for (const path of paths) {
  const executable = lines.executableLines(path, readFileSync(path, 'utf8'))
  changes[path] = untracked.includes(path)
    ? executable
    : new Set([...(changes[path] ?? [])].filter(line => executable.has(line)))
}
const counts = Object.fromEntries(
  map.files().map(path => [path, lines.istanbulCounts(map.data[path])])
)
const result = lines.lineReportFromCounts(changes, counts, () => true, {
  requireAllLines: true,
  min: minimum,
  perFileMin: minimum
})
writeFileSync(join(report, 'coverage-final.json'), JSON.stringify(map))
writeFileSync(
  join(report, 'changed-lines.json'),
  JSON.stringify(
    { revision: git('rev-parse', 'HEAD').trim(), base, fingerprint, ...result },
    null,
    2
  )
)
for (const [path, { covered, uncovered }] of Object.entries(result.files)) {
  const total = covered.length + uncovered.length
  if (total === 0) continue
  const missed =
    uncovered.length === 0 ? '' : `, not run: ${uncovered.join(', ')}`
  console.log(
    `${path}: ${((100 * covered.length) / total).toFixed(2)}% (${covered.length}/${total})${missed}`
  )
}
if (result.missing.length > 0)
  console.log(`not measured: ${result.missing.join(', ')}`)
console.log(
  `${mode}: ${result.percent.toFixed(2)}% of ${result.total} changed executable lines; ${minimum}% needed in each file and in total`
)
if (!result.pass || result.total === 0) process.exitCode = 1
