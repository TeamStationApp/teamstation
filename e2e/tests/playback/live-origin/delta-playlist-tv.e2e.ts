import { expect } from 'chai'

import { ROOT } from '../../../core/manifest'
import { defineHarness } from '../../../core/spec'
import {
  deltaKit,
  TV_SETUP,
  tvCutCamera
} from '../../../rigs/streaming/deltaScenarios'
import { runTargeted } from '../../../rigs/streaming/targeted'
import { watcherApps } from '../../../rigs/streaming/targetedSpec'

/**
 * TeamStation TV on four live cameras whose playlists offer delta updates,
 * one of them cut for 45 s. Once the cut is older than the two minutes a
 * delta lists, the four burned-in clocks still agree within a second, live
 * and after leaving the game and opening it again: the app offers no seeking
 * in a live game. `tv-deltas.log` says whether the TV's player asked for
 * deltas and what it got.
 *
 * It has its own file, apart from `delta-playlist.e2e.ts`, because a spec's
 * devices are leased for every one of its scenarios.
 */
export default defineHarness({
  id: 'playback/live-origin/delta-playlist-tv',
  title:
    'TeamStation TV keeps four live angles in step after a cut older than a delta playlist lists',
  kind: 'e2e',
  covers: [
    'src/server/media/skippablePlaylist.ts',
    'src/server/media/livePlaylists.ts',
    'src/server/media/spacesHls.ts',
    'src/server/routes/media.ts',
    'src/app/tv/TvPlayer.tsx'
  ],
  stack: 'isolated',
  fixtures: [],
  exclusive: true,
  surfaces: {
    'web-chromium': {
      // No `tv-picture`: without one the steps that read the clocks are
      // blocked, and the record still says what the TV asked for.
      devices: [{ role: 'tv', needs: ['apple-tv'], simulator: 'never' }]
    }
  },
  services: ['stream-publisher'],
  apps: watcherApps(TV_SETUP.watchers),
  secrets: [],
  costUsd: 0,
  minutes: 15,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'cut-camera': async ctx => {
      const { failed, steps } = await runTargeted(
        ctx,
        ROOT,
        TV_SETUP,
        async session => {
          await tvCutCamera(session, deltaKit(ctx))
        }
      )
      expect(failed, `watchers that failed a step: see ${steps}`).deep.equals(
        []
      )
    }
  }
})
