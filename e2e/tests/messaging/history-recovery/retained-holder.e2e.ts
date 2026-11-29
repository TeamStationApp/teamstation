import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { listed, recoveryWorld, settledApproval } from './recoveryBrowsers'

/**
 * What the upgrade scenarios need and an isolated stack does not have: a
 * pinned older web build served at the stack's own origin beside the
 * branch's, switched between while the API and every browser's origin and
 * key store stay the same, exactly as an application upgrade does.
 */
const PINNED_BUILD =
  'needs a pinned baseline web build served at the stack’s origin, switchable with the branch’s build while the API and every browser’s key store stay the same'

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
  exclusive: false,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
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
    'mixed-version-recovery': async () => {
      throw new BlockedError(PINNED_BUILD)
    },
    // Both retained profiles keep exact messages, a decrypted image and the
    // safety words through upgrade and restart; ordinary sending makes no
    // fresh boundary (legacy E10).
    'intact-upgrade': async () => {
      throw new BlockedError(PINNED_BUILD)
    }
  }
})
