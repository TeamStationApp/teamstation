import { createHash, createSign, randomUUID } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import path from 'node:path'

import type { Setup, Stage, WorkflowBuilder } from '@mason/types'

// TeamStation for iOS on the Nomac pool and for Android on the DigitalOcean
// Linux pool. The iOS archive signs an ad hoc build with the master's Apple
// distribution certificate and publishes it, so a registered device can
// install it. A master build then re-signs that IPA with the App Store
// profile and uploads it to TestFlight. Other branches leave that stage
// skipped. The Android release APK is compiled on Linux, then signed on the
// node labelled android-signing with the release key, which this file reads
// from the project's Mason secrets, and published from there. A master
// production build also compiles a Play bundle, signs it there with the same
// key, saves it, and the play stage releases it to Google Play's closed
// testing track (alpha). One platform failing leaves the other running.
// Each Android compile, TeamStation's and TS Cameraman's, gives its build a
// fresh ProGuard UUID and uploads the R8 mapping to Sentry under it, so
// crash frames come back readable; the sign stage saves the mapping.
//
// The `seat` parameter picks the server the app talks to. A development seat
// N points the app at https://developN.teamstation.app, and a host name
// (`e2e-03.teamstation.app`, an end-to-end stack) at that host. Left at `production`,
// a master build keeps the app's own server, and every other branch points
// at https://develop.teamstation.app. Only a master build of production goes
// to TestFlight and to Google Play.
//
// `master` publishes `app.teamstation.app`. Any other branch, and any build
// aimed at a development seat, publishes `app.teamstation.develop` under the
// name TeamStation Develop, so it installs beside the stable app. The source
// tree keeps the stable id; the build rewrites it, the way Edge's develop
// build does.

export const STABLE_APP = 'app.teamstation.app'
/** A develop phone build's test-control scheme, beside `teamstation`: its server link. */
export const PHONE_DEVELOP_SCHEME = 'teamstation-develop'
/** A develop TV build's test-control scheme: its server link. */
export const TV_DEVELOP_SCHEME = 'teamstationtv-develop'
/** A host a build may be pointed at by name: one of teamstation.app's. */
export const SEAT_HOST = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.teamstation\.app$/
/** `production`, a development seat 1–8, or a host name. */
export const SEAT_PARAM = {
  type: 'string',
  pattern:
    '^(production|[1-8]|[a-z0-9-]+(\\.[a-z0-9-]+)*\\.teamstation\\.app)$',
  default: 'production'
} as const
export const TV_APP = 'app.teamstation.tv'
export const DEVELOP_APP = 'app.teamstation.develop'
export const DEVELOP_DISPLAY_NAME = 'TeamStation Develop'
export const DIRECTOR_APP = 'app.teamstation.director'
export const CAMERAMAN_APP = 'app.teamstation.cameraman'
export const DIRECTOR_DEVELOP_APP = 'app.teamstation.director-develop'
// A dot, not a hyphen: Android package names allow no hyphen, and Mason
// publishes an APK only under the app id that is its package.
export const CAMERAMAN_DEVELOP_APP = 'app.teamstation.cameraman.develop'
export const DIRECTOR_DEVELOP_NAME = 'Director Develop'
export const CAMERAMAN_DEVELOP_NAME = 'Cameraman Develop'
// The test control channel's URL schemes a develop build claims, so a flow's
// tsdirector:// or tscameraman:// link reaches the master build beside it.
export const DIRECTOR_DEVELOP_SCHEME = 'tsdirector-develop'
export const CAMERAMAN_DEVELOP_SCHEME = 'tscameraman-develop'
export const DISTRIBUTOR_APP = 'app.teamstation.distributor'
export const DISTRIBUTOR_DEVELOP_APP = 'app.teamstation.distributor-develop'
export const DISTRIBUTOR_NAME = 'TS Distributor'
export const DISTRIBUTOR_DEVELOP_NAME = 'Distributor Develop'
// The iOS app's Notification Service Extension, `<app id>.notifications`,
// signed with the app (ios/TeamStationNotifications).
export const NOTIFICATIONS_SUFFIX = '.notifications'
// Which entitlements the extension is signed with. Apple's notification
// filtering entitlement (TeamStationNotifications.filtering.entitlements)
// replaces this once it is granted, with the server's push.iosFiltering on.
export const NSE_ENTITLEMENTS = 'TeamStationNotifications.entitlements'
// The team of the field apps' Mason app records. The xcconfig carries it:
// -xcconfig overrides even Mason's own DEVELOPMENT_TEAM on the command line.
export const FIELD_TEAM = 'V4AK4X7A2V'
export const FIELD_VERSION = '1.0'
const DEVELOP_ORIGIN = 'https://develop.teamstation.app'
/** The production server's origin, the one a master production build uses. */
export const PRODUCTION_ORIGIN = 'https://app.teamstation.app'
/**
 * Where a non-production build reports its logs and crashes: the server it
 * talks to, which takes them in for its environment, never production's
 * collector. A routing DSN, not a secret: the key is a label and the project
 * names the app (101, TS, by default). Every non-production DSN is made here,
 * by Mason's phone builds and by `scripts/deploy`.
 */
export function serverLogDsn(apiOrigin: string, project = 101): string {
  return `https://develop@${new URL(apiOrigin).host}/${project}`
}
const CAMERAMAN_APK_DIR =
  'mobile/apps/tsCameramanAndroid/app/build/outputs/apk/release'
/**
 * The Sentry token that uploads R8 mappings. Only the two Android compile
 * stages declare it.
 */
export const SENTRY_TOKEN_SECRET = 'SENTRY_AUTH_TOKEN'
/**
 * Where each Android app's native crashes and JS errors go, and where its R8
 * mapping is uploaded. The Mason secret holds JSON, so the Sentry server's
 * name and layout stay out of this repository:
 * `{"url", "org", "apps": {<stable app id>: {"dsn", "project"}}}`. Each
 * develop app reports to its stable app's project; the environment tells
 * them apart. Only the two Android compile stages declare it. App logs keep
 * their own DSN (`serverLogDsn`).
 */
export const SENTRY_ANDROID_SECRET = 'SENTRY_ANDROID'

/** One Android app's crash DSN and the Sentry project its mapping goes to. */
export interface SentryAndroid {
  url: string
  org: string
  dsn: string
  project: string
}

/**
 * The stable app `app`'s entry in the `SENTRY_ANDROID_SECRET` secret. A
 * missing or malformed secret fails the stage without repeating its value,
 * on purpose: every Android build, master's production one included, ships
 * reporting its crashes, and a phone cannot be given a DSN after the fact.
 * A failed mapping upload only warns (`androidMapping`), because the saved
 * mapping can still be uploaded by hand.
 */
export function sentryAndroid(ctx: Stage, app: string): SentryAndroid {
  const fail = (what: string): never => {
    throw new Error(`The ${SENTRY_ANDROID_SECRET} secret ${what}`)
  }
  const text = ctx.secret(SENTRY_ANDROID_SECRET)
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return fail('is not JSON')
  }
  const config = parsed as {
    url?: unknown
    org?: unknown
    apps?: Record<string, { dsn?: unknown; project?: unknown } | undefined>
  }
  const entry = config?.apps?.[app]
  const https = (value: unknown): value is string => {
    try {
      return typeof value === 'string' && new URL(value).protocol === 'https:'
    } catch {
      return false
    }
  }
  // The apps' own rule for a public DSN, `https://<key>@<host>/<project>`:
  // `NativeSentryPrivacy.start` and `logEndpoint` start nothing on any other,
  // so a build carrying one would report nothing and say nothing.
  const dsn = (value: unknown): value is string => {
    try {
      if (typeof value !== 'string') return false
      const url = new URL(value)
      return (
        url.protocol === 'https:' &&
        url.hostname !== '' &&
        url.password === '' &&
        url.search === '' &&
        url.hash === '' &&
        /^[A-Za-z0-9_-]{1,64}$/.test(url.username) &&
        /^\/[0-9]{1,20}$/.test(url.pathname)
      )
    } catch {
      return false
    }
  }
  const slug = (value: unknown): value is string =>
    typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(value)
  const { url, org } = config ?? {}
  if (!https(url) || !slug(org)) return fail('names no Sentry url and org')
  if (!dsn(entry?.dsn))
    return fail(
      `has no dsn for ${app} with a public key and a numeric project path`
    )
  if (!slug(entry?.project)) return fail(`names no project for ${app}`)
  return { url, org, dsn: entry.dsn, project: entry.project }
}

/**
 * Where a release build's ProGuard UUID file is written, under the workspace
 * and outside the source tree: Gradle adds the directory to the app's assets
 * only when `TS_SENTRY_DEBUG_META_DIR` names it, so no later build from the
 * same checkout packs a stale UUID.
 */
const DEBUG_META_ROOT = '.mason-tools/sentry-debug-meta'
/**
 * Where the mapping is copied before it is uploaded, so a later Gradle run in
 * the same stage can rewrite R8's output while the upload still reads.
 */
