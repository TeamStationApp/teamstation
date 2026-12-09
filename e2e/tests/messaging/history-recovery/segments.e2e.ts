import assert from 'node:assert/strict'

import { baseline } from '../../../core/baselines'
import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  approve,
  firstSegment,
  parkedBeforeChatAge,
  posts,
  recoveryWorld,
  secondSegment,
  SEGMENT
} from './recoveryBrowsers'

/** The send banner a server without history recovery shows, once. */
const BASELINE_LIMIT =
  'This server requires the current chat key before you can send.'

const { first, second, third, during } = SEGMENT

/**
 * What these scenarios need and an isolated stack does not have: a relay in
 * front of the API that holds or fails one named person's history, epoch or
 * send requests in one conversation until it is told to release them, and
 * keeps a metadata-only audit of what it held.
 */
const GATE_RELAY =
  'needs a per-person gate relay in front of the stack’s API (hold or fail one person’s history, epoch or send requests in a conversation until released, with an audit of what it held); the stack’s fault server only delays every request under a path'

/** First enrollment sends fresh; the returning holder restores history with no manual approval. */
async function automaticRecovery(ctx: HarnessContext): Promise<void> {
  const r = await recoveryWorld(ctx)
  const { client, dm, old, holderOne } = await firstSegment(r)
  await r.close(old)
  await r.close(holderOne)
  const recovering = await secondSegment(r, dm.id)
  // An authorized holder returns, for automatic recovery.
  const holder = await r.attach('Hs', 'first-holder')
  await r.open(holder, dm.id)
  await r.message(holder, second)
  await r.message(recovering, first)
  assert(!(await r.body(recovering)).includes('Locked message'))
  assert(!(await r.body(holder)).includes('OLD SAFETY WORDS'))
  await r.send(recovering, during)
  await r.message(holder, during)
  await r.shot(recovering, 'automatic-history.png')
  // Restart retains all messages.
  await r.close(recovering)
  const restarted = await r.attach('Hk', 'second-holder')
  await r.open(restarted, dm.id)
  for (const text of [first, second, during]) await r.message(restarted, text)
  assert.deepEqual(
    await r.counts(restarted, [first, second, during]),
    [1, 1, 1]
  )
  const epochs = await client.chatEpochs(dm.id, 0)
  assert.deepEqual(
    epochs.epochs.map(epoch => epoch.epoch),
    [1, 2]
  )
  assert.deepEqual(
    epochs.epochs.map(epoch => epoch.chainBreak),
    [false, true]
  )
  assert.equal(await posts(client, dm.id), 3)
}

/**
 * Partial history stays locked while sending continues; the first-segment
 * holder completes recovery with no other epoch or duplicate message.
 */
async function partialThenComplete(ctx: HarnessContext): Promise<void> {
  const r = await recoveryWorld(ctx)
  const { client, dm, old, holderOne } = await firstSegment(r)
  await r.close(old)
  await r.close(holderOne)
  const holderTwo = await secondSegment(r, dm.id)
  await r.close(holderTwo)
  // The recipient resets and makes a third segment.
  const recipient = await r.attach('Ha', 'recipient-reset')
  await r.reset(recipient)
  await r.open(recipient, dm.id)
  await r.send(recipient, third)
  assert(!(await r.body(recipient)).includes(first))
  assert(!(await r.body(recipient)).includes(second))
  // Only the second-segment holder returns.
  const secondBack = await r.attach('Hk', 'second-holder')
  await r.open(secondBack, dm.id)
  await r.message(secondBack, second)
  await r.message(secondBack, third)
  await approve(secondBack)
  await r.message(recipient, second)
  assert(!(await r.body(recipient)).includes(first))
  await recipient.m.assertVisible({ text: 'Locked message', timeout: 30000 })
  await recipient.m.assertVisible({
    text: 'Some older messages have been recovered.',
    timeout: 30000
  })
  await r.send(recipient, during)
  await r.shot(recipient, 'partial-history.png')
  await r.close(secondBack)
  // The first-segment holder returns.
  const firstBack = await r.attach('Hs', 'first-holder')
  await r.open(firstBack, dm.id)
  for (const text of [first, second, third, during])
    await r.message(recipient, text)
  assert(!(await r.body(recipient)).includes('Locked message'))
  await r.shot(recipient, 'complete-history.png')
  const epochs = await client.chatEpochs(dm.id, 0)
  assert.deepEqual(
    epochs.epochs.map(epoch => epoch.epoch),
    [1, 2, 3]
  )
  assert.deepEqual(
    epochs.epochs.map(epoch => epoch.chainBreak),
    [false, true, true]
  )
  assert.equal(await posts(client, dm.id), 4)
}

/**
 * A rejoined holder with only the earlier segment's key unlocks just that
 * prefix; the segment's tip holder completes recovery with no new epoch,
 * duplicate row or approval.
 */
