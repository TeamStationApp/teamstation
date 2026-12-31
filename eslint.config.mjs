import standardConfig from 'eslint-config-standard-kit'

// Every modal of the app's is counted while on show (`modalPresence`), so
// the ask about notifications never stacks on one: React Native's own
// `Modal` is drawn only through the app's.
const appModal = {
  // By name, so the TV code's `import * as ReactNative` stays allowed.
  selector:
    "ImportDeclaration[source.value='react-native'] > ImportSpecifier[imported.name='Modal']",
  message: "Use the app's Modal (src/app/components/Modal)."
}

// One module decides whether motion is reduced: nothing else in the app asks
// the system, the page or Reanimated.
const oneMotionAnswer =
  'Ask src/app/components/useMotionPreference whether motion is reduced.'
const motionReads = [
  'Identifier[name=/^(useReducedMotion|isReduceMotionEnabled)$/]',
  "Literal[value='reduceMotionChanged']",
  'Literal[value=/prefers-reduced-motion/]',
  'TemplateElement[value.raw=/prefers-reduced-motion/]'
].map(selector => ({ selector, message: oneMotionAnswer }))

// The same for reduced transparency, whose readers are one file for the web
// and one for the phones.
const oneTransparencyAnswer =
  'Ask watchReducedTransparency (src/app/components/reducedTransparency) whether transparency is reduced.'
const transparencyReads = [
  'Identifier[name=/^(isReduceTransparencyEnabled|isHighTextContrastEnabled)$/]',
  'Literal[value=/^(reduceTransparencyChanged|highTextContrastChanged)$/]',
  'Literal[value=/prefers-reduced-transparency/]',
  'TemplateElement[value.raw=/prefers-reduced-transparency/]'
].map(selector => ({ selector, message: oneTransparencyAnswer }))

