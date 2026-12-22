import { readFileSync } from 'node:fs'

/**
 * The TV's remote reads its events from the test's runtime, as the unit
 * bundles have it (`scripts/build-scoring-tests.mjs`).
 */
export function tvRemoteRuntimePlugin() {
  return {
    name: 'tv-remote-runtime',
    setup(build) {
      build.onLoad({ filter: /app\/tv\/remote\.ts$/ }, args => ({
        contents: readFileSync(args.path, 'utf8').replace(
          "import * as ReactNative from 'react-native'",
          "import * as ReactNative from '../../test/tvRemoteRuntime'"
        ),
        loader: 'ts'
      }))
    }
  }
}