async function prefixHolder(ctx: HarnessContext): Promise<void> {
  const r = await recoveryWorld(ctx)
  const { client, dm, old, holderOne } = await firstSegment(r)
  await r.close(holderOne)
  await (await r.as('Hs')).leaveDm(dm.id)
  const later = 'Later history in the original encryption segment'
  await r.send(old, later)
  await r.close(old)
  await client.addDmMembers(dm.id, [r.people.Hs.userId])
  const recipient = await r.attach('Hk', 'missing-original-segment')
  await r.open(recipient, dm.id)
  await r.send(recipient, third)
  const before = await client.chatEpochs(dm.id, 0)
  assert.deepEqual(
    before.epochs.map(epoch => epoch.chainBreak),
    [false, false, true]
  )
  assert(!(await r.body(recipient)).includes(first))
  assert(!(await r.body(recipient)).includes(later))
  // The rejoined holder returns with only the earlier segment's key.
  const prefix = await r.attach('Hs', 'first-holder')
  await r.open(prefix, dm.id)
  await r.message(recipient, first)
  await r.message(recipient, third)
  assert(!(await r.body(recipient)).includes(later))
  await recipient.m.assertVisible({
    text: 'Some older messages have been recovered.',
    timeout: 30000
  })
  await recipient.m.assertVisible({ text: 'Locked message' })
  assert(!(await r.body(prefix)).includes('OLD SAFETY WORDS'))
  const outstanding = (await client.chatHistoryGrants()).requests.find(
    request =>
      request.conversationId === dm.id && request.userId === r.people.Hk.userId
  )
  assert(outstanding != null, 'A missing suffix must remain requested')
  assert.equal(outstanding.targetEpoch, 2)
  assert.equal(outstanding.coveredThroughEpoch, 1)
  await r.shot(recipient, 'prefix-only-history.png')
  await r.close(prefix)
  // The segment's tip holder returns.
  const tip = await r.attach('Ha', 'recipient-old')
  await r.open(tip, dm.id)
  for (const text of [first, later, third]) await r.message(recipient, text)
  assert(!(await r.body(recipient)).includes('Locked message'))
  assert(!(await r.body(tip)).includes('OLD SAFETY WORDS'))
  const after = await client.chatEpochs(dm.id, 0)
  assert.deepEqual(after.epochs, before.epochs)
  assert.equal(await posts(client, dm.id), 3)
  assert.deepEqual(await r.counts(recipient, [first, later, third]), [1, 1, 1])
  await r.shot(recipient, 'prefix-complete-history.png')
  r.record('prefix-results.json', {
    targetEpoch: outstanding.targetEpoch,
    prefix: outstanding.coveredThroughEpoch,
    epochs: after.epochs.map(epoch => ({
      epoch: epoch.epoch,
      chainBreak: epoch.chainBreak
    })),
    duplicateRows: false,
    manualApproval: false
  })
}

/**
 * Legacy E9 on the stack's builds. On the pinned baseline API (no history
 * recovery) the history is written; a member without its key sees the
 * server's limit once, cannot send, and the API gets no recovery-only
 * request. On the stack's own API (recovery on) a fresh start makes the
 * second segment; with `chatHistoryRecoveryEnabled` off, recovery and
 * sending with a held key still work, and another fresh start is refused,
 * in the composer and at the API.
 */
