import { AsyncLocalStorage } from 'node:async_hooks'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  askedKey,
  switchesKey
} from '../../../src/app/platform/notificationSwitches'
import { PUSH_DELIVERY_GAP } from '../../core/masonGap'
import { BlockedError } from '../../core/result'
import type { HarnessContext, WebSession } from '../../core/spec'
import { type FakeWeb, fakeWeb, here, meshSession } from '../umpires/web.test'
import {
  answerAsk,
  askAfter,
  askGone,
  askShown,
  askText,
  checked,
  expectPermission,
  flip,
  follows,
  keptFor,
  LEAGUE_MANAGEMENT,
  MESSAGES,
  openAccount,
  pageText,
  pathOf,
  pushService,
  RSVP_EVENTS,
  rsvpInApp,
  sections,
  shown,
  signedIn,
  tab,
  WITHIN_MS
} from './webPush'

const ORIGIN = 'https://stack.example.test'

const ACCOUNT = `<div>CHAT</div>
  <div>NOTIFICATIONS</div>
  <input type="checkbox" aria-label="${MESSAGES}" checked>
  <input type="checkbox" aria-label="${RSVP_EVENTS}">
  <div>API KEYS</div><div>Sign out</div>`

const ASK = '<div data-testid="notification-ask">Continue or not now</div>'

/** Runs `run` with `values` as globals: what a page has that `here` does not set. */
async function withGlobals<T>(
  values: Record<string, unknown>,
  run: () => Promise<T>
): Promise<T> {
  const saved = Object.keys(values).map(
    name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const
  )
  for (const [name, value] of Object.entries(values))
    Object.defineProperty(globalThis, name, {
      value,
      configurable: true,
      writable: true
    })
  try {
    return await run()
  } finally {
    for (const [name, before] of saved)
      if (before === undefined) Reflect.deleteProperty(globalThis, name)
      else Object.defineProperty(globalThis, name, before)
  }
}

/**
 * Runs `run` on a clock that moves only when it sleeps, and answers what it
 * answered or threw, and what it logged. A timer of 5 s or more is
 * `web.evaluate`'s own bound, and is left alone, as is a timer of anything
 * but `run`: a page another test left open must not move the clock.
 */
async function clocked<T>(
  run: (clock: { now: number }) => Promise<T>
): Promise<{ value?: T; error?: unknown; lines: string[] }> {
  const clock = { now: 1000 }
  const lines: string[] = []
  const inRun = new AsyncLocalStorage<boolean>()
  const native = globalThis.setTimeout
  const { log } = console
  const { now } = Date
  globalThis.setTimeout = ((done: () => void, ms = 0) => {
    if (ms >= 5000 || inRun.getStore() !== true) return native(done, ms)
    return native(() => {
      clock.now += ms
      done()
    }, 0)
  }) as typeof setTimeout
  Date.now = () => clock.now
  console.log = (line: unknown) => {
    lines.push(String(line))
  }
  try {
    return { value: await inRun.run(true, async () => await run(clock)), lines }
  } catch (error) {
    return { error, lines }
  } finally {
    globalThis.setTimeout = native
    Date.now = now
    console.log = log
  }
}

const context = (signed: unknown[] = []): HarnessContext =>
  ({
    stack: { origin: ORIGIN },
    signIn: async (role: string) => {
      signed.push(role)
    }
  }) as unknown as HarnessContext

/** `web`, each of whose reads takes `ms` of `clock` and comes after `before`. */
function slowed(
  web: FakeWeb,
  clock: { now: number },
  ms: number,
  before: (read: number) => void = () => undefined
): FakeWeb {
  const evaluate = web.m.evalBrowserScript
  let reads = 0
  web.m.evalBrowserScript = async (value: { script: string }) => {
    before(++reads)
    clock.now += ms
    return await evaluate(value)
  }
  return web
}

