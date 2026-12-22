// Mocha's spec reporter, which also writes the run's case counts to the file
// TS_MODEL_CASES names, as `{ passed, failed, skipped, hooksFailed }`: how
// `npm run test.models` (scripts/testModels.mjs) learns each eval's pass rate.
// Every case of the run counts. Mocha files the tests of an imported module
// under the importing file, so an eval reaches no `.test` module through its
// relative imports (a guard in scripts/testModels.test.ts follows them): its
// cases are its own.
'use strict'

const { writeFileSync } = require('node:fs')
const { reporters } = require('mocha')

class ModelReporter extends reporters.Spec {
  constructor(runner, options) {
    super(runner, options)
    const file = process.env.TS_MODEL_CASES
    if (file == null || file === '') return
    const cases = { passed: 0, failed: 0, skipped: 0, hooksFailed: 0 }
    const count = key => () => {
      cases[key] += 1
    }
    runner.on('pass', count('passed'))
    // Mocha sends `fail` for a failed hook too; that is no case of its own,
    // and the cases it kept from running were never counted.
    runner.on('fail', test => {
      if (test?.type === 'hook') cases.hooksFailed += 1
      else cases.failed += 1
    })
    runner.on('pending', count('skipped'))
    runner.once('end', () => {
      writeFileSync(file, JSON.stringify(cases))
    })
  }
}

module.exports = ModelReporter
