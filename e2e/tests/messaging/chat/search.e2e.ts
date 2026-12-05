import assert from 'node:assert/strict'
import { appendFileSync } from 'node:fs'

import { conversationTitle } from '../../../../src/app/chat/chatModel'
import { dismissNotificationAskOn } from '../../../../src/test/notificationAsk'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import {
  authenticatedActor,
  fixtureFor,
  providerFor
} from '../../../rigs/chat/messageLinkFixture'
import { chatLinkUi } from '../../../rigs/chat/messageLinkUi'
import { until } from '../../../rigs/chat2Maestro'

const clear = { css: '[aria-label="Clear search"]' }
const resultId = (id: string): string => 'chat-search-message-' + id

async function replaceQuery(web: WebSession, text: string): Promise<void> {
  await web.m.tapOn(clear)
  await web.m.inputText({ text })
}

async function dismissMessagingPrompt(web: WebSession): Promise<void> {
  // The messaging notification request can first appear after selecting a chat.
  await dismissNotificationAskOn(web.m, 6000)
  await web.page.waitForSelector('[data-testid="notification-ask"]', {
    hidden: true
  })
}

async function landing(
  web: WebSession,
  id: string
): Promise<{ id: string; bottom: number; readable: number }> {
  await web.m.tapOn({ id: resultId(id) })
  return await until(
    async () =>
      await web.page.evaluate((id: string) => {
        const find = (key: string): HTMLElement | null =>
          document.querySelector<HTMLElement>('[data-testid="' + key + '"]')
        const row = find('chat-message-row-' + id)
        const bubble = find('chat-message-' + id)
        const content = find('chat-bubble-' + id)
        const latest = find('chat-jump-latest')
        const band = find('chat-composer-band')
        const list = find('chat-message-history')
        if (
          row == null ||
          bubble == null ||
          content == null ||
          latest == null ||
          band == null ||
          list == null
        )
          return
        const button = latest.getBoundingClientRect()
        const message = content.getBoundingClientRect()
        if (
          button.left < message.right &&
          button.right > message.left &&
          button.top < message.bottom &&
          button.bottom > message.top
        )
          return
        const color = getComputedStyle(bubble).backgroundColor
        const bottom = row.getBoundingClientRect().bottom
        const readable = Math.min(
          band.getBoundingClientRect().top,
          list.getBoundingClientRect().bottom
        )
        if (
          color !== 'transparent' &&
          color !== 'rgba(0, 0, 0, 0)' &&
          Math.abs(bottom - readable) <= 3
        )
          return { id, bottom, readable }
      }, id),
    'highlighted original just above composer'
  )
}

async function openHighlightedResult(
  web: WebSession,
  id: string
): Promise<void> {
  // Start observing before the tap. The row highlight lasts only 1.5 s.
  await Promise.all([
    web.page.waitForFunction(
      (id: string) => {
        const row = document.querySelector<HTMLElement>(
          '[data-testid="chat-message-' + id + '"]'
        )
        if (row == null) return false
        const bounds = row.getBoundingClientRect()
        const color = getComputedStyle(row).backgroundColor
        return (
          bounds.height > 0 &&
          bounds.top >= 0 &&
          bounds.bottom <= window.innerHeight &&
          color !== 'transparent' &&
          color !== 'rgba(0, 0, 0, 0)'
        )
      },
      { timeout: 15000 },
      id
    ),
    web.m.tapOn({ id: resultId(id), timeout: 15000 })
  ])
}