const MAPPING_UPLOAD_ROOT = '.mason-tools/sentry-mapping'
/** The file the Sentry Android SDK reads the ProGuard UUID from, in the assets. */
const PROGUARD_UUID_FILE = 'sentry-debug-meta.properties'
const R8_MAPPING = 'build/outputs/mapping/release/mapping.txt'
const ANDROID_MAPPING = `android/app/${R8_MAPPING}`
const CAMERAMAN_MAPPING = `mobile/apps/tsCameramanAndroid/app/${R8_MAPPING}`
/** The lockfile entry of the Linux sentry-cli Cameraman's stage downloads. */
const SENTRY_CLI_LINUX = 'node_modules/@sentry/cli-linux-x64'
const IOS = { type: 'nomac', os: 'macos', arch: 'arm64' } as const
// Nomac ships one Xcode and cannot install another. 27.0, 27.1, and 27.2
// all place; the node uses the newest of those it has.
const NOMAC_XCODE = '>=27.0 <27.3'
const ANDROID = { type: 'do-linux', os: 'linux', arch: 'x64' } as const
const SIGN = {
  type: 'macos-arm64',
  os: 'macos',
  arch: 'arm64',
  labels: ['android-signing']
} as const
const APPLE = { type: 'macos-arm64', os: 'macos', arch: 'arm64' } as const
// The external TestFlight group, which App Store Connect fills by hand.
const TESTFLIGHT_GROUP = 'TeamStation testers'
// The same shape ctx.apple.archive and ctx.apple.resign accept.
const versionPattern = /^[0-9]+(\.[0-9]+){0,2}$/

/** A master run, or one that names no branch, which stands in for master. */
export function isMasterBranch(branch: string | undefined): boolean {
  return branch == null || branch === '' || branch === 'master'
}

/**
 * Replaces `from` with `to` in a file below root. A file that already has
 * `to` and no `from` was rewritten before and is left alone.
 */
function rewriteOnce(
  root: string,
  file: string,
  from: string,
  to: string
): void {
  const full = path.join(root, file)
  let text: string
  try {
    text = readFileSync(full, 'utf8')
  } catch {
    throw new Error(`${file} is missing ${from}`)
  }
  // Done already: also where what it writes keeps what it found, as an
  // added scheme does.
  if (text.includes(to)) return
  if (!text.includes(from)) throw new Error(`${file} is missing ${from}`)
  writeFileSync(full, text.replaceAll(from, to))
}

/** Every bundle an app's archive signs: the app and its notification extension. */
export function bundleIdsOf(app: string): string[] {
  return [app, `${app}${NOTIFICATIONS_SUFFIX}`]
}

/** Which app id this run publishes. Master stays stable; every other branch and every seat does not. */
export function appIdOf(
  input: { branch?: string; seat?: string } = {}
): string {
  const seat =
    input.seat == null || input.seat === '' ? 'production' : input.seat
  if (!isMasterBranch(input.branch) || seat !== 'production') return DEVELOP_APP
  return STABLE_APP
}

function developRoot(ctx: { workspace?: string }): string {
  const root = ctx.workspace
  if (root == null || root === '') {
    throw new Error('A develop build needs its workspace to set the app id')
  }
  return root
}

function runApp(ctx: {
  run?: { branch?: string; params?: { seat?: unknown } }
}): string {
  const seat = ctx.run?.params?.seat
  return appIdOf({
    branch: ctx.run?.branch,
    seat: typeof seat === 'string' ? seat : undefined
  })
}

/**
 * Rewrites the checked-in stable id to the develop app. A second call finds
 * the develop id already written and leaves the tree alone. A stable build
 * does not call this.
 */
export function applyDevelopIdentity(root: string): void {
  const rewrite = (file: string, from: string, to: string): void => {
    rewriteOnce(root, file, from, to)
  }
  rewrite(
    'android/app/build.gradle',
    'applicationId "app.teamstation.app"',
    `applicationId "${DEVELOP_APP}"`
  )
  rewrite(
    'android/app/src/main/res/values/strings.xml',
    '<string name="app_name">TeamStation</string>',
    `<string name="app_name">${DEVELOP_DISPLAY_NAME}</string>`
  )
  // The project's one bundle id, which the app, its extension and its tests
  // are named from.
  rewrite(
    'ios/TeamStation.xcodeproj/project.pbxproj',
    'TS_APP_BUNDLE_ID = app.teamstation.app;',
    `TS_APP_BUNDLE_ID = ${DEVELOP_APP};`
  )
  rewrite(
    'ios/TeamStation.xcodeproj/project.pbxproj',
    'PRODUCT_NAME = TeamStation;',
    `PRODUCT_NAME = "${DEVELOP_DISPLAY_NAME}";`
  )
  rewrite(
    'ios/TeamStation/Info.plist',
    '<key>CFBundleDisplayName</key>\n\t<string>TeamStation</string>',
    `<key>CFBundleDisplayName</key>\n\t<string>${DEVELOP_DISPLAY_NAME}</string>`
  )
  rewrite(
    'ios/TeamStation/Info.plist',
    '<key>CFBundleURLName</key>\n\t\t\t<string>app.teamstation.app</string>',
    `<key>CFBundleURLName</key>\n\t\t\t<string>${DEVELOP_APP}</string>`
  )
  // The test-control scheme a develop build alone claims: its server link.
  rewrite(
    'ios/TeamStation/Info.plist',
    '\t\t\t\t<string>teamstation</string>\n\t\t\t</array>',
    `\t\t\t\t<string>teamstation</string>\n\t\t\t\t<string>${PHONE_DEVELOP_SCHEME}</string>\n\t\t\t</array>`
  )
  rewrite(
    'android/app/src/main/AndroidManifest.xml',
    '            <data android:scheme="teamstation" />\n',
    `            <data android:scheme="teamstation" />\n            <data android:scheme="${PHONE_DEVELOP_SCHEME}" />\n`
  )
}

/** A develop TV build claims its test-control scheme, for its server link. */
export function applyTvDevelopScheme(root: string): void {
  rewriteOnce(
    root,
    'appletv/ios/TeamStationTV/Info.plist',
    '\t<key>TVAppOrigin</key>\n',
    `\t<key>CFBundleURLTypes</key>\n\t<array>\n\t\t<dict>\n\t\t\t<key>CFBundleURLSchemes</key>\n\t\t\t<array>\n\t\t\t\t<string>${TV_DEVELOP_SCHEME}</string>\n\t\t\t</array>\n\t\t</dict>\n\t</array>\n\t<key>TVAppOrigin</key>\n`
  )
}

export function setup(m: Setup): void {
  m.apiVersion(1)
  const app = appIdOf({
    branch: m.branch,
    seat: typeof m.params?.seat === 'string' ? m.params.seat : undefined
  })
  m.buildNumber(app, { format: 'YYMMDDCC', timeZone: 'America/Los_Angeles' })
  m.workflow(
    'build',
    {
      params: {
        seat: SEAT_PARAM
      }
    },
    w => {
      buildStages(w, app)
    }
  )
  m.buildNumber(TV_APP, { format: 'YYMMDDCC', timeZone: 'America/Los_Angeles' })
  // Explicit request-only triggers exclude this workflow from branch polling.
  m.workflow(
    'tvos',
    {
      triggers: [{ request: true }],
      params: {
        seat: SEAT_PARAM
      }
    },
    w => {
      w.stage('archive', {
        on: IOS,
        tools: { node: '24', xcode: NOMAC_XCODE, cocoapods: '1.16.2' },
        timeout: '6h',
        apple: { distribution: 'adHoc', app: TV_APP, platform: 'tvos' },
        publishes: [TV_APP],
        buildNumbers: [TV_APP],
        cache: [{ key: 'npm', paths: ['~/.npm'] }],
        run: buildTv
      })
      // Like the phone app's release: a master production build re-signs
      // the stashed IPA with the App Store profile and uploads it to
      // TestFlight, without compiling again.
      w.stage('release', {
        on: APPLE,
        timeout: '2h',
        checkout: { depth: 1 },
        when: { branch: ['master'], params: { seat: 'production' } },
        apple: { distribution: 'appStore', app: TV_APP, platform: 'tvos' },
        run: releaseTv
      })
    }
  )
  // Request-only, so a push of master or develop does not start these.
  // Master installs the stable app. Develop and every other branch install
  // the develop app, beside a master build.
  const directorApp = fieldAppId(DIRECTOR_APP, DIRECTOR_DEVELOP_APP, m.branch)
  const cameramanApp = fieldAppId(
    CAMERAMAN_APP,
    CAMERAMAN_DEVELOP_APP,
    m.branch
  )
  m.buildNumber(directorApp, {
    format: 'YYMMDDCC',
    timeZone: 'America/Los_Angeles'
  })
  m.workflow(
    'director',
    { triggers: [{ request: true }], timeout: '8h' },
    w => {
      w.stage('archive', {
        on: APPLE,
        tools: { node: '24', xcode: '26.6', brew: ['xcodegen'] },
        timeout: '6h',
        apple: { distribution: 'adHoc', app: directorApp },
        publishes: [directorApp],
        buildNumbers: [directorApp],
        run: archiveDirector
      })
    }
  )
  m.buildNumber(cameramanApp, {
    format: 'YYMMDDCC',
    timeZone: 'America/Los_Angeles'
  })
  m.workflow(
    'cameraman',
    { triggers: [{ request: true }], timeout: '8h' },
    w => {
      w.parallel(
        'build',
        {
          ios: [
            {
              name: 'archive',
              on: APPLE,
              tools: { node: '24', xcode: '26.6', brew: ['xcodegen'] },
              timeout: '6h',
              apple: { distribution: 'adHoc', app: cameramanApp },
              publishes: [cameramanApp],
              buildNumbers: [cameramanApp],
              run: archiveCameraman
            }
          ],
          android: [
            {
              name: 'compile',
              on: ANDROID,
              tools: {
                node: '24',
                java: '17',
                android: [
                  'platforms;android-37.0',
                  'build-tools;37.0.0',
                  'ndk;27.1.12297006',
                  'cmake;3.22.1'
                ],
                androidLicenses: 'accept'
              },
              timeout: '6h',
              buildNumbers: [cameramanApp],
              // Names the crash DSN and uploads the R8 mapping to Sentry.
              secrets: [SENTRY_TOKEN_SECRET, SENTRY_ANDROID_SECRET],
              run: compileCameraman
            },
            {
              // The compile node's keystore is its own, so the release key
              // signs here and every build installs over the one before.
              name: 'sign',
              on: SIGN,
              tools: {
                node: '24',
                java: '17',
                android: ['build-tools;37.0.0'],
                androidLicenses: 'accept'
              },
              timeout: '1h',
              publishes: [cameramanApp],
              buildNumbers: [cameramanApp],
              secrets: [...RELEASE_SIGNING_SECRETS],
              run: signCameraman
            }
          ]
        },
        { failFast: false }
      )
    }
  )
  const distributorApp = fieldAppId(
    DISTRIBUTOR_APP,
    DISTRIBUTOR_DEVELOP_APP,
    m.branch
  )
  m.buildNumber(distributorApp, {
    format: 'YYMMDDCC',
    timeZone: 'America/Los_Angeles'
  })
  m.workflow(
    'distributor',
    { triggers: [{ request: true }], timeout: '8h' },
    w => {
      w.stage('archive', {
        on: APPLE,
        tools: { node: '24', xcode: '26.6', brew: ['xcodegen'] },
        timeout: '6h',
        apple: {
          distribution: 'development',
          app: distributorApp,
          platform: 'macos'
        },
        publishes: [distributorApp],
        buildNumbers: [distributorApp],
        run: archiveDistributor
      })
    }
  )
}

