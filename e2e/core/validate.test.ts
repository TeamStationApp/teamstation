import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { loadSpec } from './manifest'
import { filesReaching } from './modules'
import { needProblems, PHONE_NETWORK, shapingProblems } from './validate'

/** A temporary root holding `files` (path to text). */
function rootWith(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'e2e-shaping-'))
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(root, dirname(file)), { recursive: true })
    writeFileSync(join(root, file), text)
  }
  return root
}

/** A spec's text: one phone role, its `needs`, and `scenarioNeeds` when given. */
function specText(
  imports: string,
  needs: string[],
  scenarioNeeds?: Record<string, string[]>
): string {
  return `${imports}
export default {
  surfaces: {
    'ios-app': {
      devices: [{ role: 'phone', needs: ${JSON.stringify(needs)}, simulator: 'never' }]
    }
  },
  ${scenarioNeeds == null ? '' : `scenarioNeeds: ${JSON.stringify(scenarioNeeds)},`}
  scenarios: { shaped: async () => undefined, plain: async () => undefined }
}
`
}

const HELPER = "import { drop } from '../../rigs/platform/phoneNetwork'\n"
const SPEC = 'e2e/tests/net/shaped.e2e.ts'

describe('shapingProblems', function () {
  it('names a spec that reaches the shaping helper and declares network-shaping nowhere', function () {
    const root = rootWith({
      [PHONE_NETWORK]: 'export const drop = 1\n',
      [SPEC]: specText(HELPER, ['ios-phone'])
    })
    expect(shapingProblems(root, [SPEC], new Set())).deep.equals([
      `${SPEC}: reaches ${PHONE_NETWORK} but declares network-shaping on no role and no scenario`
    ])
  })

  it('names one that reaches it through a rig, too', function () {
    const root = rootWith({
      [PHONE_NETWORK]: 'export const drop = 1\n',
      'e2e/rigs/net/rig.ts':
        "export { drop } from '../platform/phoneNetwork'\n",
      [SPEC]: specText("import { drop } from '../../rigs/net/rig'\n", [
        'ios-phone'
      ])
    })
    expect(shapingProblems(root, [SPEC], new Set())).to.have.length(1)
  })

  it('is clean once one scenario or one role declares network-shaping', function () {
    const byScenario = rootWith({
      [PHONE_NETWORK]: 'export const drop = 1\n',
      [SPEC]: specText(HELPER, ['ios-phone'], {
        shaped: ['network-shaping']
      })
    })
    expect(shapingProblems(byScenario, [SPEC], new Set())).deep.equals([])
    const byRole = rootWith({
      [PHONE_NETWORK]: 'export const drop = 1\n',
      [SPEC]: specText(HELPER, ['ios-phone', 'network-shaping'])
    })
    expect(shapingProblems(byRole, [SPEC], new Set())).deep.equals([])
    // Another feature is not shaping.
    const appearance = rootWith({
      [PHONE_NETWORK]: 'export const drop = 1\n',
      [SPEC]: specText(HELPER, ['ios-phone'], { shaped: ['appearance'] })
    })
    expect(shapingProblems(appearance, [SPEC], new Set())).to.have.length(1)
  })

  it('skips a spec in the streaming freeze and one that never reaches the helper', function () {
    const root = rootWith({
      [PHONE_NETWORK]: 'export const drop = 1\n',
      [SPEC]: specText(HELPER, ['ios-phone']),
      'e2e/tests/net/plain.e2e.ts': specText('', ['ios-phone'])
    })
    const loaded: string[] = []
    const load = (file: string): any => {
      loaded.push(file)
      return { surfaces: {} }
    }
    expect(
      shapingProblems(
        root,
        [SPEC, 'e2e/tests/net/plain.e2e.ts'],
        new Set([SPEC]),
        load
      )
    ).deep.equals([])
    // Neither spec is loaded: the freeze and the import closure decide first.
    expect(loaded).deep.equals([])
  })

  it('reads each shared rig once across the specs, and names each spec that reaches the helper', function () {
    const second = 'e2e/tests/net/second.e2e.ts'
    const root = rootWith({
      [PHONE_NETWORK]: 'export const drop = 1\n',
      'e2e/rigs/net/rig.ts':
        "export { drop } from '../platform/phoneNetwork'\n",
      [SPEC]: specText("import { drop } from '../../rigs/net/rig'\n", [
        'ios-phone'
      ]),
      [second]: specText("import { drop } from '../../rigs/net/rig'\n", [
        'ios-phone'
      ])
    })
    expect(
      [...filesReaching(PHONE_NETWORK, [SPEC, second], root)].sort()
    ).deep.equals(['e2e/rigs/net/rig.ts', PHONE_NETWORK, second, SPEC].sort())
    expect(shapingProblems(root, [SPEC, second], new Set())).to.have.length(2)
    // A target no root reaches: none reach it.
    expect([
      ...filesReaching('e2e/rigs/none.ts', [SPEC, second], root)
    ]).deep.equals([])
  })
})

describe('needProblems and stack-builds', function () {
  const surfaces = {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  }
  const rule =
    'service "stack-builds" needs `exclusive: true`: a build served on the stack serves every page on it'

  it('refuses stack-builds on a spec that is not exclusive', function () {
    expect(
      needProblems({ surfaces, services: ['stack-builds'], exclusive: false })
    ).deep.equals([rule])
    expect(needProblems({ surfaces, services: ['stack-builds'] })).deep.equals([
      rule
    ])
  })

  it('takes it on an exclusive spec, and any spec without it', function () {
    expect(
      needProblems({ surfaces, services: ['stack-builds'], exclusive: true })
    ).deep.equals([])
    expect(
      needProblems({ surfaces, services: ['real-push'], exclusive: false })
    ).deep.equals([])
  })

  it('passes the seven specs that declare it', function () {
    this.timeout(60_000)
    const files = [
      'e2e/tests/messaging/history-recovery/segments.e2e.ts',
      'e2e/tests/messaging/history-recovery/retained-holder.e2e.ts',
      'e2e/tests/playback/board-overlay/web-players.e2e.ts',
      'e2e/tests/playback/board-overlay/phone-size.e2e.ts',
      'e2e/tests/messaging/chat-history/history-reads-the-same.e2e.ts',
      'e2e/tests/messaging/age-gate/web-modal.e2e.ts',
      'e2e/tests/messaging/conversation/device-identity.e2e.ts'
    ]
    for (const file of files) {
      const spec = loadSpec(file)
      expect(spec.services, file).includes('stack-builds')
      expect(spec.exclusive, file).equals(true)
      expect(needProblems(spec), file).deep.equals([])
    }
  })
})
