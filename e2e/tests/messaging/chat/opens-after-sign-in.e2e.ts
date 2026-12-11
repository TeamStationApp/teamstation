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
 * How long Chat may take to settle once opened, on the page's own clock.
 * Well under the key store's 5 s step timeout, so an open that sticks and
 * recovers through it fails.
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

/**
 * Why the chat screen is not settled yet, or undefined once it has left the
 * gate and the list is no longer loading. A "Loading" names its own line.
 */
async function unsettled(web: WebSession): Promise<string | undefined> {
  const text = await bodyText(web)
  if (text.includes('Opening chat')) return 'Opening chat'
  const loading = text.split('\n').find(line => line.includes('Loading'))
  if (loading !== undefined) return 'loading: ' + loading.trim().slice(0, 80)
  if (text.includes('Link this device')) return undefined
  if (text.includes('You are in no chats yet')) return undefined
  return (await web.page.$(`${CHAT_LIST} [role="button"]`)) != null
    ? undefined
    : 'no chat rows yet'
}

/**
 * Runs before each page: notes when every IndexedDB open, listing and
 * transaction starts and how it ends, in ms since the page loaded, so a
 * stall inside the page names the step that held it.
 */
const IDB_PROBE = `(() => {
  const log = []
  window.__idbSteps = log
  const at = () => Math.round(performance.now())
  const note = (what, start, how) => log.push(what + ' ' + how + ': ' + start + ' to ' + at() + ' ms')
  const factory = indexedDB
  const open = factory.open.bind(factory)
  factory.open = (name, version) => {
    const start = at()
    log.push('open ' + name + ' started ' + start + ' ms')
    const request = open(name, version)
    for (const how of ['success', 'error', 'blocked', 'upgradeneeded'])
      request.addEventListener(how, () => note('open ' + name, start, how))
    return request
  }
  if (typeof factory.databases === 'function') {
    const databases = factory.databases.bind(factory)
    factory.databases = () => {
      const start = at()
      log.push('databases started ' + start + ' ms')
      return databases().then(
        value => { note('databases', start, 'answered'); return value },
        error => { note('databases', start, 'failed'); throw error }
      )
    }
  }
  const transaction = IDBDatabase.prototype.transaction
  IDBDatabase.prototype.transaction = function (stores, mode, options) {
    const start = at()
    const name = 'transaction ' + String(stores) + ' ' + (mode || 'readonly')
    const made = transaction.call(this, stores, mode, options)
    for (const how of ['complete', 'abort', 'error'])
      made.addEventListener(how, () => note(name, start, how))
    return made
  }
})()`

/**
 * Runs before each page: notes, on the page's own clock (ms since its
 * navigation began), the first moment Chat is settled, by the same test as
 * `unsettled`. openLink returns only once the network has gone quiet, which
 * a later request (the approvals' second read, an analytics flush) can hold
 * for seconds after Chat is ready, so the driver's clock cannot time it.
 */
const SETTLE_PROBE = `(() => {
  const settled = () => {
    if (document.body === null) return false
    const text = document.body.innerText
    if (text.includes('Opening chat') || text.includes('Loading')) return false
    if (text.includes('Link this device')) return true
    if (text.includes('You are in no chats yet')) return true
    return document.querySelector('${CHAT_LIST} [role="button"]') !== null
  }
  const timer = setInterval(() => {
    if (!location.pathname.startsWith('/chat') || !settled()) return
    window.__chatSettledAt = Math.round(performance.now())
    clearInterval(timer)
  }, 50)
})()`

/** When SETTLE_PROBE saw Chat settle on the current page, if it has. */
async function settledAt(web: WebSession): Promise<number | undefined> {
  // No ?? or ?. here: the runner compiles them into helpers the page lacks.
  return await web.page.evaluate(() => {
    const at = (window as unknown as { __chatSettledAt?: number })
      .__chatSettledAt
    return typeof at === 'number' ? at : undefined
  })
}

/** The IndexedDB steps IDB_PROBE noted on the current page. */
async function idbSteps(web: WebSession): Promise<string[]> {
  // No ?? or ?. here: the runner compiles them into helpers the page lacks.
  return await web.page.evaluate(() => {
    const steps = (window as unknown as { __idbSteps?: string[] }).__idbSteps
    return Array.isArray(steps) ? steps : []
  })
}

/** Chat's key calls this page made: GET /chat/me/keys and POST /chat/devices. */
const isKeyCall = (path: string): boolean =>
  path.endsWith('/chat/me/keys') || path.endsWith('/chat/devices')

/**
 * Every API call this page made, in order, each with when it started and
 * answered in ms since the page loaded, so a slow open shows which call, or
 * which gap between calls, held it.
 */
async function apiCalls(web: WebSession): Promise<string[]> {
  return await web.page.evaluate(() =>
    performance
      .getEntriesByType('resource')
      .filter(entry => new URL(entry.name).pathname.startsWith('/api/'))
      .map(entry => {
        const timing = entry as PerformanceResourceTiming
        return `${new URL(entry.name).pathname} started ${Math.round(timing.startTime)} ms, answered ${Math.round(timing.responseEnd)} ms`
      })
  )
}

/**
 * Opens /chat and returns how long it took to settle, with each change in
 * what kept it unsettled and when (ms since opening).
 */
async function openChat(
  ctx: HarnessContext,
  web: WebSession,
  what: string
): Promise<{ ms: number; waits: string[] }> {
  const opened = Date.now()
  const waits: string[] = []
  let last: string | undefined = ''
  await (web.m as MaestroDevice).openLink({ link: `${ctx.stack.origin}/chat` })
  await until(
    what,
    async () => {
      const why = await unsettled(web)
      if (why !== last) {
        waits.push(`${Date.now() - opened} ms: ${why ?? 'settled'}`)
        last = why
      }
      return why === undefined
    },
    20000,
    async () => await bodyText(web)
  )
  const driverMs = Date.now() - opened
  const pageMs = await settledAt(web)
  waits.push(
    `openLink and the settled check took ${driverMs} ms; the page saw Chat settle at ${pageMs ?? 'no time'} ms`
  )
  return { ms: pageMs ?? driverMs, waits }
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
  const web = await ctx.browser(
    { width: 1280, height: 900 },
    { beforeLoad: IDB_PROBE + ';' + SETTLE_PROBE }
  )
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

    const open = await openChat(ctx, web, 'chat to settle')
    const openMs = open.ms
    const calls = await apiCalls(web)
    lines.push(
      `chat settled ${openMs} ms after opening /chat`,
      ...open.waits,
      ...calls,
      ...(await idbSteps(web))
    )
    writeFileSync(ctx.artifact('opening-chat-after.png'), await m.screenshot())
    expect(openMs).to.be.lessThan(SETTLE_MS)
    expect(calls.some(call => isKeyCall(call.split(' ')[0]))).equals(true)

    const reload = await openChat(ctx, web, 'a reloaded chat to settle')
    const reloadMs = reload.ms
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
