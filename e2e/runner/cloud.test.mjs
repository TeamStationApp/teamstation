import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'

import {
  CLOUD_IDLE_RELEASE_SEC,
  CLOUD_MAX_TTL_SEC,
  cloudRefusal,
  codeOf,
  describeMinutes,
  leaseCloud,
  scanSource
} from './cloud.mjs'
import { deviceInUse, fakeMaestro } from './test/fakes.mjs'

/** Timers that run nothing on their own. */
const manualTimers = () => ({
  setInterval: () => ({ cleared: false }),
  clearInterval: timer => (timer.cleared = true)
})

describe('cloud placement by needs', () => {
  it('allows an Android or iOS phone that needs nothing a cloud phone lacks, gpu included', () => {
    assert.equal(cloudRefusal(['android-phone'], []), undefined)
    assert.equal(cloudRefusal(['ios-phone', 'gpu'], []), undefined)
    // An older spec's word for the class reads the same.
    assert.equal(cloudRefusal(['android'], []), undefined)
  })

  it('refuses a role that declares a feature a cloud phone lacks, naming it', () => {
    for (const feature of [
      'camera',
      'microphone',
      'push',
      'keyboard-hardware',
      'bench-webcam',
      'webcam',
      'stopwatch',
      'apple-music'
    ]) {
      assert.match(
        cloudRefusal(['android-phone', feature], []),
        new RegExp(`needs ${feature}, which a cloud phone lacks`)
      )
    }
    assert.match(
      cloudRefusal(['ios-phone', 'gpu', 'camera', 'push'], []),
      /needs camera, push/
    )
  })

  it("refuses a role that needs network-shaping or appearance, Mason's features a cloud phone lacks", () => {
    for (const feature of ['network-shaping', 'appearance']) {
      assert.match(
        cloudRefusal(['ios-phone', feature], []),
        new RegExp(`needs ${feature}, which a cloud phone lacks`)
      )
      assert.match(
        cloudRefusal(['android-phone', 'gpu', feature], []),
        new RegExp(`needs ${feature}, which a cloud phone lacks`)
      )
    }
  })

  it('refuses a class Device Farm has no phone of here', () => {
    for (const cls of ['ipad', 'android-tablet', 'apple-tv'])
      assert.match(cloudRefusal([cls], []), new RegExp(`not an ${cls}`))
  })

  it('refuses a spec that calls a step a cloud phone lacks, or whose source could not be read', () => {
    assert.match(
      cloudRefusal(
        ['android-phone'],
        [
          { step: 'screen recording', file: 'e2e/rigs/video.ts' },
          { step: 'addMedia', file: 'e2e/tests/a.e2e.ts' }
        ]
      ),
      /calls screen recording \(e2e\/rigs\/video\.ts\), addMedia \(e2e\/tests\/a\.e2e\.ts\)/
    )
    assert.match(
      cloudRefusal(['android-phone'], new Error('ENOENT x.e2e.ts')),
      /could not be read.*ENOENT/
    )
  })
})

