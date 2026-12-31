// The coverage gate for written game recaps. Every changed runtime line of
// `src/**/*.ts(x)` since TS_COVERAGE_BASE is measured, each file and the total.
//
//   TS_COVERAGE_BASE=$(git merge-base origin/develop HEAD) npm run coverage.gameRecap
//
// The gate is the unit and integration suites together, at 95%, so it needs
// Postgres. Any failing suite fails the run, so it is also the work's test
// command. A changed file no suite loaded fails.
//
// A milestone that adds a suite, or whose edit reaches an existing one, adds
// it to `tsSuites`. Test tooling (`scripts/**`, `src/test/**`), tests,
// end-to-end files, real-model cases, type declarations, migrations and
// development scripts are not measured. The server's entry point
// (`src/server/index.ts`) starts a server on loading, so a suite runs it in a
// process of its own, whose counters join the rest.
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

import ts from 'typescript'

const minimum = 95

/** The `.test.ts` suites, run together under mocha. */
const tsSuites = [
  // The recap writer (M1).
  'src/common/gameRecap.test.ts',
  'src/server/recap/facts.test.ts',
  'src/server/recap/input.test.ts',
  'src/server/recap/input.integration.test.ts',
  'src/server/recap/model.test.ts',
  'src/server/recap/zone.test.ts',
  'src/server/location/coordinateTimezone.test.ts',
  'src/server/serverConfig.test.ts',
  'src/common/scoring/storedNames.test.ts',
  'src/common/observability/errors.test.ts',
  'src/server/tess/directoryMap.integration.test.ts',
  'scripts/testModels.test.ts',
  // The stored recap, its queue and its route (M2).
  'src/server/recap/clips.test.ts',
  'src/server/recap/queue.integration.test.ts',
  'src/server/recap/worker.integration.test.ts',
  'src/server/recap/startup.integration.test.ts',
  'src/server/routes/recap.integration.test.ts',
  'src/migrate/migrations/166gameRecaps.integration.test.ts',
  'src/server/backgroundJobs.test.ts',
  'src/server/openapi.test.ts',
  'src/server/auth/apiKeyFamilies.test.ts',
  'src/server/middleware/apiRateInventory.test.ts',
  'src/server/socket/fanout.integration.test.ts',
  'src/common/gameSocket.test.ts',
  'src/common/api.test.ts',
  'e2e/faults/standIns.test.ts',
  // The Recap pill and article (M3).
  'src/app/navigation/routes.test.ts',
  'src/app/screens/eventTabPolicy.test.ts',
  'src/app/screens/gameTabs.test.ts',
  'src/server/tess/sitemap.integration.test.ts',
  'src/server/dev/fixtures/fixtures.integration.test.ts',
  // The clip player (M4).
  'src/app/player/attachHls.native.test.ts',
  // The model settings (M5).
  'src/common/modelSettings.test.ts',
  'src/server/modelSettings.integration.test.ts',
  'src/server/nodeSettings.integration.test.ts',
  'src/server/routes/tess.integration.test.ts',
  'src/server/tess/agent.integration.test.ts',
  'src/server/tess/compaction.integration.test.ts',
  'src/server/tess/compaction.test.ts',
  'src/server/tess/messagesApi.test.ts'
]

