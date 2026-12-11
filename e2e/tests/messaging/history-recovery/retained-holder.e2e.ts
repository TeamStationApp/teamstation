import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

import { baseline } from '../../../core/baselines'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  listed,
  parkedBeforeChatAge,
  type Profile,
  type Recovery,
  recoveryWorld,
  settledApproval
} from './recoveryBrowsers'

const oldMessages = ['Practice begins at six', 'See you there']
const newMessage = 'Sent after resetting chat on this device'

/**
 * A holder and a recipient read the same history; the recipient's only
 * device is replaced and reset while the holder is offline. `sentAtReset`
 * is the second case: the reset recipient sends its new message straight
 * away, before it next opens the conversation.
 */
async function retained(
  ctx: HarnessContext,
  sentAtReset: boolean
): Promise<void> {
  const r = await recoveryWorld(ctx)
  // The holder and the original recipient enroll and record the history.
  const holder = await r.attach('Hc', 'holder')
  const old = await r.attach('B', 'recipient-old')
  await listed(holder, old)
  const client = await r.as('Hc')
  const dm = await client.createDm([r.people.B.userId])
  await r.open(holder, dm.id)
  await r.send(holder, oldMessages[0])
  await r.open(old, dm.id)
  await r.message(old, oldMessages[0])
  await r.send(old, oldMessages[1])
  await r.message(holder, oldMessages[1])
  // The holder goes offline; the recipient's only device is replaced.
  await r.close(holder)
  await r.discard(old)
  const recipient = await r.attach('B', 'recipient')
  await r.reset(recipient)
  await r.open(recipient, dm.id)
  await recipient.m.assertVisible({ text: 'Locked message', timeout: 30000 })
  if (sentAtReset) await r.send(recipient, newMessage)
  await r.close(recipient)

  // Holder offline: a fresh send succeeds while old plaintext remains locked.
  await r.attach('B', 'recipient')
  await r.open(recipient, dm.id)
  await r.locked(recipient, oldMessages)
  if (!sentAtReset) {
    await recipient.m.assertVisible({
      css: 'textarea[aria-label="Message"]:not([readonly])',
      timeout: 30000
    })
    await recipient.m.tapOn({ css: 'textarea[aria-label="Message"]' })
    await recipient.m.inputText({ text: newMessage })
    await recipient.m.tapOn({ text: 'Send' })
  }
  await r.message(recipient, newMessage)
  await r.locked(recipient, oldMessages)
  await r.shot(recipient, 'conversation-after.png')

  // The holder keeps old and new text; explicit approval unlocks the
  // recipient in place.
  await r.attach('Hc', 'holder')
  await r.open(holder, dm.id)
  for (const text of oldMessages) await r.message(holder, text)
  await r.message(holder, newMessage)
  await r.locked(recipient, oldMessages)
  await holder.m.tapOn({ text: 'Review', timeout: 30000 })
  await holder.m.assertVisible({ text: 'OLD SAFETY WORDS', timeout: 30000 })
  await settledApproval(r, holder)
  await r.shot(holder, 'approval-after.png')
  await holder.m.tapOn({ text: 'Approve', timeout: 30000 })
  for (const text of oldMessages) await r.message(recipient, text)
  await r.message(recipient, newMessage)
  await r.shot(recipient, 'recovered-history.png')

  // Recovered keys and message history survive the application starting
  // again from the same profile.
  await r.close(recipient)
  const restarted = await r.attach('B', 'recipient')
  await r.open(restarted, dm.id)
  for (const text of [...oldMessages, newMessage])
    await r.message(restarted, text)
}

/**
 * The pinned baseline web build (before chat history recovery), made on the
 * stack and served at its own origin: the API and every browser's origin
 * and key store stay, as an application upgrade leaves them. A page already
 * loaded keeps its JavaScript until it is opened again.
 */
async function servePinned(ctx: HarnessContext): Promise<void> {
  await ctx.stack.builds.build('baseline', {
    ref: baseline('chat-history-before-recovery')
  })
  await ctx.stack.builds.serve({ web: 'baseline' })
}

