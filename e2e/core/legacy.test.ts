import { expect } from 'chai'
import { describe, it } from 'mocha'

import { legacyReport, SUITE_FILE } from './legacy'

describe('legacy', function () {
  it('a suite-named script outside e2e/ is legacy, a mocha test or a JSON file is not', function () {
    expect(SUITE_FILE.test('appletv/e2e/splash.e2e.ts')).equals(true)
    expect(SUITE_FILE.test('src/server/tess/tess.integration.ts')).equals(true)
    expect(SUITE_FILE.test('src/server/a.integration.test.ts')).equals(false)
    expect(SUITE_FILE.test('tsconfig.e2e.json')).equals(false)
  })

  it('sorts listed, unlisted and gone files', function () {
    const report = legacyReport(
      {
        tests: [],
        helpers: ['src/app/oauth/oauthWeb.e2e.ts'],
        parked: ['appletv/e2e/splash.e2e.ts', 'appletv/e2e/gone.e2e.ts']
      },
      [
        'tsconfig.e2e.json',
        'appletv/e2e/splash.e2e.ts',
        'src/app/oauth/oauthWeb.e2e.ts',
        'mobile/new.e2e.ts',
        'e2e/tests/a/b.e2e.ts'
      ]
    )
    expect(report).deep.equals({
      legacy: [],
      additions: ['mobile/new.e2e.ts'],
      gone: ['appletv/e2e/gone.e2e.ts']
    })
  })
})
