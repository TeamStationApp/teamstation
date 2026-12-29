import assert from 'node:assert/strict'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { typeInto } from '../../../core/typeInto'
import type { ChatDevice } from '../../../rigs/chat/messageLinkUi'
import {
  type ApprovalWorld,
  approvalWorld,
  approvedChat,
  type ChatPlatform,
  dismissNotificationAsk,
  DIVISION_TITLE,
  nativeChatList,
  readPage,
  withProviders
} from './approvalChat'

const tap = async (m: ChatDevice, text: string): Promise<void> => {
  await m.tapOn({ text, timeout: 15000 })
}
const visible = async (m: ChatDevice, text: string): Promise<void> => {
  await m.assertVisible({ text, timeout: 15000 })
}

/**
 * How long the browser's answers may wait while the search is seen loading:
 * past any checkpoint on a busy shared browser. Chrome lets a waiting answer
 * go as soon as the delay is taken away.
 */
const ANSWER_WAITS_MS = 120000

/**
 * From the approved chat to New message, then Lou picked by a search for
 * "Lou". In the browser, the field is cleared and keeps its focus, and the
 * search went out once, at least 500 ms after the last key.
 */
async function pickLou(
  ctx: HarnessContext,
  w: ApprovalWorld,
  m: ChatDevice,
  platform: ChatPlatform
): Promise<void> {
  if (platform === 'web') {
    await m.openLink({ link: w.f.origin + '/chat' })
  } else {
    await nativeChatList(m)
  }
  await visible(m, 'New message')
  await visible(m, DIVISION_TITLE)
  if (platform !== 'web') {
    // Entering messaging asks about notifications once per person per device.
    await dismissNotificationAsk(m)
    await ctx.checkpoint('list', { expect: [{ text: 'New message' }] }, m)
  }
  await tap(m, 'New message')
  if (platform === 'web') {
    await tap(m, 'Name')
    await readPage(
      m,
      `window.__peopleInput = 0; performance.clearResourceTimings();
      document.addEventListener('input', () => { window.__peopleInput = performance.now() });
      return true;`
    )
  }
  if (platform === 'web') {
    // The answer waits, so the search still shows it is loading when the
    // checkpoint looks.
    await m.setNetworkConditions({
      latency: ANSWER_WAITS_MS,
      downloadSpeed: -1,
      uploadSpeed: -1
    })
    await m.inputText({ text: 'Lou' })
  } else {
    // A phone's driver can drop a key while the search redraws the field:
    // typeInto reads the value back and types it again one key at a time.
    await typeInto(m, 'Name', 'Lou')
  }
  if (platform === 'web') {
    try {
      await visible(m, 'Loading…')
      await ctx.checkpoint(
        'people-search',
        { expect: [{ text: 'Loading…' }] },
        m
      )
    } finally {
      await m.setNetworkConditions({
        latency: 0,
        downloadSpeed: -1,
        uploadSpeed: -1
      })
    }
  }
  await visible(m, `Pick ${w.lou}`)
  await tap(m, `Pick ${w.lou}`)
  await visible(m, `Remove ${w.lou}`)
  if (platform === 'web') {
    const state = await readPage<{
      value: string
      focused: boolean
      calls: number[]
    }>(
      m,
      `const input = document.querySelector('input');
      return {
        value: input.value,
        focused: document.activeElement === input,
        calls: performance.getEntriesByType('resource')
          .filter(e => e.name.includes('/chat/dm-candidates?q=Lou'))
          .map(e => e.startTime - window.__peopleInput)
      };`
    )
    assert.equal(state.value, '')
    assert.equal(state.focused, true)
    assert.equal(state.calls.length, 1)
    assert(
      state.calls[0] >= 490,
      'Search must wait at least 500 ms (10 ms clock tolerance)'
    )
    await ctx.checkpoint(
      'people-after',
      { expect: [{ text: `Remove ${w.lou}` }] },
      m
    )
  }
}

/** E1: picking a person clears the focused field after one delayed search. */
async function pickedPersonClearsField(ctx: HarnessContext): Promise<void> {
  const w = await approvalWorld(ctx)
  await withProviders(w, async approver => {
    const { m, platform } = await approvedChat(ctx, w, approver)
    await pickLou(ctx, w, m, platform)
  })
}

/** E1: the next person can be searched without another focus tap. */
async function nextPersonWithoutFocusTap(ctx: HarnessContext): Promise<void> {
  const w = await approvalWorld(ctx)
  await withProviders(w, async approver => {
    const { m, platform } = await approvedChat(ctx, w, approver)
    await pickLou(ctx, w, m, platform)
    // Typing with no tap in between proves the field kept its focus.
    await m.inputText({ text: 'Willie' })
    if (platform !== 'web') {
      // Retyped key by key when the driver dropped one, still with no tap.
      try {
        await visible(m, `Pick ${w.willie}`)
      } catch {
        await m.eraseText({ characters: 12 })
        for (const key of 'Willie') await m.inputText({ text: key })
      }
    }
    await visible(m, `Pick ${w.willie}`)
    await ctx.checkpoint(
      'people',
      {
        expect: [{ text: `Remove ${w.lou}` }, { text: `Pick ${w.willie}` }]
      },
      m
    )
  })
}

export default defineHarness({
  id: 'messaging/device-approval/people-picker',
  title:
    'New message clears its search after a pick and keeps the field focused for the next',
  kind: 'e2e',
  covers: [
    'src/app/chat/NewDmScreen.tsx',
    'src/app/chat/ChatListScreen.tsx',
    'src/server/routes/chat.ts'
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
  scenarios: {
    'picked-person-clears-field': pickedPersonClearsField,
    'next-person-without-focus-tap': nextPersonWithoutFocusTap
  }
})