/** The `.test.tsx` suites, bundled together as `npm test` bundles them. */
const appSuites = [
  // The Recap pill and article (M3).
  'src/app/App.gameReturn.test.tsx',
  'src/app/App.membershipAccess.test.tsx',
  'src/app/components/Button.test.tsx',
  'src/app/components/ChangeFade.test.tsx',
  'src/app/components/GlassTabs.test.tsx',
  'src/app/components/Reveal.test.tsx',
  'src/app/components/Sheet.test.tsx',
  'src/app/components/TabPages.test.tsx',
  'src/app/components/WarningSheet.test.tsx',
  'src/app/screens/GameRecapSection.test.tsx',
  'src/app/screens/GameScreen.plays.test.tsx',
  'src/app/screens/GameScreen.recap.test.tsx',
  'src/app/screens/GameScreen.replayButton.test.tsx',
  'src/app/screens/HomeScreen.test.tsx',
  'src/app/screens/MembershipAccess.test.tsx',
  'src/app/screens/PlayerSettingsTab.test.tsx',
  'src/app/screens/useGameRecap.test.tsx',
  'src/app/umpires/management.test.tsx',
  // The clip player (M4).
  'src/app/components/PagedList.test.tsx',
  'src/app/components/PinnedBands.test.tsx',
  'src/app/components/usePinnedHead.native.test.tsx',
  'src/app/components/usePinnedHead.test.tsx',
  'src/app/player/PlayerSurface.test.tsx',
  'src/app/player/ZoneIcons.test.tsx',
  'src/app/screens/GameScreen.eventInfo.test.tsx',
  'src/app/screens/GameScreen.held.test.tsx',
  'src/app/screens/GameScreen.player.test.tsx',
  'src/app/screens/RecapPeg.native.test.tsx',
  'src/app/screens/RecapPlayer.test.tsx',
  // The model settings (M5).
  'src/app/components/PickerDialog.test.tsx',
  'src/app/components/useHeldScroll.test.tsx',
  'src/app/screens/NodeAdministrationScreen.test.tsx',
  'src/app/screens/NodeSettingsCard.test.tsx'
]

const base = process.env.TS_COVERAGE_BASE
if (base == null)
  throw new Error('Set TS_COVERAGE_BASE to the branch base (git merge-base)')
const report = resolve('coverage/gameRecap')
const temp = resolve(report, 'tmp')
rmSync(resolve(report, 'tmp'), { recursive: true, force: true })
rmSync(resolve(report, 'coverage-final.json'), { force: true })
mkdirSync(temp, { recursive: true })

