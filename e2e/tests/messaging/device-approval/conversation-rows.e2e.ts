import assert from 'node:assert/strict'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  approvalWorld,
  approvedChat,
  DIVISION_TITLE,
  readPage,
  withProviders
} from './approvalChat'

const visible = { timeout: 15000 }

/**
 * E2: on a newly approved browser, every chat row's ellipsis sits with
 * equal clearance either side of its icon and a touch target of at least
 * 48 px, and the division chat opens under its division and league title.
 */
async function balancedRowActions(ctx: HarnessContext): Promise<void> {
  const w = await approvalWorld(ctx)
  await withProviders(w, async approver => {
    // The approver's provider approves the browser's displayed code.
    const { m } = await approvedChat(ctx, w, approver)
    await m.openLink({ link: w.f.origin + '/chat' })
    await m.assertVisible({ text: 'New message', ...visible })
    await m.assertVisible({ text: DIVISION_TITLE, ...visible })
    const geometry = await readPage<
      Array<{ title: string; left: number; right: number; target: number }>
    >(
      m,
      `return [...document.querySelectorAll('[data-testid^="chat-conversation-cnv_"]')].map(open => {
        const row = open.parentElement
        const more = row.querySelector('[aria-label^="Conversation actions:"]')
        if (!more) return null
        const icon = more.firstElementChild.getBoundingClientRect(), o = open.getBoundingClientRect(),
          r = row.getBoundingClientRect(), b = more.getBoundingClientRect()
        return { title: open.getAttribute('aria-label'), left: icon.left - o.right, right: r.right - icon.right, target: b.width }
      }).filter(Boolean);`
    )
    assert(geometry.length > 0)
    for (const row of geometry) {
      assert(Math.abs(row.left - row.right) < 1, JSON.stringify(row))
      assert(row.target >= 48)
    }
    const size = await readPage<number>(m, 'return innerWidth;')
    await ctx.checkpoint(
      `layout-${size}`,
      { expect: [{ text: DIVISION_TITLE }] },
      m
    )
    await m.openLink({
      link: w.f.origin + '/chat/' + w.divisionConversationId
    })
    await m.assertVisible({ text: DIVISION_TITLE, ...visible })
    await ctx.checkpoint(
      `header-${size}`,
      { expect: [{ text: DIVISION_TITLE }] },
      m
    )
  })
}

export default defineHarness({
  id: 'messaging/device-approval/conversation-rows',
  title:
    'Chat rows on a newly approved browser balance their ellipsis and keep a full touch target',
  kind: 'e2e',
  covers: [
    'src/app/chat/ChatListScreen.tsx',
    'src/app/chat/ConversationMenu.tsx',
    'src/server/chat/titles.ts'
  ],
  stack: 'isolated',
  fixtures: ['device-approval'],
  exclusive: false,
  surfaces: {
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: [] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 4,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: { 'balanced-row-actions': balancedRowActions }
})