/** Ha and Hs, on the pinned build, record two messages in a direct conversation. */
async function pinnedHistory(r: Recovery): Promise<{
  dm: { id: string }
  holder: Profile
  original: Profile
}> {
  const holder = await r.attach('Ha', 'holder')
  const original = await r.attach('Hs', 'original')
  await listed(holder, original)
  const dm = await (await r.as('Ha')).createDm([r.people.Hs.userId])
  await r.open(holder, dm.id)
  await r.send(holder, PINNED.first)
  await r.open(original, dm.id)
  await r.message(original, PINNED.first)
  await r.send(original, PINNED.second)
  await r.message(holder, PINNED.second)
  return { dm, holder, original }
}

const PINNED = {
  first: 'Earlier practice details from the retained client',
  second: 'Earlier reply from the original recipient',
  fresh: 'Fresh message from the replacement identity',
  reply: 'Older client replies to the fresh message'
}

/**
 * Legacy E8: the pinned old client keeps and answers old and new history
 * after the recipient's replacement starts fresh; upgrading that same
 * retained profile enables approval, and the recipient's recovery lasts.
 */
async function mixedVersionRecovery(ctx: HarnessContext): Promise<void> {
  parkedBeforeChatAge()
  const { first, second, fresh, reply } = PINNED
  await servePinned(ctx)
  const r = await recoveryWorld(ctx)
  const client = await r.as('Ha')
  const { dm, holder, original } = await pinnedHistory(r)
  const before = await client.chatEpochs(dm.id, 0)
  assert.equal(before.epochs.length, 1)
  await r.close(holder)
  await r.close(original)

  // The recipient's replacement, on the branch's build, resets and sends.
  await ctx.stack.builds.serve({ web: 'current' })
  const recipient = await r.attach('Hs', 'replacement')
  await r.reset(recipient)
  await r.open(recipient, dm.id)
  await r.send(recipient, fresh)
  await r.locked(recipient, [first, second])

  // The older client returns without its app or keys replaced.
  await ctx.stack.builds.serve({ web: 'baseline' })
  await r.attach('Ha', 'holder')
  await r.open(holder, dm.id)
  for (const text of [first, second, fresh]) await r.message(holder, text)
  await r.send(holder, reply)
  await r.message(recipient, reply)
  await r.locked(recipient, [first, second])
  await r.shot(holder, 'legacy-retains-history.png')
  await r.close(holder)

  // The same retained profile, upgraded, approves the recovery.
  await ctx.stack.builds.serve({ web: 'current' })
  await r.attach('Ha', 'holder')
  await r.open(holder, dm.id)
  for (const text of [first, second, fresh, reply])
    await r.message(holder, text)
  await r.locked(recipient, [first, second])
  await holder.m.tapOn({ text: 'Review', timeout: 30000 })
  await holder.m.assertVisible({ text: 'OLD SAFETY WORDS', timeout: 30000 })
  await settledApproval(r, holder)
  await holder.m.tapOn({ text: 'Approve', timeout: 30000 })
  for (const text of [first, second, fresh, reply])
    await r.message(recipient, text)
  await r.shot(recipient, 'mixed-version-recovered.png')
  await r.close(recipient)
  const restarted = await r.attach('Hs', 'replacement')
  await r.open(restarted, dm.id)
  for (const text of [first, second, fresh, reply])
    await r.message(restarted, text)
  const after = await client.chatEpochs(dm.id, 0)
  assert.deepEqual(after.epochs[0], before.epochs[0])
  assert.deepEqual(
    after.epochs.map(epoch => epoch.chainBreak),
    [false, true]
  )
  assert.equal(
    (await client.chatMessages(dm.id)).filter(row => row.kind === 'post')
      .length,
    4
  )
  r.record('mixed-build-results.json', {
    baseline: baseline('chat-history-before-recovery'),
    retainedOrigin: r.origin,
    retainedStore: true,
    posts: 4,
    approvalRequired: true,
    restartReadable: true
  })
}

