// Build isolated fixture apps with the native toolchains' supported ENTRY_FILE.
// No source rewriting, device discovery, installation, or production signing:
// `ios principal device` leaves an unsigned .ipa, which the Mason
// icon-fixture workflow signs with its ad hoc profile. What runs is worked
// out by scripts/buttonIconsBuild.mjs (buildPlan); this only runs it.
import { spawnSync } from 'node:child_process'

import {
  buildPlan,
  ICON_FIXTURE_APP,
  ICON_FIXTURE_NAME,
  parseArgs
} from './buttonIconsBuild.mjs'

const { platform, kind, target } = parseArgs(process.argv.slice(2))
const plan = buildPlan({
  platform,
  kind,
  target,
  env: process.env,
  arch: process.arch
})

/** Runs one command, leaving with its status when it fails. */
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}

run(plan.command, plan.args, { cwd: plan.cwd, env: plan.env })
if (plan.plist != null)
  run('/usr/libexec/PlistBuddy', [...plan.relabel, plan.plist])
for (const step of plan.after) run(step.command, step.args)
console.log(`Fixture: ${plan.output}`)
console.log(
  platform === 'android'
    ? `Application ID: ${ICON_FIXTURE_APP}; ABI: ${plan.abi}`
    : `Application ID: ${ICON_FIXTURE_APP}; display name: ${ICON_FIXTURE_NAME}`
)