function buildStages(w: WorkflowBuilder, app: string): void {
  w.parallel(
    'build',
    {
      ios: [
        {
          name: 'archive',
          on: IOS,
          // Nomac ships one Xcode and cannot install another. Rust is
          // installed into the worker tools directory; the archive
          // environment points the Xcode script phase at that cargo.
          tools: {
            node: '24',
            xcode: NOMAC_XCODE,
            cocoapods: '1.16.2',
            rust: '1.98.0'
          },
          timeout: '6h',
          apple: { distribution: 'adHoc', app, bundleIds: bundleIdsOf(app) },
          publishes: [app],
          buildNumbers: [app],
          cache: [{ key: 'npm', paths: ['~/.npm'] }],
          run: buildIos
        },
        {
          name: 'release',
          on: APPLE,
          timeout: '2h',
          // package.json is the short version. A shallow checkout reads it;
          // this stage re-signs the stashed IPA and does not compile.
          checkout: { depth: 1 },
          when: { branch: ['master'], params: { seat: 'production' } },
          apple: {
            distribution: 'appStore',
            app: STABLE_APP,
            bundleIds: bundleIdsOf(STABLE_APP)
          },
          run: releaseIos
        }
      ],
      android: [
        {
          name: 'compile',
          on: ANDROID,
          tools: {
            node: '24',
            java: '17',
            rust: '1.98.0',
            apt: ['build-essential'],
            android: [
              'platforms;android-37.0',
              'build-tools;37.0.0',
              'ndk;27.1.12297006',
              'cmake;3.22.1'
            ],
            androidLicenses: 'accept'
          },
          timeout: '6h',
          publishes: [app],
          buildNumbers: [app],
          cache: [{ key: 'npm', paths: ['~/.npm'] }],
          // Gradle reads the Maps key from the environment into the manifest's
          // com.google.android.geo.API_KEY for the native event map, and
          // compileAndroid copies google-services.json into the app for FCM.
          // SENTRY_ANDROID names the crash DSN and SENTRY_AUTH_TOKEN uploads
          // the R8 mapping to Sentry.
          secrets: [
            MAPS_KEY_SECRET,
            GOOGLE_SERVICES_SECRET,
            SENTRY_TOKEN_SECRET,
            SENTRY_ANDROID_SECRET
          ],
          run: compileAndroid
        },
        {
          name: 'sign',
          on: SIGN,
          tools: {
            node: '24',
            java: '17',
            android: ['build-tools;37.0.0'],
            androidLicenses: 'accept'
          },
          timeout: '1h',
          publishes: [app],
          buildNumbers: [app],
          secrets: [...RELEASE_SIGNING_SECRETS],
          run: signAndroid
        },
        {
          name: 'play',
          on: SIGN,
          tools: { node: '24' },
          timeout: '1h',
          // Uploads the bundle the sign stage stashed; nothing is compiled.
          checkout: { depth: 1 },
          when: { branch: ['master'], params: { seat: 'production' } },
          secrets: [PLAY_PUBLISHER_SECRET],
          run: releasePlayTesting
        }
      ]
    },
    { failFast: false }
  )
}

/**
 * The environment that points the app at this run's server. Babel inlines
 * `TS_API_BASE_URL` into the bundle (`src/app/native/config.ts`). A master
 * build explicitly names production. Any
 * other branch, left on production, points at the standing develop server.
 * A development seat keeps its API and shares the develop app-link host.
 * Every build but master's production one reports its logs to the server it
 * talks to (`serverLogDsn`); the production build is left as it was.
 */
export function seatEnvironment(
  ctx: Pick<Stage, 'run'>
): Record<string, string> {
  const seat = ctx.run.params?.seat ?? 'production'
  const branch = ctx.run.branch
  if (seat === 'production') {
    if (isMasterBranch(branch))
      return {
        TS_API_BASE_URL: `${PRODUCTION_ORIGIN}/api/v1`,
        TS_APP_ORIGIN: PRODUCTION_ORIGIN
      }
    return {
      TS_API_BASE_URL: `${DEVELOP_ORIGIN}/api/v1`,
      TS_APP_ORIGIN: DEVELOP_ORIGIN,
      TS_SENTRY_DSN: serverLogDsn(DEVELOP_ORIGIN)
    }
  }
  if (
    typeof seat !== 'string' ||
    !(/^[1-8]$/.test(seat) || SEAT_HOST.test(seat))
  ) {
    throw new Error(`Unknown seat ${String(seat)}`)
  }
  const origin = /^[1-8]$/.test(seat)
    ? `https://develop${seat}.teamstation.app`
    : `https://${seat}`
  return {
    TS_API_BASE_URL: `${origin}/api/v1`,
    TS_APP_ORIGIN: DEVELOP_ORIGIN,
    TS_SENTRY_DSN: serverLogDsn(origin)
  }
}

/**
 * What the about screen shows. Mason checks the pinned commit out detached, so
 * reading the git branch names it "detached", and a missing build number is
 * "development". The native build number and the run's branch go in instead.
 */
export function provenanceEnvironment(
  ctx: Pick<Stage, 'run'>,
  version: string,
  buildNumber: string
): Record<string, string> {
  const { branch, commit } = ctx.run
  if (branch == null || branch === '' || commit == null || commit === '') {
    throw new Error('The build has no branch or commit to record')
  }
  return {
    TS_BUILD_INFO: JSON.stringify({
      app: 'TeamStation',
      version,
      buildNumber,
      branch,
      commit,
      builtAt: new Date().toISOString()
    })
  }
}

function workspacePath(ctx: Stage, name: string): string {
  const root = ctx.workspace
  if (root == null || root === '') return name
  return path.join(root, name)
}

/** The version every store build publishes, taken from package.json. */
function appVersion(ctx: Stage): string {
  const parsed: { version?: unknown } = JSON.parse(
    readFileSync(workspacePath(ctx, 'package.json'), 'utf8')
  )
  const version = parsed.version
  if (typeof version !== 'string' || !versionPattern.test(version)) {
    throw new Error(
      'package.json version must be one to three numeric components'
    )
  }
  return version
}

/**
 * The Socket CLI a build installs through. Pinned: 1.17.0 (2026-11-26) turned
 * away the public credential a worker with no token uses ("The retired public
 * Socket API credential cannot be used for authentication"), and every build
 * failed at `socket npm ci`. Move it only to a release a build has passed on.
 */
const SOCKET_CLI = '@socketsecurity/cli@1.16.1'

/**
 * Installs dependencies through Socket. A quota refusal or a worker with no
 * Socket token installs with npm; any other Socket failure stops the build.
 */
async function install(ctx: Stage, cwd?: string): Promise<void> {
  await ctx.sh(`npm install --prefix .mason-tools ${SOCKET_CLI}`, { cwd })
  const scanned = await ctx.sh('.mason-tools/node_modules/.bin/socket npm ci', {
    cwd,
    env: { SOCKET_CLI_ACCEPT_RISKS: '1' },
    allowFailure: true
  })
  if (scanned.code === 0) return
  const detail = `${scanned.stdout}\n${scanned.stderr}`
  if (!/429|Insufficient quota|requires an API token/.test(detail)) {
    throw new Error(`socket npm ci failed with exit code ${scanned.code}`)
  }
  await ctx.sh('npm ci', { cwd })
}

/** One release build's ProGuard UUID and the R8 mapping Sentry reads it with. */
export interface AndroidMapping {
  uuid: string
  /** Gradle's environment for the build that packs the UUID. */
  env: { TS_SENTRY_DEBUG_META_DIR: string }
  /** The mapping, from the workspace root, to stash and save. */
  path: string
  /** The mapping's bytes; fails the stage when R8 wrote none. */
  read: () => Buffer
  /**
   * Checks the mapping and copies it for `upload`, so Gradle may run again
   * while it uploads; returns its bytes.
   */
  snapshot: () => Buffer
  /**
   * Uploads the snapshot to Sentry under the UUID. An upload that fails only
   * warns: the saved mapping can be uploaded by hand.
   */
  upload: () => Promise<void>
}

