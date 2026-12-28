// The coverage gate for the stats tables work: every table wide enough to
// scroll sideways keeps its left column outside the scroll, a player's stats
// are tables of the rows the server splits their total into, and the box
// score's batting and pitching end with a totals row. Every changed runtime
// line of `src/**/*.ts(x)` since TS_COVERAGE_BASE is measured, each file and
// the total.
//
//   TS_COVERAGE_BASE=$(git merge-base origin/master HEAD) \
//     npm run coverage.statsTables -- --unit
//   TS_COVERAGE_BASE=… TS_STATS_SERVER_COVERAGE=coverage/statsTables/server \
//     npm run coverage.statsTables
//
// `--unit` is the unit gate, at 90%: the `.test.ts` suites in `tsSuites`, run
// together under mocha, and the `.test.tsx` suites in `appSuites`, each
// bundled alone. Without it the gate is the combined one, at 95%: the same
// unit counters merged with the end-to-end server's V8 coverage
// (`NODE_V8_COVERAGE` directory, `TS_STATS_SERVER_COVERAGE`). Any failing
// suite fails the run, so it is also the work's test command. A changed file
// no suite loaded fails.
//
// A milestone that adds a suite, or whose edit reaches an existing one, adds
// it to `tsSuites` or `appSuites`. Test tooling (`scripts/**`, `src/test/**`),
// tests, end-to-end files, type declarations, migrations and development
// scripts are not measured.
import { spawnSync } from 'node:child_process'
import {
  cpSync,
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

import { build } from 'esbuild'
import ts from 'typescript'

import { ASSET_LOADER } from '../src/esbuildLoaders.mjs'
import { pagedListStandInPlugin } from './pagedListStandInPlugin.mjs'
import { tvRemoteRuntimePlugin } from './tvRemoteRuntimePlugin.mjs'
import { webSettings } from './web-build-settings.mjs'

const unitOnly = process.argv.includes('--unit')
const minimum = unitOnly ? 90 : 95

/** The `.test.ts` suites, run together under mocha. */
const tsSuites = [
  // The rows a player's total is split into (M1).
  'src/common/playerStatSplits.test.ts',
  'src/server/routes/stats.integration.test.ts',
  'src/server/stats/playerSplits.test.ts',
  'src/common/api.test.ts',
  'src/common/observability/errors.test.ts',
  'src/server/openapi.test.ts',
  'src/server/tess/loopback.integration.test.ts',
  'src/server/graphql/graphql.integration.test.ts',
  'src/server/graphql/restReader.integration.test.ts',
  'src/server/dev/userIdApiCapture.test.ts',
  // The column formats every table shares, and the fixture (M2).
  'src/app/screens/statColumns.test.ts',
  'src/app/screens/statsView.test.ts',
  'src/server/dev/statsTablesSeed.integration.test.ts',
  // The box score's totals (M4).
  'src/app/screens/boxScoreTotals.test.ts',
  // The replay's totals (M5).
  'src/common/replay/replayBoxScore.test.ts',
  // The advanced counts, LBFP, and what builds and reads them.
  'src/common/advancedStats.test.ts',
  'src/common/battedBall.test.ts',
  'src/common/pitchStrike.test.ts',
  'src/common/statExtras.test.ts',
  'src/server/stats/advancedStats.test.ts',
  'src/server/stats/replayBoxScoreParity.test.ts',
  'src/server/stats.test.ts',
  'src/server/scoring/gameStatistics.test.ts',
  'src/app/tv/replayStatistics.test.ts',
  'src/server/routes/teams.integration.test.ts',
  'src/server/routes/expandedStats.integration.test.ts',
  'src/server/routes/boxScore.integration.test.ts',
  'src/server/stats/expandedStats.test.ts',
  'src/server/stats/plateAppearances.test.ts',
  'src/server/stats/rows.integration.test.ts',
  'src/server/statsBuilder/builder.integration.test.ts',
  'src/server/statsBuilder/request.integration.test.ts',
  'src/server/statsBuilder/main.integration.test.ts',
  'src/server/events/radarSpeeds.integration.test.ts',
  'src/app/field/fieldModel.test.ts',
  'src/common/hardHit.test.ts',
  'src/server/groups/hardHitSpeed.integration.test.ts',
  'src/server/groups/publicSummary.integration.test.ts',
  'src/server/routes/seasons.integration.test.ts',
  // A finished build tells the game's viewers, and the page reads its box.
  'src/app/screens/boxNews.test.ts',
  'src/app/sync/cachingClient.test.ts',
  'src/common/gameSocket.test.ts',
  'src/server/socket/fanout.integration.test.ts',
  // Viewers of a game share one build of its playback answer.
  'src/server/scoring/readerBoxes.test.ts',
  'src/server/scoring/sharedStatistics.test.ts',
  'src/server/scoring/sharedStatistics.integration.test.ts',
  'src/server/scoring/gameStatistics.integration.test.ts',
  'src/server/routes/gameStatistics.integration.test.ts',
  'src/server/scoreboard/boardTimeline.integration.test.ts',
  'src/server/scoring/lineTimeline.integration.test.ts',
  // A replay counts each finished play once.
  'src/common/scoring/credits.test.ts',
  'src/common/scoring/scoreboardOf.test.ts',
  'src/common/scoring/gumbo.test.ts',
  // A replay goes on from the last unchanged play.
  'src/server/scoring/keptReplays.test.ts'
]

/** The `.test.tsx` suites, each bundled alone. */
const appSuites = [
  // The frozen names column, and the tables that use it (M2).
  'src/app/components/FrozenNameTable.test.tsx',
  'src/app/screens/TeamScreen.test.tsx',
  'src/app/screens/expandedStats.test.tsx',
  'src/app/screens/DivisionStandings.test.tsx',
  'src/app/screens/DivisionScreen.test.tsx',
  'src/app/components/WideTable.test.tsx',
  // The box score and the coach's (M3, M4).
  'src/app/screens/BoxScore.test.tsx',
  'src/app/screens/CoachGameScreen.test.tsx',
  // The replay's line score (M5).
  'src/app/replay/ReplayBoxScore.test.tsx',
  'src/app/replay/GameReplayScreen.test.tsx',
  // A player's stats tables (M6).
  'src/app/screens/PlayerScreen.test.tsx',
  // LBFP, and the boxes that stay on show as a game is played.
  'src/app/screens/StatsKey.test.tsx',
  'src/app/screens/GameScreen.eventInfo.test.tsx',
  'src/app/components/GameHeroCard.test.tsx',
  'src/app/components/PillTabs.test.tsx',
  'src/app/screens/DivisionPresentation.test.tsx',
  'src/app/scoring/ScoringSidePanel.test.tsx',
  'src/app/tv/TvPlayer.test.tsx',
  // The advanced view, and what comes and goes on the pages that have it.
  'src/app/components/ComesIn.test.tsx',
  'src/app/components/HeaderPill.test.tsx',
  'src/app/components/SectionHeader.test.tsx',
  'src/app/components/Reveal.test.tsx',
  'src/app/components/CrossFade.test.tsx',
  'src/app/components/SlidingRow.test.tsx',
  'src/app/components/StatFilterModal.test.tsx',
  'src/app/components/useFadedChange.test.tsx',
  'src/app/chat/IncludeAdultSheet.test.tsx',
  'src/app/chat/chatUi.test.tsx',
  'src/app/components/Checkbox.test.tsx',
  'src/app/components/RadioMark.test.tsx',
  'src/app/components/usePinnedHead.test.tsx',
  'src/app/components/usePinnedHead.native.test.tsx',
  'src/app/components/StatisticsTable.test.tsx',
  'src/app/screens/PersonProfileScreen.test.tsx',
  'src/app/screens/TeamScreen.advanced.test.tsx',
  'src/app/screens/TeamScreen.held.test.tsx',
  'src/app/screens/teamNonMember.test.tsx',
  'src/app/screens/teamRoster.test.tsx',
  'src/app/screens/PlayerScreen.advanced.test.tsx',
  'src/app/chat/GuardianPickerModal.test.tsx',
  'src/app/chat/PersonMessageButton.test.tsx',
  // A division's hard-hit speed, and what comes and goes on its settings.
  'src/app/screens/GroupSettingsScreen.test.tsx',
  'src/app/screens/GroupSettingsScreen.hardHit.test.tsx',
  'src/app/screens/settingsPeople.test.tsx',
  'src/app/screens/relationshipAccess.test.tsx',
  'src/app/screens/DivisionPracticesScreen.test.tsx',
  'src/app/screens/PlayingTimeRulesScreen.test.tsx',
  // The coach's page reads its game and its box, each at a pace of its own.
  'src/app/hooks/useSpacedRead.test.tsx'
]

const base = process.env.TS_COVERAGE_BASE
if (base == null)
  throw new Error('Set TS_COVERAGE_BASE to the branch base (git merge-base)')
const report = resolve('coverage/statsTables')
const temp = resolve(report, 'tmp')
rmSync(resolve(report, 'tmp'), { recursive: true, force: true })
rmSync(resolve(report, 'coverage-final.json'), { force: true })
mkdirSync(temp, { recursive: true })
const bundles = resolve('lib/statsTables-tests')
rmSync(bundles, { recursive: true, force: true })
mkdirSync(bundles, { recursive: true })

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
  !/\.(test|spec|e2e|integration)\./.test(path) &&
  !path.startsWith('src/test/') &&
  // One prop on the replay's route; people/stats/frozen-tables taps it on a phone.
  path !== 'src/app/App.tsx' &&
  !path.startsWith('src/migrate/') &&
  !path.startsWith('src/server/dev/') &&
  path !== 'src/server/db/database.ts' &&
  hasExecutableSource(path)

const changed = lines(git(['diff', '--name-only', '--diff-filter=d', base]))
const untracked = lines(git(['ls-files', '--others', '--exclude-standard']))
const paths = [...new Set([...changed, ...untracked])].filter(eligible).sort()

for (const [index, suite] of appSuites.entries()) {
  await build({
    ...webSettings,
    alias: {
      ...webSettings.alias,
      'react-native-webview': './src/test/eventWebViewStub.tsx',
      'react-native-maps': './src/test/eventNativeMapStub.tsx',
      '@react-native-clipboard/clipboard': './src/test/eventClipboardStub.ts',
      '@react-native/assets-registry/registry':
        'react-native-web/dist/modules/AssetRegistry'
    },
    stdin: {
      // In a suite of its own, as `npm test` bundles it: a hook the file
      // declares outside its describe blocks then runs before the page is
      // cleared (`scoringDomSetup.cjs`).
      contents: [
        "import { describe } from 'mocha'",
        `describe('', () => {\n  require('./${suite}')\n})`
      ].join('\n'),
      resolveDir: process.cwd(),
      sourcefile: `stats-tables-test-${index}.ts`
    },
    outfile: resolve(bundles, `${index}.cjs`),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    sourcemap: true,
    jsx: 'automatic',
    external: [
      'react',
      'react-dom',
      'three',
      '@react-three/fiber',
      '@react-three/test-renderer',
      'jsdom',
      'mocha',
      'chai'
    ],
    define: {
      __DEV__: 'true',
      TS_API_BASE_URL: JSON.stringify('/api/v1'),
      'process.env.TS_SENTRY_DSN': JSON.stringify(''),
      'process.env.NODE_ENV': JSON.stringify('test')
    },
    plugins: [
      ...webSettings.plugins,
      pagedListStandInPlugin(),
      tvRemoteRuntimePlugin()
    ],
    loader: ASSET_LOADER
  })
}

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
for (const [index, suite] of appSuites.entries()) {
  console.log(`\n${suite}`)
  run(
    mocha,
    [
      ...setup,
      '--timeout',
      '60000',
      '--exit',
      resolve(bundles, `${index}.cjs`)
    ],
    {
      NODE_V8_COVERAGE: temp
    }
  )
}

// The end-to-end server's counters join the unit ones before the report.
const serverCoverage = process.env.TS_STATS_SERVER_COVERAGE
if (!unitOnly && serverCoverage != null && existsSync(serverCoverage))
  for (const file of readdirSync(serverCoverage))
    cpSync(resolve(serverCoverage, file), resolve(temp, `server-${file}`))

// Bundled sources are file URLs in the recorded source maps; c8 wants paths.
for (const file of readdirSync(temp)) {
  const location = resolve(temp, file)
  const data = JSON.parse(readFileSync(location, 'utf8'))
  for (const map of Object.values(data['source-map-cache'] ?? {}))
    if (map.data?.sources != null)
      map.data.sources = map.data.sources.map(source =>
        source.startsWith('file://') ? fileURLToPath(source) : source
      )
  writeFileSync(location, JSON.stringify(data))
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
  lineReportFromCounts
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
    counts[path] = istanbulCounts(map.fileCoverageFor(resolve(path)).toJSON())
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
const kind = unitOnly ? 'unit' : 'combined'
const summary =
  result.total === 0
    ? `Stats tables ${kind} coverage: no changed runtime lines since ${base}`
    : `Stats tables ${kind} changed runtime coverage: ${result.percent.toFixed(2)}% (${result.covered}/${result.total} lines) over ${rows.length} files, base ${base}`
if (failures.length > 0) {
  console.error(`\n${summary}\nBelow ${minimum}%: ${failures.join('; ')}`)
  process.exit(1)
}
console.log(`\n${summary}`)
