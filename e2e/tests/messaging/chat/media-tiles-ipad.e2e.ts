import { defineHarness, type HarnessContext } from '../../../core/spec'
import { postedTiles } from '../../../rigs/chat/mediaTilesTray'

/** Tiles on a tablet, where a third of the window would be far too large. */
async function onTablet(ctx: HarnessContext): Promise<void> {
  await postedTiles(ctx, { pass: 'ipad', role: 'tablet' })
}

export default defineHarness({
  id: 'messaging/chat/media-tiles-ipad',
  title: 'Posted photos and videos are tiles of at most 160 points on an iPad',
  kind: 'e2e',
  covers: [
    'src/app/chat/ChatMediaTile.tsx',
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
  minutes: 10,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: { 'posted-tiles': onTablet }
})