/**
 * Gives an Android release build a fresh ProGuard UUID, written before Gradle
 * runs to `sentry-debug-meta.properties` in a directory of its own, which
 * Gradle packs into the assets when the build's environment carries `env`.
 * The Sentry SDK puts the UUID on every event, so Sentry can find the mapping
 * that de-obfuscates the event's frames. `sentryCli` returns the sentry-cli
 * to upload with, relative to the workspace; it is not fetched when the stage
 * has no Sentry token.
 *
 * The deploy runner does the same for a hand-run deploy
 * (`scripts/deploy/android.ts` writes the UUID file, `SentryUploader.proguard`
 * in `scripts/deploy/sentry.ts` uploads), and the two must agree on the file
 * name, its key and the sentry-cli arguments. They differ on a failed upload
 * on purpose: this stage warns, since Mason saves the mapping as an artifact
 * for a later upload by hand, while the runner throws, since its operator is
 * there to retry. A change to one belongs in the other.
 */
export function androidMapping(
  ctx: Stage,
  appDir: string,
  sentry: SentryAndroid,
  sentryCli: () => Promise<string>
): AndroidMapping {
  const uuid = randomUUID()
  const assets = workspacePath(ctx, path.join(DEBUG_META_ROOT, appDir))
  mkdirSync(assets, { recursive: true })
  writeFileSync(
    path.join(assets, PROGUARD_UUID_FILE),
    `io.sentry.ProguardUuids=${uuid}\n`
  )
  const mapping = path.join(appDir, R8_MAPPING)
  const read = (): Buffer => {
    const file = workspacePath(ctx, mapping)
    const bytes = existsSync(file) ? readFileSync(file) : Buffer.alloc(0)
    if (bytes.length === 0) {
      throw new Error(
        'The release build produced no R8 mapping: is minify off?'
      )
    }
    return bytes
  }
  const copy = path.join(MAPPING_UPLOAD_ROOT, appDir, 'mapping.txt')
  const snapshot = (): Buffer => {
    const bytes = read()
    const file = workspacePath(ctx, copy)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, bytes)
    return bytes
  }
  const upload = async (): Promise<void> => {
    let reason: string
    try {
      const token = ctx.secret(SENTRY_TOKEN_SECRET)
      if (token === '')
        throw new Error(`the ${SENTRY_TOKEN_SECRET} secret is empty`)
      const uploaded = await ctx.sh(
        `${await sentryCli()} upload-proguard --uuid ${uuid} ${copy}`,
        {
          // The token goes in the environment, never on the command line.
          env: {
            SENTRY_URL: sentry.url,
            SENTRY_ORG: sentry.org,
            SENTRY_PROJECT: sentry.project,
            SENTRY_AUTH_TOKEN: token
          },
          allowFailure: true
        }
      )
      if (uploaded.code === 0) return
      const said = `${uploaded.stderr}\n${uploaded.stdout}`
        .split('\n')
        .map(line => line.trim())
        .find(line => line !== '')
      reason = said ?? `sentry-cli exited with code ${uploaded.code}`
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error)
    }
    ctx.log.warn(`!! ProGuard mapping not uploaded to Sentry: ${reason}`)
  }
  return {
    uuid,
    env: { TS_SENTRY_DEBUG_META_DIR: assets },
    path: mapping,
    read,
    snapshot,
    upload
  }
}

/**
 * The Linux sentry-cli for a stage that installs no dependencies: the
 * tarball `package-lock.json` pins, so it is the version TeamStation's stage
 * installs, refused unless its SHA-512 matches the lockfile's integrity. The
 * extracted binary is kept with the integrity it was checked against, and
 * reused while the lockfile still pins that integrity.
 */
export async function checkedSentryCli(ctx: Stage): Promise<string> {
  const lock: {
    packages?: Record<string, { resolved?: string; integrity?: string }>
  } = JSON.parse(readFileSync(workspacePath(ctx, 'package-lock.json'), 'utf8'))
  const { resolved, integrity } = lock.packages?.[SENTRY_CLI_LINUX] ?? {}
  if (resolved == null || integrity?.startsWith('sha512-') !== true) {
    throw new Error(`package-lock.json pins no checked ${SENTRY_CLI_LINUX}`)
  }
  const dir = '.mason-tools/sentry-cli'
  const cli = `${dir}/package/bin/sentry-cli`
  const checked = workspacePath(ctx, `${dir}/integrity`)
  if (
    existsSync(workspacePath(ctx, cli)) &&
    existsSync(checked) &&
    readFileSync(checked, 'utf8') === integrity
  ) {
    return cli
  }
  const response = await fetch(resolved)
  if (!response.ok) {
    throw new Error(`${resolved} answered HTTP ${response.status}`)
  }
  const tarball = Buffer.from(await response.arrayBuffer())
  const digest = createHash('sha512').update(tarball).digest('base64')
  if (`sha512-${digest}` !== integrity) {
    throw new Error(`${resolved} does not match package-lock.json's integrity`)
  }
  mkdirSync(workspacePath(ctx, dir), { recursive: true })
  writeFileSync(workspacePath(ctx, `${dir}/sentry-cli.tgz`), tarball)
  await ctx.sh(
    `tar -xzf ${dir}/sentry-cli.tgz -C ${dir} package/bin/sentry-cli && chmod +x ${cli}`
  )
  writeFileSync(checked, integrity)
  return cli
}

/**
 * A standalone Apple TV download. The release stage uploads a master
 * production build to TestFlight from the stashed IPA.
 */
export async function buildTv(ctx: Stage): Promise<void> {
  const environment = seatEnvironment(ctx)
  const api = environment.TS_API_BASE_URL
  if (environment.TS_APP_ORIGIN === DEVELOP_ORIGIN) {
    applyTvDevelopScheme(developRoot(ctx))
  }
  const version = appVersion(ctx)
  const build = ctx.getBuildNumber(TV_APP)
  const provenance = provenanceEnvironment(ctx, version, build)
  await install(ctx)
  await install(ctx, 'appletv')
  await ctx.sh('pod install', { cwd: 'appletv/ios' })
  const archived = await ctx.apple.archive({
    workspace: 'appletv/ios/TeamStationTV.xcworkspace',
    scheme: 'TeamStationTV',
    configuration: 'Release',
    version,
    buildNumber: build,
    env: provenance,
    // Match the iOS archive's workaround for Xcode 27 Swift module failures.
    xcargs: [
      'SWIFT_ENABLE_EXPLICIT_MODULES=NO',
      `TV_API_BASE_URL=${api}`,
      `TV_APP_ORIGIN=${environment.TS_APP_ORIGIN}`
    ]
  })
  if (archived.ipa == null) throw new Error('No tvOS IPA was exported')
  await ctx.stash('tvos-adhoc', relativeIpa(ctx, archived.ipa))
  await ctx.artifacts.save('tvos-ipa', archived.ipa)
  await ctx.artifacts.save('tvos-dsym', archived.dsyms)
  await ctx.publish({ app: TV_APP, platform: 'tvos', path: archived.ipa })
}

export async function buildIos(ctx: Stage): Promise<void> {
  await install(ctx)
  const app = runApp(ctx)
  if (app === DEVELOP_APP) applyDevelopIdentity(developRoot(ctx))
  // The ExpoModulesJSI slice is a nested xcodebuild with a clean environment,
  // so the archive setting below does not apply to it.
  await ctx.sh('node scripts/deploy/patchExpoModulesJsi.mjs')
  await ctx.sh('pod install', { cwd: 'ios' })
  const build = ctx.getBuildNumber(app)
  const version = appVersion(ctx)
  const rustRoot = `${process.env.HOME}/.mason/tools/rust/1.98.0`
  const archived = await ctx.apple.archive({
    workspace: 'ios/TeamStation.xcworkspace',
    scheme: 'TeamStation',
    configuration: 'Release',
    version,
    buildNumber: build,
    // Xcode 27 treats a Swift explicit-module compile that exits 0 with no
    // output as a failed archive. Turning explicit modules off avoids it.
    xcargs: [
      'SWIFT_ENABLE_EXPLICIT_MODULES=NO',
      `TS_APP_LINK_HOST=${new URL(seatEnvironment(ctx).TS_APP_ORIGIN).host}`,
      'TS_APP_ENTITLEMENTS=TeamStation/TeamStation.entitlements',
      // An ad hoc or App Store build's tokens are production APNs's.
      'TS_APS_ENVIRONMENT=production',
      `TS_NSE_ENTITLEMENTS=${NSE_ENTITLEMENTS}`
    ],
    env: {
      CARGO_HOME: `${rustRoot}/cargo`,
      RUSTUP_HOME: `${rustRoot}/rustup`,
      PATH: `${rustRoot}/cargo/bin:${process.env.PATH ?? ''}`,
      ...seatEnvironment(ctx),
      ...provenanceEnvironment(ctx, version, build)
    }
  })
  if (archived.ipa == null) throw new Error('No IPA was exported')
  await ctx.stash('ios-adhoc', relativeIpa(ctx, archived.ipa))
  await ctx.artifacts.save('ios-ipa', archived.ipa)
  await ctx.artifacts.save('ios-dsym', archived.dsyms)
  await ctx.publish({ app, platform: 'ios', path: archived.ipa })
}

function relativeIpa(ctx: Stage, file: string): string {
  const root = ctx.workspace
  if (root == null || root === '') return file
  const prefix = root.endsWith('/') ? root : `${root}/`
  return file.startsWith(prefix) ? file.slice(prefix.length) : file
}

