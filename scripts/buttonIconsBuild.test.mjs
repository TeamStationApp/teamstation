import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'

import {
  buildPlan,
  ICON_FIXTURE_APP,
  parseArgs,
  USAGE
} from './buttonIconsBuild.mjs'

const DIR = '/tmp/icon-fixture'
const env = { TS_ICON_FIXTURE_DIR: DIR }
const GALLERY = 'src/test/buttonIcons.gallery.native.tsx'
const PRINCIPAL = 'src/test/buttonIcons.native.tsx'

/** The simulator build the base script ran, for either fixture. */
const simulatorArgs = [
  '-workspace',
  'ios/TeamStation.xcworkspace',
  '-scheme',
  'TeamStation',
  '-configuration',
  'Release',
  '-sdk',
  'iphonesimulator',
  '-destination',
  'generic/platform=iOS Simulator',
  '-derivedDataPath',
  resolve(DIR),
  'CODE_SIGNING_ALLOWED=NO',
  'build'
]
const relabel = [
  '-c',
  'Set :CFBundleIdentifier app.teamstation.app.icons',
  '-c',
  'Set :CFBundleDisplayName Icon Fixture'
]
const simulatorApp = resolve(
  DIR,
  'Build/Products/Release-iphonesimulator/TeamStation.app'
)

describe('the button-icon fixture builds', () => {
  for (const [kind, entry] of [
    ['gallery', GALLERY],
    ['principal', PRINCIPAL]
  ]) {
    it(`builds ios ${kind} as the base did: a simulator app, relabelled`, () => {
      const plan = buildPlan({ platform: 'ios', kind, env })
      assert.equal(plan.command, 'xcodebuild')
      assert.deepEqual(plan.args, simulatorArgs)
      assert.equal(plan.cwd, '.')
      assert.equal(plan.env.ENTRY_FILE, entry)
      assert.equal(plan.env.TS_ICON_FIXTURE_DIR, DIR)
      assert.equal(plan.plist, resolve(simulatorApp, 'Info.plist'))
      assert.deepEqual(plan.relabel, relabel)
      assert.deepEqual(plan.after, [])
      assert.equal(plan.output, simulatorApp)
    })

    it(`builds android ${kind} as the base did: the iconFixture APK, copied out`, () => {
      const plan = buildPlan({ platform: 'android', kind, env, arch: 'x64' })
      assert.equal(plan.command, './gradlew')
      assert.deepEqual(plan.args, [
        '-I',
        '../scripts/button-icons-fixture.gradle',
        'app:assembleIconFixture',
        '-PreactNativeArchitectures=x86_64'
      ])
      assert.equal(plan.cwd, 'android')
      assert.equal(plan.env.ENTRY_FILE, entry)
      assert.equal(plan.abi, 'x86_64')
      assert.equal(plan.plist, undefined)
      const output = resolve(DIR, 'app-iconFixture.apk')
      assert.deepEqual(plan.after, [
        { command: 'mkdir', args: ['-p', resolve(DIR)] },
        {
          command: 'cp',
          args: [
            'android/app/build/outputs/apk/iconFixture/app-iconFixture.apk',
            output
          ]
        }
      ])
      assert.equal(plan.output, output)
    })
  }

  it('takes the host ABI, or the one named, for Android', () => {
    assert.equal(buildPlan({ platform: 'android', env }).abi, 'arm64-v8a')
    const named = buildPlan({
      platform: 'android',
      env: { ...env, TS_ICON_ANDROID_ABI: 'arm64-v8a' },
      arch: 'x64'
    })
    assert.equal(named.abi, 'arm64-v8a')
    assert.equal(named.args.at(-1), '-PreactNativeArchitectures=arm64-v8a')
    assert.throws(
      () =>
        buildPlan({
          platform: 'android',
          env: { ...env, TS_ICON_ANDROID_ABI: 'armeabi-v7a' }
        }),
      /TS_ICON_ANDROID_ABI must be arm64-v8a or x86_64/
    )
  })

  it('builds ios principal device as an unsigned .ipa of the fixture app id', () => {
    const plan = buildPlan({
      platform: 'ios',
      kind: 'principal',
      target: 'device',
      env: {
        ...env,
        TS_ICON_VERSION: '1.4.0',
        TS_ICON_BUILD_NUMBER: '26120801'
      }
    })
    const app = resolve(DIR, 'Build/Products/Release-iphoneos/TeamStation.app')
    assert.equal(plan.command, 'xcodebuild')
    assert.deepEqual(plan.args, [
      '-workspace',
      'ios/TeamStation.xcworkspace',
      '-scheme',
      'TeamStation',
      '-configuration',
      'Release',
      '-sdk',
      'iphoneos',
      '-destination',
      'generic/platform=iOS',
      '-derivedDataPath',
      resolve(DIR),
      'CODE_SIGNING_ALLOWED=NO',
      `TS_APP_BUNDLE_ID=${ICON_FIXTURE_APP}`,
      'MARKETING_VERSION=1.4.0',
      'CURRENT_PROJECT_VERSION=26120801',
      'build'
    ])
    assert.equal(plan.env.ENTRY_FILE, PRINCIPAL)
    assert.equal(plan.plist, resolve(app, 'Info.plist'))
    assert.deepEqual(plan.relabel, relabel)
    const output = resolve(DIR, 'IconFixture.ipa')
    assert.deepEqual(plan.after, [
      {
        command: 'ditto',
        args: [app, resolve(DIR, 'ipa/Payload/TeamStation.app')]
      },
      {
        command: 'ditto',
        args: ['-c', '-k', '--keepParent', resolve(DIR, 'ipa/Payload'), output]
      }
    ])
    assert.equal(plan.output, output)
  })

  it('numbers a simulator build only when the environment names a version and number', () => {
    const plan = buildPlan({
      platform: 'ios',
      kind: 'principal',
      env: { ...env, TS_ICON_BUILD_NUMBER: '26120801' }
    })
    assert.deepEqual(plan.args.slice(-2), [
      'CURRENT_PROJECT_VERSION=26120801',
      'build'
    ])
  })

  it('refuses a bad platform, kind or target with the usage line, and a missing directory', () => {
    for (const argv of [
      [],
      ['windows'],
      ['ios', 'everything'],
      ['ios', 'principal', 'watch'],
      ['android', 'principal', 'device'],
      ['ios', 'principal', 'device', 'extra']
    ])
      assert.throws(() => parseArgs(argv), { message: USAGE })
    assert.throws(
      () =>
        buildPlan({ platform: 'ios', kind: 'gallery', target: 'phone', env }),
      { message: USAGE }
    )
    assert.throws(
      () => buildPlan({ platform: 'ios', kind: 'gallery', env: {} }),
      /Supply TS_ICON_FIXTURE_DIR for build output/
    )
    assert.deepEqual(parseArgs(['ios']), {
      platform: 'ios',
      kind: 'gallery',
      target: 'simulator'
    })
    assert.deepEqual(parseArgs(['ios', 'principal', 'device']), {
      platform: 'ios',
      kind: 'principal',
      target: 'device'
    })
  })
})
