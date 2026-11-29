import { writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

import { expect } from 'chai'

import type { MaestroDevice } from '../../../core/maestro'
import { BlockedError } from '../../../core/result'
import { signInOnAnySurface } from '../../../core/signIn'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'

/**
 * A fresh browser profile opens Chat in the same second as signing in: the
 * person signs in by password, opens /chat, and Chat leaves "Opening chat"
 * within SETTLE_MS; loading /chat again settles within the same bound. The
 * runner gives every browser an empty profile, which is the fresh profile
 * the check needs.
 */

const CHAT_LIST = '[data-testid="chat-conversation-list"]'
const EMAIL_FIELD = 'input[aria-label="E-mail address"]'
/**
 * How long Chat may take to settle once opened. Well under the key store's
 * 5 s step timeout, so an open that sticks and recovers through it fails.
 */
const SETTLE_MS = 3000

async function until(
  what: string,
  read: () => boolean | Promise<boolean>,
  timeoutMs: number,
  detail?: () => Promise<string>
): Promise<void> {
  const end = Date.now() + timeoutMs
  for (;;) {
    if (await read()) return
    if (Date.now() > end) {
      const extra = detail == null ? '' : await detail()
      throw new Error(`Timed out waiting for ${what}: ${extra.slice(0, 500)}`)
    }
    await delay(200)
  }
}

async function bodyText(web: WebSession): Promise<string> {
  return await web.page.evaluate(() => document.body.innerText)
}

/** The chat screen has left the gate and the list is no longer loading. */
async function chatSettled(web: WebSession): Promise<boolean> {
  const text = await bodyText(web)
  if (text.includes('Opening chat') || text.includes('Loading')) return false
  if (text.includes('Link this device')) return true
  if (text.includes('You are in no chats yet')) return true
  return (await web.page.$(`${CHAT_LIST} [role="button"]`)) != null
}

/** Chat's key calls this page made: GET /chat/me/keys and POST /chat/devices. */
async function keyCalls(web: WebSession): Promise<string[]> {
  return await web.page.evaluate(() =>
    performance
      .getEntriesByType('resource')
      .map(entry => new URL(entry.name).pathname)
      .filter(
        path => path.endsWith('/chat/me/keys') || path.endsWith('/chat/devices')
      )
  )
}

/** Opens /chat and returns how long it took to settle. */
async function openChat(
  ctx: HarnessContext,
  web: WebSession,
  what: string
): Promise<number> {
  const opened = Date.now()
  await (web.m as MaestroDevice).openLink({ link: `${ctx.stack.origin}/chat` })
  await until(
    what,
    async () => await chatSettled(web),
    20000,
    async () => await bodyText(web)
  )
  return Date.now() - opened
}

async function opensWithinSettle(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('messaging')
  const person = world.accounts.observer
  if (person == null) throw new Error('The messaging world has no observer')
  const control = ctx.stack.control
  if (control == null) {
    throw new BlockedError('this stack has no control routes')
  }
  await control.rateLimits({ clear: ['password', 'passwordParameters'] })
  const lines: string[] = []
  const web = await ctx.browser({ width: 1280, height: 900 })
  try {
    const m = web.m as MaestroDevice
    await m.openLink({ link: `${ctx.stack.origin}/` })
    await until(
      'the sign-in form',
      async () => (await web.page.$(EMAIL_FIELD)) != null,
      60000
    )
    await signInOnAnySurface(m, person)
    await until(
      'the sign-in to finish',
      async () => (await web.page.$(EMAIL_FIELD)) == null,
      30000
    )

    const openMs = await openChat(ctx, web, 'chat to settle')
    const calls = await keyCalls(web)
    lines.push(`chat settled ${openMs} ms after opening /chat`, ...calls)
    writeFileSync(ctx.artifact('opening-chat-after.png'), await m.screenshot())
    expect(openMs).to.be.lessThan(SETTLE_MS)
    expect(calls.length).to.be.greaterThan(0)

    const reloadMs = await openChat(ctx, web, 'a reloaded chat to settle')
    lines.push(`chat settled ${reloadMs} ms after loading /chat again`)
    writeFileSync(
      ctx.artifact('opening-chat-reload-after.png'),
      await m.screenshot()
    )
    expect(reloadMs).to.be.lessThan(SETTLE_MS)
    await ctx.checkpoint(
      'chat-settled',
      { expect: [{ id: 'chat-conversation-list' }] },
      m
    )
  } finally {
    writeFileSync(
      ctx.artifact('opens-after-sign-in.log'),
      lines.join('\n') + '\n'
    )
    await web.close()
  }
}

export default defineHarness({
  id: 'messaging/chat/opens-after-sign-in',
  title: 'A fresh browser opens Chat in the same second as signing in',
  kind: 'e2e',
  covers: [
    'src/app/chat/keyStore.ts',
    'src/app/chat/ChatGate.tsx',
    'src/server/routes/chat.ts'
  ],
  stack: 'isolated',
  fixtures: ['messaging'],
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
  minutes: 3,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: { 'opens-within-settle': opensWithinSettle }
})
