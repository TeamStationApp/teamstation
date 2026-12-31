import {
  globSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { dirname, resolve } from 'node:path'

import { build } from 'esbuild'

import { ASSET_LOADER } from '../src/esbuildLoaders.mjs'
import { chatCoreResolvePlugin } from './chatCoreResolvePlugin.mjs'
import { pagedListStandInPlugin } from './pagedListStandInPlugin.mjs'
import { appFiles, tierOf } from './testTiers.mjs'
import { webSettings } from './web-build-settings.mjs'

mkdirSync('lib', { recursive: true })
const currentSetup = process.argv.includes('--current-setup')
const rosterEdit = process.argv.includes('--roster-edit')
const chunkArgument = process.argv.find(arg => arg.startsWith('--chunk-bytes='))
const chunkBytes =
  chunkArgument == null
    ? 0
    : Number(chunkArgument.slice('--chunk-bytes='.length))
if (!Number.isInteger(chunkBytes) || chunkBytes < 0)
  throw new Error(`Expected --chunk-bytes=<bytes>, got ${chunkArgument}`)
const chunkDir =
  process.argv
    .find(arg => arg.startsWith('--chunk-dir='))
    ?.slice('--chunk-dir='.length) ?? 'lib'
const selectedFiles = process.argv
  .filter(arg => arg.startsWith('--spec='))
  .map(arg => arg.slice('--spec='.length))
const output = process.argv
  .find(arg => arg.startsWith('--output='))
  ?.slice('--output='.length)
const files =
  selectedFiles.length > 0
    ? selectedFiles
    : currentSetup
      ? globSync([
          'src/app/scoring/*.test.tsx',
          'src/app/field/*.test.tsx',
          'src/app/sync/*.test.tsx',
          'src/app/hooks/*.test.tsx',
          'src/app/screens/CoachGameScreen.test.tsx'
        ])
      : // `--tier=integration` bundles the app files that need a server; the default
        // is the unit tier's.
        appFiles(tierOf(process.argv.slice(2)))
// Chunk mode writes its own bundles alone.
const extraFiles =
  rosterEdit && chunkBytes === 0
    ? globSync([
        'src/app/App*.test.tsx',
        'src/app/navigation/*.test.tsx',
        'src/app/screens/PlayerScreen.test.tsx',
        'src/app/screens/PlayerSettingsTab.test.tsx',
        'src/app/screens/fullName.test.tsx'
      ])
    : []
/**
 * `--chunk-bytes=B` splits the files, in order of their paths, into bundles in
 * `--chunk-dir` (lib) of about B bytes of test source each, for
 * run-unit-tests.mjs to run in processes of their own. Each bundle is a run of
 * consecutive files, so every file follows only files that came before it in
 * a single bundle of them all. `scoring-tests-chunks.json` lists each bundle with its test files
 * and the bytes of test source in them.
 */
function chunked(maxBytes) {
  const bundles = []
  let bundle
  for (const file of [...files].sort()) {
    const bytes = statSync(file).size
    if (bundle == null || (bundle.bytes > 0 && bundle.bytes + bytes > maxBytes))
      bundles.push((bundle = { bytes: 0, files: [] }))
    bundle.bytes += bytes
    bundle.files.push(file)
  }
  return bundles.map((bundle, index) => ({
    ...bundle,
    outfile: `${chunkDir}/scoring-tests-chunk-${index}.cjs`
  }))
}
if (chunkBytes > 0) {
  mkdirSync(chunkDir, { recursive: true })
  for (const stale of globSync(`${chunkDir}/scoring-tests-chunk*`))
    rmSync(stale)
}
const entries =
  chunkBytes > 0
    ? chunked(chunkBytes)
    : [
        {
          files,
          outfile:
            output ??
            (currentSetup
              ? 'lib/current-setup-tests.cjs'
              : 'lib/scoring-tests.cjs')
        }
      ]
/**
 * Each file loads inside a suite of its own, untitled so test titles and
 * --grep match as before. A hook a file declares outside its describe
 * blocks then runs for that file's tests, not for every test bundled.
 */
function entrySource(files) {
  return [
    "import { describe } from 'mocha'",
    ...files.map(file => `describe('', () => {\n  require('./${file}')\n})`)
  ].join('\n')
}
const options = {
  ...webSettings,
  plugins: [
    ...webSettings.plugins,
    chatCoreResolvePlugin(),
    pagedListStandInPlugin(),
    {
      name: 'native-initials-measurement-unit',
      setup(build) {
        // `phoneDefensiveField` is the field with the phones' drag card: a
        // second copy of it beside the web's.
        build.onResolve({ filter: /\/DefensiveField$/ }, args =>
          args.importer.endsWith('/test/phoneDefensiveField.tsx')
            ? {
                path: resolve('src/app/scoring/DefensiveField.tsx'),
                suffix: '?phone'
              }
            : undefined
        )
        build.onLoad({ filter: /\/DefensiveField\.tsx$/ }, args =>
          args.suffix === '?phone'
            ? {
                contents: readFileSync(args.path, 'utf8').replace(
                  "from './RosterDrag'",
                  "from './RosterDrag.native'"
                ),
                loader: 'tsx'
              }
            : undefined
        )
        build.onLoad({ filter: /app\/tv\/remote\.ts$/ }, args => ({
          contents: readFileSync(args.path, 'utf8').replace(
            "import * as ReactNative from 'react-native'",
            "import * as ReactNative from '../../test/tvRemoteRuntime'"
          ),
          loader: 'ts'
        }))
        build.onLoad({ filter: /FittedInitials\.native\.tsx$/ }, args => ({
          contents: readFileSync(args.path, 'utf8').replace(
            "from 'react-native'",
            "from '../../test/nativeInitialsTextStub'"
          ),
          loader: 'tsx'
        }))
      }
    }
  ],
  // Native SVG adapter tests use the package's web renderer and web asset registry.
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
    'esbuild',
    'chai',
    // Its Node build finds its own WebAssembly by import.meta.url, which a
    // CommonJS bundle empties: it is required at run time instead.
    '@sqlite.org/sqlite-wasm'
  ],
  sourcemap: true,
  define: {
    __DEV__: 'true',
    TS_CHAT_NODE_ADDON: JSON.stringify(
      resolve('src/common/chatCrypto/node/chat_crypto.node')
    ),
    TS_SCHEDULER_NODE_ADDON: JSON.stringify(
      resolve('src/common/scheduler/node/scheduler.node')
    ),
    TS_API_BASE_URL: JSON.stringify('/api/v1'),
    // Tests never report; they hand startSentry a DSN and an SDK of their own.
    'process.env.TS_SENTRY_DSN': JSON.stringify(''),
    'process.env.TS_SENTRY_CRASH_DSN': JSON.stringify(''),
    'process.env.NODE_ENV': JSON.stringify('test')
  },
  // The crowd's sounds as files beside the bundle, as the web build has them.
  loader: ASSET_LOADER
}
const bundle = async entry =>
  await build({
    ...options,
    stdin: {
      contents: entrySource(entry.files),
      resolveDir: process.cwd(),
      sourcefile: 'scoring-test-entry.ts'
    },
    outfile: entry.outfile
  })

