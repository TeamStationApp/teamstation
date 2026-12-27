// Fails a test file that is still running after its tests have ended. A
// timer, a command or a connection a test left behind keeps the file's
// process alive, and `node --test` waits for it without a limit: with
// `--test-timeout`, which ends a test that never does, this ends the file.
// Everything the tests reported is written long before. `npm run
// test.e2eRunner` imports it before each test file.
//
// Three hangs are left to the tests. A test that blocks its own process (an
// `execFileSync` whose command never ends) is not ended: no timer of the
// process runs then. Nor is a file that waits at its top level, with a timer
// or a connection open, before its first test: no test has ended then. And a
// command that outlives the file with its inherited output open holds
// `node --test` after the file is gone, so a test stops each command it
// starts, as cliDoctorExec.test.mjs does.
import { writeSync } from 'node:fs'
import { after } from 'node:test'

/** How long a file may take to end after its last test; TS_E2E_TEST_LINGER_MS sets another. */
const LINGER_MS = Number(process.env.TS_E2E_TEST_LINGER_MS ?? 30_000)

// `node --test` itself imports this too, and has no tests of its own.
if (process.env.NODE_TEST_CONTEXT != null)
  after(() => {
    // Unreferenced: it never keeps a file that would have ended.
    setTimeout(() => {
      try {
        writeSync(
          2,
          `${process.argv[1]}: still running ${LINGER_MS} ms after its tests ended, kept by ${process.getActiveResourcesInfo().join(', ')}\n`
        )
      } finally {
        // Also when nobody reads the message any more, and the write throws.
        process.exit(1)
      }
    }, LINGER_MS).unref()
  })
