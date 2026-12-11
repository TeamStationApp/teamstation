import { defineHarness } from '../../../core/spec'
import { deleteSeenByNativeObserver } from './nativeObserver'
import { CHAT_COVERS } from './webChat'

/**
 * The coach deletes their own post from the browser while their own
 * Android phone holds it on screen (`nativeObserver.ts`).
 */
export default defineHarness({
  id: 'messaging/web-chat/deletion-native-observer-android',
  title:
    'Deleting one’s own chat message from the browser purges its pin and quote live on the same person’s Android phone',
  kind: 'e2e',
  covers: [
    ...CHAT_COVERS,
    'src/app/chat/MessageMenu.tsx',
    'src/app/chat/PinnedMessages.tsx',
    'src/app/chat/ReplyQuote.tsx',
    'src/app/chat/chatPinsModel.ts'
  ],
  stack: 'isolated',
  fixtures: ['web-chat'],
  exclusive: false,
  surfaces: {
    // The author's app on the phone, the author's browser on the runner.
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
    'delete-seen-by-native-observer': async ctx => {
      await deleteSeenByNativeObserver(ctx, 'android')
      await ctx.checkpoint(
        'deleted-original-quote',
        { expect: [{ text: 'Jump to message from .*Message deleted.*' }] },
        ctx.attached('phone')
      )
    }
  }
})