describe("the spec's source", () => {
  let checkout
  const write = (path, text) => {
    mkdirSync(dirname(join(checkout, path)), { recursive: true })
    writeFileSync(join(checkout, path), text)
  }
  beforeEach(() => {
    checkout = mkdtempSync(join(tmpdir(), 'e2e-cloud-'))
  })
  afterEach(() => rmSync(checkout, { recursive: true, force: true }))

  it('finds nothing in a spec and rigs that call no excluded step, and does not read e2e/core', () => {
    write(
      'e2e/tests/a.e2e.ts',
      "import { go } from '../rigs/app/go'\nimport { defineHarness } from '../core/spec'\nexport default defineHarness({ scenarios: { one: async () => go() } })\n"
    )
    write(
      'e2e/rigs/app/go.ts',
      "import { frames } from '../../core/video'\nexport const go = async m => m.tapOn('Next')\n"
    )
    write(
      'e2e/core/spec.ts',
      'export const defineHarness = s => s // addMedia startRecording setTrafficShape\n'
    )
    write('e2e/core/video.ts', 'export const frames = 1 // startRecording\n')
    assert.deepEqual(
      scanSource(join(checkout, 'e2e/tests/a.e2e.ts'), { checkout }),
      []
    )
  })

  it('finds each excluded step in the spec or any rig it reaches, once, naming the first file', () => {
    write(
      'e2e/tests/b.e2e.ts',
      "import { a } from '../rigs/a'\nexport * from '../rigs/b.ts'\nconst c = await import('../rigs/c')\nawait m.launchApp({ appId, clearState: true })\n"
    )
    write(
      'e2e/rigs/a.ts',
      "import '../rigs/d'\nexport const a = m => m.addMedia({ files: [] })\n"
    )
    write(
      'e2e/rigs/b.ts',
      'export const b = m => m.setTrafficShape({ lossPct: 100 })\n'
    )
    write(
      'e2e/rigs/c/index.ts',
      'export const c = m => m.uninstallApp(id) // and addMedia again\n'
    )
    write('e2e/rigs/d.ts', 'export const d = m => recordMeasured(m)\n')
    const steps = scanSource(join(checkout, 'e2e/tests/b.e2e.ts'), { checkout })
    assert.deepEqual(steps.map(row => row.step).sort(), [
      'addMedia',
      'an app uninstall',
      'clearState',
      'screen recording',
      'traffic shaping'
    ])
    assert.deepEqual(
      steps.find(row => row.step === 'addMedia'),
      { step: 'addMedia', file: 'e2e/rigs/a.ts' }
    )
  })

  it('counts setPermissions on an iOS phone only', () => {
    write(
      'e2e/tests/p.e2e.ts',
      'await m.launchApp({ appId, permissions: { all: "allow" } })\n'
    )
    const file = join(checkout, 'e2e/tests/p.e2e.ts')
    assert.deepEqual(scanSource(file, { checkout, platform: 'android' }), [])
    assert.deepEqual(scanSource(file, { checkout, platform: 'ios' }), [
      { step: 'setPermissions', file: 'e2e/tests/p.e2e.ts' }
    ])
  })

  it('counts no word in a comment or a string, and no field named for a step', () => {
    write(
      'e2e/tests/w.e2e.ts',
      [
        "import { keys } from '../../src/common/apiKeys'",
        "import { device } from '../rigs/app/dock'",
        '// m.clearState({ appId }) and startRecording( are only words here',
        '/* addMedia( setTrafficShape( uninstallApp( */',
        'const said = \'m.clearState(\' + "setDarkMode(" + `openNotifications(`',
        'const pattern = /startRecording\\(/',
        "export default defineHarness({ scenarios: { one: async m => m.tapOn('clearState()') } })"
      ].join('\n')
    )
    write(
      'src/common/apiKeys.ts',
      [
        'export interface ApiKey { permissions: readonly ApiKeyPermission[]; clearState?: boolean }',
        'export const asKey = { permissions: (raw: unknown) => raw, clearState: false }',
        "export const schema = { permissions: { type: 'array', items: {} } }",
        'export const session = key => ({ permissions: new Set(key.permissions) })'
      ].join('\n')
    )
    write(
      'e2e/rigs/app/dock.ts',
      [
        "/** Measured in maestro-d's recording of the screen; a biometric prompt never shows. */",
        'export interface Device { startRecording: (args: Args) => Promise<unknown>; setNetworkConditions: (args: Args) => Promise<unknown>; addMedia(args: Args): Promise<unknown> }',
        'export const device = 1 // clearState: true',
        'export async function recordScreen(device) { return device }',
        'export const rig = { startStream(options) { return options } }'
      ].join('\n')
    )
    for (const platform of ['android', 'ios'])
      assert.deepEqual(
        scanSource(join(checkout, 'e2e/tests/w.e2e.ts'), {
          checkout,
          platform
        }),
        []
      )
  })

  it('still finds each step a cloud phone lacks in the call forms that make it', () => {
    write(
      'e2e/tests/c.e2e.ts',
      [
        'await device.launchApp({ appId, stopApp: true, clearState: true })',
        'await m.setPermissions({ permissions: { camera: "allow" } })',
        `say(\`added \${await m.addMedia({ files: [\`\${dir}/a.png\`] })}\`)`,
        'await m.setBiometrics ({ match: true })',
        'const ratio = width / 2 / scale; await m.setDarkMode({ on: true })',
        "const url = 'https://example.com/a'; await m.stream({ fps: 4 })",
        'const file = ready ? recordScreen(m) : undefined'
      ].join('\n')
    )
    const steps = scanSource(join(checkout, 'e2e/tests/c.e2e.ts'), {
      checkout,
      platform: 'ios'
    })
    assert.deepEqual(steps.map(row => row.step).sort(), [
      'addMedia',
      'biometrics',
      'clearState',
      'dark mode',
      'screen recording',
      'screen stream',
      'setPermissions'
    ])
    write(
      'e2e/tests/a.e2e.ts',
      "await m.setDeviceEmulation({ mediaFeatures: { 'prefers-color-scheme': 'dark' } })"
    )
    for (const platform of ['android', 'ios'])
      assert.deepEqual(
        scanSource(join(checkout, 'e2e/tests/a.e2e.ts'), {
          checkout,
          platform
        }),
        [{ step: 'dark mode', file: 'e2e/tests/a.e2e.ts' }]
      )
    write(
      'e2e/tests/d.e2e.ts',
      "await m.launchApp({ appId, permissions: { all: 'unset' } })\nawait m.clearState({ appId })\n"
    )
    assert.deepEqual(
      scanSource(join(checkout, 'e2e/tests/d.e2e.ts'), {
        checkout,
        platform: 'ios'
      }).map(row => row.step),
      ['setPermissions', 'clearState']
    )
  })

  it("keeps the code's calls and line breaks, and blanks comments, strings, template text and regular expressions", () => {
    const code = codeOf(
      `a(1) // b(\n/* c(\n */ d('e(', "f(")\nconst g = /h\\(/g, i = 4 / 2\n\`j( \${k(\`l(\`)} m(\`\n`
    )
    assert.equal(code.split('\n').length, 6)
    for (const call of ['a(1)', 'd(', 'k(', 'i = 4 / 2'])
      assert.ok(code.includes(call), call)
    for (const word of ['b(', 'c(', 'e(', 'f(', 'h', 'j(', 'l(', 'm('])
      assert.equal(code.includes(word), false, word)
  })

  it('throws when the spec file is missing, and follows no import outside the checkout it cannot find', () => {
    assert.throws(
      () => scanSource(join(checkout, 'e2e/tests/none.e2e.ts'), { checkout }),
      /ENOENT/
    )
    write('e2e/tests/q.e2e.ts', "import { x } from './missing'\n")
    assert.deepEqual(scanSource(join(checkout, 'e2e/tests/q.e2e.ts')), [])
  })
})

