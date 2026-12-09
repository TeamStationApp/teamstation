import { expect } from 'chai'

import { runEnv } from '../../../core/runScope'
import { basicScrub, watchersFromEnv } from '../../../rigs/streaming/basicSoak'
import { minutesFromEnv } from '../../../rigs/streaming/soakSchedule'
import { defineTargeted } from '../../../rigs/streaming/targetedSpec'

/**
 * The basic streaming soak: four synthetic cameras publish steadily for 30
 * minutes (no cuts, no network shaping) while the TeamStation Develop app on
 * an iPhone and on an Android phone, Chrome and TeamStation TV watch the live
 * multi-angle view, and Safari on a second iPhone watches one angle, all
 * scrubbed on a schedule. It records whether every angle keeps
 * moving, recovers within 10 s of each scrub and lines up within a second,
 * every frame Chrome presents, and memory per process. `SOAK_MINUTES` sets
 * its length, `BASIC_WATCHERS` (a comma list) leaves watchers out, and
 * `SOAK_FRAME_LOG=0` stops Chrome logging every frame. See
 * e2e/tests/streaming/README.md.
 */
export default defineTargeted({
  group: 'basic',
  behaviour: 'four-synthetic',
  scenario: 'scrub',
  title:
    'Four synthetic cameras stream live to an iPhone, an Android phone, Chrome, TeamStation TV and iPhone Safari for 30 minutes of scrubbing, every angle moving, recovering and aligned, with no memory growth',
  minutes: 35,
  covers: [
    'e2e/rigs/streaming/**',
    'src/app/player/**',
    'src/app/tv/**',
    'src/app/screens/GameScreen.tsx',
    'src/server/live/**',
    'src/server/ingest/**'
  ],
  steps: basicScrub({
    minutes: minutesFromEnv() ?? 30,
    watchers: watchersFromEnv(),
    frameLog: runEnv().SOAK_FRAME_LOG !== '0'
  }),
  judge: ({ failed, steps }) => {
    expect(failed, `watchers that failed a step: see ${steps}`).deep.equals([])
  }
})
