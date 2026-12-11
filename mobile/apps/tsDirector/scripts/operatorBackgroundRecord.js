#!/usr/bin/env node
// Orchestrates the background-record proof: HUD while foregrounded, Settings in front,
// control-server keep-alive probe, then return to Director and stop.
//
// Invoked by run-maestro.js instead of handing operator-background-record.yaml to
// mason as a single file, because the keep-alive assert has to run while
// another app is in front.

const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const { masonChildEnv } = require('../../../../e2e/core/masonHome.cjs')

const ROOT = path.resolve(__dirname, '..')
/** The `mason` binary the end-to-end runner hands over; never one from PATH. */
const RUNNER = process.env.MASON_CLI_BIN
/** The team that signs this app: its clientConfig.json's, checked by scripts/clientConfig.mjs; empty when there is none. */
function clientTeam() {
  const result = spawnSync(
    process.execPath,
    [path.join(ROOT, '..', '..', '..', 'scripts', 'clientConfig.mjs'), ROOT, '--team'],
    { encoding: 'utf8' }
  )
  if (result.status !== 0) throw new Error(result.stderr.trim() || 'clientConfig.mjs --team failed')
  return result.stdout.trim()
}
const TEAM_ID = process.env.DIRECTOR_TEAM_ID || clientTeam()

function fail(message) {
  process.stderr.write(`${message}\n`)
  process.exit(1)
}

function run(command, args, env = process.env) {
  const result = spawnSync(command, args, { stdio: 'inherit', cwd: ROOT, env })
  if (result.status !== 0) {
    process.exit(result.status ?? 1)
  }
}

function main() {
  const args = process.argv.slice(2)
  const deviceIndex = args.indexOf('--device')
  if (deviceIndex < 0 || !args[deviceIndex + 1]) {
    fail('usage: operatorBackgroundRecord.js --device <udid> [--app-file <app>] [--output <dir>]')
  }
  const udid = args[deviceIndex + 1]
  const appIndex = args.indexOf('--app-file')
  const appFile = appIndex >= 0 ? args[appIndex + 1] : ''
  const outputIndex = args.indexOf('--output')
  const output = outputIndex >= 0 ? args[outputIndex + 1] : path.join(ROOT, 'maestro', 'reports')
  const useSimulator = args.includes('--sim')

  if (RUNNER == null || RUNNER === '') {
    fail('MASON_CLI_BIN is not set: run under the end-to-end runner (npm run e2e -- run | exec)')
  }
  if (!fs.existsSync(RUNNER)) {
    fail(`mason not found at ${RUNNER} (MASON_CLI_BIN)`)
  }
  // The run's Mason homes, checked before anything starts (never ~/.mason). `mason test` drives
  // the device here as a daemon does, through Xcode, so it keeps the real HOME.
  let runnerEnv
  try {
    runnerEnv = masonChildEnv(process.env)
  } catch (error) {
    fail(error.message)
  }

  const common = [
    '--platform',
    'ios',
    '--device',
    udid,
    ...(useSimulator ? [] : ['--team-id', TEAM_ID]),
    '--driver-start-timeout',
    '180',
    '--shutdown-after=false',
    ...(appFile ? ['--app-file', appFile] : []),
    '--artifacts',
    'always',
    '--output',
    output,
    'test'
  ]

  run(
    RUNNER,
    [...common, path.join(ROOT, 'maestro', 'flows', 'operator-background-record.yaml')],
    runnerEnv
  )
  run(
    RUNNER,
    [
      ...common.filter((value, index, list) => !(value === '--app-file' || list[index - 1] === '--app-file')),
      path.join(ROOT, 'maestro', 'flows', 'shared', 'background-open-settings.yaml')
    ],
    runnerEnv
  )
  run(process.execPath, [path.join(__dirname, 'assertBackgroundKeepAlive.js')])
  run(
    RUNNER,
    [
      ...common.filter((value, index, list) => !(value === '--app-file' || list[index - 1] === '--app-file')),
      path.join(ROOT, 'maestro', 'flows', 'shared', 'background-return-and-stop.yaml')
    ],
    runnerEnv
  )
}

main()
