import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { buildManifest } from './manifest'
import {
  ownSurfacesProblems,
  scenarioFeatures,
  scenarioNeedsProblems,
  scenarioSurfaces
} from './scenarioNeeds'
import type { E2eSpec } from './spec'

const noop = async (): Promise<void> => undefined

/** Two scenarios on a phone surface and a web surface with a phone and a browser. */
function spec(
  scenarioNeeds?: Record<string, string[]>
): Pick<E2eSpec, 'surfaces' | 'scenarios' | 'scenarioNeeds'> {
  return {
    surfaces: {
      'ios-app': {
        devices: [
          { role: 'coach', needs: ['ios-phone'], simulator: 'allowed' },
          { role: 'parent', needs: ['ios-phone', 'gpu'], simulator: 'never' }
        ]
      },
      'web-safari-ios': {
        devices: [{ role: 'fan', needs: ['ios-phone'] }],
        browser: { role: 'browser', needs: ['video'], codecs: ['hevc'] }
      }
    },
    scenarios: { shaped: noop, plain: noop },
    ...(scenarioNeeds == null ? {} : { scenarioNeeds })
  }
}

describe('scenarioNeeds', function () {
  it('finds no problem in a valid map, or in a spec without one', function () {
    expect(scenarioNeedsProblems(spec())).deep.equals([])
    expect(
      scenarioNeedsProblems(
        spec({ shaped: ['network-shaping'], plain: ['appearance'] })
      )
    ).deep.equals([])
  })

  it('names an unknown scenario, a device class, an unknown word and an empty list', function () {
    expect(
      scenarioNeedsProblems(
        spec({
          missing: ['network-shaping'],
          shaped: ['ios-phone', 'jetpack'],
          plain: []
        })
      )
    ).deep.equals([
      'scenarioNeeds: "missing" names no scenario',
      'scenarioNeeds "shaped": "ios-phone" is a device class, not a feature',
      'scenarioNeeds "shaped": unknown feature "jetpack"',
      'scenarioNeeds "plain": lists no feature'
    ])
  })

  it('names scenario needs on a spec with no device role', function () {
    expect(
      scenarioNeedsProblems({
        surfaces: {
          'web-chromium': {
            devices: [],
            browser: { role: 'browser', needs: [] }
          }
        },
        scenarios: { go: noop },
        scenarioNeeds: { go: ['appearance'] }
      })
    ).deep.equals(['scenarioNeeds: the spec has no device role to add them to'])
    // A key on no scenario at all is named as such too.
    expect(
      scenarioNeedsProblems({
        surfaces: { 'ios-app': { devices: [{ role: 'r', needs: ['ipad'] }] } },
        scenarioNeeds: { go: ['appearance'] }
      })
    ).deep.equals(['scenarioNeeds: "go" names no scenario'])
  })

  it('answers the declared features of a scenario, and none for another or an inherited key', function () {
    const given = spec({ shaped: ['network-shaping', 'appearance'] })
    expect(scenarioFeatures(given, 'shaped')).deep.equals([
      'network-shaping',
      'appearance'
    ])
    expect(scenarioFeatures(given, 'plain')).deep.equals([])
    expect(scenarioFeatures(given, 'constructor')).deep.equals([])
    expect(scenarioFeatures(spec(), 'shaped')).deep.equals([])
  })

  it('adds the features to every role on every surface, once each, and leaves browsers alone', function () {
    const given = spec({ shaped: ['gpu', 'appearance', 'appearance'] })
    expect(scenarioSurfaces(given, 'shaped')).deep.equals({
      'ios-app': {
        devices: [
          {
            role: 'coach',
            needs: ['ios-phone', 'gpu', 'appearance'],
            simulator: 'never'
          },
          {
            role: 'parent',
            needs: ['ios-phone', 'gpu', 'appearance'],
            simulator: 'never'
          }
        ]
      },
      'web-safari-ios': {
        devices: [
          {
            role: 'fan',
            needs: ['ios-phone', 'gpu', 'appearance'],
            simulator: 'never'
          }
        ],
        browser: { role: 'browser', needs: ['video'], codecs: ['hevc'] }
      }
    })
    // The spec's own roles are not changed.
    expect(given.surfaces['ios-app']?.devices[0].needs).deep.equals([
      'ios-phone'
    ])
  })

  it("makes a role never use a simulator with network-shaping, and keeps 'allowed' with appearance", function () {
    const shaped = scenarioSurfaces(
      spec({ shaped: ['network-shaping'] }),
      'shaped'
    )
    expect(shaped['ios-app']?.devices[0]).deep.equals({
      role: 'coach',
      needs: ['ios-phone', 'network-shaping'],
      simulator: 'never'
    })
    const appearance = scenarioSurfaces(
      spec({ shaped: ['appearance'] }),
      'shaped'
    )
    expect(appearance['ios-app']?.devices[0]).deep.equals({
      role: 'coach',
      needs: ['ios-phone', 'appearance'],
      simulator: 'allowed'
    })
    // A role that never said simulator does not gain one for appearance.
    expect(appearance['web-safari-ios']?.devices[0]).deep.equals({
      role: 'fan',
      needs: ['ios-phone', 'appearance']
    })
  })

  it("leaves another scenario's roles, and a scenario with no entry, as the spec has them", function () {
    const given = spec({ shaped: ['network-shaping'] })
    expect(scenarioSurfaces(given, 'plain')).equals(given.surfaces)
    expect(scenarioSurfaces(spec(), 'shaped')).deep.equals(spec().surfaces)
  })

  it('folds a scenario’s needs into its manifest row and drops the map from every row', function () {
    const root = mkdtempSync(join(tmpdir(), 'scenario-needs-'))
    try {
      mkdirSync(join(root, 'e2e', 'tests', 'a', 'b'), { recursive: true })
      writeFileSync(
        join(root, 'e2e', 'tests', 'a', 'b', 'c.e2e.ts'),
        `export default {
  id: 'a/b/c',
  title: 'A spec that shapes one scenario',
  kind: 'e2e',
  covers: ['src/app'],
  stack: 'isolated',
  fixtures: [],
  exclusive: false,
  surfaces: {
    'android-app': {
      devices: [{ role: 'coach', needs: ['android-phone'], simulator: 'allowed' }]
    }
  },
  services: [],
  apps: ['teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 2,
  guards: [],
  faults: [],
  manual: false,
  scenarios: { shaped: async () => undefined, plain: async () => undefined },
  scenarioNeeds: { shaped: ['network-shaping'] }
}
`
      )
      const rows = buildManifest(root).scenarios
      expect(rows.map(row => row.id)).deep.equals([
        'a/b/c#plain',
        'a/b/c#shaped'
      ])
      const [plain, shaped] = rows
      expect(plain.surfaces).deep.equals({
        'android-app': {
          devices: [
            { role: 'coach', needs: ['android-phone'], simulator: 'allowed' }
          ]
        }
      })
      expect(shaped.surfaces).deep.equals({
        'android-app': {
          devices: [
            {
              role: 'coach',
              needs: ['android-phone', 'network-shaping'],
              simulator: 'never'
            }
          ]
        }
      })
      for (const row of rows) {
        expect(Object.keys(row)).not.to.include('scenarioNeeds')
        // A row keeps its key order: surfaces stays between exclusive and services.
        const keys = Object.keys(row)
        expect(keys.indexOf('surfaces')).equals(keys.indexOf('exclusive') + 1)
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  describe('ownSurfaces', function () {
    const own = {
      shaped: {
        'ios-app': {
          devices: [
            {
              role: 'parent',
              needs: ['ios-phone'],
              simulator: 'never' as const
            }
          ]
        }
      },
      plain: {
        'web-safari-ios': {
          devices: [],
          browser: { role: 'browser', needs: ['video'] }
        }
      }
    }

    it('runs a scenario on its own surfaces in place of the spec’s, with its features', function () {
      const given = {
        ...spec({ shaped: ['network-shaping'] }),
        ownSurfaces: own
      }
      expect(scenarioSurfaces(given, 'shaped')).deep.equals({
        'ios-app': {
          devices: [
            {
              role: 'parent',
              needs: ['ios-phone', 'network-shaping'],
              simulator: 'never'
            }
          ]
        }
      })
      expect(scenarioSurfaces(given, 'plain')).equals(own.plain)
      // A scenario with no entry runs on the spec's surfaces.
      const some = { ...spec(), ownSurfaces: { shaped: own.shaped } }
      expect(scenarioSurfaces(some, 'plain')).equals(some.surfaces)
    })

    it('names an entry for no scenario, a surface that is none or not the spec’s, an empty entry and a bad need', function () {
      expect(ownSurfacesProblems(spec())).deep.equals([])
      expect(ownSurfacesProblems({ ...spec(), ownSurfaces: own })).deep.equals(
        []
      )
      // A surface no spec can have, as a mistyped spec would name it.
      const wrong: Record<string, Record<string, unknown>> = {
        typo: { 'web-chromium': { devices: [] } },
        shaped: {},
        plain: {
          'web-tv': { devices: [] },
          'ios-app': {
            devices: [{ role: 'x', needs: ['phone'], simulator: 'never' }]
          }
        }
      }
      expect(
        ownSurfacesProblems({ ...spec(), ownSurfaces: wrong })
      ).deep.equals([
        'ownSurfaces: "typo" names no scenario',
        'ownSurfaces "typo": "web-chromium" is not among the spec\'s surfaces',
        'ownSurfaces "shaped": lists no surface',
        'ownSurfaces "plain": unknown surface "web-tv"',
        ...ownSurfacesProblems({
          surfaces: {
            'ios-app': {
              devices: [{ role: 'x', needs: ['phone'], simulator: 'never' }]
            }
          },
          scenarios: { plain: noop },
          ownSurfaces: {
            plain: {
              'ios-app': {
                devices: [{ role: 'x', needs: ['phone'], simulator: 'never' }]
              }
            }
          }
        })
      ])
    })
  })
})

describe('scenarioOn', function () {
  const on = (
    scenarioOn: Record<string, string[]>,
    scenarioNeeds?: Record<string, string[]>
  ): Pick<E2eSpec, 'surfaces' | 'scenarios' | 'scenarioNeeds'> & {
    scenarioOn: Record<string, string[]>
  } => ({ ...spec(scenarioNeeds), scenarioOn })

  it('keeps a scenario to the surfaces it names, and leaves the others on every surface', function () {
    const given = on({ shaped: ['web-safari-ios'] })
    expect(
      Object.keys(scenarioSurfaces(given as E2eSpec, 'shaped'))
    ).deep.equals(['web-safari-ios'])
    expect(scenarioSurfaces(given as E2eSpec, 'plain')).equals(given.surfaces)
  })

  it('keeps a scenario with surfaces of its own to those it names', function () {
    const own = {
      'ios-app': {
        devices: [
          { role: 'parent', needs: ['ios-phone'], simulator: 'never' as const }
        ]
      },
      'web-safari-ios': {
        devices: [],
        browser: { role: 'browser', needs: ['video'] }
      }
    }
    const given = {
      ...on({ shaped: ['ios-app'] }),
      ownSurfaces: { shaped: own }
    }
    expect(scenarioSurfaces(given as unknown as E2eSpec, 'shaped')).deep.equals(
      { 'ios-app': own['ios-app'] }
    )
  })

  it("adds a scenario's features on the surfaces it keeps", function () {
    const given = on({ shaped: ['ios-app'] }, { shaped: ['appearance'] })
    const kept = scenarioSurfaces(given as E2eSpec, 'shaped')
    expect(Object.keys(kept)).deep.equals(['ios-app'])
    expect(kept['ios-app']?.devices[0].needs).deep.equals([
      'ios-phone',
      'appearance'
    ])
  })

  it('names an unknown scenario, an empty list and a surface the spec lacks', function () {
    expect(scenarioNeedsProblems(on({ shaped: ['ios-app'] }))).deep.equals([])
    expect(
      scenarioNeedsProblems(
        on({ gone: ['ios-app'], plain: [], shaped: ['android-app'] })
      )
    ).deep.equals([
      'scenarioOn: "gone" names no scenario',
      'scenarioOn "plain": lists no surface',
      `scenarioOn "shaped": "android-app" is not one of the spec's surfaces`
    ])
  })
})