async function uploadAppStore(
  ctx: Stage,
  ipaPath: string,
  { artifact, name }: { artifact: string; name: string },
  buildNumber?: string
): Promise<void> {
  const { ipa } = await ctx.apple.resign({
    path: ipaPath,
    version: appVersion(ctx),
    ...(buildNumber == null ? {} : { buildNumber })
  })
  await ctx.artifacts.save(artifact, ipa)
  // No beta groups. Mason 1.1.0 submits a build for Beta App Review when one
  // of its groups is external (finish() in Mason's src/apple/testflight.ts),
  // and Apple refuses that while another build of the version is in review,
  // which failed the stage. The external group and the review submission
  // are done by hand in App Store Connect.
  const build = await ctx.apple.testflight({
    path: ipa,
    whatToTest: `${name} production build.`,
    // HTTPS through the system's TLS is all either app encrypts with.
    usesNonExemptEncryption: false
  })
  ctx.log.info(
    `TestFlight has ${build.version} (${build.buildNumber}). Add it to the ${TESTFLIGHT_GROUP} group and submit it for beta review in App Store Connect.`
  )
  ctx.describe(
    `TestFlight ${build.version} (${build.buildNumber}) needs beta review in App Store Connect`
  )
}

export async function releaseIos(ctx: Stage): Promise<void> {
  await ctx.unstash('ios-adhoc')
  const packed = await ctx.fs.glob('**/*.ipa')
  const input = packed[0]
  if (input == null) throw new Error('No ad hoc IPA was stashed')
  await uploadAppStore(ctx, input, {
    artifact: 'ios-appstore',
    name: 'TeamStation'
  })
}

export async function releaseTv(ctx: Stage): Promise<void> {
  await ctx.unstash('tvos-adhoc')
  const packed = await ctx.fs.glob('**/*.ipa')
  const input = packed[0]
  if (input == null) throw new Error('No ad hoc tvOS IPA was stashed')
  await uploadAppStore(ctx, input, {
    artifact: 'tvos-appstore',
    name: 'TeamStation TV'
  })
}

const APK_GLOB = 'android/app/build/outputs/apk/release/*.apk'
const MAPS_KEY_SECRET = 'GOOGLE_MAPS_ANDROID_API_KEY'
const MAPS_KEY = `$${MAPS_KEY_SECRET}`
/**
 * Fails the compile when the release APK's manifest does not carry the Maps
 * key, which leaves the native event map blank. Each failure names its own
 * cause, and `grep -q` keeps the key out of the log.
 */
export const MAPS_KEY_CHECK = [
  'fail() { echo "$1" >&2; exit 1; }',
  `[ -n "${MAPS_KEY}" ] || fail 'The ${MAPS_KEY_SECRET} secret is empty'`,
  'set -- app/build/outputs/apk/release/*.apk',
  `[ $# -eq 1 ] && [ -f "$1" ] || fail 'Expected one release APK to check for the Google Maps key'`,
  'tools="$(ls -d "$ANDROID_HOME"/build-tools/*/ 2>/dev/null | sort -V | tail -n 1)"',
  `[ -n "$ANDROID_HOME" ] && [ -x "\${tools}aapt2" ] || fail 'No build-tools aapt2 to check the release APK with'`,
  `manifest="$("\${tools}aapt2" dump xmltree --file AndroidManifest.xml "$1")" || fail 'aapt2 could not read the release APK manifest'`,
  `printf '%s\\n' "$manifest" | grep -A 1 -F com.google.android.geo.API_KEY | grep -qF "\\"${MAPS_KEY}\\"" || fail 'The release APK has no Google Maps key'`,
  "echo 'The release APK carries the Google Maps key.'"
].join('\n')
/** Firebase's configuration for both application ids, which no commit holds. */
export const GOOGLE_SERVICES = 'android/app/google-services.json'
/** The Mason project secret file that holds `google-services.json`. */
export const GOOGLE_SERVICES_SECRET = 'google-services.json'

/**
 * Copies Firebase's configuration, which Mason holds as the project secret
 * file `GOOGLE_SERVICES_SECRET` and writes to `secret`, into the Android app,
 * where `android/app/build.gradle` applies the google-services plugin when it
 * is there. The Android compile stage declares that secret, and Mason starts
 * no stage whose declared secret the project lacks, so under Mason there is
 * always a file. A stage run outside Mason (a local checkout's own run, or a
 * test) may have none: then it copies nothing, and the app builds without
 * push. True when it copied.
 */
export function copyGoogleServices(
  root: string,
  secret: string | undefined
): boolean {
  if (secret == null || secret === '') return false
  copyFileSync(secret, path.join(root, GOOGLE_SERVICES))
  return true
}
const AAB_GLOB = 'android/app/build/outputs/bundle/release/*.aab'
const PLAY_ARCHITECTURES = 'arm64-v8a,armeabi-v7a'

/**
 * The release key signs every Android APK and the Play bundle. Play App
 * Signing holds the same key, so Play installs and sideloaded APKs update one
 * another. Mason delivers the keystore file and its password only to the
 * stages that declare these secrets.
 */
export const RELEASE_KEYSTORE_SECRET = 'teamstation-release.keystore'
export const RELEASE_PASSWORD_SECRET = 'ANDROID_RELEASE_KEYSTORE_PASSWORD'
export const RELEASE_SIGNING_SECRETS = [
  RELEASE_KEYSTORE_SECRET,
  RELEASE_PASSWORD_SECRET
]
const RELEASE_ALIAS = 'teamstation'
// The start of the release certificate's SHA-256 fingerprint.
const RELEASE_CERTIFICATE = 'b6107f04'

const SIGNING_PRELUDE = [
  'fail() { echo "$1" >&2; exit 1; }',
  `[ -n "$TS_STORE_PASSWORD" ] || fail 'The ${RELEASE_PASSWORD_SECRET} secret is empty'`,
  `[ -s "$TS_KEYSTORE" ] || fail 'The ${RELEASE_KEYSTORE_SECRET} secret file is missing'`
]

/**
 * Fails unless `$report` names exactly one signer, the release certificate.
 * A tool may print the same signer once per signature scheme, so the check
 * counts distinct certificates.
 */
function certificateCheck(subject: string, extract: string): string[] {
  return [
    `digests="$(printf '%s\\n' "$report" | ${extract} | tr -d ':' | tr 'A-F' 'a-f' | sort -u)"`,
    `[ "$(printf '%s\\n' "$digests" | grep -c .)" -eq 1 ] || fail '${subject} does not have exactly one signer'`,
    `case "$digests" in ${RELEASE_CERTIFICATE}*) ;; *) fail '${subject} is not signed with the release certificate' ;; esac`,
    `echo '${subject} is signed with the release certificate.'`
  ]
}

/** Signs the one APK in `dir` with the release key and checks the signer. */
export function signApkScript(dir: string): string {
  return [
    ...SIGNING_PRELUDE,
    `set -- ${dir}/*.apk`,
    `[ $# -eq 1 ] && [ -f "$1" ] || fail 'Expected one release APK to sign'`,
    `tools="$(ls -d "$ANDROID_HOME"/build-tools/*/ 2>/dev/null | sort -V | tail -n 1)"`,
    `[ -n "$ANDROID_HOME" ] && [ -x "$tools"apksigner ] || fail 'No build-tools apksigner to sign the release APK with'`,
    `"$tools"apksigner sign --ks "$TS_KEYSTORE" --ks-key-alias ${RELEASE_ALIAS} --ks-pass env:TS_STORE_PASSWORD --key-pass env:TS_STORE_PASSWORD "$1" || fail 'apksigner could not sign the release APK'`,
    `report="$("$tools"apksigner verify --print-certs "$1")" || fail 'The signed release APK does not verify'`,
    ...certificateCheck(
      'The release APK',
      // apksigner prints "V3.0 Signer: certificate SHA-256 digest: <hex>",
      // and "Signer #1 certificate …" in its verbose form.
      "sed -n -E 's/^.*[Ss]igner.* certificate SHA-256 digest: *([0-9A-Fa-f]+).*/\\1/p'"
    )
  ].join('\n')
}

/**
 * Signs the one Play bundle in `dir` with the release key. Gradle signs it
 * with the debug key first, and Play refuses a bundle with two signers, so
 * that signature comes out before the release key goes in.
 */
export function signAabScript(dir: string): string {
  return [
    ...SIGNING_PRELUDE,
    `set -- ${dir}/*.aab`,
    `[ $# -eq 1 ] && [ -f "$1" ] || fail 'Expected one release bundle to sign'`,
    `signatures="$(unzip -Z1 "$1" | grep -E '^META-INF/[^/]+\\.(SF|RSA|DSA|EC)$')"`,
    `[ -z "$signatures" ] || printf '%s\\n' "$signatures" | xargs zip -q -d "$1" || fail 'Could not remove the debug signature from the release bundle'`,
    `jarsigner -keystore "$TS_KEYSTORE" -storepass:env TS_STORE_PASSWORD -keypass:env TS_STORE_PASSWORD -sigalg SHA256withRSA -digestalg SHA-256 "$1" ${RELEASE_ALIAS} || fail 'jarsigner could not sign the release bundle'`,
    `report="$(keytool -printcert -jarfile "$1")" || fail 'keytool could not read the release bundle signer'`,
    ...certificateCheck(
      'The release bundle',
      "sed -n -E 's/^[[:space:]]*SHA256: *([0-9A-Fa-f:]+).*/\\1/p'"
    )
  ].join('\n')
}

/** The keystore and password, for the signing command only. */
function releaseSigningEnv(ctx: Stage): Record<string, string> {
  return {
    TS_KEYSTORE: ctx.secretFile(RELEASE_KEYSTORE_SECRET),
    TS_STORE_PASSWORD: ctx.secret(RELEASE_PASSWORD_SECRET)
  }
}