const failedSuites = []
function run(command, args, extraEnv = {}) {
  console.log('$', command, ...args)
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    env: { ...process.env, ...extraEnv }
  })
  if (result.status !== 0) failedSuites.push(`${command} ${args.join(' ')}`)
}
function git(args) {
  const result = spawnSync('git', args, { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(result.stderr)
  return result.stdout
}
const lines = text => text.split('\n').filter(line => line !== '')

// Type declarations and forwarding exports have no executable source lines.
function hasExecutableSource(path) {
  const source = ts.createSourceFile(
    path,
    readFileSync(path, 'utf8'),
    ts.ScriptTarget.Latest,
    true
  )
  return source.statements.some(
    statement =>
      !ts.isInterfaceDeclaration(statement) &&
      !ts.isTypeAliasDeclaration(statement) &&
      !ts.isExportDeclaration(statement) &&
      !(
        ts.isImportDeclaration(statement) &&
        statement.importClause?.isTypeOnly === true
      )
  )
}
const eligible = path =>
  /^src\/.+\.tsx?$/.test(path) &&
  existsSync(path) &&
  !path.endsWith('.d.ts') &&
  !/\.(test|spec|e2e|integration|models)\./.test(path) &&
  !path.startsWith('src/test/') &&
  !path.startsWith('src/migrate/') &&
  !path.startsWith('src/server/dev/') &&
  path !== 'src/server/db/database.ts' &&
  hasExecutableSource(path)

const changed = lines(git(['diff', '--name-only', '--diff-filter=d', base]))
const untracked = lines(git(['ls-files', '--others', '--exclude-standard']))
const paths = [...new Set([...changed, ...untracked])].filter(eligible).sort()

const mocha = 'node_modules/.bin/mocha'
const setup = ['-r', 'sucrase/register', '-r', './src/test/scoringDomSetup.cjs']
run(
  mocha,
  [
    ...setup,
    '--timeout',
    '60000',
    '--exit',
    '--extension',
    'ts',
    ...tsSuites.flatMap(spec => ['--spec', spec])
  ],
  { NODE_V8_COVERAGE: temp }
)
const bundle = 'lib/game-recap-tests.cjs'
run('node', [
  'scripts/build-scoring-tests.mjs',
  `--output=${bundle}`,
  ...appSuites.map(suite => `--spec=${suite}`)
])
run(mocha, [...setup, '--timeout', '60000', '--exit', bundle], {
  NODE_V8_COVERAGE: temp
})
// The bundle's map names its sources by path; c8 matches those by their own.
for (const name of readdirSync(temp)) {
  const file = resolve(temp, name)
  const value = JSON.parse(readFileSync(file, 'utf8'))
  for (const map of Object.values(value['source-map-cache'] ?? {}))
    if (map.data?.sources != null)
      map.data.sources = map.data.sources.map(source =>
        source.startsWith('file://') ? fileURLToPath(source) : source
      )
  writeFileSync(file, JSON.stringify(value))
}

const require = createRequire(import.meta.url)
const { createCoverageMap } = require('istanbul-lib-coverage')
let map = createCoverageMap({})
if (paths.length > 0) {
  run('node_modules/.bin/c8', [
    'report',
    '--temp-directory',
    temp,
    '--reporter=json',
    '--reports-dir',
    report,
    '--exclude-after-remap',
    ...paths.flatMap(path => ['--include', path]),
    '--exclude',
    '**/*.test.*',
    '--exclude',
    '**/*.spec.*',
    '--exclude',
    '**/*.e2e.*',
    '--exclude',
    'src/test/**'
  ])
  map = createCoverageMap(
    JSON.parse(readFileSync(resolve(report, 'coverage-final.json'), 'utf8'))
  )
}
writeFileSync(
  resolve(report, 'coverage-final.json'),
  JSON.stringify(map.toJSON())
)

const {
  changedLines,
  istanbulCounts,
  lineReportFromCounts,
  withoutTypeOnlyLines
} = require('./changed-line-coverage.cjs')
let diff =
  paths.length > 0 ? git(['diff', '--unified=0', base, '--', ...paths]) : ''
for (const path of untracked.filter(path => paths.includes(path))) {
  const source = readFileSync(path, 'utf8').split('\n')
  const count = source.length - 1
  diff += `\ndiff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${count} @@\n`
  diff +=
    source
      .slice(0, count)
      .map(line => '+' + line)
      .join('\n') + '\n'
}
const counts = {}
for (const path of paths)
  if (map.files().includes(resolve(path)))
    counts[path] = withoutTypeOnlyLines(
      path,
      readFileSync(path, 'utf8'),
      istanbulCounts(map.fileCoverageFor(resolve(path)).toJSON())
    )
const result = lineReportFromCounts(
  changedLines(diff),
  counts,
  path => paths.includes(path),
  { min: minimum }
)
writeFileSync(
  resolve(report, 'changed-lines.json'),
  JSON.stringify(result, null, 2)
)

// One row per changed file with changed runtime lines.
const rows = Object.entries(result.files)
  .map(([path, file]) => {
    const total = file.covered.length + file.uncovered.length
    return {
      path,
      covered: file.covered.length,
      total,
      percent: total === 0 ? 100 : (100 * file.covered.length) / total,
      uncovered: file.uncovered.sort((a, b) => a - b)
    }
  })
  .filter(row => row.total > 0)
const width = Math.max(4, ...rows.map(row => row.path.length))
console.log(
  `\n${'File'.padEnd(width)}      Lines      %  Uncovered changed lines`
)
for (const row of rows)
  console.log(
    `${row.path.padEnd(width)}  ${`${row.covered}/${row.total}`.padStart(9)}  ${row.percent.toFixed(1).padStart(5)}  ${row.uncovered.join(', ')}`
  )
for (const path of result.missing)
  console.log(`${path.padEnd(width)}  never loaded by any suite`)

const short = rows.filter(row => row.percent < minimum)
const failures = [
  ...failedSuites.map(suite => `failed: ${suite}`),
  ...short.map(row => `${row.path} is at ${row.percent.toFixed(1)}%`),
  ...result.missing.map(path => `${path} was never loaded`),
  ...(result.total > 0 && result.percent < minimum
    ? [`the total is at ${result.percent.toFixed(2)}%`]
    : [])
]
const summary =
  result.total === 0
    ? `Game recap coverage: no changed runtime lines since ${base}`
    : `Game recap changed runtime coverage: ${result.percent.toFixed(2)}% (${result.covered}/${result.total} lines) over ${rows.length} files, base ${base}`
if (failures.length > 0) {
  console.error(`\n${summary}\nBelow ${minimum}%: ${failures.join('; ')}`)
  process.exit(1)
}
console.log(`\n${summary}`)
