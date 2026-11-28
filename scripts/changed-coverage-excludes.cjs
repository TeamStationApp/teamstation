'use strict'

const { nativeExcludes } = require('./app-native-excludes.cjs')

// What the changed-line gates leave out, kept here once so the server gate
// (`scripts/server-changed-coverage.mjs`), the app gate
// (`scripts/app-changed-coverage.mjs`) and a gate that merges their maps
// (`scripts/tbd-opponent-coverage.mjs`) leave out the same files.

/** The server's entry points, which no test runs. */
const serverExcludes = [
  'src/server/index.ts',
  'src/server/statsBuilder/start.ts',
  'src/migrate/cli.ts'
]

/** The app files no unit test can count a line of. */
function appExcludes() {
  return [
    // A native twin runs on a phone, never under jsdom, and its specs run
    // in the native bundles (`npm run test.playerNative`), not this one.
    ...nativeExcludes(),
    '**/*.native.ts',
    '**/*.native.spec.tsx',
    '**/*.native.spec.ts',
    // The test bundle resolves a barrel import to the implementation, so
    // src/app/components/index.ts has no coverage record of its own.
    'src/app/components/index.ts',
    // Type-only: the walk-up and cue TurboModules' codegen specs, which only
    // the native bundle loads (every other importer uses `import type`), the
    // glass's props interface, the field's prop types and the narration
    // players' shared interface. None has a line to run.
    'src/app/field/fieldTypes.ts',
    'src/app/replay/narrationPlayerTypes.ts',
    'src/app/walkup/NativeWalkUpMusic.ts',
    'src/app/scoring/NativeCueSounds.ts',
    'src/app/components/glassViewProps.ts',
    // The footers' shared props and the theme's shape: types only.
    'src/app/stream/streamFooterProps.ts',
    'src/app/theme/types.ts',
    // Tess's client shapes, which every importer takes as `import type`.
    'src/app/tess/tessTypes.ts',
    // What the scoring screen read as it opened a game: a type only.
    'src/app/scoring/scoringReads.ts',
    // TurboModule specs: codegen reads them, and loading one needs React
    // Native's native side, which no test here has.
    'src/app/**/Native*.ts',
    // Types only: nothing of them is left to run.
    'src/app/chat/chatVideoProps.ts',
    'src/app/chat/screenEngine.ts'
  ]
}

module.exports = { appExcludes, serverExcludes }
