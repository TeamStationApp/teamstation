import { defineHarness } from '../../../core/spec'
import { firstMessage, HELLO, linkDevice } from './membersChat'

/**
 * P1 and P2 on an Android phone, the coach's or parent's browser page beside it
 * (`membersChat.ts`).
 */
export default defineHarness({
  id: 'messaging/phone-chat/members-chat-android',
  title:
    'A parent new to chat sends to Members from an Android phone, and a parent who chats on the web links an Android phone by six digits',
  kind: 'e2e',
  covers: [
    'src/app/chat/ChatListScreen.tsx',
    'src/app/chat/ConversationScreen.tsx',
    'src/app/chat/Composer.tsx',
    'src/app/chat/ChatDevicesScreen.tsx',
    'src/app/chat/LinkDeviceScreen.tsx',
    'src/app/chat/engine/grants.ts',
    'src/app/chat/engine/links.ts',
    'src/server/chat/**'
  ],
  stack: 'isolated',
  fixtures: ['phone-chat'],
  exclusive: false,
  surfaces: {
    // The app on the phone, the other person on the runner's browser.
    'web-chromium': {
      devices: [
        { role: 'phone', needs: ['android-phone'], simulator: 'allowed' }
      ],
      browser: { role: 'browser', needs: [] }
    }
  },
  services: [],
  apps: ['teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'first-message': async ctx => {
      await firstMessage(ctx, 'android')
      await ctx.checkpoint(
        'members-after-send',
        { expect: [{ text: HELLO }] },
        ctx.attached('phone')
      )
    },
    'link-device': async ctx => {
      await linkDevice(ctx, 'android')
      await ctx.checkpoint(
        'members-after-link',
        { expect: [{ text: HELLO }] },
        ctx.attached('phone')
      )
    }
  }
})
