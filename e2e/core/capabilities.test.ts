import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  browserNeedProblems,
  capabilityProblems,
  deviceNeedProblems,
  FLAT_FILES,
  gpuProblems,
  isCapability,
  placement,
  REAL_ONLY,
  simulatorFor
} from './capabilities'

describe('capabilities', function () {
  it('names an unknown capability on a role in the new vocabulary', function () {
    expect(
      deviceNeedProblems({
        role: 'coach',
        needs: ['ios-phone', 'jetpack'],
        hardware: 'none',
        simulator: 'never'
      })
    ).deep.equals(['role "coach": unknown capability "jetpack"'])
    expect(isCapability('keyboard-hardware')).equals(true)
    expect(isCapability('ios')).equals(false)
  })

  it("makes simulator: 'allowed' with camera a spec problem", function () {
    expect(
      deviceNeedProblems({
        role: 'cam',
        needs: ['ios-phone', 'camera'],
        hardware: 'none',
        simulator: 'allowed'
      })
    ).deep.equals([
      'role "cam": simulator: \'allowed\' with camera, which only a real device has'
    ])
  })

  it('names a role with no class or a bad simulator, and leaves an unconverted role alone', function () {
    expect(
      deviceNeedProblems({
        role: 'r',
        needs: ['gpu'],
        hardware: 'none',
        simulator: 'sometimes' as never
      })
    ).deep.equals([
      'role "r": simulator is allowed or never, not "sometimes"',
      'role "r": names no device class'
    ])
    expect(
      deviceNeedProblems({ role: 'r', needs: ['ios'], hardware: 'required' })
    ).deep.equals([])
  })

  it("treats a role without simulator as 'never', and camera, push or gpu as 'never' always", function () {
    expect(
      simulatorFor({ role: 'r', needs: ['ipad'], hardware: 'none' })
    ).equals('never')
    expect(
      simulatorFor({
        role: 'r',
        needs: ['ipad'],
        hardware: 'none',
        simulator: 'allowed'
      })
    ).equals('allowed')
    expect(
      simulatorFor({
        role: 'r',
        needs: ['ipad', 'push'],
        hardware: 'none',
        simulator: 'allowed'
      })
    ).equals('never')
  })

  it('knows bench-webcam as a feature only a real device in the webcam view has', function () {
    expect(isCapability('bench-webcam')).equals(true)
    const need = {
      role: 'scorer',
      needs: ['ipad', 'bench-webcam'],
      hardware: 'none' as const,
      simulator: 'allowed' as const
    }
    expect(simulatorFor(need)).equals('never')
    expect(deviceNeedProblems(need)).deep.equals([
      'role "scorer": simulator: \'allowed\' with bench-webcam, which only a real device has'
    ])
    expect(
      deviceNeedProblems({ ...need, simulator: 'never' as const })
    ).deep.equals([])
  })

  it('knows network-shaping, which only a phone has, and appearance, which a simulator has too', function () {
    expect(isCapability('network-shaping')).equals(true)
    expect(isCapability('appearance')).equals(true)
    expect(REAL_ONLY).to.include('network-shaping')
    expect(REAL_ONLY).not.to.include('appearance')
    const shaped = {
      role: 'coach',
      needs: ['ios-phone', 'network-shaping'],
      simulator: 'never' as const
    }
    const appearance = {
      role: 'coach',
      needs: ['ios-phone', 'appearance'],
      simulator: 'allowed' as const
    }
    expect(deviceNeedProblems(shaped)).deep.equals([])
    expect(deviceNeedProblems(appearance)).deep.equals([])
    expect(simulatorFor(appearance)).equals('allowed')
    expect(simulatorFor({ ...shaped, simulator: 'allowed' })).equals('never')
    expect(deviceNeedProblems({ ...shaped, simulator: 'allowed' })).deep.equals(
      [
        'role "coach": simulator: \'allowed\' with network-shaping, which only a real device has'
      ]
    )
  })

  it('knows apple-music as a feature only a real phone has', function () {
    expect(isCapability('apple-music')).equals(true)
    expect(REAL_ONLY).to.include('apple-music')
    const need = {
      role: 'device',
      needs: ['ios-phone', 'apple-music'],
      simulator: 'allowed' as const
    }
    expect(simulatorFor(need)).equals('never')
    expect(deviceNeedProblems(need)).deep.equals([
      'role "device": simulator: \'allowed\' with apple-music, which only a real device has'
    ])
    expect(
      deviceNeedProblems({ ...need, simulator: 'never' as const })
    ).deep.equals([])
  })

  it('knows tv-picture and memory-profiling as features only a real device has', function () {
    for (const feature of ['tv-picture', 'memory-profiling']) {
      expect(isCapability(feature), feature).equals(true)
      expect(REAL_ONLY).to.include(feature)
      const need = {
        role: 'tv',
        needs: ['apple-tv', feature],
        simulator: 'allowed' as const
      }
      expect(simulatorFor(need)).equals('never')
      expect(deviceNeedProblems(need)).deep.equals([
        `role "tv": simulator: 'allowed' with ${feature}, which only a real device has`
      ])
      expect(
        deviceNeedProblems({ ...need, simulator: 'never' as const })
      ).deep.equals([])
    }
    // Safari and the TV's NDI output are not words a spec declares.
    expect(isCapability('safari')).equals(false)
    expect(isCapability('ndi-output')).equals(false)
  })

  it('places a browser with video or gpu on the Mac, and one with neither on a droplet', function () {
    expect(placement({ role: 'b', needs: ['video'], codecs: ['hevc'] })).equals(
      'mac'
    )
    expect(placement({ role: 'b', needs: ['gpu'] })).equals('mac')
    expect(placement({ role: 'b', needs: [] })).equals('droplet')
    expect(placement(undefined)).equals('droplet')
  })

  it('takes network-log as a browser feature', function () {
    expect(
      browserNeedProblems({ role: 'b', needs: ['gpu', 'network-log'] })
    ).deep.equals([])
  })

  it('names an unknown browser feature, codecs without video, and a browser on a phone surface', function () {
    expect(
      browserNeedProblems({ role: 'b', needs: ['webgl'], codecs: ['hevc'] })
    ).deep.equals([
      'browser "b": unknown browser feature "webgl"',
      'browser "b": codecs without video'
    ])
    expect(
      capabilityProblems({
        surfaces: {
          'ios-app': {
            devices: [
              {
                role: 'r',
                needs: ['ios-phone', 'laser'],
                hardware: 'none',
                simulator: 'never'
              }
            ],
            browser: { role: 'b', needs: ['video'] }
          }
        }
      })
    ).deep.equals([
      'ios-app: role "r": unknown capability "laser"',
      'ios-app: a browser need is for a web surface'
    ])
  })

  it('reports a spec covering the scoring, replay or field screens without gpu', function () {
    const surfaces = {
      'ios-app': {
        devices: [
          { role: 'scorer', needs: ['ipad'], hardware: 'required' as const }
        ]
      },
      'web-chromium': { devices: [], browser: { role: 'b', needs: [] } }
    }
    for (const covers of [
      ['src/app/scoring/**'],
      ['src/app/replay/ReplayScreen.tsx'],
      ['src/app/field/**'],
      ['src/app/**']
    ]) {
      expect(gpuProblems({ covers, surfaces })).deep.equals([
        'ios-app: role "scorer" covers a 3D screen without gpu',
        'web-chromium: the browser covers a 3D screen without gpu'
      ])
    }
    expect(
      gpuProblems({
        covers: ['src/app/scoring/**'],
        surfaces: {
          'ios-app': {
            devices: [
              { role: 'scorer', needs: ['ipad', 'gpu'], hardware: 'required' }
            ]
          },
          'web-chromium': {
            devices: [],
            browser: { role: 'b', needs: ['gpu'] }
          }
        }
      })
    ).deep.equals([])
    expect(gpuProblems({ covers: ['src/app/chat/**'], surfaces })).deep.equals(
      []
    )
    // The shared drag engine is flat, unless a 3D screen is covered with it.
    expect(gpuProblems({ covers: [...FLAT_FILES], surfaces })).deep.equals([])
    for (const glob of [
      'src/app/scoring/ScoringScreen.tsx',
      'src/app/scoring/RosterDrag*.tsx'
    ]) {
      expect(
        gpuProblems({ covers: [...FLAT_FILES, glob], surfaces })
      ).deep.equals([
        'ios-app: role "scorer" covers a 3D screen without gpu',
        'web-chromium: the browser covers a 3D screen without gpu'
      ])
    }
    // A phone's own browser draws on the phone: the role's gpu covers it.
    expect(
      gpuProblems({
        covers: ['src/app/scoring/**'],
        surfaces: {
          'web-safari-ios': {
            devices: [
              { role: 'p', needs: ['ios-phone', 'gpu'], simulator: 'never' }
            ]
          },
          'web-chrome-android': {
            devices: [
              { role: 'p', needs: ['android-phone'], simulator: 'never' }
            ]
          }
        }
      })
    ).deep.equals([
      'web-chrome-android: role "p" covers a 3D screen without gpu'
    ])
  })
})
