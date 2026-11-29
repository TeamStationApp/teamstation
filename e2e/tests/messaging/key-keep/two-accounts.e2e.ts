import { writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

import { expect } from 'chai'

import type { FixtureAccount } from '../../../../src/server/dev/fixtures/accounts'
import type { MaestroDevice } from '../../../core/maestro'
import { BlockedError } from '../../../core/result'
import { signInOnAnySurface } from '../../../core/signIn'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'

/**
 * Two accounts keep their chat device across sign-out: person 1 signs in,
 * opens chat (this browser is their first chat device), signs out; person 2
 * does the same; person 1 signs back in and resumes the very device they
 * had, unrevoked, without being asked to link or reset. The conversation
 * list person 1 comes back to is `chat-relogin-after.png`, at the same
 * 1280×900 frame as the gate shot taken before this change.
 */

const CHAT_LIST = '[data-testid="chat-conversation-list"]'
const EMAIL_FIELD = 'input[aria-label="E-mail address"]'

async function until<T>(
  what: string,
  read: () => T | undefined | Promise<T | undefined>,
  timeoutMs = 60000
): Promise<T> {
  const end = Date.now() + timeoutMs
  for (;;) {
    const value = await read()
    if (value != null && value !== false) return value
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`)
    await delay(200)
  }
}

async function bodyText(web: WebSession): Promise<string> {
  return await web.page.evaluate(() => document.body.innerText)
}

/** Clears the stack's password sign-in limits, as each legacy run did. */
async function clearSignInLimits(ctx: HarnessContext): Promise<void> {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError('this stack has no control routes')
  await control.rateLimits({ clear: ['password', 'passwordParameters'] })
}

async function signIn(
  ctx: HarnessContext,
  web: WebSession,
  person: FixtureAccount
): Promise<void> {
  const m: MaestroDevice = web.m
  await m.openLink({ link: `${ctx.stack.origin}/` })
  await until('the sign-in form or a signed-in page', async () =>
    (await web.page.$(EMAIL_FIELD)) != null ||
    (await bodyText(web)).includes('Account, ')
      ? true
      : undefined
  )
  if ((await web.page.$(EMAIL_FIELD)) == null) {
    throw new Error('Already signed in')
  }
  await signInOnAnySurface(m, person)
  await until('the sign-in to finish', async () =>
    (await web.page.$(EMAIL_FIELD)) == null ? true : undefined
  )
}

async function signOut(ctx: HarnessContext, web: WebSession): Promise<void> {
  const m: MaestroDevice = web.m
  await m.openLink({ link: `${ctx.stack.origin}/account` })
  await m.tapOn({ text: '^Sign out$', timeout: 60000 })
  await until('the sign-in screen', async () =>
    (await web.page.$(EMAIL_FIELD)) != null ? true : undefined
  )
}

async function openChat(ctx: HarnessContext, web: WebSession): Promise<void> {
  const m: MaestroDevice = web.m
  await m.openLink({ link: `${ctx.stack.origin}/chat` })
  await until(
    'the chat list',
    async () => {
      const text = await bodyText(web)
      const list = await web.page.$(CHAT_LIST)
      if (
        text.includes('Link this device') ||
        text.includes('Reset chat on this device')
      ) {
        throw new Error(`Chat asked to link or reset: ${text.slice(0, 500)}`)
      }
      return list != null && !text.includes('Opening chat') ? true : undefined
    },
    90000
  )
}

async function apiGet(
  ctx: HarnessContext,
  web: WebSession,
  path: string
): Promise<any> {
  const result = await web.page.evaluate(async (url: string) => {
    const response = await fetch(url, { credentials: 'include' })
    return { status: response.status, body: await response.json() }
  }, `${ctx.stack.origin}/api/v1${path}`)
  if (result.status !== 200) {
    throw new Error(`${path} answered ${result.status}`)
  }
  return result.body
}

/** The key records this browser keeps in its `ts-chat` database. */
async function keyNames(web: WebSession): Promise<string[]> {
  return await web.page.evaluate(async () => {
    const names = (await indexedDB.databases()).map(found => found.name)
    if (!names.includes('ts-chat')) return []
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('ts-chat')
      request.onsuccess = () => {
        resolve(request.result)
      }
      request.onerror = () => {
        reject(
          // No `??` in the page: it has no sucrase helpers.
          // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
          request.error === null
            ? new Error('indexedDB open failed')
            : request.error
        )
      }
    })
    try {
      const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
        const request = db
          .transaction('keys', 'readonly')
          .objectStore('keys')
          .getAllKeys()
        request.onsuccess = () => {
          resolve(request.result)
        }
        request.onerror = () => {
          reject(
            // No `??` in the page: it has no sucrase helpers.
            // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
            request.error === null
              ? new Error('indexedDB keys failed')
              : request.error
          )
        }
      })
      return keys.flatMap(key => (typeof key === 'string' ? [key] : []))
    } finally {
      db.close()
    }
  })
}

async function resumesFirstAccount(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('messaging')
  const person1 = world.accounts.observer
  const person2 = world.accounts.sender
  if (person1 == null || person2 == null) {
    throw new Error('Need two seeded people with no chat identity')
  }
  const control = ctx.stack.control
  if (control == null) throw new BlockedError('this stack runs no setup SQL')
  const held = await control.sql(
    'select user_id from chat_identities where user_id = any($1)',
    [[person1.userId, person2.userId]]
  )
  if (held.rowCount !== 0) {
    throw new Error('Need two seeded people with no chat identity')
  }
  await clearSignInLimits(ctx)
  const lines: string[] = [
    `person 1 ${person1.role} ${person1.userId}`,
    `person 2 ${person2.role} ${person2.userId}`
  ]
  const web = await ctx.browser({ width: 1280, height: 900 })
  try {
    await signIn(ctx, web, person1)
    await openChat(ctx, web)
    const mine = (await apiGet(ctx, web, '/chat/me/keys')) as {
      deviceId: string
    }
    lines.push(`person 1 device ${mine.deviceId}`)
    await signOut(ctx, web)
    const afterFirst = await keyNames(web)
    lines.push(`keys after person 1: ${afterFirst.join(' ')}`)
    expect(afterFirst).includes(`record:${person1.userId}`)

    await signIn(ctx, web, person2)
    await openChat(ctx, web)
    const theirs = (await apiGet(ctx, web, '/chat/me/keys')) as {
      deviceId: string
    }
    lines.push(`person 2 device ${theirs.deviceId}`)
    await signOut(ctx, web)
    const afterBoth = await keyNames(web)
    lines.push(`keys after both: ${afterBoth.join(' ')}`)
    expect(afterBoth).includes(`record:${person1.userId}`)
    expect(afterBoth).includes(`record:${person2.userId}`)

    await signIn(ctx, web, person1)
    await openChat(ctx, web)
    const again = (await apiGet(ctx, web, '/chat/me/keys')) as {
      deviceId: string
    }
    const devices = (await apiGet(ctx, web, '/chat/devices')) as Array<{
      id: string
      revokedAt: string | null
    }>
    const device = devices.find(found => found.id === mine.deviceId)
    lines.push(
      `person 1 resumed ${again.deviceId} revokedAt ${String(device?.revokedAt)}`
    )
    expect(again.deviceId).equals(mine.deviceId)
    expect(device?.revokedAt ?? null).equals(null)
    const text = await bodyText(web)
    expect(text).not.includes('Link this device')
    expect(text).not.includes('Reset chat on this device')
    writeFileSync(
      ctx.artifact('chat-relogin-after.png'),
      await (web.m as MaestroDevice).screenshot()
    )
  } finally {
    writeFileSync(ctx.artifact('key-keep.log'), lines.join('\n') + '\n')
    await web.close()
  }
}

export default defineHarness({
  id: 'messaging/key-keep/two-accounts',
  title: 'Two accounts keep their chat device on one browser across sign-out',
  kind: 'e2e',
  covers: [
    'src/app/chat/keyStore.ts',
    'src/app/chat/keyRecord.ts',
    'src/app/screens/AccountScreen.tsx'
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
  minutes: 4,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: { 'resumes-first-account': resumesFirstAccount }
})
