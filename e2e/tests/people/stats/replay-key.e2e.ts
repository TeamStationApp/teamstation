import { defineHarness } from '../../../core/spec'
import {
  checkBoxKey,
  PHONE,
  signedInBrowser
} from '../../../rigs/people/statsKeys'

/**
 * The replay's box score key at a phone's width, as the `stats-tables`
 * world's reader opens the nine-inning game's replay: one key at the deck's
 * foot defining the compact columns the replay draws (no HR, AVG or BF),
 * each pitching table's #P and S totals the sum of its pitchers' rows, and
 * the deck's last definition scrolling clear of the playback controls that
 * float over it. The replay draws its field in 3D beside the deck, so the
 * page needs the GPU browser.
 */
export default defineHarness({
  id: 'people/stats/replay-key',
  title:
    'The replay’s box score defines its compact columns, clear of the playback controls',
  kind: 'e2e',
  covers: [
    'src/app/replay/ReplayBoxScore.tsx',
    'src/app/replay/GameReplayScreen.tsx',
    'src/app/screens/StatsKey.tsx'
  ],
  stack: 'isolated',
  fixtures: ['stats-tables'],
  exclusive: false,
  surfaces: {
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 4,
  guards: [],
  faults: ['api-500', 'api-hang', 'api-garbage', 'wrong-data'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'replay-box-key': async ctx => {
      const world = await ctx.fixture('stats-tables')
      const session = await signedInBrowser(ctx, PHONE, 'reader')
      try {
        await checkBoxKey(
          ctx,
          session,
          'replay-box',
          `/games/${world.ids.nineInnings}/replay`
        )
        // The key's box score stays on the replay once its key is read.
        await ctx.checkpoint(
          'replay-box-stays',
          { expect: [{ text: '.*Totals.*' }] },
          session.m
        )
      } finally {
        await session.close()
      }
    }
  }
})
