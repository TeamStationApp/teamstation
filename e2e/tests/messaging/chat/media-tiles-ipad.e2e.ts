import assert from 'node:assert/strict'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { postedTiles } from '../../../rigs/chat/mediaTilesTray'
import { photoViewer } from '../../../rigs/chat/mediaTilesViewer'

/** Tiles on a tablet, where a third of the window would be far too large. */
async function onTablet(ctx: HarnessContext): Promise<void> {
  const widest = await postedTiles(ctx, { pass: 'ipad', role: 'tablet' })
  assert(widest > 0 && widest <= 161, `A tile is ${widest} points wide`)
}

export default defineHarness({
  id: 'messaging/chat/media-tiles-ipad',
  title:
    'Posted photos and videos are tiles of at most 160 points on an iPad, and open full screen',
  kind: 'e2e',
  covers: [
    'src/app/chat/ChatMediaTile.tsx',
    'src/app/chat/ChatMediaViewer.tsx',
    'src/app/chat/mediaTileLayout.ts',
    'src/app/chat/MessageBubble.tsx'
  ],
  stack: 'isolated',
  fixtures: ['web-chat'],
  exclusive: true,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'tablet', needs: ['ipad'], simulator: 'never' }]
    }
  },
  services: [],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0,
  minutes: 20,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'posted-tiles': onTablet,
    'photo-viewer': async ctx => {
      await photoViewer(ctx, { pass: 'ipad', role: 'tablet' })
    }
  }
})
