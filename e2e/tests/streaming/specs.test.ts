import { expect } from 'chai'
import { describe, it } from 'mocha'

import { gpuProblems } from '../../core/capabilities'
import { normalizedNeeds } from '../../core/harness'
import { loadSpec, ROOT, testFiles } from '../../core/manifest'
import { scenarioNeedsProblems } from '../../core/scenarioNeeds'
import { specProblems } from '../../core/spec'
import { needProblems, oldVocabularyProblems } from '../../core/validate'

/**
 * Every streaming spec's declarations, as the streaming suite intends them: its
 * scenarios, the roles and what each needs, the stack's services, the
 * apps, the fixtures and the features its scenario adds.
 */

type Role = [role: string, needs: string[]]

interface Declared {
  /** Its one scenario, or each of them. */
  scenario: string | string[]
  surfaces: string[]
  roles: Role[]
  services: string[]
  apps: string[]
  fixtures?: string[]
  /** The codecs its Chrome must play, when it names them. */
  codecs?: string[]
  /** Its Chrome plays nothing: any browser serves it. */
  plain?: boolean
  /** What its Chrome needs beside `video`. */
  browserNeeds?: string[]
  scenarioNeeds?: string[]
}

const IPHONE: Role = ['iphone', ['ios-phone']]
const ANDROID: Role = ['android', ['android-phone']]
const IPAD: Role = ['ipad', ['ipad']]
const SAFARI: Role = ['safari', ['ios-phone']]
const TV: Role = ['tv', ['apple-tv', 'tv-picture']]
const PHONES = ['teamstation-ios', 'teamstation-android']
const ALL_APPS = [...PHONES, 'teamstation-tvos']
const THREE: Omit<Declared, 'scenario'> = {
  surfaces: ['web-chromium'],
  roles: [IPHONE, ANDROID, IPAD],
  services: ['stream-publisher'],
  apps: PHONES
}

/** The codec cameras, sent by the stack itself: Safari's surface has the one iPhone. */
const ON_THE_STACK: Pick<Declared, 'roles' | 'services' | 'apps' | 'fixtures'> =
  { roles: [], services: [], apps: [], fixtures: ['streaming'] }

const TABLE: Record<string, Declared> = {
  'streaming/basic/four-synthetic': {
    scenario: 'scrub',
    surfaces: ['web-chromium'],
    roles: [
      ['iphone', ['ios-phone', 'memory-profiling']],
      ['android', ['android-phone', 'memory-profiling']],
      ['tv', ['apple-tv', 'tv-picture', 'memory-profiling']],
      SAFARI
    ],
    services: ['stream-publisher'],
    apps: ALL_APPS,
    browserNeeds: ['devtools']
  },
  'streaming/soak/two-hour': {
    scenario: 'six-surfaces',
    surfaces: ['web-chromium'],
    roles: [
      ['publisherA', ['ios-phone', 'camera', 'memory-profiling']],
      ['publisherB', ['android-phone', 'camera', 'memory-profiling']],
      ['iphone', ['ios-phone', 'memory-profiling']],
      ['android', ['android-phone', 'memory-profiling']],
      ['ipad', ['ipad', 'memory-profiling']],
      ['tv', ['apple-tv', 'tv-picture', 'memory-profiling']]
    ],
    services: ['stream-publisher', 'rtmp-bench'],
    apps: ALL_APPS,
    browserNeeds: ['devtools']
  },
  'streaming/targeted/angle-ends': { scenario: 'finished-game', ...THREE },
  'streaming/targeted/cold-join': { scenario: 'grid-opens', ...THREE },
  'streaming/targeted/drift': { scenario: '30min', ...THREE },
  'streaming/targeted/gap-seek': { scenario: 'paused', ...THREE },
  'streaming/targeted/publisher-outage': { scenario: '45s', ...THREE },
  'streaming/targeted/receiver-outage': {
    scenario: '180s',
    ...THREE,
    scenarioNeeds: ['network-shaping']
  },
  'streaming/targeted/stream-cuts': {
    scenario: 'ladder-15min',
    surfaces: ['web-chromium'],
    roles: [IPHONE, ANDROID, TV, SAFARI],
    services: ['stream-publisher'],
    apps: ALL_APPS
  },
  'streaming/targeted/long-cuts': {
    scenario: 'repeat-64s',
    surfaces: ['web-chromium'],
    roles: [SAFARI],
    services: ['stream-publisher'],
    apps: []
  },
  'streaming/targeted/rapid-scrub': {
    scenario: 'safari-20',
    surfaces: ['web-chromium'],
    roles: [SAFARI],
    services: ['stream-publisher'],
    apps: []
  },
  'streaming/targeted/owner-panel': {
    scenario: 'unanswered-read',
    surfaces: ['web-chromium'],
    roles: [],
    services: ['stream-publisher'],
    apps: []
  },
  'streaming/targeted/tv': {
    scenario: 'cameras',
    surfaces: ['web-chromium'],
    roles: [TV],
    services: ['stream-publisher'],
    apps: ['teamstation-tvos']
  },
  'streaming/targeted/slow-motion': {
    scenario: 'release',
    surfaces: ['ios-app', 'android-app'],
    roles: [['watcher', []]],
    services: [],
    apps: ['teamstation-hold-ios', 'teamstation-hold-android'],
    fixtures: ['player-layouts']
  },
  'streaming/codecs/h264-camera': {
    scenario: ['hole-filled', 'publish-and-play'],
    surfaces: ['web-chromium', 'web-safari-ios'],
    ...ON_THE_STACK,
    codecs: ['h264']
  },
  'streaming/codecs/switch': {
    scenario: 'refused',
    plain: true,
    surfaces: ['web-chromium'],
    ...ON_THE_STACK
  },
  'streaming/resolution/range': {
    scenario: 'refused',
    plain: true,
    surfaces: ['web-chromium'],
    ...ON_THE_STACK
  },
  'streaming/codecs/mixed': {
    scenario: 'grid',
    surfaces: ['web-chromium', 'web-safari-ios'],
    ...ON_THE_STACK,
    codecs: ['h264', 'hevc']
  }
}

