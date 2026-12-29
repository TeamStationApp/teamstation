import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

import {
  type NavTabId,
  navTabId
} from '../../../../src/app/components/tabBarModel'
import { dismissNotificationAskOn } from '../../../../src/test/notificationAsk'
import type { MaestroDevice } from '../../../core/maestro'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { signInByCookie } from '../../../rigs/cookieSignIn'
import { accountOf, clientOf, scopeChat } from './chatNavigation'

/** The app navigation tab with this id, in the floating bar, header or sidebar. */
const navTab = (id: NavTabId): string => `[data-testid="${navTabId(id)}"]`

const SIDEBAR = '[data-testid="navigation-sidebar"]'

/** How long a page may take to show what a step waits for. */
const WAIT_MS = 30000

/** Waits until the page holds an element `css` names, seen or not. */
async function inPage(web: WebSession, css: string): Promise<void> {
  await web.web.waitFor(
    (css: string) => document.querySelector(css) !== null,
    { timeout: WAIT_MS },
    css
  )
}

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
 * once their Members chat is found (the chat API refuses a person with no
 * age), so Messages asks for it.
 */
async function signedIn(
  ctx: HarnessContext,
  options: { noAge?: boolean } = {}
): Promise<Session> {
  const world = await ctx.fixture('messaging')
  const observer = accountOf(world, 'observer')
  const origin = ctx.stack.origin
  const { client, token } = await clientOf(origin, observer)
  const room = await scopeChat(client, 'teamMembers')
  if (options.noAge === true) {
    const control = ctx.stack.control
    assert(control != null, 'the stack has no control routes')
    await control.sql(
      'update users set is_adult = false, age_source = null, age_set_at = null, birth_year = null, birth_month = null where id = $1',
      [observer.userId]
    )
  }
  const web = await ctx.browser({ width: 1440, height: 900 })
  const m = web.m
  await signInByCookie(ctx, m, observer, async () => token)
  const tap = async (css: string): Promise<void> => {
    await m.assertVisible({ css, timeout: WAIT_MS })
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
  await tap(`${SIDEBAR} ${navTab('chat')}`)
  // The age modal's close control, by id.
  await tap('[data-testid="chat-age-close"]')
  await web.web.waitFor(() => location.pathname === '/', { timeout: WAIT_MS })
  assert.equal(
    await web.web.evaluate(
      () => document.querySelector('[data-testid="chat-workspace"]') === null
    ),
    true
  )
  await tap(`${SIDEBAR} ${navTab('chat')}`)
  await tap('[data-testid="chat-age-adult"]')
  await inPage(web, '[data-testid="chat-workspace"]')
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
  const home = `document.querySelector('${navTab('home')}').innerHTML`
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
  await m.openLink({ link: origin + source })
  await tap('[data-testid^="entity-chat-cnv"]')
  await m.assertVisible({
    css: '[data-testid="chat-message-pane"]',
    timeout: WAIT_MS
  })
  await dismissNotificationAskOn(m)
  const conversation = new URL(await web.web.url()).pathname
  assert(conversation.startsWith('/chat/'))
  const check = async (width: number, tess: boolean): Promise<void> => {
    await web.resize({ width, height: 900 })
    const x = width >= 1216 ? 256 : 0
    await web.web.waitFor(
      (x: number, width: number, tess: boolean) => {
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
    assert.equal(new URL(await web.web.url()).pathname, conversation)
    writeFileSync(
      ctx.artifact(`ready-chat-${width}-tess-${tess ? 'open' : 'closed'}.png`),
      await m.screenshot()
    )
  }
  for (const width of [1215, 1216, 1440]) await check(width, false)
  await tap('[role="button"][aria-label="Ask Tess"]')
  await inPage(web, '[data-testid="Tess column"]')
  for (const width of [1440, 1215, 1216]) await check(width, true)
  await tap('[aria-label="Close Tess"]')
  await check(1216, false)
  await tap('[aria-label="Back"]')
  await web.web.waitFor(
    (source: string) => location.pathname + location.search === source,
    { timeout: WAIT_MS },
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
  const conversation = '/chat/' + room
  await m.openLink({ link: origin + '/' })
  for (const width of [1440, 1215]) {
    await web.resize({ width, height: 900 })
    await web.web.waitFor(
      (wide: boolean) =>
        (document.querySelector('[data-testid="navigation-sidebar"]') !=
          null) ===
        wide,
      { timeout: WAIT_MS },
      width >= 1216
    )
    await tap(navTab('home'))
    // The Chat tab's entry, as the recovery scenarios reach their chats.
    await m.tapOn({ css: navTab('chat') })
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
    await inPage(web, '[data-testid="chat-message-history"]')
    for (const id of ['home', 'videos', 'schedule'] as const) {
      await tap(navTab(id))
      await tap(navTab('chat'))
      await m.assertVisible({
        css: '[data-testid="chat-message-history"]',
        timeout: WAIT_MS
      })
      await dismissNotificationAskOn(m)
    }
    assert.equal(new URL(await web.web.url()).pathname, conversation)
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