describe('the cloud lease', () => {
  it("asks Mason nothing of a trial or a ledger: no Device Farm account read, Mason's budget refuses instead", async () => {
    const maestro = fakeMaestro({
      cloud: { trialRemaining: 0, deviceMinutes: 1 }
    })
    const leased = await leaseCloud(maestro, ['android-phone'], {
      ttlSec: 600,
      holder: 'h',
      timers: manualTimers()
    })
    assert.equal(leased.cloud, true)
    assert.equal(
      maestro.calls.some(call => call[0] === 'devicefarm.account'),
      false
    )
    // A refusal past Mason's cloud budget goes up as Mason gave it.
    const refused = fakeMaestro({
      cloud: {
        leaseError: Object.assign(new Error('the cloud budget is spent'), {
          code: 'BUDGET'
        })
      }
    })
    await assert.rejects(
      leaseCloud(refused, ['android-phone'], {
        ttlSec: 600,
        holder: 'h',
        timers: manualTimers()
      }),
      /the cloud budget is spent/
    )
  })

  it('asks the farm for an iPhone for an ios-phone, never any iOS device', async () => {
    const maestro = fakeMaestro({
      cloud: { trialRemaining: 600, deviceMinutes: 1 }
    })
    await leaseCloud(maestro, ['ios-phone'], {
      ttlSec: 600,
      holder: 'h',
      timers: manualTimers()
    })
    assert.deepEqual(maestro.calls.find(call => call[0] === 'lease cloud')[1], {
      location: 'cloud',
      platform: 'ios',
      name: 'iPhone'
    })
  })

  it('leases with a short idle release and a window within the 150-minute session, renews it, and releases once with the minutes used', async () => {
    const maestro = fakeMaestro({
      cloud: { trialRemaining: 60, deviceMinutes: 3.4 }
    })
    const said = []
    const timers = {
      started: 0,
      setInterval: () => {
        timers.started++
        return {}
      },
      clearInterval: () => {}
    }
    const leased = await leaseCloud(maestro, ['android-phone'], {
      ttlSec: 4 * 3600,
      holder: 'e2e-run r1',
      say: line => said.push(line),
      role: 'app',
      timers
    })
    assert.equal(leased.cloud, true)
    assert.equal(timers.started, 1)
    assert.equal(leased.device.id, 'df-0a1b2c3d@node-m')
    assert.equal(leased.device.location, 'cloud')
    assert.deepEqual(
      maestro.calls.find(call => call[0] === 'lease cloud'),
      [
        'lease cloud',
        { location: 'cloud', platform: 'android' },
        CLOUD_MAX_TTL_SEC,
        { idleReleaseSec: CLOUD_IDLE_RELEASE_SEC },
        false
      ]
    )
    assert.equal(CLOUD_IDLE_RELEASE_SEC, 300)
    const first = await leased.release()
    assert.deepEqual(first, {
      deviceMinutes: { metered: 3.4, total: 3.4, estimated: true }
    })
    // A second release (the run's finally) asks the hub nothing more.
    assert.equal(await leased.release(), first)
    assert.equal(maestro.calls.filter(call => call[0] === 'release').length, 1)
    assert.match(
      said.join('\n'),
      /app: leasing a cloud android-phone \(window 9000 s, idle release 300 s\)/
    )
    assert.match(
      said.join('\n'),
      /cloud: released df-0a1b2c3d@node-m: about 3.4 device minutes \(3.4 metered\)/
    )
  })

  it('says the minutes a release reports, settled or estimated, and unknown when it reports none', () => {
    assert.equal(
      describeMinutes({ metered: 1.5, total: 1.5, estimated: true }),
      'about 1.5 device minutes (1.5 metered)'
    )
    assert.equal(
      describeMinutes({ metered: 0, total: 4 }),
      '4 device minutes (0 metered)'
    )
    for (const none of [undefined, 3, {}])
      assert.equal(describeMinutes(none), 'unknown device minutes')
  })

  it('answers undefined when the hub has no cloud phone now, and throws any other failure', async () => {
    for (const leaseError of [
      Object.assign(new Error('cap reached'), { code: 'BUSY' }),
      Object.assign(new Error('no model'), { code: 'DEVICE_NOT_FOUND' }),
      deviceInUse('df-1')
    ]) {
      assert.equal(
        await leaseCloud(
          fakeMaestro({ cloud: { leaseError } }),
          ['ios-phone'],
          { ttlSec: 600, holder: 'h', timers: manualTimers() }
        ),
        undefined
      )
    }
    await assert.rejects(
      leaseCloud(
        fakeMaestro({
          cloud: {
            leaseError: Object.assign(new Error('forbidden'), {
              code: 'FORBIDDEN'
            })
          }
        }),
        ['ios-phone'],
        { ttlSec: 600, holder: 'h', timers: manualTimers() }
      ),
      /forbidden/
    )
  })
})