const WATCHER_CLASS: Record<string, string> = {
  'ios-app': 'ios-phone',
  'android-app': 'android-phone'
}

describe('the streaming specs in the harness vocabulary', function () {
  const files = testFiles(ROOT).filter(file =>
    file.startsWith('e2e/tests/streaming/')
  )

  it('are the specs of the table', function () {
    expect(files).length(Object.keys(TABLE).length)
    expect(files.map(file => loadSpec(file).id).sort()).deep.equals(
      Object.keys(TABLE).sort()
    )
  })

  for (const file of testFiles(ROOT).filter(one =>
    one.startsWith('e2e/tests/streaming/')
  )) {
    it(`${file} declares the table's needs`, function () {
      const spec = loadSpec(file)
      const declared = TABLE[spec.id]
      expect(declared, spec.id).not.equals(undefined)
      expect(specProblems(spec)).deep.equals([])
      expect(needProblems(spec)).deep.equals([])
      expect(oldVocabularyProblems(spec)).deep.equals([])
      expect(gpuProblems(spec)).deep.equals([])
      expect(scenarioNeedsProblems(spec)).deep.equals([])
      const scenarios = [declared.scenario].flat()
      const [scenario] = scenarios
      const needs = normalizedNeeds(spec, scenario)
      expect(needs.scenarios).deep.equals(scenarios)
      expect(needs.stack).equals('isolated')
      expect(needs.exclusive).equals(true)
      expect(needs.services).deep.equals(declared.services)
      expect(needs.apps).deep.equals(declared.apps)
      expect(needs.fixtures).deep.equals(declared.fixtures ?? [])
      expect(needs.scenarioNeeds).deep.equals(
        declared.scenarioNeeds == null
          ? {}
          : { [scenario]: declared.scenarioNeeds }
      )
      expect(Object.keys(needs.surfaces)).deep.equals(declared.surfaces)
      for (const surface of declared.surfaces) {
        const got = needs.surfaces[surface as keyof typeof needs.surfaces]!
        const watchers =
          surface === 'web-safari-ios' ? [SAFARI] : declared.roles
        const roles = watchers.map(([role, roleNeeds]) => ({
          role,
          needs: [
            ...(WATCHER_CLASS[surface] == null ? [] : [WATCHER_CLASS[surface]]),
            ...roleNeeds,
            ...(declared.scenarioNeeds ?? [])
          ],
          simulator: 'never'
        }))
        expect(got.devices, `${spec.id} on ${surface}`).deep.equals(roles)
        if (surface === 'web-chromium') {
          // Chrome plays the live cameras, device-less rows included, but for a plain row.
          expect(got.browser).deep.equals({
            role: 'browser',
            needs:
              declared.plain === true
                ? []
                : ['video', ...(declared.browserNeeds ?? [])],
            ...(declared.codecs == null ? {} : { codecs: declared.codecs }),
            placement: declared.plain === true ? 'droplet' : 'mac'
          })
        }
      }
    })
  }

  it("no longer names the TV's old app kind", function () {
    // Built, not quoted whole, so a search for the old kind finds nothing.
    const oldKind = ['teamstation', 'tv'].join('-')
    for (const file of files) {
      expect(loadSpec(file).apps, file).not.includes(oldKind)
    }
  })
})
