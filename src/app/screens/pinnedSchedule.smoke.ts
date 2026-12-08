import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

import { requireInProcessMasonHome } from '../../../e2e/core/masonHome'

const required = (name: string): string => {
  const value = process.env[name]
  assert(value != null && value !== '', `${name} is required`)
  return value
}

async function main(): Promise<void> {
  const device = required('TEST_DEVICE')
  const appId = required('TEST_APP_ID')
  const artifacts = required('TEST_ARTIFACT_DIR')
  mkdirSync(artifacts, { recursive: true })
  // The run's Mason homes, and this process's MASON_DAEMON_HOME the client
  // reads, checked before the client loads: never ~/.mason.
  requireInProcessMasonHome()
  const bin = required('MASON_CLI_BIN')
  execFileSync(bin, ['daemon', 'ps'], { stdio: 'inherit' })
  const load = createRequire(join(required('MASON_CLI_ROOT'), 'package.json'))
  const { Mason } = load('@edge.app/mason-cli')
  const daemon = await Mason.connect({ name: required('MASON_DAEMON'), bin })
  let stopApp: (() => Promise<unknown>) | undefined
  try {
    const m = await daemon.attach({
      device,
      platform: 'ios',
      appId,
      noAppInstall: true
    })
    stopApp = async () => await m.stopApp({ appId })
    await m.launchApp({ appId })
    await m.assertVisible({ id: 'pinned-schedule-smoke-alive', timeout: 15000 })
    await m.assertVisible({ text: '.*vs Falcons.*', timeout: 10000 })
    for (let pass = 0; pass < 2; pass++) {
      await m.tapOn({ text: 'Videos' })
      await m.tapOn({ text: 'Schedule' })
      await m.assertVisible({ text: '.*vs Falcons.*', timeout: 10000 })
    }
    await m.swipe({ start: '50%,70%', end: '50%,35%', duration: 500 })
    await m.assertVisible({ id: 'pinned-schedule-smoke-alive' })
    writeFileSync(join(artifacts, 'ios-schedule.png'), await m.screenshot())
    console.log('iOS schedule anchor, repeated tab entry and scrolling passed')
  } finally {
    await stopApp?.().catch(() => undefined)
    await daemon.detach(device).catch(() => undefined)
    await daemon.shutdown()
    daemon.close()
  }
}

main().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