async function wide(ctx: HarnessContext): Promise<void> {
  const f = await fixtureFor(ctx)
  const { client } = await authenticatedActor(f, f.observer, 'provider')
  const other = (await client.createDm([f.people.teammate.userId])).id
  const groupDm = (
    await client.createDm([f.people.sender.userId, f.people.teammate.userId])
  ).id
  const author = await providerFor(f, f.observer)
  try {
    const group = author.engine
      .conversations()
      .find(chat => chat.kind === 'teamMembers')
    assert(group != null)
    const matches: string[] = []
    for (let i = 0; i < 215; i++) {
      const match = [0, 45, 135, 172].includes(i)
      const post = await author.engine.sendText(
        f.conversationId,
        (match ? 'Café lineup ' : 'Practice note ') + i
      )
      assert(post != null)
      if (match) matches.push(post.id)
    }
    const [uncached, oldest, middle, recent] = matches
    let otherMatch = ''
    for (let i = 0; i < 35; i++) {
      const post = await author.engine.sendText(
        other,
        i === 27 ? 'Café field directions' : 'Field note ' + i
      )
      assert(post != null)
      if (i === 27) otherMatch = post.id
    }
    await author.engine.markRead(f.conversationId)
    await author.engine.markRead(other)
    // This DM stays unopened in Chromium. Ranking reads its encrypted page
    // into the web document cache. Its preview contains only the later post.
    const cacheOnly = await author.engine.sendText(
      groupDm,
      'Bring the chalk bucket.'
    )
    assert(cacheOnly != null)
    await author.engine.sendText(groupDm, 'Practice starts at noon.')
    const { web, enter } = await chatLinkUi(
      ctx,
      f,
      author,
      'web',
      undefined,
      undefined,
      { width: 1280, height: 820 }
    )
    assert(web != null)
    await enter()
    await dismissNotificationAskOn(web.m)
    await until(
      async () => {
        const top = await web.page.$eval(
          '[data-testid="chat-message-history"]',
          node => node.scrollTop
        )
        if (top < 1) return true
        await web.m.scroll({ direction: 'up' })
        return undefined
      },
      'top of message history',
      45000
    )
    await web.m.tapOn({ text: '^Load earlier messages$' })
    await web.m.tapOn({ id: 'chat-conversation-' + other })
    await web.m.assertVisible({ text: 'Field note 34' })
    await dismissMessagingPrompt(web)
    await web.m.tapOn({ id: 'chat-search-open' })
    const teammate = (await client.chatMembers(group.id)).find(
      member => member.userId === f.people.teammate.userId
    )
    assert(teammate != null)
    await web.m.inputText({ text: teammate.shortName })
    await web.m.assertVisible({ id: 'chat-search-conversation-' + group.id })
    await replaceQuery(web, conversationTitle(group))
    await web.m.assertVisible({ id: 'chat-search-conversation-' + group.id })
    await replaceQuery(web, 'cafe')
    const observed = async (): Promise<string[]> =>
      await web.page.$$eval('[data-testid^="chat-search-message-"]', nodes =>
        nodes.map(n =>
          n.getAttribute('data-testid')!.slice('chat-search-message-'.length)
        )
      )
    await until(
      async () => ((await observed()).length === 4 ? true : undefined),
      'four locally cached posts'
    )
    await ctx.checkpoint(
      'inactive-cached-page',
      {
        readBack: async () => {
          const ids = await observed()
          assert.deepEqual(ids, [otherMatch, recent, middle, oldest])
          assert(!ids.includes(uncached))
          assert.equal(new URL(web.page.url()).pathname, '/chat/' + other)
          const emphasized = await web.page.$eval(
            '[data-testid="' + resultId(oldest) + '"]',
            node =>
              Array.from(node.querySelectorAll('*')).some(
                span =>
                  span.textContent === 'Café' &&
                  getComputedStyle(span).backgroundColor !== 'rgba(0, 0, 0, 0)'
              )
          )
          assert(emphasized)
        }
      },
      web.m
    )
    for (const id of [oldest, middle, otherMatch, recent]) {
      const target = await landing(web, id)
      appendFileSync(
        ctx.artifact('search-landing.log'),
        JSON.stringify(target) + '\n'
      )
      assert.deepEqual(await observed(), [otherMatch, recent, middle, oldest])
    }
    await web.m.takeScreenshot({ path: ctx.artifact('wide-after.png') })
    await replaceQuery(web, 'chalk bucket')
    // The unread page is already on this device. A cold conversation open
    // must still reveal its exact original when the browser loses the network.
    await web.m.assertVisible({ id: resultId(cacheOnly.id) })
    await web.page.setOfflineMode(true)
    try {
      await openHighlightedResult(web, cacheOnly.id)
    } finally {
      await web.page.setOfflineMode(false)
    }
    await ctx.checkpoint(
      'cached-document-exact-post',
      {
        readBack: async () => {
          assert.equal(new URL(web.page.url()).pathname, '/chat/' + groupDm)
          const body = await web.page.$eval(
            '[data-testid="chat-bubble-' + cacheOnly.id + '"]',
            row => row.textContent
          )
          assert.match(body ?? '', /Bring the chalk bucket\./)
        }
      },
      web.m
    )
  } finally {
    author.engine.stop()
  }
}

