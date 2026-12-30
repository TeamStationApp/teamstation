import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

import { parseConsoleLogs } from '../../../core/invariants'
import { sentAmong } from '../../../core/networkLog'
import { signInOnAnySurface } from '../../../core/signIn'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  apiGet,
  bodyText,
  BROWSER_CHAT_SPEC,
  chatWorld,
  type Device,
  type Devices,
  go,
  pressText,
  send,
  until,
  waitForText,
  withDevices
} from '../browser-chat/browserChat'

/**
 * Chat without its crypto core, in a browser. Parent B signs in on a fresh
 * browser through the password form, and the app says "Chat needs
 * WebAssembly" wherever chat would start, makes nothing, and leaves the
 * rest of the app working.
 */
const NEEDS = 'Chat needs WebAssembly'

/** What a fresh browser of B's saw: the module asked for, and the console. */
interface Watched {
  moduleRequests: () => Promise<string[]>
  console: () => Promise<string[]>
}

/** Whether the page's `ts-chat` database holds any key material. */
async function hasKeyDatabase(device: Device): Promise<boolean> {
  return await device.page.evaluate(async () => {
    if (!(await indexedDB.databases()).some(found => found.name === 'ts-chat'))
      return false
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('ts-chat')
      request.onsuccess = () => {
        resolve(request.result)
      }
      request.onerror = () => {
        reject(new Error('Could not inspect key database'))
      }
    })
    try {
      const counts = await Promise.all(
        [...db.objectStoreNames].map(
          async name =>
            await new Promise<number>((resolve, reject) => {
              const request = db
                .transaction(name, 'readonly')
                .objectStore(name)
                .count()
              request.onsuccess = () => {
                resolve(request.result)
              }
              request.onerror = () => {
                reject(new Error('Could not count stored keys'))
              }
            })
        )
      )
      return counts.some(count => count !== 0)
    } finally {
      db.close()
    }
  })
}

async function liveDevices(device: Device): Promise<string> {
  return (
    (await apiGet(device, '/chat/devices')).body as Array<{
      id: string
      revokedAt?: unknown
    }>
  )
    .filter(found => found.revokedAt == null)
    .map(found => found.id)
    .sort()
    .join(',')
}

/** B on a fresh browser, watched from its first page, signed in through the form. */
async function freshB(
  devices: Devices,
  options: {
    beforeLoad?: string
    prepare?: (device: Device['session']) => Promise<void>
  } = {}
): Promise<{ device: Device; watched: Watched }> {
  const device = await devices.device('B', 1, {
    signedIn: false,
    emulation: {
      observeNetwork: true,
      ...(options.beforeLoad == null ? {} : { beforeLoad: options.beforeLoad })
    },
    prepare: options.prepare
  })
  await signInOnAnySurface(device.m, devices.world.people.B)
  const { m, session } = device
  return {
    device,
    watched: {
      moduleRequests: async () => {
        const sent = await sentAmong(
          session.network,
          { url: 'chat-crypto' },
          '/api/'
        )
        return sent.map(({ path }) => path)
      },
      console: async () => {
        const { data } = await m.getConsoleLogs({ output: 'pageConsole' })
        // No log is not an empty one.
        if (data == null) throw new Error('Mason answered no console log')
        return parseConsoleLogs(data).map(({ message }) => String(message))
      }
    }
  }
}

/**
 * The page has no `WebAssembly` (removed before any script runs). Chat,
 * Chat devices and the link screen each say "Chat needs WebAssembly"; the
 * module is never asked for; the page stores no chat key material before
 * or after sign-out; B's devices are the same before and after; Home and
 * the Schedule still work; and when Hc posts to Hawks Members from a
 * browser with the core, B's Chat tab shows the unread dot.
 */
