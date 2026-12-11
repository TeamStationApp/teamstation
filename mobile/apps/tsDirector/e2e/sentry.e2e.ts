/**
 * Crash reporting in TS Director, end to end: launches with `-sentryTest error`, then
 * `-sentryTest crash`, then plainly so the SDK sends the crash it saved. Whether the events
 * arrived is checked against Sentry.
 *
 *   MASON_DAEMON=<daemon> MASON_CLI_ROOT=<@edge.app/mason-cli package>
 *   DIRECTOR_DEVICE_UDID or DIRECTOR_SIMULATOR_UDID=<iPad> [DIRECTOR_APP=<.app to install>]
 *   node -r sucrase/register mobile/apps/tsDirector/e2e/sentry.e2e.ts
 *
 * The build must have been made with TS_SENTRY_DSN.
 */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { requireInProcessMasonHome } from '../../../../e2e/core/masonHome'

const APP_ID = 'app.teamstation.director'

function required(name: string): string {
  const value = process.env[name]
  assert(value != null && value !== '', `Set ${name}`)
  return value
}

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

async function main(): Promise<void> {
  // The run's Mason homes, and this process's MASON_DAEMON_HOME the client
  // reads, checked before the client loads: never ~/.mason.
  requireInProcessMasonHome()
  const requireClient = createRequire(path.join(required('MASON_CLI_ROOT'), 'package.json'))
  const { Mason } = requireClient('./dist/cjs/index.js')
  const daemon = await Mason.connect({ name: required('MASON_DAEMON') })
  const m = await daemon.attach({
    device: process.env.DIRECTOR_DEVICE_UDID ?? required('DIRECTOR_SIMULATOR_UDID'),
    platform: 'ios',
    appId: APP_ID,
    ...(process.env.DIRECTOR_APP == null ? {} : { appFile: process.env.DIRECTOR_APP }),
    artifacts: 'on-failure'
  })
  try {
    console.log('test error at', new Date().toISOString())
    await m.launchApp({ appId: APP_ID, stopApp: true, arguments: { sentryTest: 'error' } })
    await pause(8000)
    console.log('native crash at', new Date().toISOString())
    // The app crashes while launching, so the launch itself is expected to fail.
    await m.launchApp({
      appId: APP_ID,
      stopApp: true,
      arguments: { sentryTest: 'crash' },
      optional: true
    })
    await pause(5000)
    await m.launchApp({ appId: APP_ID, stopApp: true })
    // The crash was saved on the way down; this start sends it.
    await pause(15000)
    console.log('done')
  } finally {
    await m.detach()
  }
}

main().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
