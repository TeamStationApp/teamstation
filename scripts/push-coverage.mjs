// The coverage gate for notifications on phones and browsers. Every measured
// run is recorded through `camera-focus-coverage.mjs record`, which ties its
// counters to the committed source, then the counters are merged, never the
// percentages, over this branch's production files:
//
//   combined (unit, integration and device): 95% of each changed file's
//     changed lines, overall, and of every line of a new file;
//   unit: 90% over the files of isolated logic (`unitScope`).
//
//   TS_COVERAGE_BASE=origin/develop npm run coverage.push
//
// `node scripts/push-coverage.mjs run <name>` is one run's own command, which
// `record` wraps. A milestone that ships code another way (Kotlin, Swift, a
// device run, an `.mjs` build edit) adds its run to `runs` or `mjsChecks`.
//
// The Kotlin run builds with TS_PUSH_COVERAGE=1 (JAVA_HOME a JDK 17 to 21,
// ANDROID_HOME the SDK, TS_ANDROID_DEBUG_KEYSTORE as for any debug build).
//
// The Swift and Objective-C++ run uses a Release simulator build made for
// measuring them (`-enableCodeCoverage YES` and `TS_PUSH_COVERAGE`, so
// `Push/Coverage.swift` writes each process's counters to its own
// `push-<pid>.profraw` in its temporary directory), its JavaScript bundled
// with the API at this Mac's LAN address, which the simulator reaches and
// `app/native/config.ts` accepts. `run xctest` runs `TeamStationTests` over
// the wake vectors `scripts/pushWakeVectors.ts` writes, and reduces the
// profiles it collected off the simulator with `llvm-profdata` and
// `llvm-cov export` to lcov. It needs
//
//   TS_PUSH_IOS_DEVICE    the simulator's UDID, which it never chooses
//   TS_PUSH_IOS_HOST      this Mac's LAN address
//
// and takes TS_PUSH_IOS_API_PORT (9143).
//
// The notification scenarios on a browser and on phones are end-to-end
// specs (`e2e/tests/platform/push/`), which the end-to-end runner runs against
// a pool stack.
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { basename, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { build, transformSync } from 'esbuild'

import { ASSET_LOADER } from '../src/esbuildLoaders.mjs'
import { mergeReports } from './camera-focus-coverage.mjs'
import { chatCoreResolvePlugin } from './chatCoreResolvePlugin.mjs'
import { pagedListStandInPlugin } from './pagedListStandInPlugin.mjs'
import { webSettings } from './web-build-settings.mjs'

const require = createRequire(import.meta.url)
const {
  changedLines,
  lineReportFromCounts
} = require('./changed-line-coverage.cjs')
const { coverageSource } = require('./coverage-provenance.cjs')

const base = process.env.TS_COVERAGE_BASE
if (base == null || base === '')
  throw new Error('Supply TS_COVERAGE_BASE, the ref this branch forked from')
const out = resolve('coverage/push')

/**
 * JaCoCo names a Kotlin file by its package, so its report is recorded once
 * against each source set: `PushDebugReceiver.kt` is in the debug one.
 */
const KOTLIN_ROOTS = ['android/app/src/main/java', 'android/app/src/debug/java']

/** The files of isolated logic, held to the unit bar as well. */
const unitScope = [
  /^src\/server\/push\/(config|apns|fcm|jwt|webPush|log|requests)\.ts$/,
  /^src\/app\/push\/(chatWake|chatWakeTask\.native|activeConversation|notificationAsk|notificationAskContext)\.ts$/,
  /^src\/app\/web\/sw\.ts$/,
  /^src\/app\/hooks\/useForegroundEntry\.ts$/,
  /^src\/app\/platform\/(pushDevice[^/]*|pushState|sessionStore\.native|notificationSwitches|notificationSettings[^/]*)\.ts$/,
  /^src\/app\/chat\/engine\/decrypt\.ts$/,
  /^src\/app\/chat\/chatModel\.ts$/,
  /\/push\/(PushPayload|PushNotifications|PushPermissionAsk|SessionCookie)\.kt$/,
  /\/(ChatWakeDecryptor|Push\/Push)\.swift$/
]

/**
 * Each measured run: its kind and report format as `record` takes them, and
 * the command that writes the report.
 */
const runs = [
  {
    name: 'unit',
    kind: 'unit',
    format: 'istanbul',
    // App suites run bundled, as `npm test` runs them.
    bundled: [
      'src/app/screens/AccountScreen.test.tsx',
      'src/app/hooks/useForegroundEntry.test.tsx',
      'src/app/push/activeConversation.test.tsx',
      'src/app/push/NotificationAskHost.test.tsx',
      'src/app/screens/EventRsvpModal.test.tsx',
      'src/app/App.notificationAsk.test.tsx',
      'src/app/components/modalPresence.test.tsx',
      'src/app/chat/ChatCoreGate.test.tsx',
      // Every modal is drawn through the app's own (components/Modal), and
      // these files' only change is that import: their own suites load them.
      'src/app/components/ChildCard.test.tsx',
      'src/app/player/MultiCamView.native.test.tsx',
      'src/app/scoring/OutcomePicker.test.tsx',
      'src/app/stream/StreamingScreen.test.tsx',
      'src/app/stream/settings/StreamSettingsSheet.test.tsx'
    ],
    specs: [
      'src/app/platform/notificationSwitches.test.ts',
      'src/app/platform/notificationSettings.native.test.ts',
      'src/app/push/notificationAsk.test.ts',
      'src/app/platform/pushDevice.test.ts',
      'src/app/platform/pushDevice.native.test.ts',
      'src/app/platform/sessionStore.native.test.ts',
      'src/app/platform/sessionStore.test.ts',
      'src/app/native/index.test.ts',
      'src/app/native/launchApi.test.ts',
      'src/app/push/chatWakeTask.native.test.ts',
      'src/app/push/chatWake.test.ts',
      'src/app/push/serviceWorker.test.ts',
      'src/app/chat/chatModel.test.ts',
      'src/app/chat/chatUiFollowupModel.test.ts',
      'src/app/chat/engine/decrypt.test.ts',
      'src/app/chat/engine/dmTitle.test.ts',
      'src/common/api.test.ts',
      'src/common/gameSocket.test.ts',
      'src/common/ids.test.ts',
      'src/common/observability/errors.test.ts',
      'src/server/openapi.test.ts',
      'src/server/auth/apiKeyFamilies.test.ts',
      'src/server/backgroundJobs.test.ts',
      'src/server/push/apns.test.ts',
      'src/server/push/chatWakes.test.ts',
      'src/server/push/config.test.ts',
      'src/server/push/fcm.test.ts',
      'src/server/push/log.test.ts',
      'src/server/push/requests.test.ts',
      'src/server/push/send.test.ts',
      'src/server/push/webPush.test.ts',
      'src/server/serverConfig.test.ts',
      'src/server/statsBuilder/supervisor.test.ts',
      'src/server/tess/denyList.test.ts',
      'src/test/serviceWorkerBuild.test.ts'
    ]
  },
  {
    name: 'integration',
    kind: 'integration',
    format: 'istanbul',
    bundled: [],
    specs: [
      'src/migrate/migrations/124pushNotifications.integration.test.ts',
      'src/server/routes/account.integration.test.ts',
      'src/server/account/deleteAccount.integration.test.ts',
      'src/server/routes/push.integration.test.ts',
      // A merge carries reminders over.
      'src/server/admin/people.integration.test.ts',
      // With the hold, the seen skip, and a read taking notifications down.
      'src/server/push/chatWakes.integration.test.ts',
      // Whom a wake names in full, asked of every recipient at once.
      'src/server/access.integration.test.ts',
      'src/server/routes/chatMessages.integration.test.ts',
      'src/server/routes/chatPreferences.integration.test.ts',
      'src/server/push/rsvpReminders.integration.test.ts',
      // The push queue, and the sender forked as the server forks it.
      'src/server/push/queue.integration.test.ts',
      'src/server/push/sender/main.integration.test.ts',
      // Boots the server as `npm start` does: the routes `index.ts` mounts.
      'src/server/serverStart.integration.test.ts'
    ]
  },
  // The Masonfile's cases (`coverage.mason`, which checks its own 90%).
  {
    name: 'mason',
    kind: 'unit',
    format: 'istanbul',
    command: ['npm', 'run', 'coverage.mason'],
    report: resolve('coverage/mason/coverage-final.json')
  },
  // The Kotlin push classes' JUnit run (PushPayloadTest, PushNotificationsTest,
  // PushPermissionAskTest, SessionCookieTest).
  {
    name: 'kotlin',
    kind: 'unit',
    format: 'jacoco',
    device: 'kotlin',
    report: resolve(out, 'kotlin', 'main.xml'),
    root: resolve(KOTLIN_ROOTS[0]),
    also: [
      {
        kind: 'unit',
        format: 'jacoco',
        from: resolve(out, 'kotlin', 'pushCoverage.xml'),
        root: resolve(KOTLIN_ROOTS[1])
      }
    ]
  },
  // TeamStationTests in the simulator: the decryptor over the wake vectors,
  // `Push.swift` and `RCTPush.mm`.
  { name: 'xctest', kind: 'unit', format: 'lcov', device: 'xctest' }
].map(run => ({
  report: resolve(
    out,
    run.name,
    run.format === 'lcov' ? 'push.lcov' : 'coverage-final.json'
  ),
  root: process.cwd(),
  also: [],
  ...run
}))

/**
 * `.mjs` production edits, which the gate cannot count: each is measured by
 * its own specs and checked with `changed-line-check.cjs`.
 */
const mjsChecks = [
  {
    name: 'build',
    files: ['scripts/serviceWorkerBuild.mjs', 'src/build.mjs'],
    // The second runs `build.mjs` itself, once and serving.
    specs: [
      'src/test/serviceWorkerBuild.test.ts',
      'src/buildCsp.integration.test.ts'
    ]
  }
]

function run(command, args, env = {}) {
  console.log('$', command, ...args)
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    env: { ...process.env, ...env }
  })
  if (result.status !== 0) process.exit(result.status ?? 1)
}
function git(...args) {
  const result = spawnSync('git', args, { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(result.stderr)
  return result.stdout.trim()
}

const fork = git('merge-base', base, 'HEAD')
const changed = [
  ...new Set([
    ...git('diff', '--name-only', fork).split('\n'),
    ...git('ls-files', '--others', '--exclude-standard').split('\n')
  ])
].filter(Boolean)

/** Whether a TypeScript file holds anything but types and imports. */
function runtime(path) {
  if (!/\.tsx?$/.test(path)) return true
  const { code } = transformSync(readFileSync(path, 'utf8'), {
    loader: path.endsWith('x') ? 'tsx' : 'ts',
    format: 'esm'
  })
  return (
    code.replace(/^\s*(export\s*\{\s*\};?|import\s[^;]*;)\s*$/gm, '').trim() !==
    ''
  )
}
/** This branch's production files: no tests, fixtures, generated code or types. */
const scope = changed.filter(
  path =>
    existsSync(path) &&
    (/^src\/.+\.tsx?$/.test(path) ||
      path === 'Masonfile.ts' ||
      /^android\/app\/src\/(main|debug)\/.+\.kt$/.test(path) ||
      /^ios\/.+\.(swift|mm)$/.test(path)) &&
    !/\.(test|e2e|integration|models|smoke)\./.test(path) &&
    !/\.d\.ts$/.test(path) &&
    !/(^|\/)(src\/test|[^/]*Tests?|androidTest)\//.test(path) &&
    path !== 'src/server/chat/chatTestFixture.ts' &&
    path !== 'src/server/dev/chatSeed.ts' &&
    runtime(path)
)

/** One istanbul run: mocha under V8 coverage, mapped back to the sources. */
async function istanbul(spec) {
  const temp = resolve(out, spec.name, 'tmp')
  rmSync(resolve(out, spec.name), { recursive: true, force: true })
  mkdirSync(temp, { recursive: true })
  const files = [...spec.specs]
  if (spec.bundled.length > 0) {
    const bundle = resolve('lib', `push-${spec.name}-tests.cjs`)
    mkdirSync('lib', { recursive: true })
    // As build-scoring-tests.mjs bundles them for `npm test`.
    await build({
      ...webSettings,
      plugins: [
        ...webSettings.plugins,
        chatCoreResolvePlugin(),
        pagedListStandInPlugin()
      ],
      alias: {
        ...webSettings.alias,
        'react-native/Libraries/Utilities/DevLoadingView':
          './src/test/tvDevLoadingStub.ts',
        'react-native-webview': './src/test/eventWebViewStub.tsx',
        'react-native-maps': './src/test/eventNativeMapStub.tsx',
        '@react-native-clipboard/clipboard': './src/test/eventClipboardStub.ts',
        '@react-native-community/geolocation': './src/test/geolocationStub.ts',
        '@react-native/assets-registry/registry':
          'react-native-web/dist/modules/AssetRegistry'
      },
      stdin: {
        contents: [
          "import { describe } from 'mocha'",
          ...spec.bundled.map(
            file => `describe('', () => {\n  require('./${file}')\n})`
          )
        ].join('\n'),
        resolveDir: process.cwd(),
        sourcefile: `push-${spec.name}-entry.ts`
      },
      outfile: bundle,
      platform: 'node',
      format: 'cjs',
      bundle: true,
      jsx: 'automatic',
      external: [
        'react',
        'react-dom',
        'three',
        '@react-three/fiber',
        '@react-three/test-renderer',
        'jsdom',
        'mocha',
        'chai'
      ],
      sourcemap: true,
      define: {
        __DEV__: 'true',
        TS_CHAT_NODE_ADDON: JSON.stringify(
          resolve('src/common/chatCrypto/node/chat_crypto.node')
        ),
        TS_API_BASE_URL: JSON.stringify('/api/v1'),
        'process.env.TS_SENTRY_DSN': JSON.stringify(''),
        'process.env.TS_SENTRY_CRASH_DSN': JSON.stringify(''),
        'process.env.NODE_ENV': JSON.stringify('test')
      },
      loader: ASSET_LOADER
    })
    files.push(bundle)
  }
  run(
    'node_modules/.bin/mocha',
    [
      '-r',
      'sucrase/register',
      '-r',
      './src/test/scoringDomSetup.cjs',
      '--timeout',
      '60000',
      '--exit',
      ...files
    ],
    { NODE_V8_COVERAGE: temp }
  )
  c8Report(temp, resolve(out, spec.name))
  rmSync(temp, { recursive: true, force: true })
}

/** Node's V8 coverage in `temp`, mapped to this branch's sources in `dir`. */
function c8Report(temp, dir) {
  for (const name of readdirSync(temp)) {
    const file = resolve(temp, name)
    const value = JSON.parse(readFileSync(file, 'utf8'))
    for (const map of Object.values(value['source-map-cache'] ?? {}))
      if (map.data?.sources != null)
        map.data.sources = map.data.sources.map(source =>
          source.startsWith('file://') ? fileURLToPath(source) : source
        )
    writeFileSync(file, JSON.stringify(value))
  }
  const measured = scope.filter(path => /\.tsx?$/.test(path))
  run('node_modules/.bin/c8', [
    'report',
    '--all',
    '--temp-directory',
    temp,
    '--reporter=json',
    '--reports-dir',
    dir,
    '--exclude-after-remap',
    ...measured.flatMap(path => ['--include', path]),
    '--exclude',
    '**/*.test.*',
    '--exclude',
    '**/*.e2e.*',
    '--exclude',
    'src/test/**'
  ])
}

function required(name) {
  const value = process.env[name]
  if (value == null || value === '') throw new Error(`Supply ${name}`)
  return value
}

/** Gradle in `android/`, with a coverage build's switch on. */
function gradle(args, env = {}) {
  console.log('$ (cd android &&', ...args, ')')
  const result = spawnSync('./gradlew', ['--console=plain', ...args], {
    cwd: 'android',
    stdio: 'inherit',
    env: { ...process.env, TS_PUSH_COVERAGE: '1', ...env }
  })
  if (result.status !== 0) throw new Error(`gradle ${args.join(' ')} failed`)
}

/**
 * `pushCoverage` over `execs`, written to the run's two reports: the one it
 * records against the main source set, and the copy for the debug one.
 */
function jacocoReports(spec, execs) {
  gradle([':app:pushCoverage', '--rerun'], { TS_PUSH_EXEC: execs.join(',') })
  const xml = resolve(
    'android/app/build/reports/jacoco/pushCoverage/pushCoverage.xml'
  )
  mkdirSync(resolve(out, spec.name), { recursive: true })
  copyFileSync(xml, spec.report)
  copyFileSync(xml, spec.also[0].from)
}

/** The JUnit run of the push classes, measured. */
async function kotlinUnit(spec) {
  rmSync(resolve(out, spec.name), { recursive: true, force: true })
  gradle([
    ':app:testDebugUnitTest',
    '--tests',
    '*Push*Test',
    '--tests',
    '*SessionCookieTest',
    '--rerun'
  ])
  jacocoReports(spec, [
    resolve(
      'android/app/build/outputs/unit_test_code_coverage/debugUnitTest/testDebugUnitTest.exec'
    )
  ])
}

/** The simulator build the Swift run measures, and where it is. */
const iosBuild = {
  derived: resolve('ios/build/push'),
  get products() {
    return resolve(this.derived, 'Build/Products/Release-iphonesimulator')
  },
  get app() {
    return resolve(this.products, 'TeamStation.app')
  },
  get appex() {
    return resolve(this.app, 'PlugIns/TeamStationNotifications.appex')
  }
}

function iosApi() {
  const host = required('TS_PUSH_IOS_HOST')
  const port = Number(process.env.TS_PUSH_IOS_API_PORT ?? 9143)
  return { host, port, url: `http://${host}:${port}/api/v1` }
}

/**
 * The Release simulator build for measuring, its JavaScript bundled with the
 * API at `iosApi()` (afresh, since Babel inlines it). `entitlements` picks
 * the extension's (`TS_NSE_ENTITLEMENTS`); a second build with the other
 * only signs the extension again.
 */
function buildIos(
  udid,
  entitlements = 'TeamStationNotifications.entitlements'
) {
  run(
    'xcodebuild',
    [
      'build-for-testing',
      '-workspace',
      'ios/TeamStation.xcworkspace',
      '-scheme',
      'TeamStation',
      '-configuration',
      'Release',
      '-destination',
      `platform=iOS Simulator,id=${udid}`,
      '-derivedDataPath',
      iosBuild.derived,
      '-enableCodeCoverage',
      'YES',
      'OTHER_SWIFT_FLAGS=$(inherited) -DTS_PUSH_COVERAGE',
      `TS_NSE_ENTITLEMENTS=${entitlements}`
    ],
    {
      TS_API_BASE_URL: iosApi().url,
      EXTRA_PACKAGER_ARGS: '--reset-cache'
    }
  )
}

/** Every `push-*.profraw` the app and its extension wrote on the simulator. */
function profiles(udid) {
  const found = []
  const containers = resolve(
    homedir(),
    'Library/Developer/CoreSimulator/Devices',
    udid,
    'data/Containers/Data'
  )
  for (const kind of ['Application', 'PluginKitPlugin']) {
    const dir = resolve(containers, kind)
    if (!existsSync(dir)) continue
    for (const container of readdirSync(dir)) {
      const tmp = resolve(dir, container, 'tmp')
      if (!existsSync(tmp)) continue
      for (const name of readdirSync(tmp))
        if (/^push-\d+\.profraw$/.test(name)) found.push(resolve(tmp, name))
    }
  }
  return found
}

/** Moves the simulator's profiles into `into`, named so none overwrites another. */
function collectProfiles(udid, into) {
  mkdirSync(into, { recursive: true })
  for (const file of profiles(udid)) {
    const container = basename(resolve(file, '../..'))
    copyFileSync(file, resolve(into, `${container}-${basename(file)}`))
    rmSync(file)
  }
}

/**
 * The profiles in `dir` reduced to lcov over the app's and the extension's
 * own sources: `llvm-profdata merge`, then `llvm-cov export` against both
 * binaries.
 */
function lcovReport(spec, dir) {
  const raw = readdirSync(dir)
    .filter(name => name.endsWith('.profraw'))
    .map(name => resolve(dir, name))
  if (raw.length === 0)
    throw new Error(`No profiles were collected for ${spec.name}`)
  const profdata = resolve(out, spec.name, 'push.profdata')
  run('xcrun', ['llvm-profdata', 'merge', '-sparse', ...raw, '-o', profdata])
  const exported = spawnSync(
    'xcrun',
    [
      'llvm-cov',
      'export',
      '-format=lcov',
      // A Release simulator build holds both simulator architectures; the
      // simulator ran the arm64 one of each binary.
      '-arch',
      'arm64',
      '-arch',
      'arm64',
      '-instr-profile',
      profdata,
      resolve(iosBuild.app, 'TeamStation'),
      '-object',
      resolve(iosBuild.appex, 'TeamStationNotifications')
    ],
    { encoding: 'utf8', maxBuffer: 1 << 30 }
  )
  if (exported.status !== 0)
    throw new Error(`llvm-cov export: ${exported.stderr}`)
  // The app's and the extension's own files; not the pods linked in.
  const own = [
    resolve('ios/TeamStation'),
    resolve('ios/TeamStationNotifications')
  ]
  const records = exported.stdout.split('end_of_record\n').filter(record => {
    const file = /^SF:(.*)$/m.exec(record)?.[1]
    return file != null && own.some(dir => file.startsWith(`${dir}/`))
  })
  writeFileSync(
    spec.report,
    records.map(record => `${record}end_of_record\n`).join('')
  )
}

/** TeamStationTests on the simulator, over freshly written wake vectors. */
async function xctestRun(spec) {
  const udid = required('TS_PUSH_IOS_DEVICE')
  const dir = resolve(out, spec.name)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const vectors = resolve(dir, 'wakeVectors.json')
  run(process.execPath, [
    '-r',
    'sucrase/register',
    'scripts/pushWakeVectors.ts',
    vectors
  ])
  buildIos(udid)
  for (const file of profiles(udid)) rmSync(file)
  run(
    'xcodebuild',
    [
      'test-without-building',
      '-workspace',
      'ios/TeamStation.xcworkspace',
      '-scheme',
      'TeamStation',
      '-configuration',
      'Release',
      '-destination',
      `platform=iOS Simulator,id=${udid}`,
      '-derivedDataPath',
      iosBuild.derived,
      '-resultBundlePath',
      resolve(dir, 'push.xcresult')
    ],
    {
      TEST_RUNNER_TS_WAKE_VECTORS: vectors,
      TEST_RUNNER_TS_CHAT_OPS: resolve('src/common/chatCrypto/ops.json')
    }
  )
  collectProfiles(udid, resolve(dir, 'profraw'))
  lcovReport(spec, resolve(dir, 'profraw'))
}

if (process.argv[2] === 'run') {
  const spec = runs.find(item => item.name === process.argv[3])
  if (spec == null) throw new Error(`No run ${process.argv[3]}`)
  if (spec.device === 'kotlin') await kotlinUnit(spec)
  else if (spec.device === 'xctest') await xctestRun(spec)
  else if (spec.command != null) run(spec.command[0], spec.command.slice(1))
  else await istanbul(spec)
  process.exit(0)
}
// `record` of a report a run already wrote, under another source root or format.
if (process.argv[2] === 'copy') {
  copyFileSync(process.argv[3], process.argv[4])
  process.exit(0)
}

console.log(
  `Push coverage over ${scope.length} files:\n  ${scope.join('\n  ')}`
)
run('node', ['scripts/chatCryptoBuild.mjs', 'node', 'wasm'])
const sidecars = []
for (const spec of runs) {
  const sidecar = resolve(out, `${spec.name}.provenance.json`)
  mkdirSync(out, { recursive: true })
  run('node', [
    'scripts/camera-focus-coverage.mjs',
    '--base',
    base,
    'record',
    sidecar,
    spec.kind,
    spec.format,
    spec.report,
    spec.root,
    '--',
    process.execPath,
    'scripts/push-coverage.mjs',
    'run',
    spec.name
  ])
  sidecars.push(sidecar)
  for (const [index, extra] of spec.also.entries()) {
    const also = resolve(out, `${spec.name}-${index + 1}.provenance.json`)
    const report = `${extra.from}.recorded`
    run('node', [
      'scripts/camera-focus-coverage.mjs',
      '--base',
      base,
      'record',
      also,
      extra.kind,
      extra.format,
      report,
      extra.root,
      '--',
      process.execPath,
      'scripts/push-coverage.mjs',
      'copy',
      extra.from,
      report
    ])
    sidecars.push(also)
  }
}
for (const check of mjsChecks) {
  const report = resolve(out, 'mjs', check.name)
  run('node_modules/.bin/c8', [
    '--reporter=json',
    '--report-dir',
    report,
    ...check.files.flatMap(file => ['--include', file]),
    'node_modules/.bin/mocha',
    '-r',
    'sucrase/register',
    '--timeout',
    '120000',
    '--exit',
    ...check.specs
  ])
  run('node', [
    'scripts/changed-line-check.cjs',
    '--base',
    base,
    '--coverage',
    resolve(report, 'coverage-final.json'),
    '--ext',
    '.mjs',
    '--min',
    '95',
    ...check.files
  ])
}

// The gate: counters merged from the same committed revision.
const source = coverageSource(process.cwd(), base)
const { counts, unit } = mergeReports(
  source,
  sidecars.map(file => JSON.parse(readFileSync(file, 'utf8')))
)
const changes = Object.fromEntries(
  Object.entries(
    changedLines(git('diff', '--unified=0', fork, 'HEAD', '--', ...scope))
  ).filter(([path]) => scope.includes(path))
)
const newFiles = git('diff', '--name-only', '--diff-filter=A', fork, 'HEAD')
  .split('\n')
  .filter(path => scope.includes(path))
const gate = (lines, measured, min) =>
  lineReportFromCounts(lines, measured, () => true, {
    newFiles,
    min,
    perFileMin: min,
    newFileMin: min
  })
const combined = gate(changes, counts, 95)
const unitChanges = Object.fromEntries(
  Object.entries(changes).filter(([path]) =>
    unitScope.some(pattern => pattern.test(path))
  )
)
const units = gate(unitChanges, unit, 90)
writeFileSync(
  resolve(out, 'gate.json'),
  JSON.stringify({ source, combined, unit: units }, null, 2)
)
function print(title, result) {
  console.log(`\n${title}`)
  for (const [path, lines] of Object.entries(result.files)) {
    const total = lines.covered.length + lines.uncovered.length
    if (total === 0) continue
    const own = result.newFiles[path]
    console.log(
      `  ${path}: ${((100 * lines.covered.length) / total).toFixed(2)}% of changed lines (${lines.covered.length}/${total})` +
        (own == null ? '' : `, ${own.toFixed(2)}% of the new file`) +
        (lines.uncovered.length > 0
          ? `; uncovered ${lines.uncovered.join(',')}`
          : '')
    )
  }
  console.log(
    `  overall: ${result.percent.toFixed(2)}% (${result.covered}/${result.total})`
  )
  if (result.missing.length > 0)
    console.log(`  no counters: ${result.missing.join(', ')}`)
  for (const path of [...result.shortFiles, ...result.shortNewFiles])
    console.log(`  below the bar: ${path}`)
}
print('Combined (unit, integration and device), minimum 95%:', combined)
print('Unit only, minimum 90%:', units)
if (!combined.pass || !units.pass || combined.total === 0)
  throw new Error(
    'Push coverage gate failed: unit 90%, combined 95% per file, overall and on new files; a changed file with no counters fails'
  )