async function noWebAssembly(ctx: HarnessContext): Promise<void> {
  const world = await chatWorld(ctx)
  await withDevices(ctx, world, 'no-wasm', async devices => {
    const checks: string[] = []
    const check = (ok: boolean, what: string): void => {
      assert(ok, what)
      checks.push(`ok ${what}`)
    }
    const { device: page, watched } = await freshB(devices, {
      // As a browser without it, or with it turned off.
      beforeLoad: 'delete globalThis.WebAssembly'
    })
    check(!(await hasKeyDatabase(page)), 'no chat key material at sign-in')
    const devicesBefore = await liveDevices(page)

    for (const [path, name] of [
      ['/chat', 'chat'],
      ['/chat/devices', 'devices'],
      ['/chat/link', 'link']
    ]) {
      await go(devices, page, path)
      await waitForText(page, NEEDS)
      await devices.shot(page, `no-wasm-${name}`)
      check(true, `${path} says "${NEEDS}"`)
    }
    check(
      (await watched.moduleRequests()).length === 0,
      'the module was never asked for'
    )
    check(!(await hasKeyDatabase(page)), 'no chat key material after Chat')
    check(
      (await liveDevices(page)) === devicesBefore,
      'no device was registered'
    )

    for (const path of ['/', '/schedule']) {
      await go(devices, page, path)
      check(!(await bodyText(page)).includes(NEEDS), `${path} works`)
    }

    // Hc posts from a browser with the core; B's tab gets the dot.
    const members = (
      (await apiGet(page, '/chat/conversations')).body as Array<{
        id: string
        title: string
      }>
    ).find(chat => chat.title === world.hawksMembers)
    assert(members != null, 'B is not in Hawks Members')
    await go(devices, page, '/')
    const hc = await devices.device('Hc')
    await go(devices, hc, `/chat/${members.id}`)
    // Sent once the composer empties; leaving sooner can lose the post.
    await send(hc, 'Hello from a browser with WebAssembly')
    await devices.away(hc)
    await until(
      "the Chat tab's unread dot",
      async () => (await page.page.$('[data-testid="chat-unread"]')) != null
    )
    await devices.shot(page, 'no-wasm-unread-dot')
    check(true, 'the unread dot appears without the core')

    await go(devices, page, '/account')
    await pressText(page, 'Sign out')
    await until(
      'the sign-in screen',
      async () =>
        (await page.page.$('input[aria-label="E-mail address"]')) != null
    )
    check(!(await hasKeyDatabase(page)), 'no chat key material after sign-out')
    writeFileSync(ctx.artifact('no-wasm.txt'), checks.join('\n') + '\n')
  })
}

/** A valid WebAssembly module that is not the build's, so its integrity fails. */
const OTHER_MODULE = '\0asm\x01\0\0\0'

/**
 * The module arrives altered (its integrity fails) or not at all (404).
 * Chat says "Chat needs WebAssembly", the reason `fetchFailed` reaches the
 * console, the legacy diagnostic POST tolerates the removed endpoint's 404,
 * and nothing is made.
 */
async function badModule(
  ctx: HarnessContext,
  how: 'altered' | 'missing'
): Promise<void> {
  const world = await chatWorld(ctx)
  const steps = async (devices: Devices): Promise<void> => {
    const checks: string[] = []
    const check = (ok: boolean, what: string): void => {
      assert(ok, what)
      checks.push(`ok ${what}`)
    }
    const { device: page, watched } = await freshB(devices, {
      prepare: async session => {
        await session.m.mockNetwork({
          url: 'chat-crypto',
          response:
            how === 'missing'
              ? { status: 404, body: 'gone' }
              : {
                  status: 200,
                  headers: { 'content-type': 'application/wasm' },
                  body: OTHER_MODULE
                }
        })
      }
    })
    const devicesBefore = await liveDevices(page)
    await go(devices, page, '/chat')
    await waitForText(page, NEEDS)
    await devices.shot(page, `no-wasm-bad-module-${how}`)
    check(true, `the ${how} module: "${NEEDS}"`)
    check(
      (await watched.console()).some(line => line.includes('fetchFailed')),
      `the ${how} module: fetchFailed in the console`
    )
    await until(
      `the ${how} module's diagnostic tolerates the removed endpoint`,
      async () => {
        // On the API's own path, under the app's origin.
        const posted = await page.session.network.exchanges({
          url: '/api/v1/logs',
          where: request =>
            new URL(request.url).pathname === '/api/v1/logs' &&
            request.postData != null
        })
        return posted.some(entry => {
          const body = page.session.network.postJson(entry) as {
            source?: string
            lines?: Array<{ data?: { reason?: string } }>
          }
          return (
            entry.response?.status === 404 &&
            body.source === 'chatCore-web' &&
            body.lines?.some(line => line.data?.reason === 'fetchFailed') ===
              true
          )
        })
      }
    )
    check(
      true,
      `the ${how} module: diagnostic 404 leaves the crypto gate intact`
    )
    check(!(await hasKeyDatabase(page)), `the ${how} module: no keys`)
    check(
      (await liveDevices(page)) === devicesBefore,
      `the ${how} module: no device`
    )
    writeFileSync(
      ctx.artifact(`bad-module-${how}.txt`),
      checks.join('\n') + '\n'
    )
  }
  // Nothing here is hovered, so the page needs no script of a mouse's.
  await withDevices(ctx, world, `bad-module-${how}`, steps, { hovers: false })
}

export default defineHarness({
  ...BROWSER_CHAT_SPEC,
  id: 'messaging/no-wasm/chat-without-webassembly',
  title:
    'A browser without a working chat core says chat needs WebAssembly, makes no keys or devices, and the rest of the app works',
  covers: [
    'src/app/chat/ChatUnavailable.tsx',
    'src/app/chat/ChatCoreGate.tsx',
    'src/common/chatCrypto/core.web.ts'
  ],
  minutes: 6,
  scenarios: {
    'no-webassembly': noWebAssembly,
    'altered-module': async ctx => {
      await badModule(ctx, 'altered')
    },
    'missing-module': async ctx => {
      await badModule(ctx, 'missing')
    }
  }
})