// The header appears before the incoming scene finishes sliding. A Back tap
// belongs to the incoming scene once it occupies its actual viewport.
async function backToChatList(web: WebSession): Promise<void> {
  await web.page.waitForFunction(
    () => {
      const panels = document.querySelectorAll('[data-testid="chat-workspace"]')
      const visible = panels[panels.length - 1]
      if (
        visible == null ||
        Math.abs(visible.getBoundingClientRect().left) > 0.5
      )
        return false
      const back = document.querySelector<HTMLElement>('[aria-label="Back"]')
      if (back == null) return false
      const bounds = back.getBoundingClientRect()
      return back.contains(
        document.elementFromPoint(
          bounds.left + bounds.width / 2,
          bounds.top + bounds.height / 2
        )
      )
    },
    { timeout: 12000 }
  )
  await web.m.tapOn({ text: '^Back$' })
  await web.page.waitForFunction(() => location.pathname === '/chat', {
    timeout: 12000
  })
}

async function narrow(ctx: HarnessContext): Promise<void> {
  const f = await fixtureFor(ctx)
  const author = await providerFor(f, f.observer)
  try {
    const match = await author.engine.sendText(
      f.conversationId,
      'Café practice lineup'
    )
    assert(match != null)
    const { web, enter } = await chatLinkUi(
      ctx,
      f,
      author,
      'web',
      undefined,
      undefined,
      { width: 390, height: 844 }
    )
    assert(web != null)
    await enter()
    await dismissNotificationAskOn(web.m)
    await web.m.assertVisible({ text: 'Café practice lineup' })
    await backToChatList(web)
    await web.m.tapOn({ id: 'chat-search-open' })
    await web.m.inputText({ text: 'missingquartz' })
    await web.m.assertVisible({
      text: 'No matches in chat names, members or messages saved on this device.'
    })
    await web.m.tapOn(clear)
    assert(
      await web.page.$eval(
        '[data-testid="search-field-input"]',
        n => n === document.activeElement
      )
    )
    await web.m.inputText({ text: 'cafe' })
    await web.m.assertVisible({ id: resultId(match.id) })
    await web.page.setOfflineMode(true)
    try {
      await openHighlightedResult(web, match.id)
      await dismissMessagingPrompt(web)
      await backToChatList(web)
      await web.m.assertVisible({ id: resultId(match.id) })
      await ctx.checkpoint(
        'restored-query-and-result',
        {
          readBack: async () => {
            const value = await web.page.$eval(
              '[data-testid="search-field-input"]',
              n => (n as HTMLInputElement).value
            )
            assert.equal(value, 'cafe')
          }
        },
        web.m
      )
    } finally {
      await web.page.setOfflineMode(false)
    }
    await web.m.takeScreenshot({ path: ctx.artifact('narrow-after.png') })
    await web.m.tapOn({ id: 'chat-search-close' })
    await web.m.tapOn({ text: '^New message$' })
    await web.m.assertVisible({ text: '^Name$' })
  } finally {
    author.engine.stop()
  }
}

export default defineHarness({
  id: 'messaging/chat/search',
  title: 'Search locally readable chats and open an exact message',
  kind: 'e2e',
  covers: [
    'src/app/chat/ChatGate.tsx',
    'src/app/chat/ChatSearchPane.tsx',
    'src/app/chat/ChatSearchResults.tsx',
    'src/app/chat/chatSearch.ts',
    'src/app/sync/cachingClient.ts',
    'src/app/sync/cacheStore.ts',
    'src/app/chat/ChatWorkspace.tsx',
    'src/app/chat/ConversationScreen.tsx'
  ],
  stack: 'isolated',
  exclusive: false,
  fixtures: ['messaging'],
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'wide-message-results': wide,
    'narrow-return-to-results': narrow
  }
})
