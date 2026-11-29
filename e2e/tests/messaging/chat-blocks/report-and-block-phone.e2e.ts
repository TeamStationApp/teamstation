import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

import { BlockedError } from '../../../core/result'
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

/**
 * The legacy phone run also watched a second, browser client of the
 * blocker hide the peer's posts live. An app surface is handed no browser
 * beside its phone, so that check waits for one.
 */
async function secondBrowserSync(): Promise<void> {
  throw new BlockedError(
    'needs a browser beside the phone on an app surface: a browser need is for a web surface'
  )
}

export default defineHarness({
  id: 'messaging/chat-blocks/report-and-block-phone',
  title:
    'Report and Block in the app hides a person’s posts until Account unblocks them',
  kind: 'e2e',
  covers: BLOCK_COVERS,
  stack: 'isolated',
  fixtures: ['chat-blocks'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
    },
    'android-app': {
      devices: [
        { role: 'phone', needs: ['android-phone'], simulator: 'allowed' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'report-block-unblock': reportBlockUnblock,
    'second-browser-sync': secondBrowserSync
  }
})
