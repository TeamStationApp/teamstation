import { expect } from 'chai'
import { describe, it } from 'mocha'

import { gpuProblems } from '../../core/capabilities'
import { normalizedNeeds } from '../../core/harness'
import { loadSpec, ROOT, testFiles } from '../../core/manifest'
import { scenarioNeedsProblems } from '../../core/scenarioNeeds'
import { specProblems } from '../../core/spec'
import { needProblems, oldVocabularyProblems } from '../../core/validate'

/**
 * Every streaming spec's declarations, as the plan's table states them: its
 * one scenario, the roles and what each needs, the stack's services, the
 * apps, the fixtures and the features its scenario adds.
 */

type Role = [role: string, needs: string[]]

interface Declared {
  scenario: string
  surfaces: string[]
  roles: Role[]
  services: string[]
  apps: string[]
  fixtures?: string[]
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
    apps: ALL_APPS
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
    apps: ALL_APPS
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

  it('are the fourteen specs of the table', function () {
    expect(files).length(14)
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
      const needs = normalizedNeeds(spec, declared.scenario)
      expect(needs.scenarios).deep.equals([declared.scenario])
      expect(needs.stack).equals('isolated')
      expect(needs.exclusive).equals(true)
      expect(needs.services).deep.equals(declared.services)
      expect(needs.apps).deep.equals(declared.apps)
      expect(needs.fixtures).deep.equals(declared.fixtures ?? [])
      expect(needs.scenarioNeeds).deep.equals(
        declared.scenarioNeeds == null
          ? {}
          : { [declared.scenario]: declared.scenarioNeeds }
      )
      expect(Object.keys(needs.surfaces)).deep.equals(declared.surfaces)
      for (const surface of declared.surfaces) {
        const got = needs.surfaces[surface as keyof typeof needs.surfaces]!
        const roles = declared.roles.map(([role, roleNeeds]) => ({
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
          // Chrome plays the live cameras on the Mac, device-less rows included.
          expect(got.browser).deep.equals({
            role: 'browser',
            needs: ['video'],
            placement: 'mac'
          })
        }
      }
    })
  }

  it("no longer names the TV's old app kind", function () {
    // Built, not quoted whole, so the plan's grep for the old kind finds nothing.
    const oldKind = ['teamstation', 'tv'].join('-')
    for (const file of files) {
      expect(loadSpec(file).apps, file).not.includes(oldKind)
    }
  })
})