describe('the web push rig', function () {
  it('reads Account and the ask, from source and in Node', async function () {
    for (const web of [fakeWeb(ACCOUNT + ASK), here(fakeWeb(ACCOUNT + ASK))]) {
      expect(await checked(web, MESSAGES)).equals(true)
      expect(await checked(web, RSVP_EVENTS)).equals(false)
      expect(await checked(web, LEAGUE_MANAGEMENT)).equals(false)
      expect(await sections(web)).deep.equals([
        'CHAT',
        'NOTIFICATIONS',
        'API KEYS'
      ])
      expect(await askShown(web)).equals(true)
      expect(await askText(web)).equals('Continue or not now')
      expect(await pageText(web)).contains('Sign out')
    }
    expect(await askShown(fakeWeb(ACCOUNT))).equals(false)
  })

  it('checks the permission the browser was given', async function () {
    const web = here(fakeWeb(''))
    await withGlobals({ Notification: { permission: 'default' } }, async () => {
      await expectPermission(web, 'prompt')
      let error: unknown
      await expectPermission(web, 'granted').catch((caught: unknown) => {
        error = caught
      })
      expect(String(error)).contains('is default, not the granted')
    })
  })

  it('reads what this browser keeps for a person', async function () {
    const web = fakeWeb('')
    const storage = web.dom.window.localStorage
    storage.setItem(switchesKey('u_1'), '{"messages":true}')
    for (const page of [web, here(web)])
      expect(await keptFor(page, 'u_1')).deep.equals({
        asked: null,
        switches: '{"messages":true}'
      })
    storage.setItem(askedKey('u_1'), 'yes')
    expect((await keptFor(web, 'u_1')).asked).equals('yes')
  })

  it('reads the path once a read stops breaking mid-navigation', async function () {
    const web = fakeWeb('', `${ORIGIN}/umpires/lea_1?view=league`)
    slowed(web, { now: 0 }, 0, read => {
      if (read === 1) throw new Error('Execution context was destroyed')
    })
    expect(await pathOf(web)).equals('/umpires/lea_1')
    expect(web.clock.now).equals(250)
    expect(await pathOf(here(web))).equals('/umpires/lea_1')
  })

  it('signs in, opens Account, and acts through Mason steps', async function () {
    const signed: unknown[] = []
    const ctx = context(signed)
    const web = fakeWeb(ACCOUNT)
    const win = web.dom.window as unknown as Record<string, unknown>
    win.Notification = { permission: 'granted' }
    await signedIn(ctx, meshSession(web), 'coach', 'granted')
    await openAccount(ctx, web)
    await flip(web, MESSAGES)
    await answerAsk(web, 'not-now')
    await tab(web, 'chat')
    await askGone(web)
    expect(await askAfter(web, 1)).equals(false)
    expect(signed).deep.equals(['coach'])
    expect(
      web.calls.filter(([name]) => name === 'openLink').map(([, link]) => link)
    ).deep.equals([{ link: `${ORIGIN}/` }, { link: `${ORIGIN}/account` }])
    expect(web.calls.filter(([name]) => name === 'tapOn')).length(3)
  })

  it('says how many reads a followed switch took, and their mean time', async function () {
    const { value, lines } = await clocked(async clock => {
      const web = fakeWeb(`<input type="checkbox" aria-label="${MESSAGES}">`)
      const input = web.dom.window.document.querySelector('input')!
      slowed(web, clock, 40, read => {
        if (read === 3) input.checked = true
      })
      return await follows(web, MESSAGES, true)
    })
    // Three reads of 40 ms, 100 ms apart.
    expect(value).equals(320)
    expect(lines).deep.equals([
      `follows ${MESSAGES} on: 3 read(s), mean 40 ms a read`
    ])
  })

  it('counts only its own waits, not a timer another page left running', async function () {
    const other = fakeWeb('')
    let ticked = (): void => undefined
    other.dom.window.setInterval(() => {
      ticked()
    }, 5)
    try {
      const { value } = await clocked(async clock => {
        const web = fakeWeb(`<input type="checkbox" aria-label="${MESSAGES}">`)
        const input = web.dom.window.document.querySelector('input')!
        slowed(web, clock, 40, read => {
          if (read === 3) input.checked = true
        })
        const { evalBrowserScript } = web.m
        web.m.evalBrowserScript = async (asked: { script: string }) => {
          // The other page's timer runs again before each read.
          await new Promise<void>(resolve => {
            ticked = resolve
          })
          return await evalBrowserScript(asked)
        }
        return await follows(web, MESSAGES, true)
      })
      expect(value).equals(320)
    } finally {
      other.dom.window.close()
    }
  })

  it('says the same of a switch that never turned', async function () {
    const { error, lines } = await clocked(async clock => {
      const web = slowed(fakeWeb(ACCOUNT), clock, 900)
      return await follows(web, MESSAGES, false)
    })
    expect(String(error)).contains(`Timed out waiting for ${MESSAGES} off`)
    // One read a second, until one ends past the window.
    expect(lines).deep.equals([
      `follows ${MESSAGES} off: ${WITHIN_MS / 1000 + 1} read(s), mean 900 ms a read`
    ])
  })

  it('answers an RSVP once it has saved, and refuses an ask over the sheet', async function () {
    const saved =
      '<div data-testid="event-rsvp-modal"><div data-testid="event-rsvp-u_1-0" aria-checked="true"></div></div>'
    const web = fakeWeb(saved)
    await clocked(async () => {
      await rsvpInApp(here(web), 'u_1', 0)
    })
    expect(web.calls.at(-1)).deep.equals([
      'tapOn',
      { text: '^Done$', childOf: { id: 'event-rsvp-modal' } }
    ])
    const { error } = await clocked(async () => {
      await rsvpInApp(fakeWeb(saved + ASK), 'u_1', 0)
    })
    expect(String(error)).contains('The ask came over the RSVP sheet')
  })

  it('reads the notifications the service worker shows', async function () {
    const note = { title: 'Hawks', body: 'Hi', tag: 'chat:1' }
    const registration = {
      getNotifications: async () => [{ ...note, icon: 'x' }]
    }
    await withGlobals(
      {
        navigator: { serviceWorker: { ready: Promise.resolve(registration) } }
      },
      async () => {
        expect(await shown(here(fakeWeb('')))).deep.equals([note])
      }
    )
  })

  it('blocks a push on its Mason gap before any Mason call', async function () {
    const web = meshSession(fakeWeb(''), 'platform/push/browser')
    let error: unknown
    await pushService(context(), web).catch((caught: unknown) => {
      error = caught
    })
    expect(error).instanceOf(BlockedError)
    expect((error as Error).message).equals(PUSH_DELIVERY_GAP)
    expect(web.calls).deep.equals([])
  })

  it('delivers a push and taps its notification where there is a page', async function () {
    const sent: unknown[] = []
    let said = 'clicked'
    const cdp = {
      on: (_name: string, heard: (event: unknown) => void) => {
        heard({
          registrations: [
            { isDeleted: false, scopeURL: `${ORIGIN}/`, registrationId: 'r1' }
          ]
        })
      },
      send: async (method: string, params?: unknown) => {
        sent.push([method, params])
      }
    }
    const target = {
      type: () => 'service_worker',
      url: () => `${ORIGIN}/sw.js`,
      worker: async () => ({ evaluate: async () => said })
    }
    const page = {
      createCDPSession: async () => cdp,
      browser: () => ({
        waitForTarget: async (wanted: (found: unknown) => boolean) => {
          expect(wanted(target)).equals(true)
          return target
        }
      })
    }
    const service = await pushService(context(), {
      page
    } as unknown as WebSession)
    await service.deliver({ payload: '{"t":"chat"}' })
    expect(sent).deep.equals([
      ['ServiceWorker.enable', undefined],
      [
        'ServiceWorker.deliverPushMessage',
        { origin: ORIGIN, registrationId: 'r1', data: '{"t":"chat"}' }
      ]
    ])
    await service.tap('chat:1')
    said = 'no notification tagged chat:1'
    let error: unknown
    await service.tap('chat:1').catch((caught: unknown) => {
      error = caught
    })
    expect(String(error)).contains(said)
  })
})
