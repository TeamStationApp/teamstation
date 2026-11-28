import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { coverageSource, requireCoverageSource } from './coverage-source.mjs'

// The combined changed-line figure of the TBD-opponent work (#203): the
// server, common and migration counters (`npm run coverage.changed.server`)
// and the app's unit counters (`scripts/app-changed-coverage.mjs`), made one
// Istanbul map. A browser's map joins them only when its path is given, since
// the end-to-end runner makes none. The files are the changed and new
// `.ts`/`.tsx` files under `src` that the server and app gates measure, each
// leaving out what that gate leaves out; each file and the total must reach
// 95%. Like the two gates, it reads the branch's diff from
// `TS_COVERAGE_BASE` (or `origin/master`), so it runs on the commit.
//
//   node scripts/tbd-opponent-coverage.mjs [server.json app.json [browser.json]]
//
// A missing input is an error: a map left out would only lower the figure,
// or, for an app file no unit test loads, hide it. So is one counted on any
// source but this one, or that does not say (`stampCoverage`): its counters
// belong to other lines.
const require = createRequire(import.meta.url)
const { createCoverageMap } = require('istanbul-lib-coverage')
const {
  appExcludes,
  serverExcludes
} = require('./changed-coverage-excludes.cjs')

const MIN = '95'
const DEFAULTS = [
  'coverage/changedServer/coverage-final.json',
  'coverage/uiFixes/coverage-final.json'
]

/** What the server and app gates leave out, which this one does too. */
const excluded = [...serverExcludes, ...appExcludes(), 'src/test/**']

/** Merges the maps `argv` names, or the two gates', and checks the result. */
export function main(
  argv,
  {
    run = (command, args) => spawnSync(command, args, { stdio: 'inherit' }),
    out = 'coverage/tbdOpponent',
    source = coverageSource
  } = {}
) {
  const files = argv.length > 0 ? argv : DEFAULTS
  if (files.length !== 2 && files.length !== 3)
    throw new Error(
      'give the server and app coverage maps, and a browser one if there is one, or none'
    )
  const map = createCoverageMap({})
  const current = source()
  for (const file of files) {
    if (!existsSync(file)) throw new Error(`missing coverage map ${file}`)
    requireCoverageSource(file, current)
    map.merge(JSON.parse(readFileSync(file, 'utf8')))
  }
  mkdirSync(resolve(out), { recursive: true })
  const merged = resolve(out, 'coverage-final.json')
  writeFileSync(merged, JSON.stringify(map.toJSON()))

  const check = run('node', [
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
  ])
  return check.status ?? 1
}

if (
  process.argv[1] != null &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  process.exit(main(process.argv.slice(2)))
