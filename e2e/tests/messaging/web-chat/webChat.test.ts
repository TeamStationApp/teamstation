import { setTimeout as delay } from 'node:timers/promises'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import type { HarnessContext } from '../../../core/spec'
import { withStubbedSignIn } from '../../../rigs/chat/messageLinkUi.test'
import {
  fakeWeb,
  here,
  type MeshSession,
  meshSession
} from '../../../rigs/umpires/web.test'
import {
  linkCode,
  openWeb,
  type Provider,
  settle,
  type WebChat
} from './webChat'

const ORIGIN = 'https://stack.example.test'
const COMPOSER = '[data-testid="chat-composer"]'
const composer = '<textarea data-testid="chat-composer"></textarea>'
const age = '<button data-testid="chat-age-adult">I’m 18 or Older</button>'
const ask =
  '<button data-testid="notification-ask-not-now">Not Now</button>' + composer
const asks = (rest: string): string =>
  `<div role="dialog">Edgar Martinez asks to read your chats ${rest}</div>`

/** What `settle` did, in order, and when it last did something. */
interface Watched {
  web: MeshSession
  did: string[]
  lastAt: () => number
  provider: Provider
}

/**
 * A browser at `html`. Each answer or approval shows the next of `then`,
 * and `onRead` runs before each read of the page with its number, from 1.
 * A tap takes `tapMs`.
 */
function watched(
  html: string,
  then: string[] = [],
  onRead?: (read: number, body: HTMLElement) => void,
  tapMs = 0
): Watched {
  const fake = fakeWeb(html)
  const { body } = fake.dom.window.document
  const did: string[] = []
  let at = Date.now()
  const act = (what: string): void => {
    did.push(what)
    at = Date.now()
    const next = then.shift()
    if (next != null) body.innerHTML = next
  }
  Object.assign(fake.m, {
    assertVisible: async () => {},
    tapOn: async ({ id, text }: { id?: string; text?: string }) => {
      await delay(tapMs)
      act('tap ' + String(id ?? text))
    }
  })
  const web = meshSession(here(fake))
  const evaluate: (...args: any[]) => Promise<unknown> = web.web.evaluate
  let reads = 0
  web.web.evaluate = async (...args: unknown[]) => {
    reads++
    onRead?.(reads, body)
    return await evaluate(...args)
  }
  const provider = {
    approve: async (code: string) => {
      act('approve ' + code)
    }
  } as unknown as Provider
  return { web, did, lastAt: () => at, provider }
}

describe('the web chat entry on a Mason browser', function () {
  this.timeout(30_000)

  it('signs in by one cookie before the page opens, and with link: false approves nothing', async function () {
    const web = meshSession(here(fakeWeb(asks('Later'))))
    const did: unknown[] = []
    for (const step of ['setCookies', 'grantPermissions', 'openLink', 'tapOn'])
      web.m[step] = async (value: unknown) => {
        did.push([step, value])
      }
    const sizes: unknown[] = []
    const ctx = {
      browser: async (size: unknown) => {
        sizes.push(size)
        return web
      }
    } as unknown as HarnessContext
    const chat = {
      origin: ORIGIN,
      people: {
        Hc: { email: 'coach@example.test', password: 'invented' }
      },
      provider: async () => {
        throw new Error('no provider may be asked')
      }
    } as unknown as WebChat
    const size = { width: 1440, height: 1000 }

    await withStubbedSignIn(async () => {
      const opened = await openWeb(ctx, chat, 'Hc', size, '/chat', {
        link: false
      })
      expect(opened.web).equals(web)
      expect(opened.m).equals(web.m)
    })
    expect(sizes).deep.equals([size])
    expect(did).deep.equals([
      [
        'setCookies',
        {
          cookies: [
            {
              name: 'ts_session',
              value: 'session-1',
              domain: 'stack.example.test',
              path: '/',
              httpOnly: true,
              secure: true,
              sameSite: 'Lax'
            }
          ]
        }
      ],
      [
        'grantPermissions',
        {
          origin: ORIGIN,
          permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite']
        }
      ],
      ['openLink', { link: `${ORIGIN}/chat` }]
    ])
  })

  it('answers Later, the age and the notification ask before it counts ready', async function () {
    const { web, did, lastAt, provider } = watched(
      asks('<button>Later</button>') + age + ask,
      [age + ask, ask, composer]
    )
    await settle(web, provider, COMPOSER)
    expect(did).deep.equals([
      'tap ^Later$',
      'tap chat-age-adult',
      'tap notification-ask-not-now'
    ])
    expect(Date.now() - lastAt()).at.least(1500)
  })

  it('leaves a dialog without those words alone', async function () {
    const { web, did, provider } = watched(
      asks('') + '<div aria-modal="true">Later</div>' + composer
    )
    await settle(web, provider, COMPOSER)
    expect(did).deep.equals([])
  })

  it('approves the shown code once, however long it stays', async function () {
    const code = '<p aria-label="Six-digit code 123 456"></p>'
    const { web, did, provider } = watched(code, [], (read, body) => {
      if (read === 5) body.innerHTML = code + composer
    })
    await settle(web, provider, COMPOSER)
    expect(did).deep.equals(['approve 123456'])
  })

  it('starts the wait for ready again after an answer', async function () {
    const { web, did, lastAt, provider } = watched(
      composer,
      [composer],
      (read, body) => {
        if (read === 2) body.innerHTML = age + composer
      },
      // Longer than the wait itself: a wait not started again would be over.
      1600
    )
    await settle(web, provider, COMPOSER)
    expect(did).deep.equals(['tap chat-age-adult'])
    expect(Date.now() - lastAt()).at.least(1500)
  })

  it('settles by a script the page runs from its source', async function () {
    const web = meshSession(fakeWeb(composer))
    const started = Date.now()
    await settle(web, {} as unknown as Provider, COMPOSER)
    expect(Date.now() - started).at.least(1500)
    expect(web.calls.every(([name]) => name === 'evalBrowserScript')).equals(
      true
    )
  })

  it('reads a link code with or without its space, and no malformed one', async function () {
    const code = async (label: string): Promise<string | undefined> =>
      await linkCode(
        meshSession(here(fakeWeb(`<p aria-label="${label}"></p>`)))
      )
    expect(await code('Six-digit code 123 456')).equals('123456')
    expect(await code('Six-digit code 123456')).equals('123456')
    expect(await code('Six-digit code 12 3456')).equals(undefined)
    expect(await code('Six-digit code 123 4567')).equals(undefined)
    expect(await code('Another label')).equals(undefined)
  })

  it('reads a link code by a script the page runs from its source', async function () {
    const web = meshSession(
      fakeWeb('<p aria-label="Six-digit code 654 321"></p>')
    )
    expect(await linkCode(web)).equals('654321')
  })
})
