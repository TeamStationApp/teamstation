import { spawnSync } from 'node:child_process'
import {
  globSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const currentSetupScope = process.argv.includes('--current-setup')
const rosterEdit = process.argv.includes('--roster-edit')
// Collection and both validators must describe the same changed-source set.
const base =
  process.env.TS_COVERAGE_BASE ??
  (currentSetupScope
    ? 'origin/master'
    : JSON.parse(readFileSync('src/test/scoringCoverageBase.json', 'utf8'))
        .base)
const { coverageSources } = createRequire(import.meta.url)(
  './coverage-source-paths.cjs'
)
const { coverageSource, verifyCoverageSource } = createRequire(import.meta.url)(
  './coverage-provenance.cjs'
)
const source = currentSetupScope ? coverageSource(process.cwd(), base) : null
if (currentSetupScope) {
  const { verifyScoringBundle } = createRequire(import.meta.url)(
    './scoring-combined-coverage.cjs'
  )
  verifyScoringBundle(resolve('lib/current-setup-tests.cjs.map'), process.cwd())
}
const includes = currentSetupScope
  ? [
      ...coverageSources(base, process.cwd(), rosterEdit, currentSetupScope)
        .paths,
      // Collect the source-map sentinel even when only a child form changed.
      'src/app/scoring/ScoringScreen.tsx',
      ...(rosterEdit
        ? globSync('src/common/scoring/**/*.ts').filter(
            path => !/\.test\.ts$/.test(path)
          )
        : [])
    ]
  : JSON.parse(readFileSync('src/test/scoringCoveragePaths.json', 'utf8'))
if (currentSetupScope && includes.length === 0)
  throw new Error('Current setup coverage requires changed production paths.')
console.log('Scoring coverage includes:', includes.join('\n'))
const temp = resolve('coverage/tmp')
rmSync(temp, { recursive: true, force: true })
mkdirSync(temp, { recursive: true })
const env = { ...process.env, NODE_V8_COVERAGE: temp }
let testFailed = false
if (currentSetupScope) {
  const specs = [
    'src/common/scoring/*.test.ts',
    'src/app/scoring/*.test.ts',
    'src/app/field/*.test.ts',
    'src/server/scoring/*.test.ts',
    'src/server/statsBuilder/*.test.ts',
    'src/server/events/*.test.ts',
    'src/server/dev/livePitch.integration.test.ts',
    'src/server/routes/events.integration.test.ts',
    'src/server/middleware/withCors.test.ts',
    'src/server/openapi.test.ts',
    'src/server/games/*.test.ts',
    'src/common/api.test.ts',
    'src/common/gumboPlay.test.ts',
    'src/migrate/migrations/115scoringMutation.integration.test.ts',
    'src/common/replay/*.test.ts',
    'src/app/replay/*.test.ts',
    'src/server/routes/lineups.integration.test.ts',
    'src/app/sync/*.test.ts',
    ...(rosterEdit
      ? [
          'src/app/navigation/*.test.ts',
          'src/common/api.test.ts',
          'src/common/roles.test.ts',
          'src/common/playerSettings.test.ts',
          'src/common/names.test.ts',
          'src/common/rosterFullName.test.ts',
          'src/server/access.integration.test.ts',
          'src/server/routes/players.integration.test.ts',
          'src/server/routes/rosterManagement.integration.test.ts',
          'src/server/routes/teams.integration.test.ts',
          'src/server/teams/teamRoster.integration.test.ts',
          'src/server/openapi.test.ts'
        ]
      : [])
  ]
  const test = spawnSync(
    'node_modules/.bin/mocha',
    [
      '--timeout',
      '20000',
      '-r',
      'sucrase/register',
      '-r',
      './src/test/scoringDomSetup.cjs',
      '--extension',
      'ts',
      ...specs.flatMap(spec => ['--spec', spec]),
      '--spec',
      'lib/current-setup-tests.cjs',
      '--ignore',
      '**/node_modules/**'
    ],
    { stdio: 'inherit', env }
  )
  testFailed = test.status !== 0
} else {
  // Use the same isolated processes and fixtures as the repository's test
  // commands. A single Mocha process leaks suite state and never flushes
  // the main V8 profile when a suite leaves a handle open.
  for (const tier of ['unit', 'integration']) {
    const test = spawnSync(
      process.execPath,
      ['scripts/run-unit-tests.mjs', '--tier', tier],
      { stdio: 'inherit', env }
    )
    if (test.status !== 0) testFailed = true
  }
}
if (rosterEdit) {
  for (const file of readdirSync('lib')
    .filter(file => /^roster-edit-\d+-tests\.cjs$/.test(file))
    .sort()) {
    const result = spawnSync(
      'node_modules/.bin/mocha',
      [
        '--timeout',
        '20000',
        '-r',
        './src/test/scoringDomSetup.cjs',
        'lib/' + file
      ],
      { stdio: 'inherit', env }
    )
    if (result.status !== 0) testFailed = true
  }
}
// Node caches multi-source bundle maps as file URLs. c8's exclusion callback
// compares filesystem paths before resolving each source, otherwise marking
// every bundled function covered. Normalize map identifiers, never counters.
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
    '--all',
    '--reporter=text',
    '--reporter=json-summary',
    '--reporter=json',
    '--check-coverage',
    '--lines=90',
    ...includes.flatMap(path => ['--include', path]),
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
    // Types only: every importer takes it as `import type`, so no test loads
    // it and it has no line to run.
    '--exclude',
    'src/common/autoScheduler/types.ts',
    '--exclude-after-remap'
  ],
  { stdio: 'inherit' }
)
process.exitCode = testFailed ? 1 : (report.status ?? 1)

