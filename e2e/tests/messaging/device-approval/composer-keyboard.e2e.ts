import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { flattenPublicHierarchy } from '../../../rigs/chat2Maestro'
import {
  approvalWorld,
  approvedChat,
  dismissNotificationAsk,
  withProviders
} from './approvalChat'

const timeout = 15000

/**
 * On the phone, a message typed in the approved direct conversation keeps
 * the composer above the keyboard on iOS, and sends encrypted: it shows in
 * the conversation, and Lou's own chat device reads it.
 */
async function encryptedSendAboveKeyboard(ctx: HarnessContext): Promise<void> {
  const w = await approvalWorld(ctx)
  await withProviders(w, async (approver, lou) => {
    const { m, platform } = await approvedChat(ctx, w, approver)
    assert(platform !== 'web')
    await dismissNotificationAsk(m)
    await m.tapOn({ id: 'chat-composer', timeout })
    const message = `The ${platform} message is readable.`
    await m.inputText({ text: message })
    await m.assertVisible({ text: 'Send', timeout })
    const nodes = flattenPublicHierarchy(await m.hierarchy())
    const composer = nodes.find(n => n.id === 'chat-composer-band')?.bounds
    const keyboard = nodes.find(n => n.type === 'Keyboard')?.bounds
    if (platform === 'ios') {
      assert(composer != null && keyboard != null)
      assert(composer.y + composer.height <= keyboard.y)
    }
    await ctx.checkpoint('keyboard', { expect: [{ text: 'Send' }] }, m)
    await m.tapOn({ text: platform === 'android' ? '^Send$' : 'Send', timeout })
    await m.assertVisible({ text: message, timeout })
    // Lou's device decrypts what the phone sent.
    const deadline = Date.now() + 20000
    let read = false
    while (!read && Date.now() < deadline) {
      const latest = await lou.engine.open(w.conversationId)
      read = latest.messages.some(item => item.body === message)
      if (!read) await delay(350)
    }
    assert(read, 'The message must reach Lou encrypted for Lou')
  })
}

export default defineHarness({
  id: 'messaging/device-approval/composer-keyboard',
  title: 'A phone message sends encrypted with the composer above the keyboard',
  kind: 'e2e',
  covers: [
    'src/app/chat/ConversationScreen.tsx',
    'src/app/chat/engine/send.ts'
  ],
  stack: 'isolated',
  fixtures: ['device-approval'],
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
  minutes: 4,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: { 'encrypted-send-above-keyboard': encryptedSendAboveKeyboard }
})