export async function compileAndroid(ctx: Stage): Promise<void> {
  await install(ctx)
  const app = runApp(ctx)
  if (app === DEVELOP_APP) applyDevelopIdentity(developRoot(ctx))
  const sentry = sentryAndroid(ctx, STABLE_APP)
  const mapping = androidMapping(
    ctx,
    'android/app',
    sentry,
    async () => 'node_modules/.bin/sentry-cli'
  )
  copyGoogleServices(
    ctx.workspace ?? process.cwd(),
    ctx.secretFile(GOOGLE_SERVICES_SECRET)
  )
  const build = ctx.getBuildNumber(app)
  const version = appVersion(ctx)
  await ctx.sh(
    [
      'test -f app/debug.keystore || keytool -genkeypair',
      '-keystore app/debug.keystore -alias androiddebugkey',
      '-keyalg RSA -keysize 2048 -validity 10000',
      '-storepass android -keypass android',
      "-dname 'CN=Android Debug,O=Android,C=US'"
    ].join(' '),
    { cwd: 'android' }
  )
  const rustRoot = `${process.env.HOME}/.mason/tools/rust/1.98.0`
  const rustEnv = {
    CARGO_HOME: `${rustRoot}/cargo`,
    RUSTUP_HOME: `${rustRoot}/rustup`,
    PATH: `${rustRoot}/cargo/bin:${process.env.PATH ?? ''}`
  }
  await ctx.sh('cargo install cargo-ndk', { env: rustEnv })
  const gradleEnv = {
    ...rustEnv,
    ...seatEnvironment(ctx),
    // Every Android build reports its crashes, master's production one too.
    TS_SENTRY_CRASH_DSN: sentry.dsn,
    ...mapping.env,
    ...provenanceEnvironment(ctx, version, build),
    MASON_BUILD_NUMBER: build,
    MASON_APP_VERSION: version
  }
  // The checked-in release config leaves versionCode at 1 and versionName
  // at 1.0. The init script sets this run's number and package.json's version.
  await ctx.sh(
    [
      "cat > mason-version.gradle << 'EOF'",
      'gradle.beforeProject { project ->',
      "  project.plugins.withId('com.android.application') {",
      "    project.extensions.getByName('androidComponents').finalizeDsl { android ->",
      "      android.defaultConfig.versionCode = Integer.parseInt(System.getenv('MASON_BUILD_NUMBER'))",
      "      android.defaultConfig.versionName = System.getenv('MASON_APP_VERSION')",
      '    }',
      '  }',
      '}',
      'EOF',
      './gradlew --no-daemon --init-script mason-version.gradle :app:assembleRelease'
    ].join('\n'),
    { cwd: 'android', env: gradleEnv }
  )
  await ctx.sh(MAPS_KEY_CHECK, { cwd: 'android' })
  const apkMapping = mapping.snapshot()
  const uploading = mapping.upload()
  if (app !== STABLE_APP) {
    await uploading
    await ctx.stash('android-release', [APK_GLOB, mapping.path])
    return
  }
  // Only the stable app has a Play listing. Its bundle carries 32-bit ARM as
  // well, which the development default in android/gradle.properties leaves out.
  // It builds while the APK's mapping uploads from its copy.
  const bundling = ctx.sh(
    [
      './gradlew --no-daemon --init-script mason-version.gradle :app:bundleRelease',
      `-PreactNativeArchitectures=${PLAY_ARCHITECTURES}`
    ].join(' '),
    { cwd: 'android', env: gradleEnv }
  )
  const [uploaded, bundled] = await Promise.allSettled([uploading, bundling])
  if (uploaded.status === 'rejected') throw uploaded.reason
  if (bundled.status === 'rejected') throw bundled.reason
  // R8 runs again for the bundle over the same classes. One UUID covers the
  // APK and the bundle only while both have the mapping already uploaded.
  if (!mapping.read().equals(apkMapping)) {
    throw new Error("The bundle's R8 mapping differs from the APK's")
  }
  await ctx.stash('android-release', [APK_GLOB, AAB_GLOB, mapping.path])
}

export async function signAndroid(ctx: Stage): Promise<void> {
  await ctx.unstash('android-release')
  await ctx.sh(signApkScript(path.dirname(APK_GLOB)), {
    env: releaseSigningEnv(ctx)
  })
  const apks = await ctx.fs.glob(APK_GLOB)
  const apk = apks[0]
  if (apk == null) throw new Error('No release APK was signed')
  const app = runApp(ctx)
  await ctx.artifacts.save('android-apk', apk)
  await ctx.artifacts.save('android-mapping', ANDROID_MAPPING)
  await ctx.publish({ app, platform: 'android', path: apk })
  if (app !== STABLE_APP) return
  await ctx.sh(signAabScript(path.dirname(AAB_GLOB)), {
    env: releaseSigningEnv(ctx)
  })
  const bundles = await ctx.fs.glob(AAB_GLOB)
  const bundle = bundles[0]
  if (bundle == null) throw new Error('No release bundle was signed')
  await ctx.artifacts.save('android-aab', bundle)
  await ctx.stash(PLAY_BUNDLE_STASH, [bundle])
}

/**
 * Google Play's closed-testing track and the service account that may release
 * to it. The key is a Mason file secret; only the `play` stage declares it.
 */