const summary = JSON.parse(
  readFileSync('coverage/coverage-summary.json', 'utf8')
)
const screen =
  summary[
    resolve(
      currentSetupScope
        ? 'src/app/scoring/ScoringScreen.tsx'
        : 'src/app/screens/GameScreen.tsx'
    )
  ]
if (
  screen == null ||
  screen.functions.total === 0 ||
  Object.keys(summary).length < 2
) {
  console.error(
    'Missing original screen coverage: reject an unmapped bundle report.'
  )
  process.exitCode = 1
}

// Validate the same base used to collect the changed-source coverage above.
const { paths, untracked } = coverageSources(
  base,
  process.cwd(),
  rosterEdit,
  currentSetupScope
)

let covered = 0
let total = 0
for (const path of paths) {
  const entry = summary[resolve(path)]
  if (entry == null) {
    // Pure type declarations carry no executable counters.
    const source = readFileSync(path, 'utf8')
    if (source.includes('export function') || source.includes('export const')) {
      console.error('Changed executable source missing from coverage:', path)
      process.exitCode = 1
    }
    continue
  }
  covered += entry.lines.covered
  total += entry.lines.total
}
const changedPercent = total === 0 ? 100 : (100 * covered) / total
console.log(
  `Whole changed-file line coverage: ${changedPercent.toFixed(2)}% (${covered}/${total})`
)
if (changedPercent < 90) process.exitCode = 1

// The scoring library is held to the bar on its own, not only inside totals.
let libraryCovered = 0
let libraryTotal = 0
for (const [path, entry] of Object.entries(summary)) {
  if (!path.startsWith(resolve('src/common/scoring') + '/')) continue
  console.log(
    `  ${path.slice(resolve('.').length + 1)}: ${entry.lines.pct}% (${entry.lines.covered}/${entry.lines.total})`
  )
  libraryCovered += entry.lines.covered
  libraryTotal += entry.lines.total
}
const libraryPercent =
  libraryTotal === 0 ? 100 : (100 * libraryCovered) / libraryTotal
console.log(
  `Scoring library line coverage: ${libraryPercent.toFixed(2)}% (${libraryCovered}/${libraryTotal})`
)
if (libraryPercent < 90) process.exitCode = 1

const changedBase = base
if (changedBase != null) {
  const { changedLines, lineReport } = createRequire(import.meta.url)(
    './changed-line-coverage.cjs'
  )
  const diff = spawnSync(
    'git',
    ['diff', '--diff-filter=d', '--unified=0', '--find-renames', changedBase],
    // The checked-in MLB reference files alone pass spawnSync's 1 MB default.
    { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }
  )
  if (diff.status !== 0) throw new Error(diff.stderr)
  // The whole tree with rename detection, then these roots: given only the
  // roots, git cannot pair a moved file with its old path and would count
  // every line of it as changed.
  const roots = [
    ...(rosterEdit || currentSetupScope ? ['src/server/', 'src/migrate/'] : []),
    'src/app/',
    'src/common/',
    'src/server/stats/',
    'src/server/statsBuilder/',
    'src/server/dev/refoldScoredGames.ts',
    'src/server/dev/validateGumbo.ts'
  ]
  const changes = Object.fromEntries(
    Object.entries(changedLines(diff.stdout)).filter(([path]) =>
      roots.some(root => path === root || path.startsWith(root))
    )
  )
  for (const path of untracked)
    changes[path] = new Set(
      readFileSync(path, 'utf8')
        .split('\n')
        .map((_, i) => i + 1)
    )
  for (const path of Object.keys(changes))
    if (!/\.tsx?$/.test(path) || /\.(test|integration|e2e|models)\./.test(path))
      delete changes[path]
  let raw = JSON.parse(readFileSync('coverage/coverage-final.json', 'utf8'))
  if (currentSetupScope) {
    verifyCoverageSource(source, process.cwd(), base)
    const { scoringCombinedCoverage } = createRequire(import.meta.url)(
      './scoring-combined-coverage.cjs'
    )
    raw = scoringCombinedCoverage(
      raw,
      process.env.TS_SCORING_BROWSER_COVERAGE,
      process.cwd(),
      base
    )
    writeFileSync('coverage/combined-final.json', JSON.stringify(raw))
  }
  const coverage = Object.fromEntries(
    Object.keys(changes).map(path => [path, raw[resolve(path)]])
  )
  const report = lineReport(changes, coverage, path =>
    /export (function|const|class)|(?:^|\n)const /.test(
      readFileSync(path, 'utf8')
    )
  )
  writeFileSync('coverage/changed-lines.json', JSON.stringify(report, null, 2))
  console.log(
    `Combined changed executable line coverage: ${report.covered}/${report.total} (${report.percent.toFixed(2)}%)`
  )
  for (const [path, lines] of Object.entries(report.files)) {
    const count = lines.covered.length + lines.uncovered.length
    if (count === 0) continue
    const percent = (100 * lines.covered.length) / count
    console.log(`Changed executable ${path}: ${percent.toFixed(2)}%`)
    if (percent < 95) {
      console.error(
        `Changed executable coverage below 95%: ${path}: ${lines.uncovered.join(',')}`
      )
      process.exitCode = 1
    }
  }
  if (!report.pass) {
    console.error('Missing source maps:', report.missing)
    for (const [path, rows] of Object.entries(report.files))
      if (rows.uncovered.length > 0)
        console.error(path + ':' + rows.uncovered.join(','))
    process.exitCode = 1
  }
}
