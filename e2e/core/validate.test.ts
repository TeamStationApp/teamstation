import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { faultProblems } from '../faults/catalogue'
import { excuseProblems } from '../faults/excuseProblems'
import { loadSpec, ROOT, testFiles } from './manifest'
import { filesReaching, MODULES } from './modules'
import {
  catalogueProblems,
  infraProblems,
  needProblems,
  oldVocabularyProblems,
  PHONE_NETWORK,
  shapingProblems
} from './validate'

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
    expect(shapingProblems(root, [SPEC])).deep.equals([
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
    expect(shapingProblems(root, [SPEC])).to.have.length(1)
  })

  it('is clean once one scenario or one role declares network-shaping', function () {
    const byScenario = rootWith({
      [PHONE_NETWORK]: 'export const drop = 1\n',
      [SPEC]: specText(HELPER, ['ios-phone'], {
        shaped: ['network-shaping']
      })
    })
    expect(shapingProblems(byScenario, [SPEC])).deep.equals([])
    const byRole = rootWith({
      [PHONE_NETWORK]: 'export const drop = 1\n',
      [SPEC]: specText(HELPER, ['ios-phone', 'network-shaping'])
    })
    expect(shapingProblems(byRole, [SPEC])).deep.equals([])
    // Another feature is not shaping.
    const appearance = rootWith({
      [PHONE_NETWORK]: 'export const drop = 1\n',
      [SPEC]: specText(HELPER, ['ios-phone'], { shaped: ['appearance'] })
    })
    expect(shapingProblems(appearance, [SPEC])).to.have.length(1)
  })

  it('names a streaming spec as any other, and skips one that never reaches the helper', function () {
    const streaming = 'e2e/tests/streaming/net/shaped.e2e.ts'
    const root = rootWith({
      [PHONE_NETWORK]: 'export const drop = 1\n',
      [streaming]: specText(
        "import { drop } from '../../../rigs/platform/phoneNetwork'\n",
        ['ios-phone']
      ),
      'e2e/tests/net/plain.e2e.ts': specText('', ['ios-phone'])
    })
    const loaded: string[] = []
    const load = (file: string): any => {
      loaded.push(file)
      return { surfaces: {} }
    }
    expect(
      shapingProblems(root, [streaming, 'e2e/tests/net/plain.e2e.ts'], load)
    ).deep.equals([
      `${streaming}: reaches ${PHONE_NETWORK} but declares network-shaping on no role and no scenario`
    ])
    // Only the spec that reaches it is loaded: the import closure decides first.
    expect(loaded).deep.equals([streaming])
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
    expect(shapingProblems(root, [SPEC, second])).to.have.length(2)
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

describe('the streaming tree under --strict', function () {
  const specs = testFiles(ROOT).filter(file =>
    file.startsWith('e2e/tests/streaming/')
  )

  it('holds every streaming spec to the old vocabulary and the shaping check, and finds nothing', function () {
    expect(specs).has.length(14)
    for (const file of specs) {
      expect(oldVocabularyProblems(loadSpec(file, ROOT)), file).deep.equals([])
    }
    // receiver-outage reaches the phone-network helper, and declares it.
    expect(
      [...filesReaching(PHONE_NETWORK, specs, ROOT)].filter(file =>
        file.startsWith('e2e/tests/streaming/')
      )
    ).deep.equals(['e2e/tests/streaming/targeted/receiver-outage.e2e.ts'])
    expect(shapingProblems(ROOT, specs)).deep.equals([])
  })

  it('reads every streaming spec and rig for no-infra and no-ask, and finds nothing', function () {
    // Read from disk: the unit suite runs where the tree may have no git.
    const streaming = ['e2e/tests/streaming', 'e2e/rigs/streaming'].flatMap(
      dir =>
        (readdirSync(join(ROOT, dir), { recursive: true }) as string[]).map(
          file => `${dir}/${file}`
        )
    )
    expect(streaming).includes('e2e/rigs/streaming/streamingSession.ts')
    expect(infraProblems(ROOT, streaming, new Set())).deep.equals([])
  })
})

describe('catalogueProblems', function () {
  /** A `named` reader that counts its calls. */
  function counting(named: Record<string, string[]>): {
    read: () => Record<string, string[]>
    calls: () => number
  } {
    let calls = 0
    return {
      read: () => {
        calls++
        return named
      },
      calls: () => calls
    }
  }

  it("reads each category's named faults once", function () {
    const named = counting({})
    expect(
      catalogueProblems(named.read, { pendingCategories: [...MODULES] })
    ).deep.equals([])
    expect(named.calls()).equals(1)
  })

  it('gives both checks [] when pendingCategories is missing', function () {
    const named = { people: ['api-500'] }
    const problems = catalogueProblems(() => named, {})
    expect(problems).deep.equals([
      ...faultProblems(named, []),
      ...excuseProblems(named, [])
    ])
    // `[]`, not `undefined`: the converted-category check ran.
    expect(problems).includes(
      'account: no spec names "api-500", and the catalogue excuses it nowhere'
    )
    expect(problems.length).greaterThan(
      [...faultProblems(named, []), ...excuseProblems(named, undefined)].length
    )
  })

  it('reports a spec id with an unknown category once', function () {
    expect(
      catalogueProblems(() => ({ peopel: ['api-500', 'no-audio'] }), {
        pendingCategories: [...MODULES]
      })
    ).deep.equals(['a spec id names an unknown category "peopel"'])
    expect(
      catalogueProblems(() => ({ peopel: ['api-500'] }), {
        pendingCategories: []
      }).filter(problem => problem.includes('peopel'))
    ).deep.equals(['a spec id names an unknown category "peopel"'])
  })
})