export const PLAY_PUBLISHER_SECRET = 'teamstation-play-publisher.json'
export const PLAY_TRACK = 'alpha'
const PLAY_BUNDLE_STASH = 'play-bundle'
const PLAY_API = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${STABLE_APP}`
const PLAY_UPLOAD = `https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/${STABLE_APP}`
const PLAY_SCOPE = 'https://www.googleapis.com/auth/androidpublisher'

export interface PlayServiceAccount {
  client_email: string
  private_key: string
  token_uri: string
}
type Fetch = (input: string, init?: RequestInit) => Promise<Response>

const base64url = (value: string | Buffer): string =>
  Buffer.from(value).toString('base64url')

/** The signed JWT the service account trades for an access token. */
export function playAssertion(key: PlayServiceAccount, now: number): string {
  const issued = Math.floor(now / 1000)
  const unsigned = [
    base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' })),
    base64url(
      JSON.stringify({
        iss: key.client_email,
        scope: PLAY_SCOPE,
        aud: key.token_uri,
        iat: issued,
        exp: issued + 3600
      })
    )
  ].join('.')
  const signer = createSign('RSA-SHA256')
  signer.update(unsigned)
  return `${unsigned}.${base64url(signer.sign(key.private_key))}`
}

/** The Play API's error message, without the request's credentials. */
async function playFailure(what: string, response: Response): Promise<Error> {
  const body = (await response.json().catch(() => ({}))) as {
    error?: { message?: unknown } | string
  }
  const reason =
    typeof body.error === 'string'
      ? body.error
      : typeof body.error?.message === 'string'
        ? body.error.message
        : ''
  return new Error(
    `Google Play ${what} failed with HTTP ${response.status}${reason === '' ? '' : `: ${reason}`}`
  )
}

export async function playAccessToken(
  key: PlayServiceAccount,
  fetcher: Fetch,
  now = Date.now()
): Promise<string> {
  const response = await fetcher(key.token_uri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: playAssertion(key, now)
    }).toString()
  })
  if (!response.ok) throw await playFailure('sign-in', response)
  const { access_token: token } = (await response.json()) as {
    access_token?: unknown
  }
  if (typeof token !== 'string' || token === '')
    throw new Error('Google Play sign-in returned no access token')
  return token
}

/** A Play release's status: live on its track, or waiting in Play Console. */
export type PlayReleaseStatus = 'completed' | 'draft'

/**
 * Play's refusal of a completed release while the app has never been
 * published. Until its first release is sent for review in Play Console, the
 * API may only create drafts.
 */
const PLAY_DRAFT_APP =
  /only releases with status draft may be created on draft app/i

/**
 * Uploads `bundle` and releases it to `track` with status completed, in one
 * edit that is committed at the end. An edit that fails part way is deleted.
 * While the app is still a draft, Play refuses a completed release, so the
 * bundle goes up again in a new edit as a draft release, which someone then
 * sends for review in Play Console.
 */
export async function releaseToPlayTrack(options: {
  token: string
  bundle: Uint8Array
  track: string
  fetcher: Fetch
}): Promise<{
  editId: string
  versionCode: number
  status: PlayReleaseStatus
}> {
  try {
    return await releaseInPlayEdit(options, 'completed')
  } catch (error) {
    if (!(error instanceof Error) || !PLAY_DRAFT_APP.test(error.message))
      throw error
    return await releaseInPlayEdit(options, 'draft')
  }
}

async function releaseInPlayEdit(
  options: {
    token: string
    bundle: Uint8Array
    track: string
    fetcher: Fetch
  },
  status: PlayReleaseStatus
): Promise<{
  editId: string
  versionCode: number
  status: PlayReleaseStatus
}> {
  const { token, track, fetcher } = options
  const auth = { Authorization: `Bearer ${token}` }
  const json = { ...auth, 'Content-Type': 'application/json' }
  const opened = await fetcher(`${PLAY_API}/edits`, {
    method: 'POST',
    headers: json,
    body: '{}'
  })
  if (!opened.ok) throw await playFailure('edit', opened)
  const { id: editId } = (await opened.json()) as { id?: unknown }
  if (typeof editId !== 'string' || editId === '')
    throw new Error('Google Play opened an edit without an id')
  const edit = `${PLAY_API}/edits/${editId}`
  try {
    const uploaded = await fetcher(
      `${PLAY_UPLOAD}/edits/${editId}/bundles?uploadType=media`,
      {
        method: 'POST',
        headers: { ...auth, 'Content-Type': 'application/octet-stream' },
        body: options.bundle
      }
    )
    if (!uploaded.ok) throw await playFailure('bundle upload', uploaded)
    const { versionCode } = (await uploaded.json()) as {
      versionCode?: unknown
    }
    if (typeof versionCode !== 'number')
      throw new Error('Google Play returned no versionCode for the bundle')
    const released = await fetcher(`${edit}/tracks/${track}`, {
      method: 'PUT',
      headers: json,
      body: JSON.stringify({
        track,
        releases: [
          {
            versionCodes: [String(versionCode)],
            status
          }
        ]
      })
    })
    if (!released.ok) throw await playFailure(`${track} release`, released)
    const committed = await fetcher(`${edit}:commit`, {
      method: 'POST',
      headers: auth
    })
    if (!committed.ok) throw await playFailure('commit', committed)
    return { editId, versionCode, status }
  } catch (error) {
    await fetcher(edit, { method: 'DELETE', headers: auth }).catch(
      () => undefined
    )
    throw error
  }
}

/** Releases the signed Play bundle to the closed-testing track. */
export async function releasePlayTesting(ctx: Stage): Promise<void> {
  await ctx.unstash(PLAY_BUNDLE_STASH)
  const bundles = await ctx.fs.glob(AAB_GLOB)
  const bundle = bundles[0]
  if (bundle == null) throw new Error('No signed Play bundle was stashed')
  const key: PlayServiceAccount = JSON.parse(
    readFileSync(ctx.secretFile(PLAY_PUBLISHER_SECRET), 'utf8')
  )
  const fetcher: Fetch = async (input, init) => await fetch(input, init)
  const token = await playAccessToken(key, fetcher)
  const { editId, versionCode, status } = await releaseToPlayTrack({
    token,
    bundle: readFileSync(workspacePath(ctx, bundle)),
    track: PLAY_TRACK,
    fetcher
  })
  if (status === 'draft') {
    ctx.log.warn(
      `Google Play ${PLAY_TRACK} has versionCode ${versionCode} as a draft (edit ${editId}): the app has never been published, so send the release for review in Play Console.`
    )
    ctx.describe(
      `Google Play closed testing has a draft of versionCode ${versionCode}`
    )
    return
  }
  ctx.log.info(
    `Google Play ${PLAY_TRACK} has versionCode ${versionCode} (edit ${editId}).`
  )
  ctx.describe(`Google Play closed testing has versionCode ${versionCode}`)
}

/**
 * Master keeps the stable app id. Develop and every other branch use the
 * develop id, so that install sits beside a master build.
 */
export function fieldAppId(
  stable: string,
  developId: string,
  branch: string | undefined
): string {
  if (isMasterBranch(branch)) return stable
  return developId
}

/**
 * Rewrites a develop or branch build's bundle id and the name shown on the
 * home screen. PRODUCT_NAME stays, so the executable, the module and the test
 * hosts that name `TS Director.app` and `TS Cameraman.app` keep their names. A second call finds the develop id already written and leaves
 * the tree alone. A master build does not call this.
 */
export function applyFieldDevelopIdentity(
  root: string,
  which: 'director' | 'cameraman' | 'distributor'
): void {
  const rewrite = (file: string, from: string, to: string): void => {
    rewriteOnce(root, file, from, to)
  }
  if (which === 'distributor') {
    // A Mac installs the app under its PRODUCT_NAME, so the develop build
    // takes its own name to sit beside TS Distributor.app.
    for (const [from, to] of [
      [
        `PRODUCT_BUNDLE_IDENTIFIER: ${DISTRIBUTOR_APP}\n`,
        `PRODUCT_BUNDLE_IDENTIFIER: ${DISTRIBUTOR_DEVELOP_APP}\n`
      ],
      [
        `PRODUCT_NAME: ${DISTRIBUTOR_NAME}\n`,
        `PRODUCT_NAME: ${DISTRIBUTOR_DEVELOP_NAME}\n`
      ],
      [
        `INFOPLIST_KEY_CFBundleDisplayName: ${DISTRIBUTOR_NAME}\n`,
        `INFOPLIST_KEY_CFBundleDisplayName: ${DISTRIBUTOR_DEVELOP_NAME}\n`
      ]
    ])
      rewrite('mobile/apps/tsDistributor/project.yml', from, to)
    return
  }
  if (which === 'director') {
    rewrite(
      'mobile/apps/tsDirector/project.yml',
      'PRODUCT_BUNDLE_IDENTIFIER: app.teamstation.director\n',
      `PRODUCT_BUNDLE_IDENTIFIER: ${DIRECTOR_DEVELOP_APP}\n`
    )
    rewrite(
      'mobile/apps/tsDirector/App/Info.plist',
      '<key>CFBundleDisplayName</key>\n  <string>TS Director</string>',
      `<key>CFBundleDisplayName</key>\n  <string>${DIRECTOR_DEVELOP_NAME}</string>`
    )
    rewrite(
      'mobile/apps/tsDirector/App/Info.plist',
      '<string>app.teamstation.director.control</string>',
      `<string>${DIRECTOR_DEVELOP_APP}.control</string>`
    )
    rewrite(
      'mobile/apps/tsDirector/App/Info.plist',
      '<string>tsdirector</string>',
      `<string>${DIRECTOR_DEVELOP_SCHEME}</string>`
    )
    return
  }
  rewrite(
    'mobile/apps/tsCameraman/project.yml',
    'PRODUCT_BUNDLE_IDENTIFIER: app.teamstation.cameraman\n',
    `PRODUCT_BUNDLE_IDENTIFIER: ${CAMERAMAN_DEVELOP_APP}\n`
  )
  rewrite(
    'mobile/apps/tsCameraman/App/Info.plist',
    '<key>CFBundleDisplayName</key>\n  <string>TS Cameraman</string>',
    `<key>CFBundleDisplayName</key>\n  <string>${CAMERAMAN_DEVELOP_NAME}</string>`
  )
  rewrite(
    'mobile/apps/tsCameraman/App/Info.plist',
    '<string>app.teamstation.cameraman.control</string>',
    `<string>${CAMERAMAN_DEVELOP_APP}.control</string>`
  )
  rewrite(
    'mobile/apps/tsCameraman/App/Info.plist',
    '<string>tscameraman</string>',
    `<string>${CAMERAMAN_DEVELOP_SCHEME}</string>`
  )
  rewrite(
    'mobile/apps/tsCameramanAndroid/app/src/main/AndroidManifest.xml',
    'android:scheme="tscameraman"',
    `android:scheme="${CAMERAMAN_DEVELOP_SCHEME}"`
  )
  rewrite(
    'mobile/apps/tsCameramanAndroid/app/build.gradle.kts',
    'applicationId = "app.teamstation.cameraman"',
    `applicationId = "${CAMERAMAN_DEVELOP_APP}"`
  )
  rewrite(
    'mobile/apps/tsCameramanAndroid/app/src/main/res/values/strings.xml',
    '<string name="app_name">TS Cameraman</string>',
    `<string name="app_name">${CAMERAMAN_DEVELOP_NAME}</string>`
  )
}

/** The server a field app signs in to and reports to. Master stays on production. */
export function fieldOrigin(branch: string | undefined): string {
  if (isMasterBranch(branch)) return 'https://app.teamstation.app'
  return DEVELOP_ORIGIN
}

/**
 * The host a field app's sign-in links are mailed from, which opens that app:
 * the deployment's appLinks.json gives each one its own, and the server
 * answers that host's apple-app-site-association and assetlinks.json for it
 * alone. The develop ids and Distributor have none, so their builds ask for
 * ordinary web links.
 */
export const FIELD_LINK_ORIGINS: Readonly<Record<string, string>> = {
  [DIRECTOR_APP]: 'https://director.teamstation.app',
  [CAMERAMAN_APP]: 'https://cameraman.teamstation.app'
}

/**
 * Writes the gitignored clientConfig.json a field app's Xcode and Gradle
 * builds read for their team and the link host of the app id they publish.
 */
export function writeFieldClientConfig(appDir: string, app: string): void {
  const appOrigin = FIELD_LINK_ORIGINS[app]
  writeFileSync(
    path.join(appDir, 'clientConfig.json'),
    JSON.stringify({
      appleTeamId: FIELD_TEAM,
      ...(appOrigin == null ? {} : { appOrigin })
    }) + '\n',
    { mode: 0o600 }
  )
}

/**
 * The xcodebuild arguments every field archive takes: the
 * clientConfig.xcconfig scripts/clientConfig.mjs wrote for the app, which
 * names the team, the link host and the entitlements, as the app's own build
 * scripts pass it; and the server the app signs in to and reports to
 * (Info.plist's TSPrimaryHost), which the xcconfig does not carry.
 */
export function fieldLinkSettings(
  appDir: string,
  branch: string | undefined
): string[] {
  return [
    '-xcconfig',
    `${appDir}/clientConfig.xcconfig`,
    'SWIFT_ENABLE_EXPLICIT_MODULES=NO',
    `TS_PRIMARY_HOST=${new URL(fieldOrigin(branch)).host}`
  ]
}

async function archiveFieldApp(
  ctx: Stage,
  appDir: string,
  entitlements: string,
  project: string,
  scheme: string,
  app: string
): Promise<{ ipa: string; dsyms: string; build: string }> {
  const root = developRoot(ctx)
  writeFieldClientConfig(path.join(root, appDir), app)
  await ctx.sh(
    `node scripts/clientConfig.mjs ${appDir} --entitlements ${entitlements}`
  )
  const build = ctx.getBuildNumber(app)
  const archived = await ctx.apple.archive({
    project,
    scheme,
    configuration: 'Release',
    version: FIELD_VERSION,
    buildNumber: build,
    xcargs: fieldLinkSettings(appDir, ctx.run.branch)
  })
  if (archived.ipa == null) throw new Error('No IPA was exported')
  return { ipa: archived.ipa, dsyms: archived.dsyms, build }
}

export async function archiveDirector(ctx: Stage): Promise<void> {
  const app = fieldAppId(DIRECTOR_APP, DIRECTOR_DEVELOP_APP, ctx.run.branch)
  if (app === DIRECTOR_DEVELOP_APP)
    applyFieldDevelopIdentity(developRoot(ctx), 'director')
  // Absolute: bootstrap.sh changes directory, then looks up bootstrapNdi.sh
  // relative to the path it was started with.
  await ctx.sh('bash "$PWD/mobile/apps/tsDirector/scripts/bootstrap.sh"')
  const { ipa, dsyms, build } = await archiveFieldApp(
    ctx,
    'mobile/apps/tsDirector',
    'App/Director.entitlements',
    'mobile/apps/tsDirector/Director.xcodeproj',
    'Director',
    app
  )
  await ctx.artifacts.save('director-ipa', ipa)
  // The xcarchive is not kept, so these are what symbolicate a crash report.
  await ctx.artifacts.save('director-dsym', dsyms)
  await ctx.publish({
    app,
    platform: 'ios',
    path: ipa,
    version: FIELD_VERSION,
    buildNumber: build
  })
}

export async function archiveCameraman(ctx: Stage): Promise<void> {
  const app = fieldAppId(CAMERAMAN_APP, CAMERAMAN_DEVELOP_APP, ctx.run.branch)
  if (app === CAMERAMAN_DEVELOP_APP)
    applyFieldDevelopIdentity(developRoot(ctx), 'cameraman')
  await ctx.sh('bash mobile/apps/tsCameraman/scripts/bootstrap.sh')
  const { ipa, dsyms, build } = await archiveFieldApp(
    ctx,
    'mobile/apps/tsCameraman',
    'App/Cameraman.entitlements',
    'mobile/apps/tsCameraman/Cameraman.xcodeproj',
    'Cameraman',
    app
  )
  await ctx.artifacts.save('cameraman-ipa', ipa)
  await ctx.artifacts.save('cameraman-dsym', dsyms)
  await ctx.publish({
    app,
    platform: 'ios',
    path: ipa,
    version: FIELD_VERSION,
    buildNumber: build
  })
}

export async function compileCameraman(ctx: Stage): Promise<void> {
  const app = fieldAppId(CAMERAMAN_APP, CAMERAMAN_DEVELOP_APP, ctx.run.branch)
  const root = developRoot(ctx)
  if (app === CAMERAMAN_DEVELOP_APP)
    applyFieldDevelopIdentity(root, 'cameraman')
  const dir = 'mobile/apps/tsCameramanAndroid'
  writeFieldClientConfig(path.join(root, dir), app)
  const sentry = sentryAndroid(ctx, CAMERAMAN_APP)
  const mapping = androidMapping(
    ctx,
    `${dir}/app`,
    sentry,
    async () => await checkedSentryCli(ctx)
  )
  const build = ctx.getBuildNumber(app)
  const host = new URL(fieldOrigin(ctx.run.branch)).host
  await ctx.sh(
    [
      'test -f app/debug.keystore || keytool -genkeypair',
      '-keystore app/debug.keystore -alias androiddebugkey',
      '-keyalg RSA -keysize 2048 -validity 10000',
      '-storepass android -keypass android',
      "-dname 'CN=Android Debug,O=Android,C=US'"
    ].join(' '),
    { cwd: dir }
  )
  await ctx.sh(
    [
      "cat > mason-version.gradle << 'EOF'",
      'gradle.beforeProject { project ->',
      "  project.plugins.withId('com.android.application') {",
      "    project.extensions.getByName('androidComponents').finalizeDsl { android ->",
      "      android.defaultConfig.versionCode = Integer.parseInt(System.getenv('MASON_BUILD_NUMBER'))",
      "      android.defaultConfig.versionName = System.getenv('MASON_APP_VERSION')",
      '    }',
      '  }',
      '}',
      'EOF',
      './gradlew --no-daemon --init-script mason-version.gradle :app:assembleRelease'
    ].join('\n'),
    {
      cwd: dir,
      env: {
        MASON_BUILD_NUMBER: build,
        MASON_APP_VERSION: FIELD_VERSION,
        TS_PRIMARY_HOST: host,
        // Crashes only: Mason's Cameraman builds carry no log DSN.
        TS_SENTRY_CRASH_DSN: sentry.dsn,
        ...mapping.env
      }
    }
  )
  const apks = await ctx.fs.glob(`${CAMERAMAN_APK_DIR}/*.apk`)
  if (apks[0] == null) throw new Error('No Cameraman release APK was built')
  mapping.snapshot()
  await mapping.upload()
  await ctx.stash('cameraman-release', [
    `${CAMERAMAN_APK_DIR}/*.apk`,
    mapping.path
  ])
}

/** Signs the compiled Cameraman APK with the release key and publishes it. */
export async function signCameraman(ctx: Stage): Promise<void> {
  const app = fieldAppId(CAMERAMAN_APP, CAMERAMAN_DEVELOP_APP, ctx.run.branch)
  await ctx.unstash('cameraman-release')
  await ctx.sh(signApkScript(CAMERAMAN_APK_DIR), {
    env: releaseSigningEnv(ctx)
  })
  const apks = await ctx.fs.glob(`${CAMERAMAN_APK_DIR}/*.apk`)
  const apk = apks[0]
  if (apk == null) throw new Error('No Cameraman release APK was signed')
  await ctx.artifacts.save('cameraman-apk', apk)
  await ctx.artifacts.save('cameraman-mapping', CAMERAMAN_MAPPING)
  await ctx.publish({
    app,
    platform: 'android',
    path: apk,
    version: FIELD_VERSION,
    buildNumber: ctx.getBuildNumber(app)
  })
}

