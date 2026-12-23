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
 * Scrolls down until `text` shows, for as long as each scroll brings it
 * closer: the settings page is long, and how far one scroll goes differs
 * from phone to phone. It then stands clear of the app's floating tab bar and
 * of Safari's own, which a tap would otherwise land on.
 */
async function scrollDownTo(m: any, text: string): Promise<void> {
  const wanted = new RegExp(text, 's')
  const find = (screen: any): any =>
    nodes(screen).find(node =>
      [node.text, node.accessibilityText].some(
        said => typeof said === 'string' && wanted.test(said)
      )
    )
  let last = Infinity
  for (;;) {
    try {
      await m.scrollUntilVisible({
        element: { text },
        direction: 'DOWN',
        timeout: 15000
      })
      break
    } catch (error) {
      const y: number | undefined = find(await m.hierarchy())?.bounds?.y
      if (y == null || y >= last) throw error
      last = y
    }
  }
  for (let turn = 0; turn < 4; turn++) {
    const screen = await m.hierarchy()
    const y: number | undefined = find(screen)?.bounds?.y
    const height = Math.max(...nodes(screen).map(n => n.bounds?.height ?? 0))
    if (y == null || y < height * 0.6) return
    // Slowly, so that the page stops where the finger does.
    await m.swipe({ start: '3%,70%', end: '3%,45%', duration: 1500 })
  }
}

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
        await scrollDownTo(m, '^Radar pitch window:.*')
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
        await scrollDownTo(m, '^Save$')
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
