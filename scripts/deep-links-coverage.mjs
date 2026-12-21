import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { transformSync } from 'esbuild'

const serverOnly = false
const combinedMinimum = 95
const base = process.env.TS_COVERAGE_BASE
if (base == null) throw new Error('Supply TS_COVERAGE_BASE for the TV commits')
const report = resolve('coverage/deepLinks/combined')
rmSync(report, { recursive: true, force: true })
const unitReport = resolve('coverage/deepLinks/unit')
const integrationReport = resolve('coverage/deepLinks/integration')
const unitTemp = resolve(report, 'unit-tmp')
const integrationTemp = resolve(report, 'integration-tmp')
for (const dir of [unitReport, integrationReport, unitTemp, integrationTemp])
  mkdirSync(dir, { recursive: true })
const failedSuites = []
function run(command, args, env = {}, collectFailure = false) {
  console.log('$', command, ...args)
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    env: { ...process.env, ...env }
  })
  if (result.status !== 0) {
    if (!collectFailure) process.exit(result.status ?? 1)
    failedSuites.push(`${command} ${args.join(' ')}`)
  }
}
function git(args) {
  const result = spawnSync('git', args, { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(result.stderr)
  return result.stdout.trim()
}
const untracked = git(['ls-files', '--others', '--exclude-standard'])
  .split('\n')
  .filter(Boolean)
const runtimeConfig =
  /^appletv\/(index|metro.config|babel.config|react-native.config)\.js$/
const changedPaths = [
  ...new Set([...git(['diff', '--name-only', base]).split('\n'), ...untracked])
]
const nativePaths = [
  'appletv/ios/TeamStationTV/AppDelegate.swift',
  'appletv/ios/TeamStationTV/TVSession.m',
  'appletv/ios/TeamStationTV/TVRemote.m',
  'appletv/ios/TeamStationTV/TVPresentation.m'
].filter(path => changedPaths.includes(path))
const paths = [
  ...new Set([...git(['diff', '--name-only', base]).split('\n'), ...untracked])
].filter(path => {
  if (
    !existsSync(path) ||
    (!/^src\/.+\.tsx?$/.test(path) &&
      path !== 'Masonfile.ts' &&
      !runtimeConfig.test(path)) ||
    /\.(test|e2e|integration|models|smoke)\./.test(path) ||
    path.startsWith('src/test/') ||
    path === 'src/server/chat/chatTestFixture.ts' ||
    path === 'src/server/dev/chatSeed.ts' ||
    /\.d\.ts$/.test(path)
  )
    return false
  if (serverOnly && path.startsWith('src/app/')) return false
  const { code } = transformSync(readFileSync(path, 'utf8'), {
    loader: path.endsWith('x') ? 'tsx' : 'ts',
    format: 'esm'
  })
  return (
    code.replace(/^\s*(export\s*\{\s*\};?|import\s[^;]*;)\s*$/gm, '').trim() !==
    ''
  )
})
// Unit-only gate covers isolated client/UI/build logic. Server boundaries and
// native startup are measured separately and included in the combined gate.
const unitPaths = paths.filter(path => !path.startsWith('src/server/'))
if (!serverOnly) {
  run('node', ['scripts/build-scoring-tests.mjs'])
  run(
    'node_modules/.bin/mocha',
    [
      '-r',
      'sucrase/register',
      '-r',
      './src/test/scoringDomSetup.cjs',
      '--timeout',
      '60000',
      '--exit',
      'lib/scoring-tests.cjs',
      '--grep',
      'TeamStation TV|TV |sign.in|SignIn'
    ],
    { NODE_V8_COVERAGE: unitTemp },
    true
  )
}
const unitTests = [
  'src/common/api.test.ts',
  'src/common/tvLogin.test.ts',
  'src/app/tv/*.test.ts',
  'src/app/navigation/*.test.ts',
  'src/test/tvBuildConfig.test.ts',
  'scripts/deploy/masonEntry.test.ts',
  'scripts/deploy/patchExpoModulesJsi.test.ts'
]
const integrationTests = [
  'src/server/routes/tvLogin.integration.test.ts',
  'src/server/serverStart.integration.test.ts',
  'src/server/routes/appLinks.test.ts',
  'src/server/routes/appSignIn.integration.test.ts',
  'src/server/auth/codeDelivery.integration.test.ts',
  'src/server/auth/emailCodes.integration.test.ts',
  'src/server/routes/invites.integration.test.ts',
  'src/server/openapi.test.ts'
]
for (const [tests, temp] of [
  [unitTests, unitTemp],
  [integrationTests, integrationTemp]
]) {
  run(
    'node_modules/.bin/mocha',
    [
      '-r',
      'sucrase/register',
      '-r',
      './src/test/scoringDomSetup.cjs',
      '--timeout',
      '60000',
      '--exit',
      ...tests
    ],
    { NODE_V8_COVERAGE: temp },
    true
  )
}
for (const [temp, destination, scope] of [
  [unitTemp, unitReport, unitPaths],
  [integrationTemp, integrationReport, paths]
]) {
  for (const name of readdirSync(temp)) {
    const file = resolve(temp, name)
    const value = JSON.parse(readFileSync(file, 'utf8'))
    for (const sourceMap of Object.values(value['source-map-cache'] ?? {}))
      if (sourceMap.data?.sources != null)
        sourceMap.data.sources = sourceMap.data.sources.map(source =>
          source.startsWith('file://') ? fileURLToPath(source) : source
        )
    writeFileSync(file, JSON.stringify(value))
  }
  run('node_modules/.bin/c8', [
    'report',
    '--all',
    '--temp-directory',
    temp,
    '--reporter=text',
    '--reporter=json',
    '--reports-dir',
    destination,
    '--exclude-after-remap',
    ...scope.flatMap(path => ['--include', path]),
    '--exclude',
    '**/*.test.*',
    '--exclude',
    '**/*.e2e.*',
    '--exclude',
    'src/test/**'
  ])
}
const require = createRequire(import.meta.url)
const { createCoverageMap } = require('istanbul-lib-coverage')
const unitMap = createCoverageMap(
  JSON.parse(readFileSync(resolve(unitReport, 'coverage-final.json'), 'utf8'))
)
const map = createCoverageMap(JSON.parse(JSON.stringify(unitMap.toJSON())))
map.merge(
  JSON.parse(
    readFileSync(resolve(integrationReport, 'coverage-final.json'), 'utf8')
  )
)
writeFileSync(
  resolve(report, 'coverage-final.json'),
  JSON.stringify(map.toJSON())
)
const allPaths = [...paths, ...nativePaths]
let diff = git(['diff', '--unified=0', base, '--', ...allPaths])
for (const path of untracked.filter(path => allPaths.includes(path))) {
  const lines = readFileSync(path, 'utf8').trimEnd().split('\n')
  diff += `\ndiff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${lines.length} @@\n${lines.map(line => '+' + line).join('\n')}\n`
}
const {
  changedLines,
  istanbulCounts,
  lineReportFromCounts,
  withoutTypeOnlyLines
} = require('./changed-line-coverage.cjs')
const counts = {}
const unitCounts = {}
for (const path of paths)
  if (unitMap.files().includes(resolve(path)))
    unitCounts[path] = withoutTypeOnlyLines(
      path,
      readFileSync(path, 'utf8'),
      istanbulCounts(unitMap.fileCoverageFor(resolve(path)).toJSON())
    )
for (const path of paths)
  if (map.files().includes(resolve(path)))
    counts[path] = withoutTypeOnlyLines(
      path,
      readFileSync(path, 'utf8'),
      istanbulCounts(map.fileCoverageFor(resolve(path)).toJSON())
    )
const { validateCounts } = require('./llvm-changed-line-counts.cjs')
if (nativePaths.length > 0) {
  const nativeEnvelope = JSON.parse(
    readFileSync('appletv/coverage/native-counts.json', 'utf8')
  )
  const nativeCounts = validateCounts(nativeEnvelope, process.cwd())
  Object.assign(counts, nativeCounts)
}
const result = lineReportFromCounts(
  changedLines(diff),
  counts,
  path => allPaths.includes(path),
  { min: combinedMinimum }
)
writeFileSync(
  resolve(report, 'changed-lines.json'),
  JSON.stringify(result, null, 2)
)
const unitResult = lineReportFromCounts(
  changedLines(diff),
  unitCounts,
  path => unitPaths.includes(path),
  { min: 90 }
)
writeFileSync(
  resolve('coverage/deepLinks/unit/changed-lines.json'),
  JSON.stringify(unitResult, null, 2)
)
const failures = []
for (const [path, lines] of Object.entries(unitResult.files)) {
  const total = lines.covered.length + lines.uncovered.length
  if (total > 0 && lines.covered.length / total < 0.9)
    failures.push(`unit: ${path}`)
}
if (!unitResult.pass)
  failures.push(`unit missing: ${unitResult.missing.join(', ')}`)
for (const [path, lines] of Object.entries(result.files)) {
  const total = lines.covered.length + lines.uncovered.length
  if (total === 0) continue
  const percent = (lines.covered.length / total) * 100
  console.log(
    `${path}: ${percent.toFixed(2)}% (${lines.covered.length}/${total})${lines.uncovered.length ? ' uncovered ' + lines.uncovered.join(',') : ''}`
  )
  if (percent < combinedMinimum) failures.push(path)
}
console.log(
  `Deep-link changed runtime coverage: ${result.percent.toFixed(2)}% (${result.covered}/${result.total})`
)
if (failedSuites.length)
  console.error('Test suites failed:', failedSuites.join('\n'))
if (
  failedSuites.length ||
  failures.length ||
  !result.pass ||
  result.total === 0
)
  throw new Error(
    `At least ${combinedMinimum}% combined changed runtime coverage required: ${failures.join(', ')}; missing: ${result.missing.join(', ')}`
  )
