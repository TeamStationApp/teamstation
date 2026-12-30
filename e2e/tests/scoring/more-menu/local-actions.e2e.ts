import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { placeOffered } from '../../../rigs/fieldPointer'
import {
  check,
  overrideBases,
  press,
  ready,
  shown,
  withGame
} from '../../../rigs/scoring/port/corrections-and-more'

/**
 * Each of More's actions scored on the screen itself: the action from More
 * (Put Batter on Base to third; a Balk with a runner on first; a Batter Out
 * — Other's fielder placed and the play finished; a Dropped Third Strike
 * after two called strikes, its batter-runner called Safe), then the play
 * closes, at once or, for the dropped third strike, through Finish at-bat
 * and its correction window to the next batter. The pitch count is what the
 * action adds, and nothing but plays is written.
 */

/** The pitches the count reads after the action. */
const PITCHES: Record<string, number> = {
  'Hit by Pitch': 1,
  'Dropped Third Strike': 3
}

const local =
  (action: string) =>
  async (ctx: HarnessContext): Promise<void> => {
    await withGame(ctx, { observeNetwork: true }, async desk => {
      if (action === 'Balk')
        await overrideBases(desk, [['First base', 'Player 6']])
      if (action === 'Dropped Third Strike') {
        await press(desk, 'Called Strike')
        await press(desk, 'Called Strike')
      }
      await press(desk, 'More')
      await press(desk, action)
      if (action === 'Put Batter on Base') await press(desk, 'Third')
      if (action === 'Dropped Third Strike') {
        await shown(desk, '[aria-label="Runner decision for Jordan K."]', 30000)
        await press(desk, 'Safe')
      }
      if (action === 'Batter Out — Other') {
        await placeOffered(desk.field)
        await press(desk, 'Finish defensive play')
      }
      if (action === 'Dropped Third Strike') {
        await shown(desk, '[aria-label="Finish at-bat"]', 30000)
        await press(desk, 'Finish at-bat')
        await shown(desk, '[aria-label*="Batter Player 2"]')
      } else await ready(desk)
      await check(desk, 'scored-locally', async () => {
        await shown(desk, `[aria-label*="Pitches ${PITCHES[action] ?? 0}"]`)
        const stray = await desk.unexpected()
        expect(stray, stray.join(', ')).deep.equals([])
      })
    })
  }

export default defineHarness({
  id: 'scoring/more-menu/local-actions',
  title: "Each of More's actions is scored on the screen and closes its play",
  kind: 'e2e',
  covers: ['src/app/scoring/**', 'src/app/field/**'],
  stack: 'isolated',
  fixtures: ['scoring-field'],
  exclusive: false,
  surfaces: {
    // The field draws in 3D: a GPU, so the Mac's Chrome.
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
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'hit-by-pitch': local('Hit by Pitch'),
    'intentional-walk': local('Intentional Walk'),
    'catchers-interference': local("Catcher's Interference"),
    'put-batter-on-base': local('Put Batter on Base'),
    balk: local('Balk'),
    'batter-out-other': local('Batter Out — Other'),
    'dropped-third-strike': local('Dropped Third Strike')
  }
})
