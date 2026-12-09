// What scripts/build-button-icons-native.mjs runs, worked out without
// running anything: its argument parsing, and for each platform, fixture and
// target the build command, its arguments and directory, the Info.plist it
// relabels, and the file it leaves.
import { resolve } from 'node:path'

/** The app id every fixture app is published and installed as. */
export const ICON_FIXTURE_APP = 'app.teamstation.app.icons'
/** The name a fixture app shows under its icon. */
export const ICON_FIXTURE_NAME = 'Icon Fixture'
/** The Android ABIs a fixture APK may be built for. */
export const ANDROID_ABIS = ['arm64-v8a', 'x86_64']

export const USAGE =
  'Usage: node scripts/build-button-icons-native.mjs ios|android gallery|principal [simulator|device]'

const ENTRIES = {
  gallery: 'src/test/buttonIcons.gallery.native.tsx',
  principal: 'src/test/buttonIcons.native.tsx'
}

/**
 * The command line's platform, fixture kind and target: `simulator` (an
 * iOS simulator app; the default) or `device` (an iOS device app packaged
 * as an unsigned .ipa, which the Mason icon-fixture workflow signs with its
 * ad hoc profile). Throws the usage line for anything else.
 */
export function parseArgs(argv) {
  const [platform, kind = 'gallery', target = 'simulator', ...rest] = argv
  if (
    !['ios', 'android'].includes(platform) ||
    !Object.hasOwn(ENTRIES, kind) ||
    !['simulator', 'device'].includes(target) ||
    rest.length > 0 ||
    (platform === 'android' && target === 'device')
  )
    throw new Error(USAGE)
  return { platform, kind, target }
}

/** The xcodebuild settings that number the build, when the environment names them. */
function versionSettings(env) {
  return [
    ...(env.TS_ICON_VERSION
      ? [`MARKETING_VERSION=${env.TS_ICON_VERSION}`]
      : []),
    ...(env.TS_ICON_BUILD_NUMBER
      ? [`CURRENT_PROJECT_VERSION=${env.TS_ICON_BUILD_NUMBER}`]
      : [])
  ]
}

/**
 * The build of one fixture app, as `{ command, args, cwd, env, plist,
 * relabel, after, output }`: spawn `command` with `args` in `cwd` and
 * `env`; then, on iOS, run PlistBuddy with `relabel` on `plist`; then each
 * of `after` in order; `output` is the app, the .ipa or the APK it leaves.
 * `env` is the caller's (TS_ICON_FIXTURE_DIR the output directory; the
 * optional TS_ICON_ANDROID_ABI, TS_ICON_VERSION and TS_ICON_BUILD_NUMBER),
 * `arch` the host's (`process.arch`), which picks the default Android ABI.
 */
export function buildPlan({
  platform,
  kind = 'gallery',
  target = 'simulator',
  env = {},
  arch = 'arm64'
}) {
  parseArgs([platform, kind, target])
  const directory = env.TS_ICON_FIXTURE_DIR
  if (!directory) throw new Error('Supply TS_ICON_FIXTURE_DIR for build output')
  const spawnEnv = { ...env, ENTRY_FILE: ENTRIES[kind] }
  if (platform === 'android') {
    const abi =
      env.TS_ICON_ANDROID_ABI ?? (arch === 'arm64' ? 'arm64-v8a' : 'x86_64')
    if (!ANDROID_ABIS.includes(abi))
      throw new Error('TS_ICON_ANDROID_ABI must be arm64-v8a or x86_64')
    const output = resolve(directory, 'app-iconFixture.apk')
    return {
      command: './gradlew',
      args: [
        '-I',
        '../scripts/button-icons-fixture.gradle',
        'app:assembleIconFixture',
        `-PreactNativeArchitectures=${abi}`
      ],
      cwd: 'android',
      env: spawnEnv,
      abi,
      plist: undefined,
      relabel: [],
      after: [
        { command: 'mkdir', args: ['-p', resolve(directory)] },
        {
          command: 'cp',
          args: [
            'android/app/build/outputs/apk/iconFixture/app-iconFixture.apk',
            output
          ]
        }
      ],
      output
    }
  }
  const device = target === 'device'
  const products = resolve(
    directory,
    `Build/Products/Release-${device ? 'iphoneos' : 'iphonesimulator'}`
  )
  const app = resolve(products, 'TeamStation.app')
  const relabel = [
    '-c',
    `Set :CFBundleIdentifier ${ICON_FIXTURE_APP}`,
    '-c',
    `Set :CFBundleDisplayName ${ICON_FIXTURE_NAME}`
  ]
  if (!device)
    return {
      command: 'xcodebuild',
      args: [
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
        resolve(directory),
        'CODE_SIGNING_ALLOWED=NO',
        ...versionSettings(env),
        'build'
      ],
      cwd: '.',
      env: spawnEnv,
      plist: resolve(app, 'Info.plist'),
      relabel,
      after: [],
      output: app
    }
  // A device app, unsigned: TS_APP_BUNDLE_ID names the app and its
  // notification extension (`<app>.notifications`), as the ad hoc profile
  // that signs it expects. Packaged as an .ipa (Payload/TeamStation.app).
  const staging = resolve(directory, 'ipa')
  const output = resolve(directory, 'IconFixture.ipa')
  return {
    command: 'xcodebuild',
    args: [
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
      resolve(directory),
      'CODE_SIGNING_ALLOWED=NO',
      `TS_APP_BUNDLE_ID=${ICON_FIXTURE_APP}`,
      ...versionSettings(env),
      'build'
    ],
    cwd: '.',
    env: spawnEnv,
    plist: resolve(app, 'Info.plist'),
    relabel,
    after: [
      {
        command: 'ditto',
        args: [app, resolve(staging, 'Payload/TeamStation.app')]
      },
      {
        command: 'ditto',
        args: ['-c', '-k', '--keepParent', resolve(staging, 'Payload'), output]
      }
    ],
    output
  }
}
