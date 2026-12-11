import assert from 'node:assert/strict'

import { defineHarness } from '../../../core/spec'
import { runNativeMode, uncheckedLines } from '../native-chat/nativeChatRun'

export default defineHarness({
  id: 'messaging/native-recovery/history-recovery',
  title:
    'The phone’s permission gates and history recovery beside locked history',
  kind: 'e2e',
  covers: [
    'src/app/chat/ConversationScreen.tsx',
    'src/app/chat/Composer.tsx',
    'src/app/chat/ChatUnavailable.tsx',
    'src/app/chat/chatAnnouncements.native.ts',
    'src/app/chat/engine/links.ts'
  ],
  stack: 'isolated',
  fixtures: ['native-chat'],
  exclusive: true,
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
  // The upgrade rows start on native-upgrade-baseline's develop app (the
  // oldest a stack can point at, e2e/baselines.json), which the runner has
  // Mason build; the second kind is what ctx.installApp puts over it, its
  // data kept.
  installs: {
    'upgrade-baseline-recorded': { phone: ['teamstation-baseline'] },
    'upgrade-keeps-history-and-safety-words': {
      phone: ['teamstation-baseline', 'teamstation']
    }
  },
  secrets: [],
  costUsd: 0,
  minutes: 10,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'permission-gates': async ctx => {
      assert.deepEqual(
        uncheckedLines(
          await runNativeMode(ctx, 'recovery-permissions', {
            unlinkedCheck: true
          }),
          [
            'retained account opened the M2 list',
            'native recovery preserves unlinked, read-only, closed and removed gates'
          ]
        ),
        []
      )
    },
    'draft-kept-while-history-recovers': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'recovery-draft'), [
          'retained account opened the M2 list',
          'native historical recovery preserves current composition and retained messages'
        ]),
        []
      )
    },
    'send-and-retry-after-history-outage': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'recovery-retry'), [
          'retained account opened the M2 list',
          'native historical recovery preserves current composition and retained messages'
        ]),
        []
      )
    },
    'upgrade-baseline-recorded': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'intact-record'), [
          'retained account opened the M2 list',
          'baseline retained messages, native image and safety words recorded before upgrade'
        ]),
        []
      )
    },
    'upgrade-keeps-history-and-safety-words': async ctx => {
      assert.deepEqual(
        uncheckedLines(await runNativeMode(ctx, 'intact-compare'), [
          'retained account opened the M2 list',
          'upgraded retained device and restart preserve exact messages, native image and safety words without a fresh boundary'
        ]),
        []
      )
    }
  }
})