export default [
  ...standardConfig({
    prettier: true,
    sortImports: true,
    node: true,
    react: true,
    typescript: true
  }),

  // **Type-aware rules must see the same types `npm run typecheck` does.**
  //
  // `standard-kit` turns on the project service, which picks the *nearest*
  // tsconfig — the one at the root, whose `moduleResolution` is `node`.
  // `tsconfig.app.json` deliberately resolves the way a bundler does, because
  // react-native 0.87 declares its types only inside its `exports` map and
  // Node10 resolution ignores them. Under the wrong one every
  // `from 'react-native'` is an implicit `any`, and the rules that read types
  // then draw exactly the wrong conclusions: fourteen `strict-boolean-expressions`
  // on values that are not `any` at all, and `no-unnecessary-type-assertion`
  // on three casts that are load-bearing — `--fix` removed them and broke the
  // build.
  {
    files: [
      'src/app/**/*.ts',
      'src/app/**/*.tsx',
      'src/common/**/*.ts',
      // The app's own test helpers, in its project.
      'src/test/chatWakeCases.ts',
      'src/test/fakeScoreboardSocket.ts',
      'src/test/gridDraws.ts',
      'src/test/ignoredReduceMotion.tsx',
      'src/test/PagedListStandIn.tsx',
      'src/test/responderDrag.ts',
      'src/test/scoringHelpers.ts',
      // The two-phone Safari rig projects through the app's scoring frame.
      'src/test/concurrentScoring/concurrentScoringSafari.ts',
      'src/test/concurrentScoring/concurrentScoringSafari.test.ts',
      'src/test/concurrentScoring/safariIdentity.test.ts'
    ],
    languageOptions: {
      parserOptions: { projectService: false, project: './tsconfig.app.json' }
    }
  },

  // The app's own code. A later entry replaces the rule whole for the file it
  // names, so each lists all that file must keep to.
  {
    files: ['src/app/**/*.ts', 'src/app/**/*.tsx'],
    ignores: ['src/app/**/*.test.*'],
    rules: {
      'no-restricted-syntax': [
        'error',
        appModal,
        ...motionReads,
        ...transparencyReads
      ]
    }
  },
  {
    files: ['src/app/components/Modal.tsx'],
    rules: {
      'no-restricted-syntax': ['error', ...motionReads, ...transparencyReads]
    }
  },
  {
    files: ['src/app/components/useMotionPreference.ts'],
    rules: {
      'no-restricted-syntax': ['error', appModal, ...transparencyReads]
    }
  },
  {
    files: [
      'src/app/components/reducedTransparency.ts',
      'src/app/components/reducedTransparency.native.ts'
    ],
    rules: { 'no-restricted-syntax': ['error', appModal, ...motionReads] }
  },

  // The server and its tests read their types from the server's own project,
  // as `npm run typecheck` does. Under the root tsconfig every one of them
  // would share a program holding the whole app as well, and one ESLint
  // process holding both ran out of an 8 GB heap.
  {
    files: ['src/server/**/*.ts', 'src/migrate/**/*.ts', 'src/test/**/*.ts'],
    ignores: [
      'src/test/chatWakeCases.ts',
      'src/test/fakeScoreboardSocket.ts',
      'src/test/gridDraws.ts',
      'src/test/scoringHelpers.ts',
      'src/test/scoringBrowser.e2e.ts',
      'src/test/nativeLocationFailure.ts',
      'src/test/responderDrag.ts',
      'src/test/concurrentScoring/concurrentScoringSafari.ts',
      'src/test/concurrentScoring/concurrentScoringSafari.test.ts',
      'src/test/concurrentScoring/safariIdentity.test.ts'
    ],
    languageOptions: {
      parserOptions: {
        projectService: false,
        project: './tsconfig.server.test.json'
      }
    }
  },

  {
    files: ['scripts/deploy.ts', 'scripts/deploy/**/*.ts'],
    languageOptions: {
      parserOptions: {
        projectService: false,
        project: './tsconfig.deploy.json'
      }
    }
  },
  {
    files: ['e2e/**/*.ts', 'e2e/**/*.tsx'],
    languageOptions: {
      parserOptions: {
        projectService: false,
        project: './tsconfig.e2e.json'
      }
    }
  },

  // The browser tests' helpers, outside `src`: the marker reader runs in a
  // page as well as in Node.
  {
    files: ['scripts/e2e/**/*.ts'],
    languageOptions: {
      parserOptions: {
        projectService: false,
        project: './tsconfig.e2eScripts.json'
      }
    }
  },

  {
    files: ['e2e/**/*.ts', 'e2e/**/*.tsx'],
    languageOptions: {
      parserOptions: {
        projectService: false,
        project: './tsconfig.e2e.json'
      }
    }
  },

  {
    files: [
      'scripts/stampWallClockSei.ts',
      'scripts/packedLeagueCounts.ts',
      'scripts/highsNativeSmokeModel.ts',
      'scripts/searchProbe.ts',
      'scripts/chat-history-recovery-fixtures.ts',
      'scripts/chat-history-recovery-link.ts',
      'scripts/chat-history-recovery-native-scenes.ts',
      'scripts/chat-history-recovery-peer.ts',
      'scripts/chat-history-recovery-chat2.ts',
      'scripts/pushWakeVectors.ts',
      'scripts/e2e/**/*.ts',
      'scripts/splash/**/*.ts',
      'scripts/coverage/**/*.ts',
      'scripts/testGroups.test.ts',
      'scripts/testModels.test.ts',
      'scripts/testTiers.test.ts',
      'scripts/testTools.test.ts'
    ],
    languageOptions: {
      parserOptions: {
        projectService: false,
        project: './tsconfig.scripts.json'
      }
    }
  },

  {
    files: [
      'Masonfile.ts',
      'types/mason-pipeline.d.ts',
      'scripts/buttonIconsBuild.d.mts'
    ],
    languageOptions: {
      parserOptions: { projectService: false, project: './tsconfig.mason.json' }
    }
  },

  // Global ignores need to be in their own block:
  {
    ignores: [
      '**/lib/**',
      '**/dist/**',
      // Coverage reports, and the web builds browser scripts keep beside them.
      'coverage/**',
      '.cursor/**',
      '.test-tools/**',
      'tools/**',
      // Rust: the chat crypto core and its build products.
      'crates/**',
      // The Auto-Scheduler's C++ builds: HiGHS's vendored source and CMake's
      // trees, whose compiler_depend.ts files are timestamps, not TypeScript.
      'native/highs/vendor/**',
      'native/scheduler/build/**',
      // Gradle's outputs: test and coverage reports carry their own scripts.
      'android/**/build/**',
      // Native compilation and coverage generate scripts and dependency files.
      'android/app/.cxx/**',
      'ios/build*/**',
      'ios/Pods/**',
      'native/highs/vendor/**',
      'native/scheduler/build*/**',
      'coverage/**',
      // The mobile/ workspace is a React Native monorepo with its own
      // toolchain (RN babel, Metro, Hermes) and lint conventions that
      // diverge from the Node server's standard-kit config. It has its
      // own typecheck via `npm run lint` inside each app.
      'mobile/**'
    ]
  }
]
