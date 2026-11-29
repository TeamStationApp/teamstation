import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

import { dismissNotificationAskOn } from '../../../../src/test/notificationAsk'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { flattenPublicHierarchy } from '../../../rigs/chat2Maestro'
import {
  openOnPhone,
  phoneChatFixture,
  preparePhone,
  shot,
  sideBySide,
  signInPhone
} from './phoneChat'

/** How chat names a person in a DM's members: first name, last initial. */
function shortName(name: string): string {
  const [first, last] = name.split(' ')
  return `${first} ${last.slice(0, 1)}`
}

/** All sixteen indexed safety words, in their displayed order. */
async function safetyWords(m: any, name: string): Promise<string> {
  // The members screen was just opened by a link: a tap in its first second
  // can be lost, so the row is waited for and given a moment.
  await m.assertVisible({
    text: `Safety words with ${name},.*`,
    timeout: 30000
  })
  await new Promise(resolve => setTimeout(resolve, 2000))
  await m.tapOn({ text: `Safety words with ${name},.*` })
  await m.assertVisible({ text: `Safety words with ${name}`, timeout: 30000 })
  for (let attempt = 0; attempt < 20; attempt++) {
    const groups = flattenPublicHierarchy(await m.hierarchy())
      .filter(node => /^chat-safety-group-\d+$/.test(node.id ?? ''))
      .sort((a, b) => Number(a.id!.slice(18)) - Number(b.id!.slice(18)))
    if (groups.length === 16) {
      assert.deepEqual(
        groups.map(node => node.id),
        Array.from({ length: 16 }, (_, i) => `chat-safety-group-${i}`)
      )
      assert(groups.every(node => /^[a-z]+$/.test(node.text ?? '')))
      return groups.map(node => node.text).join(' ')
    }
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  throw new Error(`No safety words with ${name} on the phone`)
}

/**
 * S12: an iPhone and an Android phone in one direct message, each on its
 * own native chat crypto core. The iPhone's person sends; the other reads
 * it on Android and reacts, and the iPhone sees the reaction. Then each
 * opens the DM's members and the safety number with the other, and the two
 * are the same 16 words.
 */
async function messageReactionSafetyNumber(ctx: HarnessContext): Promise<void> {
  const f = await phoneChatFixture(ctx)
  const first = f.people.first
  const second = f.people.second
  const room = `/chat/${encodeURIComponent(f.dm)}`
  const { m: iphone, appId: iosApp } = await preparePhone(ctx, 'ios', 'iphone')
  const { m: android, appId: androidApp } = await preparePhone(
    ctx,
    'android',
    'android'
  )

  // Each phone is its person's first chat device, both in the DM before the
  // first message, so it is sealed to both.
  await signInPhone(android, second)
  await openOnPhone(android, androidApp, room, { id: 'chat-composer' })
  await dismissNotificationAskOn(android)
  await signInPhone(iphone, first)
  await openOnPhone(iphone, iosApp, room, { id: 'chat-composer' })
  await dismissNotificationAskOn(iphone)

  const words = `From the iPhone ${Date.now() % 100000} 🎉`
  // A tap in the first second after the launch can be lost: the composer
  // is given a moment.
  await new Promise(resolve => setTimeout(resolve, 2000))
  await iphone.tapOn({ id: 'chat-composer', timeout: 60000 })
  await iphone.inputText({ text: words })
  await iphone.hideKeyboard().catch(() => undefined)
  await iphone.tapOn({ text: 'Send' })
  await iphone.assertVisible({ text: words, timeout: 30000 })

  await android.assertVisible({ text: words, timeout: 60000 })
  await android.longPressOn({ text: words })
  await android.tapOn({ text: 'React with 👍', timeout: 15000 })
  await android.assertVisible({ text: '👍.*', timeout: 30000 })

  await iphone.assertVisible({ text: '👍.*', timeout: 60000 })
  const dmIos = await shot(ctx, iphone, 'cross-dm-ios.png')
  const dmAndroid = await shot(ctx, android, 'cross-dm-android.png')

  await openOnPhone(iphone, iosApp, `${room}/members`, {
    text: `Safety words with ${shortName(second.name)},.*`
  })
  await openOnPhone(android, androidApp, `${room}/members`, {
    text: `Safety words with ${shortName(first.name)},.*`
  })
  const onIphone = await safetyWords(iphone, shortName(second.name))
  const onAndroid = await safetyWords(android, shortName(first.name))
  const safetyIos = await shot(ctx, iphone, 'cross-safety-ios.png')
  const safetyAndroid = await shot(ctx, android, 'cross-safety-android.png')
  console.log(`Safety words on the iPhone: ${onIphone}`)
  console.log(`Safety words on Android:    ${onAndroid}`)
  assert.equal(onIphone.split(' ').length, 16, 'Not 16 words on the iPhone')
  assert.equal(onAndroid, onIphone, 'The safety words differ')

  writeFileSync(ctx.artifact('cross-dm.png'), sideBySide(dmIos, dmAndroid))
  writeFileSync(
    ctx.artifact('cross-safety.png'),
    sideBySide(safetyIos, safetyAndroid)
  )
}

export default defineHarness({
  id: 'messaging/phone-chat/cross-platform-dm',
  title:
    'An iPhone and an Android phone exchange a DM and a reaction, and show the same safety number',
  kind: 'e2e',
  covers: [
    'src/app/chat/SafetyWordsGrid.tsx',
    'src/app/chat/ConversationScreen.tsx',
    'src/app/chat/MessageMenu.tsx',
    'src/common/chatCrypto/**',
    'ios/TeamStation/ChatCrypto/**',
    'android/app/src/main/java/app/teamstation/app/chat/**'
  ],
  stack: 'isolated',
  fixtures: ['phone-chat'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [
        { role: 'iphone', needs: ['ios-phone'], simulator: 'allowed' },
        { role: 'android', needs: ['android-phone'], simulator: 'allowed' }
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
    'message-reaction-safety-number': messageReactionSafetyNumber
  }
})
