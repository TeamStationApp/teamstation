import { expect } from 'chai'

import { OUTAGE_TILE_FREEZES } from '../../../rigs/streaming/knownAppBugs'
import { publisherOutage } from '../../../rigs/streaming/targetedScenarios'
import { defineTargeted } from '../../../rigs/streaming/targetedSpec'

/**
 * Tests the streaming fixes' claims IPAD02 (frozen tile after a recording gap) and S07 (publisher reconnect), on simulated video only.
 * See e2e/tests/streaming/README.md.
 */
export default defineTargeted({
  behaviour: 'publisher-outage',
  scenario: '45s',
  title:
    'A camera out for 45 s says so, then rejoins within 30 s, live and while the viewer is rewound',
  minutes: 14,
  covers: [
    'e2e/rigs/streaming/**',
    'src/app/player/**',
    'src/server/live/**',
    'src/server/ingest/**'
  ],
  steps: publisherOutage,
  // Switched off for app bug #631 (Case 2); delete the entry to run it again.
  disabled: OUTAGE_TILE_FREEZES,
  judge: ({ failed, steps }) => {
    expect(failed, `watchers that failed a step: see ${steps}`).deep.equals([])
  }
})
