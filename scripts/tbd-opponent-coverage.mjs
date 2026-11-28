import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

// The combined changed-line figure of the TBD-opponent work (#203): the
// server, common and migration counters (`npm run coverage.changed.server`),
// the app's unit counters (`scripts/app-changed-coverage.mjs`) and the
// browser's, from the spec's scenarios run with `--browser-coverage` and
// merged by `e2e coverage-merge`, made one Istanbul map. The files are the
// changed and new `.ts`/`.tsx` files under `src` that the server and app
// gates measure, each leaving out what that gate leaves out; each file and
// the total must reach 95%. Like the two gates, it reads the branch's diff
// from `TS_COVERAGE_BASE` (or `origin/master`), so it runs on the commit.
//
//   node scripts/tbd-opponent-coverage.mjs [server.json app.json browser.json]
//
// A missing input is an error: a map left out would only lower the figure,
// or, for an app file no unit test loads, hide it.
const require = createRequire(import.meta.url)
const { createCoverageMap } = require('istanbul-lib-coverage')
const { nativeExcludes } = require('./app-native-excludes.cjs')

const MIN = '95'
const inputs = process.argv.slice(2)
const files =
  inputs.length > 0
    ? inputs
    : [
        'coverage/changedServer/coverage-final.json',
        'coverage/uiFixes/coverage-final.json',
        'coverage/browser.json'
      ]
if (files.length !== 3)
  throw new Error('give the server, app and browser coverage maps, or none')
const map = createCoverageMap({})
for (const file of files) {
  if (!existsSync(file)) throw new Error(`missing coverage map ${file}`)
  map.merge(JSON.parse(readFileSync(file, 'utf8')))
}
const out = resolve('coverage/tbdOpponent')
mkdirSync(out, { recursive: true })
const merged = resolve(out, 'coverage-final.json')
writeFileSync(merged, JSON.stringify(map.toJSON()))

/** What the server and app gates leave out, which this one does too. */
const excluded = [
  'src/server/index.ts',
  'src/server/statsBuilder/start.ts',
  'src/migrate/cli.ts',
  ...nativeExcludes(),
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
  'src/app/scoring/scoringReads.ts',
  'src/app/**/Native*.ts',
  'src/app/chat/chatVideoProps.ts',
  'src/app/chat/screenEngine.ts',
  'src/test/**'
]
const check = spawnSync(
  'node',
  [
    'scripts/changed-line-check.cjs',
    ...(process.env.TS_COVERAGE_BASE
      ? ['--base', process.env.TS_COVERAGE_BASE]
      : []),
    '--coverage',
    merged,
    '--min',
    MIN,
    '--ext',
    '.ts',
    '--ext',
    '.tsx',
    ...excluded.flatMap(glob => ['--exclude', glob]),
    'src/server',
    'src/common',
    'src/migrate',
    'src/app'
  ],
  { stdio: 'inherit' }
)
process.exit(check.status ?? 1)
