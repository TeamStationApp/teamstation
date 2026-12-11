// The site every runner test runs against (site.mjs): example names, never
// a real one. `npm run test.e2eRunner` imports it before each test file;
// a test that needs no site, or another, calls setSite itself.
import { setSite } from '../site.mjs'

export const TEST_SITE = {
  testingSpaceSite: {
    endpoint: 'https://spaces.example.test',
    region: 'sfo3',
    bucket: 'testing-bucket'
  },
  stackAddresses: {
    domain: 'stacks.example.test',
    pool: Array.from(
      { length: 32 },
      (_, i) => `pool-${String(i + 1).padStart(2, '0')}`
    )
  },
  mailbox: 'tester@example.test'
}

setSite(TEST_SITE)

/** This module's URL, for a test's node child to `--import`. */
export const TEST_SITE_IMPORT = import.meta.url
