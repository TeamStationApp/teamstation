import assert from 'node:assert/strict'

import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { appLink, openInApp } from '../../../rigs/app/pointAtStack'
import { chatAppKind } from '../../../rigs/chat/messageLinkUi'
import { flattenPublicHierarchy } from '../../../rigs/chat2Maestro'
import { platformOf, shot } from './phoneChat'

/**
 * The chat crypto bench on a phone (`ChatBenchScreen`): opened straight onto
 * from a stopped app, it must show `done` and `vectors ok` (the native core
 * reproduces every frozen vector), and the native core must seal and open
 * at 100 MB/s or more. The screenshot is the record.
 */
async function nativeCore(ctx: HarnessContext): Promise<void> {
  const m = ctx.attached('phone')
  const appId = ctx.app(chatAppKind(platformOf(ctx)))
  // Stopped, then opened by its link: a cold start straight onto the bench,
  // so the app never draws Home or asks any server who is signed in.
  await openInApp(m, appId, appLink('/dev/chat-bench'))
  try {
    await m.assertVisible({ text: 'Chat crypto bench', timeout: 30_000 })
  } catch {
    throw new BlockedError(
      'needs an app build made with TS_CHAT_BENCH=1: the caller’s build has no /dev/chat-bench'
    )
  }
  // 20 MiB both ways and 1,000 wraps take seconds on a phone's JavaScript
  // engine; give it minutes before calling it hung.
  await m.assertVisible({ text: 'done', timeout: 300_000 })
  // The native core must give every frozen vector's bytes, or the figures
  // below measure something that is not this protocol.
  await m.assertVisible({ text: 'vectors ok', timeout: 5_000 })
  await shot(ctx, m, 'chat-bench.png')

  const lines = flattenPublicHierarchy(await m.hierarchy())
    .map(node => node.text ?? '')
    .filter(text => /vectors|MB\/s|wraps\/s|bytes:|failed/.test(text))
  for (const line of [...new Set(lines)]) console.log(line)
  const stream = lines
    .map(line => /^stream MB\/s: ([\d.]+)/.exec(line)?.[1])
    .find(found => found != null)
  assert(stream != null, 'No stream MB/s on the screen')
  // Native code, so a figure in the tens means a debug or wrong build.
  assert(Number(stream) >= 100, `stream ${stream} MB/s < 100`)
}

export default defineHarness({
  id: 'messaging/phone-chat/crypto-bench',
  title:
    'The phone’s native chat core reproduces every frozen vector and seals at 100 MB/s or more',
  kind: 'e2e',
  covers: [
    'src/app/dev/ChatBenchScreen.tsx',
    'src/app/dev/chatBench*',
    'src/common/chatCrypto/**',
    'ios/TeamStation/ChatCrypto/**',
    'android/app/src/main/java/app/teamstation/app/chat/**'
  ],
  // The bench is drawn before the session check and needs no server.
  stack: 'none',
  fixtures: [],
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
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  scenarios: { 'native-core': nativeCore }
})
