import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

import { dismissNotificationAskOn } from '../../../../src/test/notificationAsk'
import type { MaestroDevice } from '../../../core/maestro'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { type PublicNode, publicWebNodes } from '../../../rigs/chat2Maestro'
import { accountOf, clientOf, scopeChat } from './chatNavigation'

const SIDEBAR = '[data-testid="navigation-sidebar"]'

interface Session {
  m: WebSession['m']
  web: WebSession
  origin: string
  /** The team page's Chats section, where the entity chats start. */
  source: string
  /** The team's Members chat. */
  room: string
  tap: (css: string) => Promise<void>
}

/**
 * The `messaging` world's observer, signed in on a 1440 by 900 browser by
 * a session cookie set before the first page. `noAge` takes their age away
 * first, so Messages asks for it.
 */
async function signedIn(
  ctx: HarnessContext,
  options: { noAge?: boolean } = {}
): Promise<Session> {
  const world = await ctx.fixture('messaging')
  const observer = accountOf(world, 'observer')
  const origin = ctx.stack.origin
  if (options.noAge === true) {
    const control = ctx.stack.control
    assert(control != null, 'the stack has no control routes')
    await control.sql(
      'update users set is_adult = false, age_source = null, age_set_at = null, birth_year = null, birth_month = null where id = $1',
      [observer.userId]
    )
  }
  const { client, token } = await clientOf(origin, observer)
  const room = await scopeChat(client, 'teamMembers')
  const web = await ctx.browser({ width: 1440, height: 900 })
  await web.page.browserContext().setCookie({
    name: 'ts_session',
    value: token,
    domain: new URL(origin).hostname,
    path: '/',
    httpOnly: true,
    secure: true,
    sameSite: 'Lax'
  })
  const m = web.m
  const tap = async (css: string): Promise<void> => {
    await web.page.waitForSelector(css, { visible: true })
    await m.tapOn({ css, timeout: 15000 })
  }
  return {
    m,
    web,
    origin,
    source: `/teams/${world.ids.team}?tab=chats`,
    room: room.id,
    tap
  }
}

/** Messages keeps the age answer: closing it goes home, the adult answer opens the workspace. */
async function messagesAgeConsent(ctx: HarnessContext): Promise<void> {
  const { m, web, origin, tap } = await signedIn(ctx, { noAge: true })
  await m.openLink({ link: origin + '/' })
  await tap(`${SIDEBAR} [aria-label="Messages"]`)
  // The age modal's close control, by id.
  await tap('[data-testid="chat-age-close"]')
  await web.page.waitForFunction(() => location.pathname === '/')
  assert.equal(await web.page.$('[data-testid="chat-workspace"]'), null)
  await tap(`${SIDEBAR} [aria-label="Messages"]`)
  await tap('[data-testid="chat-age-adult"]')
  await web.page.waitForSelector('[data-testid="chat-workspace"]', {
    timeout: 30000
  })
  // Past the age sheet, messaging asks about notifications.
  await dismissNotificationAskOn(m)
}

