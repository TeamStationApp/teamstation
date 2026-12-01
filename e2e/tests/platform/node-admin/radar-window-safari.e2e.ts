import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  openSignedIn,
  pause,
  scorerApi
} from '../../../rigs/platform/scoringRunner'

const WINDOW_LABEL = 'Pitch window (before and after):'

/** Every node of a maestro-d hierarchy, depth first. */
const nodes = (n: any): any[] => [n, ...(n.children ?? []).flatMap(nodes)]

/**
 * The node administrator sets the radar's pitch window on Node
 * Administration in Safari on an iPhone, where the window's wheel is one
 * adjustable element: each tap on its lower part turns it a step. Saved, the
 * node's settings hold the new window; whatever they held before is put back
 * afterwards, as the settings are the node's.
 */
export default defineHarness({
  id: 'platform/node-admin/radar-window-safari',
  title:
    'The node administrator sets the radar pitch window with Safari’s adjustable wheel',
  kind: 'e2e',
  covers: [
    'src/app/screens/NodeSettingsCard.tsx',
    'src/server/nodeSettings.ts',
    'src/server/routes/nodeAdministration.ts'
  ],
  stack: 'isolated',
  fixtures: ['scoring-game'],
  exclusive: true,
  surfaces: {
    'web-safari-ios': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'never' }]
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 3,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'node-radar-window': async ctx => {
      // The world's scorer is a node administrator.
      const world = await ctx.fixture('scoring-game')
      const api = await scorerApi(ctx, world)
      const settings = await api.nodeSettings()
      try {
        const m = await openSignedIn(ctx, '/node')
        await m.scrollUntilVisible({
          element: { text: '^Radar pitch window:.*' },
          direction: 'DOWN',
          timeout: 15000
        })
        await ctx.checkpoint('radar-row', {
          expect: [{ text: '^Radar pitch window:.*' }],
          golden: {}
        })
        await m.tapOn({ text: '^Radar pitch window:.*' })
        await m.assertVisible({
          text: `^Pitch window \\(before and after\\): ${settings.radar.pitchWindowSec} s$`
        })
        // iOS exposes this wheel as one adjustable element, not its rows.
        for (let attempt = 0; attempt < 6; attempt++) {
          const slider = nodes(await m.hierarchy()).find(n =>
            String(n.text ?? '').startsWith(WINDOW_LABEL)
          )
          if (slider?.text === `${WINDOW_LABEL} 4 s`) break
          if (slider?.bounds == null) throw new Error('Missing radar wheel')
          const { x, y, width, height } = slider.bounds
          await m.tapOn({
            point: `${Math.round(x + width / 2)},${Math.round(y + (height * 5) / 6)}`
          })
          await pause(250)
        }
        await ctx.checkpoint('wheel-at-four', {
          expect: [{ text: '^Pitch window \\(before and after\\): 4 s$' }]
        })
        await m.tapOn({ text: '^Use$' })
        await m.scrollUntilVisible({
          element: { text: '^Save$' },
          direction: 'DOWN',
          timeout: 15000
        })
        await m.tapOn({ text: '^Save$' })
        await ctx.checkpoint('radar-window-saved', {
          readBack: async () => {
            const until = Date.now() + 15000
            let saved = (await api.nodeSettings()).radar.pitchWindowSec
            while (saved !== 4 && Date.now() < until) {
              await pause(250)
              saved = (await api.nodeSettings()).radar.pitchWindowSec
            }
            expect(saved).equals(4)
          }
        })
      } finally {
        await api.setNodeSettings(settings)
      }
    }
  }
})