async function legacyServerLimits(ctx: HarnessContext): Promise<void> {
  parkedBeforeChatAge()
  const builds = ctx.stack.builds
  await builds.build('baseline', {
    ref: baseline('chat-history-before-recovery'),
    api: true
  })
  await builds.serve({ api: 'baseline' })
  const r = await recoveryWorld(ctx)
  const { client, dm, old, holderOne } = await firstSegment(r, ['Hc'])
  await r.close(old)
  await r.close(holderOne)
  const before = await client.chatEpochs(dm.id, 0)
  assert.equal(before.historyRecoveryVersion, undefined)
  const recipient = await r.attach('Hk', 'legacy-server-recipient')
  await r.open(recipient, dm.id)
  await recipient.m.assertVisible({ text: BASELINE_LIMIT, timeout: 30000 })
  await recipient.m.assertVisible({
    text: 'History is locked — it unlocks when another member opens TeamStation',
    timeout: 10000
  })
  assert.equal(
    (await r.body(recipient)).split(BASELINE_LIMIT).length - 1,
    1,
    'the server’s limit is shown once'
  )
  assert.equal(await r.writable(recipient), false)
  const paths = JSON.parse(
    await r.read(
      recipient,
      'return JSON.stringify(performance.getEntriesByType("resource").map(row => row.name))'
    )
  ) as string[]
  assert(paths.some(path => path.includes('/epochs')))
  assert(
    !paths.some(
      path => path.includes('scope=history') || path.includes('boxesAfter=')
    ),
    'a server without recovery never gets a recovery-only request'
  )
  assert.deepEqual((await client.chatEpochs(dm.id, 0)).epochs, before.epochs)
  await r.shot(recipient, 'baseline-server-limitation.png')
  await r.close(recipient)

  // The stack's own API, with recovery on: a fresh start.
  await builds.serve({ api: 'current' })
  const enabled = await r.attach('Hk', 'legacy-server-recipient')
  await r.open(enabled, dm.id)
  await r.send(enabled, second)
  assert(!(await r.body(enabled)).includes(first))
  const boundary = await client.chatEpochs(dm.id, 0)
  assert.equal(boundary.historyRecoveryVersion, 1)
  assert.equal(boundary.freshEpochsEnabled, true)
  assert.deepEqual(
    boundary.epochs.map(epoch => epoch.chainBreak),
    [false, true]
  )
  await r.close(enabled)

  // The same API with fresh starts off.
  await builds.serve({
    api: 'current',
    config: { chatHistoryRecoveryEnabled: false }
  })
  const disabled = await client.chatEpochs(dm.id, 0)
  assert.equal(disabled.historyRecoveryVersion, 1)
  assert.equal(disabled.freshEpochsEnabled, false)
  const recovering = await r.attach('Hk', 'legacy-server-recipient')
  await r.open(recovering, dm.id)
  await r.message(recovering, second)
  await r.send(recovering, during)
  const holder = await r.attach('Hs', 'first-holder')
  await r.open(holder, dm.id)
  for (const text of [first, second, during]) await r.message(holder, text)
  await r.message(recovering, first)
  const heldReply = 'Reply with a retained key while fresh starts are disabled'
  await r.send(holder, heldReply)
  await r.message(recovering, heldReply)
  await r.shot(recovering, 'disabled-fresh-recovered-history.png')
  await r.close(holder)
  await r.close(recovering)
  const missing = await r.attach('Hc', 'disabled-fresh-recipient')
  await r.open(missing, dm.id)
  await missing.m.assertVisible({
    text: 'New messages need the current chat key while fresh messaging is unavailable.',
    timeout: 30000
  })
  assert.equal(await r.writable(missing), false)
  assert(!(await r.body(missing)).includes(first))
  // A caller going round the disabled composer still meets the server's gate.
  const refused = JSON.parse(
    await r.read(
      missing,
      `return (async () => { const response = await fetch(${JSON.stringify(`${r.api}/chat/conversations/${dm.id}/epochs`)}, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'fresh', epoch: 3, previousKeyBox: null, signature: ${JSON.stringify(Buffer.alloc(64).toString('base64url'))}, boxes: [] }) }); return JSON.stringify({ status: response.status, body: await response.json() }) })()`
    )
  ) as { status: number; body: { details?: { reason?: string } } }
  assert.equal(refused.status, 409)
  assert.equal(refused.body.details?.reason, 'freshDisabled')
  assert.deepEqual((await client.chatEpochs(dm.id, 0)).epochs, boundary.epochs)
  assert.equal(await posts(client, dm.id), 4)
  await r.shot(missing, 'disabled-fresh-blocked.png')
  r.record('server-compatibility-results.json', {
    baseline: baseline('chat-history-before-recovery'),
    unsupportedRecoveryRequests: 0,
    recoverySurvivesDisable: true,
    heldKeySends: true,
    missingKeySendBlocked: true,
    freshPublicationRejected: true,
    epochs: boundary.epochs.length,
    posts: 4
  })
}

export default defineHarness({
  id: 'messaging/history-recovery/segments',
  title:
    'History split over encryption segments comes back from each holder, in part and then whole',
  kind: 'e2e',
  covers: [
    'src/app/chat/engine/**',
    'src/app/chat/historyStatus.ts',
    'src/app/chat/LinkDeviceScreen.tsx',
    'src/app/chat/ChatInfoScreen.tsx',
    'src/app/chat/ConversationScreen.tsx',
    'src/server/routes/chatEpochs.ts',
    'src/server/routes/chatKeys.ts',
    'src/server/chat/**',
    'src/server/index.ts'
  ],
  stack: 'isolated',
  fixtures: ['chat-recovery'],
  // A scenario serves another API on the stack (`stack-builds`).
  exclusive: true,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: ['stack-builds'],
  apps: [],
  secrets: [],
  costUsd: 0,
  // A cold stack build may take BUILD_TIMEOUT_MS (25 min); the sweep's ceiling, 3 × minutes, covers it and the scenario.
  minutes: 12,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'automatic-recovery': automaticRecovery,
    'partial-then-complete': partialThenComplete,
    'prefix-holder': prefixHolder,
    // Held history delivery keeps the prepared file, draft, focus, reader
    // anchor and unread indication (legacy E5).
    'draft-survives-recovery': async () => {
      throw new BlockedError(GATE_RELAY)
    },
    // A history outage shows its retry, and a current send still succeeds
    // (legacy E7).
    'retry-after-outage': async () => {
      throw new BlockedError(GATE_RELAY)
    },
    // Two simultaneous fresh publications make one epoch, and concurrent
    // recovery keeps every message once, with no plaintext logged (E12).
    'concurrent-fresh-publications': async () => {
      throw new BlockedError(GATE_RELAY)
    },
    // A baseline server's limit is explicit and gets no recovery-only
    // request; disabling fresh starts keeps recovery and held-key sending
    // and refuses another fresh start (legacy E9).
    'legacy-server-limits': legacyServerLimits
  }
})
