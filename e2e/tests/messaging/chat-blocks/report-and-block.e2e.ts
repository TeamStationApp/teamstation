import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { BLOCK_COVERS, blockJourney } from './blockJourney'

/**
 * The blocking journey, then: the last Unblock leaves the blocker with
 * nobody blocked.
 */
async function reportBlockUnblock(ctx: HarnessContext): Promise<void> {
  const blocker = await blockJourney(ctx)
  const deadline = Date.now() + 10000
  let blocks = await blocker.chatBlocks()
  while (blocks.length > 0 && Date.now() < deadline) {
    await delay(250)
    blocks = await blocker.chatBlocks()
  }
  assert.equal(blocks.length, 0, 'The last Unblock must leave nobody blocked')
}

export default defineHarness({
  id: 'messaging/chat-blocks/report-and-block',
  title:
    'Report and Block hides a person’s posts on every browser until Account unblocks them',
  kind: 'e2e',
  covers: BLOCK_COVERS,
  stack: 'isolated',
  fixtures: ['chat-blocks'],
  exclusive: false,
  surfaces: {
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: [] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: { 'report-block-unblock': reportBlockUnblock }
})