/** Polls the browser's own location until it is `expected`. */
async function at(m: MaestroDevice, expected: string): Promise<void> {
  const path = async (): Promise<string> =>
    JSON.parse(
      String(
        (
          await m.evalBrowserScript({
            script: 'return JSON.stringify(location.pathname+location.search)'
          })
        ).data
      )
    ) as string
  for (let i = 0; i < 100; i++) {
    if ((await path()) === expected) return
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.equal(await path(), expected)
}

async function readJson(m: MaestroDevice, expression: string): Promise<any> {
  return JSON.parse(
    String(
      (
        await m.evalBrowserScript({
          script: `return JSON.stringify(${expression})`
        })
      ).data
    )
  )
}

/**
 * A team's chat opens in the same tab's full workspace; the header's Back,
 * the browser's Back and Forward keep the originating Chats section and
 * the selected Home tab.
 */
async function entityChatBackForward(ctx: HarnessContext): Promise<void> {
  const { m, origin, source } = await signedIn(ctx)
  const home =
    'document.querySelector(\'[role="tab"][aria-label="Home"]\').innerHTML'
  await m.openLink({ link: origin + source })
  await m.assertVisible({ id: 'entity-chat-list', timeout: 15000 })
  const row = (await readJson(
    m,
    'document.querySelector(\'[data-testid^="entity-chat-cnv"]\').dataset.testid'
  )) as string
  const selected = await readJson(m, home)
  await m.tapOn({ css: `[data-testid="${row}"]` })
  const conversation = '/chat/' + row.slice('entity-chat-'.length)
  await at(m, conversation)
  await m.assertVisible({ id: 'chat-message-pane', timeout: 30000 })
  // Opening a conversation asks about notifications once per person.
  await dismissNotificationAskOn(m)
  assert.equal(await readJson(m, home), selected)
  writeFileSync(ctx.artifact('wide-after.png'), await m.screenshot())
  await m.tapOn({ css: '[aria-label="Back"]' })
  await at(m, source)
  await m.assertVisible({ id: row, timeout: 10000 })
  await m.evalBrowserScript({ script: 'history.forward(); return true' })
  await at(m, conversation)
  await m.assertVisible({ id: 'chat-message-pane', timeout: 30000 })
  assert.equal(await readJson(m, home), selected)
  await m.evalBrowserScript({ script: 'history.back(); return true' })
  await at(m, source)
}

/**
 * The ready chat fits at 1215, 1216 and 1440 pixels, across the sidebar's
 * boundary and beside Tess's column, and keeps its conversation; Back
 * returns to the entity's Chats section.
 */
async function readyChatWidths(ctx: HarnessContext): Promise<void> {
  const { m, web, origin, source, tap } = await signedIn(ctx)
  const { page } = web
  await m.openLink({ link: origin + source })
  await tap('[data-testid^="entity-chat-cnv"]')
  await page.waitForSelector('[data-testid="chat-message-pane"]', {
    visible: true
  })
  await dismissNotificationAskOn(m)
  const conversation = new URL(page.url()).pathname
  assert(conversation.startsWith('/chat/'))
  const check = async (width: number, tess: boolean): Promise<void> => {
    await web.resize({ width, height: 900 })
    const x = width >= 1216 ? 256 : 0
    await page.waitForFunction(
      (x, width, tess) => {
        const workspace = document.querySelector(
          '[data-testid="chat-workspace"]'
        )
        const list = document.querySelector('[data-testid="chat-list-pane"]')
        const messages = document.querySelector(
          '[data-testid="chat-message-pane"]'
        )
        if (workspace == null || list == null || messages == null) return false
        const box = workspace.getBoundingClientRect()
        return (
          box.x === x &&
          box.width === width - x - (tess ? 400 : 0) &&
          (getComputedStyle(list).display === 'none') === tess &&
          messages.getBoundingClientRect().width > 0
        )
      },
      { timeout: 15000 },
      x,
      width,
      tess
    )
    assert.equal(new URL(page.url()).pathname, conversation)
    writeFileSync(
      ctx.artifact(`ready-chat-${width}-tess-${tess ? 'open' : 'closed'}.png`),
      await m.screenshot()
    )
  }
  for (const width of [1215, 1216, 1440]) await check(width, false)
  await tap('[role="button"][aria-label="Ask Tess"]')
  await page.waitForSelector('[data-testid="Tess column"]')
  for (const width of [1440, 1215, 1216]) await check(width, true)
  await tap('[aria-label="Close Tess"]')
  await check(1216, false)
  await tap('[aria-label="Back"]')
  await page.waitForFunction(
    source => location.pathname + location.search === source,
    {},
    source
  )
}

/**
 * The shared shell's tabs return to the chat: Home, Videos and Schedule
 * each lead back to the same conversation through Chat, on both sides of
 * the sidebar's boundary, after the Chat tab's own entry.
 */
async function sharedChromeReturnsToChat(ctx: HarnessContext): Promise<void> {
  const { m, web, origin, room, tap } = await signedIn(ctx)
  const { page } = web
  const conversation = '/chat/' + room
  await m.openLink({ link: origin + '/' })
  for (const width of [1440, 1215]) {
    await web.resize({ width, height: 900 })
    await page.waitForFunction(
      wide =>
        (document.querySelector('[data-testid="navigation-sidebar"]') !=
          null) ===
        wide,
      {},
      width >= 1216
    )
    await tap('[role="tab"][aria-label="Home"]')
    // The Chat tab's entry, as the recovery scenarios reach their chats.
    await m.tapOn({
      css: '[role="tab"][aria-label="Chat"], [role="tab"][aria-label="Messages"]'
    })
    // A rendering interval for cold crypto before accessibility polling.
    await m.evalBrowserScript({
      script: 'await new Promise(r=>setTimeout(r,8000));return true'
    })
    await m.assertVisible({
      css: '[data-testid="chat-conversation-list"]',
      timeout: 60000
    })
    // The Chat tab asks about notifications once per person per browser.
    await dismissNotificationAskOn(m)
    await m.openLink({ link: origin + conversation })
    await page.waitForSelector('[data-testid="chat-message-history"]')
    const tab = async (label: string): Promise<PublicNode> => {
      const tabs = (await page.evaluate(publicWebNodes)).filter(
        n => n.type === 'tab'
      )
      if (label === 'Chat' && tabs.some(n => n.text === 'Messages'))
        label = 'Messages'
      const found = tabs.find(n => n.text === label && n.bounds != null)
      assert(found != null, 'Public shared-shell tab fixture missing: ' + label)
      return found
    }
    const tapTab = async (node: PublicNode): Promise<void> => {
      await tap(`[role="tab"][aria-label=${JSON.stringify(node.text)}]`)
    }
    for (const label of ['Home', 'Videos', 'Schedule']) {
      await tapTab(await tab(label))
      await tapTab(await tab('Chat'))
      await page.waitForSelector('[data-testid="chat-message-history"]', {
        visible: true
      })
      await dismissNotificationAskOn(m)
    }
    assert.equal(new URL(page.url()).pathname, conversation)
  }
}

export default defineHarness({
  id: 'messaging/chat-navigation/sidebar-boundary',
  title:
    'Messages and entity chats keep their origin and fit across the sidebar boundary and beside Tess',
  kind: 'e2e',
  covers: [
    'src/app/chat/ChatWorkspace.tsx',
    'src/app/chat/ConversationScreen.tsx',
    'src/app/chat/ChatLinks.tsx',
    'src/app/chat/entityChats.ts',
    'src/app/chat/AgeGate.tsx',
    'src/app/chat/AgeSheet.tsx',
    'src/app/components/AppSidebar.tsx',
    'src/app/navigation/**'
  ],
  stack: 'isolated',
  fixtures: ['messaging'],
  exclusive: false,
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
    'messages-age-consent': messagesAgeConsent,
    'entity-chat-back-forward': entityChatBackForward,
    'ready-chat-widths': readyChatWidths,
    'shared-chrome-returns-to-chat': sharedChromeReturnsToChat
  }
})