/**
 * How many roster-edit bundles one build makes. The bundles of a build share
 * one parse of the app, and are all in memory together: more at a time is
 * faster and takes more memory.
 */
const ROSTER_EDIT_BATCH = 8
/**
 * The roster-edit files' indexes in batches, each of files from one folder. A
 * build keeps one copy of a module for all its bundles, and PagedListStandIn is
 * strict in it when a test imports it directly, as some screens' tests do, but
 * not when only the app does. With today's imports, keeping the folders apart
 * gives every bundle the code it has built alone. A direct import in an app
 * test would add "use strict" to that module in its batch's other bundles.
 */
function rosterEditBatches() {
  const batches = []
  let folder
  for (const [index, file] of extraFiles.entries()) {
    const last = batches.at(-1)
    if (dirname(file) === folder && last.length < ROSTER_EDIT_BATCH)
      last.push(index)
    else batches.push([index])
    folder = dirname(file)
  }
  return batches
}
/** The entry of each roster-edit bundle, by its file's index: nothing on disk. */
const rosterEditEntries = {
  name: 'roster-edit-entries',
  setup(build) {
    build.onResolve({ filter: /^roster-edit-entry-\d+\.ts$/ }, args => ({
      path: resolve(args.path)
    }))
    build.onLoad({ filter: /[\\/]roster-edit-entry-\d+\.ts$/ }, args => ({
      contents: entrySource([
        extraFiles[Number(/-(\d+)\.ts$/.exec(args.path)[1])]
      ]),
      resolveDir: process.cwd(),
      loader: 'ts'
    }))
  }
}
/** Bundles of their own for these roster-edit files, by index, in one build. */
const bundleRosterEdit = async indexes =>
  await build({
    ...options,
    // First, so no other plugin claims an entry by its path.
    plugins: [rosterEditEntries, ...options.plugins],
    entryPoints: indexes.map(index => ({
      in: `roster-edit-entry-${index}.ts`,
      out: `roster-edit-${index}-tests`
    })),
    outdir: 'lib',
    outExtension: { '.js': '.cjs' }
  })

// Each of these builds parses the app; at once, they would multiply peak memory.
for (const entry of entries) await bundle(entry)
// A batch shares one parse; one batch at a time bounds the bundles in memory.
for (const batch of rosterEditBatches()) await bundleRosterEdit(batch)
if (chunkBytes > 0)
  writeFileSync(
    `${chunkDir}/scoring-tests-chunks.json`,
    JSON.stringify(
      entries.map(({ outfile, bytes, files }) => ({
        file: outfile,
        bytes,
        files
      })),
      null,
      2
    ) + '\n'
  )