/** A one-pixel PNG, the image both profiles must decode. */
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgZGD4DwABCAEBfBRbtQAAAABJRU5ErkJggg==',
  'base64'
)
const PIXEL_NAME = 'retained-practice-image.png'

/** Whether the profile shows the conversation's image, decoded. */
async function imageReadable(r: Recovery, p: Profile): Promise<void> {
  await p.m.assertVisible({
    css: `[aria-label="${PIXEL_NAME}"]`,
    timeout: 30000
  })
  const deadline = Date.now() + 30000
  while (Date.now() < deadline) {
    const decoded = await r.read(
      p,
      `return [...document.querySelectorAll('[aria-label="${PIXEL_NAME}"] img')].some(image => image.complete && image.naturalWidth === 1 && image.naturalHeight === 1)`
    )
    if (decoded === 'true') return
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error('The retained encrypted image must decode')
}

/** The sixteen safety words the profile shows for the conversation. */
async function safetyWords(
  r: Recovery,
  p: Profile,
  dmId: string
): Promise<string> {
  await p.m.openLink({ link: `${r.origin}/chat/${dmId}/members` })
  await p.m.tapOn({ css: '[aria-label^="Safety words with "]', timeout: 30000 })
  await p.m.assertVisible({
    css: '[data-testid="chat-safety-group-0"]',
    timeout: 30000
  })
  const words = await r.read(
    p,
    'return [...document.querySelectorAll(\'[data-testid^="chat-safety-group-"]\')].map(node => node.textContent).join(" ")'
  )
  assert.equal(words.trim().split(/\s+/).length, 16)
  assert(!words.includes('—'))
  await r.open(p, dmId)
  return words
}

/**
 * Legacy E10: both retained profiles keep their exact messages, a
 * decrypted image and their safety words through the upgrade and a
 * restart, and ordinary sending afterwards makes no fresh boundary.
 */
async function intactUpgrade(ctx: HarnessContext): Promise<void> {
  parkedBeforeChatAge()
  const { first, second } = PINNED
  await servePinned(ctx)
  const r = await recoveryWorld(ctx)
  const client = await r.as('Ha')
  const { dm, holder, original } = await pinnedHistory(r)
  const file = ctx.artifact(PIXEL_NAME)
  writeFileSync(file, PIXEL)
  // The chooser is the operating system's: the input is shown, and
  // maestro-d sets the file it would have returned.
  await r.read(
    holder,
    `window.recoveryInputClick = HTMLInputElement.prototype.click; HTMLInputElement.prototype.click = function () { if (this.type === 'file') { this.style.display = 'block'; this.style.width = '200px'; this.style.height = '30px'; return } return window.recoveryInputClick.call(this) }; return true`
  )
  try {
    await holder.m.tapOn({ text: 'Attach' })
    await holder.m.uploadFile({ css: 'input[type="file"]', path: file })
    await holder.m.assertVisible({
      text: 'Remove ' + PIXEL_NAME,
      timeout: 30000
    })
  } finally {
    await r.read(
      holder,
      'HTMLInputElement.prototype.click = window.recoveryInputClick; delete window.recoveryInputClick; return true'
    )
  }
  const caption = 'Image shared before upgrading either device'
  await r.send(holder, caption)
  await r.message(original, caption)
  for (const p of [holder, original]) await imageReadable(r, p)
  const safetyBefore = [
    await safetyWords(r, holder, dm.id),
    await safetyWords(r, original, dm.id)
  ]
  assert.equal(safetyBefore[0], safetyBefore[1])
  const epochsBefore = await client.chatEpochs(dm.id, 0)
  const messagesBefore = await client.chatMessages(dm.id)
  assert.equal(epochsBefore.epochs.length, 1)
  await r.shot(original, 'intact-before.png')
  await r.close(holder)
  await r.close(original)

  // Both retained profiles upgrade to the branch's build.
  await ctx.stack.builds.serve({ web: 'current' })
  for (const [key, label] of [
    ['Ha', 'holder'],
    ['Hs', 'original']
  ]) {
    const p = await r.attach(key, label)
    await r.open(p, dm.id)
    for (const text of [first, second, caption]) await r.message(p, text)
    await imageReadable(r, p)
  }
  assert.deepEqual(
    [
      await safetyWords(r, holder, dm.id),
      await safetyWords(r, original, dm.id)
    ],
    safetyBefore
  )
  assert.deepEqual(
    (await client.chatEpochs(dm.id, 0)).epochs,
    epochsBefore.epochs
  )
  assert.deepEqual(await client.chatMessages(dm.id), messagesBefore)
  await r.shot(original, 'intact-after.png')
  const continued = 'Ordinary reply after upgrading with keys intact'
  await r.send(original, continued)
  await r.message(holder, continued)
  await r.close(holder)
  await r.close(original)

  // And again after a restart.
  for (const [key, label] of [
    ['Ha', 'holder'],
    ['Hs', 'original']
  ]) {
    const restarted = await r.attach(key, label)
    await r.open(restarted, dm.id)
    for (const text of [first, second, caption, continued])
      await r.message(restarted, text)
    await imageReadable(r, restarted)
    assert.equal(await safetyWords(r, restarted, dm.id), safetyBefore[0])
    await r.close(restarted)
  }
  assert.deepEqual(
    (await client.chatEpochs(dm.id, 0)).epochs,
    epochsBefore.epochs
  )
  const posts = (await client.chatMessages(dm.id)).filter(
    row => row.kind === 'post'
  )
  assert.equal(posts.length, 4)
  r.record('intact-upgrade-results.json', {
    baseline: baseline('chat-history-before-recovery'),
    conversationId: dm.id,
    posts: posts.map((post, index) => ({
      id: post.id,
      body: [first, second, caption, continued][index]
    })),
    attachment: { messageId: posts[2].id, fileName: PIXEL_NAME },
    safetyWordsUnchanged: true,
    encryptedMessagesUnchanged: true,
    imageDecodedOnBothVersionsAndRestart: true,
    freshBoundaries: 0,
    epochs: 1,
    postCount: 4
  })
}

export default defineHarness({
  id: 'messaging/history-recovery/retained-holder',
  title:
    'A reset recipient sends at once, and a returning holder’s approval unlocks its history in place',
  kind: 'e2e',
  covers: [
    'src/app/chat/engine/**',
    'src/app/chat/historyStatus.ts',
    'src/app/chat/LinkDeviceScreen.tsx',
    'src/app/chat/ChatInfoScreen.tsx',
    'src/app/chat/ConversationScreen.tsx',
    'src/server/routes/chatEpochs.ts',
    'src/server/routes/chatKeys.ts',
    'src/server/chat/**'
  ],
  stack: 'isolated',
  fixtures: ['chat-recovery'],
  // The upgrade scenarios serve another web build on the stack (`stack-builds`).
  exclusive: true,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: ['stack-builds'],
  apps: [],
  secrets: [],
  costUsd: 0,
  // A cold stack build may take BUILD_TIMEOUT_MS (25 min); the sweep's ceiling, 3 × minutes, covers it and the scenario.
  minutes: 11,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'fresh-send-while-holder-offline': async ctx => {
      await retained(ctx, false)
    },
    'sent-at-reset-then-approved': async ctx => {
      await retained(ctx, true)
    },
    // The pinned old client keeps and answers old and new history; upgrading
    // that same retained profile enables approval and durable recipient
    // recovery (legacy E8).
    'mixed-version-recovery': mixedVersionRecovery,
    // Both retained profiles keep exact messages, a decrypted image and the
    // safety words through upgrade and restart; ordinary sending makes no
    // fresh boundary (legacy E10).
    'intact-upgrade': intactUpgrade
  }
})