/**
 * The Read Me in Distributor's disk image. Mason signs it with the team's
 * development identity and does not notarize it (the team has no Developer
 * ID certificate), so Gatekeeper stops the first launch until it is allowed.
 */
export function distributorReadMe(name: string, build: string): string {
  return `${name}, build ${build} (${name} > About ${name} shows it)

1. Drag ${name} onto Applications.

2. Open it from Applications. The first time, macOS says it cannot check the
   app, because it is not notarized. Click Done, open System Settings >
   Privacy & Security, find "${name} was blocked", and click Open Anyway.
   This is needed once. (Or, in Terminal:
   xattr -dr com.apple.quarantine "/Applications/${name}.app")
   It is signed for development, so it opens only on a Mac registered to
   the TeamStation team.

3. Plug the iPad in with a USB-C cable, tap Trust on the iPad if it asks, and
   open TS Director on it, in front.

Needs macOS 15 or later.
`
}

export async function archiveDistributor(ctx: Stage): Promise<void> {
  const app = fieldAppId(
    DISTRIBUTOR_APP,
    DISTRIBUTOR_DEVELOP_APP,
    ctx.run.branch
  )
  const name =
    app === DISTRIBUTOR_DEVELOP_APP
      ? DISTRIBUTOR_DEVELOP_NAME
      : DISTRIBUTOR_NAME
  const root = developRoot(ctx)
  if (app === DISTRIBUTOR_DEVELOP_APP)
    applyFieldDevelopIdentity(root, 'distributor')
  const dir = 'mobile/apps/tsDistributor'
  writeFieldClientConfig(path.join(root, dir), app)
  await ctx.sh(`node scripts/clientConfig.mjs ${dir}`)
  await ctx.sh('xcodegen generate --quiet', { cwd: dir })
  const build = ctx.getBuildNumber(app)
  const archived = await ctx.apple.archive({
    project: `${dir}/Distributor.xcodeproj`,
    scheme: 'Distributor',
    configuration: 'Release',
    destination: 'generic/platform=macOS',
    version: FIELD_VERSION,
    buildNumber: build,
    xcargs: fieldLinkSettings(dir, ctx.run.branch)
  })
  if (archived.app == null) throw new Error('No app was exported')
  // Laid out as scripts/package.sh lays it out: the app, an Applications link
  // to drag it onto, and a Read Me for the first launch.
  const image = 'distributor-image'
  const bundle = path.basename(archived.app)
  await ctx.sh(
    [
      `rm -rf ${image}`,
      `mkdir ${image}`,
      `ditto ${JSON.stringify(archived.app)} ${JSON.stringify(`${image}/${bundle}`)}`,
      `ln -s /Applications ${image}/Applications`
    ].join(' && ')
  )
  mkdirSync(path.join(root, image), { recursive: true })
  writeFileSync(
    path.join(root, image, 'Read Me.txt'),
    distributorReadMe(name, build)
  )
  const packed = 'distributor.dmg'
  await ctx.sh(
    `hdiutil create -volname ${JSON.stringify(name)} -srcfolder ${image} -ov -format UDZO ${packed}`
  )
  await ctx.artifacts.save('distributor-app', packed)
  await ctx.artifacts.save('distributor-dsym', archived.dsyms)
  await ctx.publish({
    app,
    platform: 'macos',
    path: packed,
    version: FIELD_VERSION,
    buildNumber: build
  })
}
