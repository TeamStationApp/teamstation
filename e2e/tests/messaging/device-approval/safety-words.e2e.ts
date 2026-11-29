import assert from 'node:assert/strict'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { flattenPublicHierarchy } from '../../../rigs/chat2Maestro'
import {
  approvalWorld,
  approvedChat,
  dismissNotificationAsk,
  readPage,
  withProviders
} from './approvalChat'

const timeout = 15000

/**
 * E3: in a direct conversation with a person who has a chat identity, the
 * safety words are sixteen lowercase words in four columns and four rows.
 */
async function sixteenWordsFourByFour(ctx: HarnessContext): Promise<void> {
  const w = await approvalWorld(ctx)
  // Lou's provider makes Lou's chat identity; a note opens the room.
  await withProviders(w, async approver => {
    await approver.engine.sendText(
      w.conversationId,
      'A note for Lou before the safety check.'
    )
    const { m, platform } = await approvedChat(ctx, w, approver)
    if (platform === 'web') {
      await m.openLink({
        link: w.f.origin + '/chat/' + w.conversationId + '/info'
      })
      await m.assertVisible({ text: `Safety words with ${w.lou}.*`, timeout })
      await ctx.checkpoint(
        'chat-info',
        { expect: [{ text: `Safety words with ${w.lou}.*` }] },
        m
      )
      await m.tapOn({ text: `Safety words with ${w.lou}.*`, timeout })
      await m.assertVisible({ text: 'Compare these 16 words.*', timeout })
      const words = await readPage<
        Array<{ word: string; x: number; y: number }>
      >(
        m,
        `return [...document.querySelectorAll('[data-testid^="chat-safety-group-"]')].map(n => {
          const r = n.getBoundingClientRect()
          return { word: n.textContent, x: r.x, y: r.y }
        });`
      )
      assert.equal(words.length, 16)
      assert.equal(new Set(words.map(word => Math.round(word.x))).size, 4)
      assert.equal(new Set(words.map(word => Math.round(word.y))).size, 4)
      assert(words.every(word => /^[a-z]+$/.test(word.word)))
    } else {
      await dismissNotificationAsk(m)
      await m.assertVisible({ text: `${w.louName}, Direct message`, timeout })
      await m.tapOn({ text: `${w.louName}, Direct message`, timeout })
      // The member row reads its name and affiliations ("…, Gulls …"), as
      // on the web.
      await m.assertVisible({ text: `Safety words with ${w.lou}.*`, timeout })
      await m.tapOn({ text: `Safety words with ${w.lou}.*`, timeout })
      // The info screen's load clears an open comparison when it lands after
      // the tap: tap the member again once if the words did not open.
      try {
        await m.assertVisible({
          text: 'Compare these 16 words.*',
          timeout: 10000
        })
      } catch {
        await m.tapOn({ text: `Safety words with ${w.lou}.*`, timeout })
        await m.assertVisible({ text: 'Compare these 16 words.*', timeout })
      }
      const words = flattenPublicHierarchy(await m.hierarchy()).filter(n =>
        (n.id ?? '').startsWith('chat-safety-group-')
      )
      assert.equal(words.length, 16)
      assert.equal(
        new Set(words.map(n => Math.round(n.bounds?.x ?? -1))).size,
        4
      )
      assert.equal(
        new Set(words.map(n => Math.round(n.bounds?.y ?? -1))).size,
        4
      )
    }
    await ctx.checkpoint(
      'safety',
      { expect: [{ text: 'Compare these 16 words.*' }] },
      m
    )
  })
}

export default defineHarness({
  id: 'messaging/device-approval/safety-words',
  title: 'Safety words with a person are sixteen words in a four by four grid',
  kind: 'e2e',
  covers: [
    'src/app/chat/SafetyNumberScreen.tsx',
    'src/app/chat/SafetyWordsGrid.tsx',
    'src/app/chat/ChatInfoScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['device-approval'],
  exclusive: false,
  surfaces: {
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: [] }
    },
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
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: { 'sixteen-words-four-by-four': sixteenWordsFourByFour }
})
