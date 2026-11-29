import { defineHarness } from '../../../core/spec'
import { peerStageForNativeReceiver } from './nativeObserver'
import { CHAT_COVERS } from './webChat'

/**
 * The peer's browser sends to the coach's iPhone, the native receiver,
 * once it is ready on each stage (`nativeObserver.ts`).
 */
export default defineHarness({
  id: 'messaging/web-chat/arrivals-native-receiver',
  title:
    'A peer’s single Send from the browser arrives live on the receiver’s iPhone, in the open chat and in its Chat list',
  kind: 'e2e',
  covers: [
    ...CHAT_COVERS,
    'src/app/chat/ChatArrivalHost.tsx',
    'src/app/chat/Composer.tsx'
  ],
  stack: 'isolated',
  fixtures: ['web-chat'],
  exclusive: false,
  surfaces: {
    // The receiver's app on the phone, the peer on the runner's browser.
    'web-chromium': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }],
      browser: { role: 'browser', needs: [] }
    }
  },
  services: [],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'peer-stage-for-native-receiver': async ctx => {
      await peerStageForNativeReceiver(ctx, 'ios')
      await ctx.checkpoint(
        'receiver-offscreen-opened',
        { expect: [{ text: 'Offscreen arrival probe .*' }] },
        ctx.attached('phone')
      )
    }
  }
})
