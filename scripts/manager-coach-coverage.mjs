import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'

import { coverageSource } from './coverage-source.mjs'

// The manager and head coach unit gate: the web build, then every changed
// runtime line the unit suites reach, at 90%. The head-coach browser path is
// proved end to end by `people/roles/head-coach` through the end-to-end runner.
const base = process.argv.indexOf('--base')
const env = {
  ...process.env,
  TS_MANAGER_COACH_COVERAGE: '1',
  TS_MANAGER_SOURCE: coverageSource(),
  TS_COVERAGE_BASE:
    base < 0
      ? execFileSync('git', ['merge-base', 'HEAD', 'origin/master'], {
          encoding: 'utf8'
        }).trim()
      : process.argv[base + 1]
}
mkdirSync('coverage/manager', { recursive: true })
const build = spawnSync(process.execPath, ['src/build.mjs'], {
  env,
  stdio: 'inherit'
})
if (build.status !== 0) process.exit(build.status ?? 1)
const unit = spawnSync(
  process.execPath,
  ['scripts/auto-scheduler-coverage.mjs', '--unit'],
  { env, stdio: 'inherit' }
)
if (unit.status !== 0) process.exit(unit.status ?? 1)
const check = spawnSync(
  process.execPath,
  [
    'scripts/changed-line-check.cjs',
    '--base',
    env.TS_COVERAGE_BASE,
    '--coverage',
    'coverage/manager/unit.json',
    '--ext',
    '.ts',
    '--ext',
    '.tsx',
    '--min',
    '90',
    // A branch that changes no runtime line under src has nothing to gate,
    // as the suites' own report above says.
    // Only interfaces changed in these two files.
    '--exclude',
    'src/common/autoScheduler/types.ts',
    '--exclude',
    'src/server/db/database.ts',
    '--exclude',
    'src/test',
    '--exclude',
    '**/*.test.*',
    '--exclude',
    '**/*.e2e.*',
    'src'
  ],
  { stdio: 'inherit' }
)
if (check.status !== 0) process.exitCode = 1
