import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

import { recordFromJson } from '../../../../src/app/chat/keyRecord'
import { askedKey } from '../../../../src/app/platform/notificationSwitches'
import { TeamStationClient } from '../../../../src/common/api'
import {
  CHAT_KINDS_HEADER,
  NEWER_CHAT_KINDS
} from '../../../../src/common/chatKinds'
import { asUserId } from '../../../../src/common/userId'
import { testPasswordKdf } from '../../../../src/test/passwordFixtures'
import type { Emulation } from '../../../core/browserCdp'
import type { FixtureAccount, FixtureManifest } from '../../../core/fixtures'
import type { MaestroDevice } from '../../../core/maestro'
import { BlockedError } from '../../../core/result'
import type {
  HarnessContext,
  HarnessSpec,
  WebSession
} from '../../../core/spec'
import {
  type ChatLinkFixture,
  providerFor
} from '../../../rigs/chat/messageLinkFixture'
import { stackFetch } from '../../../rigs/chat/stackFetch'
import { scriptLiteral } from '../../../rigs/pageScript'
import { withReader } from '../../../rigs/readerSession'

/**
 * The browser chat scenarios' devices and the words they act through. Each
 * device is one person's own browser, a profile of its own under the run
 * directory, so what it keeps (its chat keys) stays with it for the whole
 * scenario. Every step on the page is a maestro-d command; `page` only
 * reads what the screen and the page's own session show.
 */

/** A desktop with a mouse: the message hover actions show only for one. */
const FINE_POINTER = `(() => {
  const real = window.matchMedia.bind(window)
  window.matchMedia = query => {
    if (/any-pointer:\\s*fine|pointer:\\s*fine|hover:\\s*hover/.test(query)) {
      // A list that always matches and never changes.
      const none = () => undefined
      return {
        matches: true,
        media: query,
        onchange: null,
        addListener: none,
        removeListener: none,
        addEventListener: none,
        removeEventListener: none,
        dispatchEvent: () => false
      }
    }
    return real(query)
  }
})()`

export const WINDOW = { width: 1280, height: 900 }

/** What every browser chat spec declares: desktop browsers, one per person, on a stack of its own. */
export const BROWSER_CHAT_SPEC: Omit<
  HarnessSpec,
  'id' | 'title' | 'covers' | 'scenarios' | 'minutes'
> = {
  kind: 'e2e',
  stack: 'isolated',
  fixtures: ['browser-chat'],
  exclusive: false,
  surfaces: {
    // Chat pages play no video: stock headless Chromium on a browser droplet.
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true
}

export interface ChatPerson extends FixtureAccount {
  key: string
}

export interface ChatWorld {
  manifest: FixtureManifest
  people: Record<string, ChatPerson>
  ids: Record<string, string>
  /** `<Hawks> Members`, the team's members' chat. */
  hawksMembers: string
  hawksFans: string
}

export async function chatWorld(
  ctx: HarnessContext,
  name: 'browser-chat' | 'browser-chat-family' = 'browser-chat'
): Promise<ChatWorld> {
  const manifest = await ctx.fixture(name)
  const people: Record<string, ChatPerson> = {}
  for (const [key, account] of Object.entries(manifest.accounts)) {
    people[key] = { ...account, key }
  }
  return {
    manifest,
    people,
    ids: manifest.ids,
    hawksMembers: `${manifest.ids.hawksName} Members`,
    hawksFans: `${manifest.ids.hawksName} Fans`
  }
}

export interface Device {
  /** `<person>-<n>`. */
  key: string
  person: ChatPerson
  m: MaestroDevice
  page: WebSession['page']
  session: WebSession
}

export async function until<T>(
  what: string,
  read: () =>
    T | undefined | null | false | Promise<T | undefined | null | false>,
  timeoutMs = 30000
): Promise<T> {
  const end = Date.now() + timeoutMs
  for (;;) {
    const value = await read()
    if (value != null && value !== false) return value
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`)
    await new Promise(resolve => setTimeout(resolve, 200))
  }
}

export const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** A session token for `person`, from the API's own password sign-in. */
export async function sessionToken(
  ctx: HarnessContext,
  person: { email: string; password: string }
): Promise<string> {
  const client = new TeamStationClient({
    baseUrl: ctx.stack.origin.replace(/\/+$/, '') + '/api/v1',
    // A busy stack can answer later than the app's 10 s offline deadline.
    requestDeadlineMs: 60_000,
    fetch: stackFetch,
    passwordKdf: testPasswordKdf
  })
  return (await client.signInWithPassword(person.email, person.password)).token
}

/** The browser devices one scenario opens, by `<person>-<n>`. */
export class Devices {
  private readonly open = new Map<string, Device>()

  constructor(
    readonly ctx: HarnessContext,
    readonly world: ChatWorld,
    /** Whether a scenario hovers a message, which only a mouse offers. */
    private readonly hovers = true
  ) {}

  get origin(): string {
    return this.ctx.stack.origin.replace(/\/+$/, '')
  }

  /**
   * One device of one person, the one already open if the scenario opened
   * it before: a fresh browser, signed in before its first page (the
   * session cookie set as the app's own sign-in sets it), on the app.
   */
  async device(
    personKey: string,
    n = 1,
    options: {
      signedIn?: boolean
      emulation?: Emulation
      /** Runs on the new browser before its first page: watchers, mocks. */
      prepare?: (session: WebSession) => Promise<void>
    } = {}
  ): Promise<Device> {
    const key = `${personKey}-${n}`
    const held = this.open.get(key)
    if (held != null) return held
    const person = this.world.people[personKey] ?? {
      key: personKey,
      role: personKey,
      email: '',
      password: '',
      userId: '',
      displayName: personKey
    }
    const before = [
      ...(this.hovers ? [FINE_POINTER] : []),
      options.emulation?.beforeLoad ?? ''
    ].filter(script => script !== '')
    const emulation: Emulation = {
      ...options.emulation,
      ...(before.length > 0 ? { beforeLoad: before.join(';\n') } : {})
    }
    const session = withReader(await this.ctx.browser(WINDOW, emulation))
    if (options.signedIn !== false) {
      await session.m.setCookies({
        cookies: [
          {
            name: 'ts_session',
            value: await sessionToken(this.ctx, person),
            domain: new URL(this.origin).hostname,
            path: '/',
            httpOnly: true,
            secure: true,
            sameSite: 'Lax'
          }
        ]
      })
    }
    const device: Device = {
      key,
      person,
      m: session.m,
      page: session.page,
      session
    }
    this.open.set(key, device)
    await options.prepare?.(session)
    await go(this, device, '/')
    return device
  }

  /**
   * Takes a device off the app, as closing its browser would: nothing of it
   * runs until it opens the app again. Its profile, and its keys, stay.
   */
  async away(device: Device): Promise<void> {
    await device.m.openLink({
      link: (this.ctx.stack.pagesOrigin ?? 'about:blank') + '/away'
    })
  }

  async shot(device: Device, name: string): Promise<void> {
    const file = this.ctx.artifact(`shots/${name}.png`)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, Buffer.from(await device.m.screenshot()))
  }

  /** A picture of every open device, for a scenario that went wrong. */
  async shotAll(prefix: string): Promise<void> {
    for (const device of this.open.values()) {
      await this.shot(device, `${prefix}-${device.key}`).catch(() => undefined)
    }
  }

  async closeAll(): Promise<void> {
    for (const device of this.open.values()) {
      await device.session.close().catch(() => undefined)
    }
    this.open.clear()
  }
}

/** Runs `work` with a scenario's devices, picturing them all if it fails. */
export async function withDevices(
  ctx: HarnessContext,
  world: ChatWorld,
  name: string,
  work: (devices: Devices) => Promise<void>,
  options: { hovers?: boolean } = {}
): Promise<void> {
  const devices = new Devices(ctx, world, options.hovers)
  try {
    await work(devices)
  } catch (error) {
    await devices.shotAll(`failed-${name}`)
    throw error
  } finally {
    await devices.closeAll()
  }
}

/**
 * Opens `path` on the app, once more if the app replaced its frame while it
 * loaded: it reloads itself when a device's chat keys change under it.
 */
export async function go(
  devices: Devices,
  device: Device,
  path: string
): Promise<void> {
  const link = path.startsWith('http') ? path : devices.origin + path
  try {
    await device.m.openLink({ link })
  } catch (error) {
    if (!String(error).includes('detached')) throw error
    await device.m.openLink({ link })
  }
  await until(
    `${path} to load`,
    async () =>
      await device.page
        .evaluate(() => document.readyState === 'complete')
        .catch(() => false),
    30000
  )
  // The app's own first requests, as the legacy runs' network idle waited.
  await pause(500)
}

/**
 * The page's words, without the navigation sidebar's: its account row names
 * the signed-in person, whom a list must not offer.
 */
export async function bodyText(device: Device): Promise<string> {
  return await device.page.evaluate(() => {
    const text = document.body.innerText
    const sidebar = document.querySelector<HTMLElement>(
      '[data-testid="navigation-sidebar"]'
    )
    return sidebar === null ? text : text.replace(sidebar.innerText, '')
  })
}

export async function waitForText(
  device: Device,
  words: string,
  timeoutMs = 30000
): Promise<void> {
  await until(
    `"${words}" on ${device.key}`,
    async () => (await bodyText(device)).includes(words),
    timeoutMs
  )
}

export async function waitForGone(
  device: Device,
  words: string,
  timeoutMs = 30000
): Promise<void> {
  await until(
    `"${words}" to leave ${device.key}`,
    async () => !(await bodyText(device)).includes(words),
    timeoutMs
  )
}

/**
 * Marks the element a person would touch and answers whether there is one:
 * the first that `match` names (a page function's source, given each
 * element) which is on screen and on top at its centre, once scrolled into
 * view. The tap itself is maestro-d's, on that mark.
 */
async function mark(
  device: Device,
  candidates: string,
  match: string,
  token: string
): Promise<boolean> {
  const result = await device.m.evalBrowserScript({
    script: `
    for (const old of document.querySelectorAll('[data-e2e-target]')) old.removeAttribute('data-e2e-target')
    const match = ${match}
    const found = Array.from(document.querySelectorAll(${scriptLiteral(candidates)})).filter(match)
    for (const node of found) {
      node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
      const box = node.getBoundingClientRect()
      if (box.width === 0 || box.height === 0) continue
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
      if (hit !== null && node.contains(hit)) {
        node.setAttribute('data-e2e-target', ${scriptLiteral(token)})
        return 'marked'
      }
    }
    return found.length === 0 ? 'none' : 'covered'`
  })
  return result?.data === 'marked'
}

async function tapMarked(
  device: Device,
  what: string,
  candidates: string,
  match: string
): Promise<void> {
  const token = randomUUID().slice(0, 8)
  await until(
    `${what} on ${device.key}`,
    async () => await mark(device, candidates, match, token)
  )
  await device.m.tapOn({ css: `[data-e2e-target="${token}"]`, timeout: 5000 })
}

/** The first element `css` names that is on top where a person would touch it. */
export async function tapFirst(device: Device, css: string): Promise<void> {
  await tapMarked(device, css, css, '() => true')
}

/** The control labelled `label` that is on top, never one beneath a modal. */
export async function press(device: Device, label: string): Promise<void> {
  await tapMarked(
    device,
    `"${label}"`,
    '[aria-label]',
    `node => node.getAttribute('aria-label') === ${scriptLiteral(label)}`
  )
}

/** A button by the words it shows, for one with no label of its own. */
export async function pressText(device: Device, words: string): Promise<void> {
  await tapMarked(
    device,
    `a button saying ${words}`,
    '[role="button"]',
    `node => String(node.textContent).endsWith(${scriptLiteral(words)})`
  )
}

/** The button saying `words` in the smallest block holding `row`'s words. */
export async function pressInRow(
  device: Device,
  row: string,
  words: string
): Promise<void> {
  const token = randomUUID().slice(0, 8)
  const result = await device.m.evalBrowserScript({
    script: `
    const buttons = Array.from(document.querySelectorAll('[role="button"]'))
      .filter(node => String(node.textContent).trim() === ${scriptLiteral(words)})
    let best = null, bestSize = Infinity
    for (const button of buttons) {
      let at = button
      while (at !== null && !String(at.innerText).includes(${scriptLiteral(row)})) at = at.parentElement
      if (at === null) continue
      const size = String(at.innerText).length
      if (size < bestSize) { best = button; bestSize = size }
    }
    if (best === null) return 'none'
    best.scrollIntoView({ block: 'center', behavior: 'instant' })
    best.setAttribute('data-e2e-target', ${scriptLiteral(token)})
    return 'marked'`
  })
  if (result?.data !== 'marked')
    throw new Error(`No ${words} in the row of ${row}`)
  await device.m.tapOn({ css: `[data-e2e-target="${token}"]`, timeout: 5000 })
}

/**
 * Replaces what the `label` field holds with `text`, typed again until the
 * field holds it all: a busy machine can drop keys while the screen redraws.
 */
export async function typeInto(
  device: Device,
  label: string,
  text: string
): Promise<void> {
  const selector = `input[aria-label=${JSON.stringify(label)}]`
  await until(
    `the ${label} field on ${device.key}`,
    async () => (await device.page.$(selector)) != null
  )
  for (let attempt = 0; attempt < 3; attempt++) {
    await device.m.tapOn({ css: selector, timeout: 10000 })
    await device.m.evalBrowserScript({
      script: `const field = document.querySelector(${scriptLiteral(selector)}); field.focus(); field.select(); return true`
    })
    await device.m.pressKey({ key: 'Backspace' })
    await device.m.inputText({ text })
    const held = await device.page.$eval(
      selector,
      node => (node as HTMLInputElement).value
    )
    if (held === text) return
  }
  throw new Error(`The ${label} field would not take "${text}"`)
}

/**
 * Answers the notifications ask Not Now, once per person per browser, if it
 * comes up within ten seconds: these scenarios are not about it.
 */
export async function notNow(device: Device): Promise<void> {
  const asked =
    device.person.userId === '' ? undefined : askedKey(device.person.userId)
  const deadline = Date.now() + 10000
  for (;;) {
    const shown = await device.page.evaluate(() => {
      const button = document.querySelector(
        '[data-testid="notification-ask-not-now"]'
      )
      if (button === null) return null
      const box = button.getBoundingClientRect()
      return box.width > 0 ? JSON.stringify(box) : null
    })
    if (shown != null) {
      // The sheet slides up: press once it has come to rest.
      let last = ''
      for (let tries = 0; tries < 20; tries++) {
        const box = await device.page.evaluate(() => {
          const ask = document.querySelector(
            '[data-testid="notification-ask-not-now"]'
          )
          return JSON.stringify(
            ask == null ? undefined : ask.getBoundingClientRect()
          )
        })
        if (box === last) break
        last = box
        await pause(100)
      }
      await device.m.tapOn({ id: 'notification-ask-not-now', timeout: 5000 })
      await until(
        'the notifications ask to go',
        async () =>
          (await device.page.$('[data-testid="notification-ask"]')) == null,
        10000
      )
      return
    }
    if (
      asked != null &&
      (await device.page.evaluate(
        key => localStorage.getItem(key) !== null,
        asked
      ))
    )
      return
    if (Date.now() >= deadline) return
    await pause(250)
  }
}

/** A GET of the API from inside the page, with the page's own session. */
export async function apiGet(
  device: Device,
  path: string
): Promise<{ status: number; body: any }> {
  // With the header the app sends, so the list holds the division chats.
  return await device.page.evaluate(
    async (url: string, kinds: Record<string, string>) => {
      const response = await fetch(url, {
        credentials: 'include',
        headers: kinds
      })
      const text = await response.text()
      let body = null
      try {
        body = text === '' ? null : JSON.parse(text)
      } catch {
        body = text
      }
      return { status: response.status, body }
    },
    `/api/v1${path}`,
    { [CHAT_KINDS_HEADER]: NEWER_CHAT_KINDS.join(',') }
  )
}

/**
 * A call to the API that changes something, made by the page with its own
 * session, as the app itself makes it: through maestro-d's script command.
 */
export async function apiCall(
  device: Device,
  method: string,
  path: string,
  body?: unknown
): Promise<{ status: number; body: any }> {
  const sent = body === undefined ? null : JSON.stringify(body)
  const result = await device.m.evalBrowserScript({
    script: `
    const sent = ${scriptLiteral(sent)}
    const response = await fetch(${scriptLiteral('/api/v1' + path)}, {
      method: ${scriptLiteral(method)},
      credentials: 'include',
      headers: sent === null ? {} : { 'content-type': 'application/json' },
      body: sent === null ? undefined : sent
    })
    return JSON.stringify({ status: response.status, text: await response.text() })`
  })
  const { status, text } = JSON.parse(String(result.data)) as {
    status: number
    text: string
  }
  let parsed: unknown = null
  if (text !== '') {
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = text
    }
  }
  return { status, body: parsed }
}

/**
 * Gives the page's newly made account an adult age, as answering the age
 * modal does. Until then the server refuses it every chat read.
 */
export async function confirmChatAge(device: Device): Promise<void> {
  const age = await apiCall(device, 'PUT', '/me/account/age', { adult: true })
  assert.equal(age.status, 200)
  assert.equal(age.body?.band, 'adult')
}

export const CHAT_LIST = '[data-testid="chat-conversation-list"]'

/** The id of the chat called `title` in the device's person's list. */
export async function chatIdOf(device: Device, title: string): Promise<string> {
  let lastAnswer: unknown
  return await until(`the chat ${title}`, async () => {
    const answer = await apiGet(device, '/chat/conversations')
    // Anything but the list (the API restarting, a refusal) is tried again.
    if (!Array.isArray(answer.body)) {
      lastAnswer = answer
      return undefined
    }
    const list = answer.body as Array<{ id: string; title: string | null }>
    const named = list.find(chat => chat.title === title)?.id
    if (named != null) return named
    // Direct-message titles are derived from members in the client, so their
    // server title is null. Resolve the uniquely displayed row instead.
    return await device.page.$$eval(
      `${CHAT_LIST} [data-testid^="chat-conversation-cnv_"]`,
      (rows, wanted) => {
        const matches = rows.filter(row =>
          Array.from(row.querySelectorAll('*')).some(
            child => child.textContent === wanted
          )
        )
        if (matches.length !== 1) return undefined
        return matches[0]
          .getAttribute('data-testid')!
          .slice('chat-conversation-'.length)
      },
      title
    )
  }).catch((error: unknown) => {
    throw new Error(
      `${String(error)}; the chat list answered ${scriptLiteral(lastAnswer)}`
    )
  })
}

/** A DM's id from the device's list, by the user ids in it. */
export async function dmWith(
  device: Device,
  userIds: string[]
): Promise<string> {
  const wanted = JSON.stringify([...userIds].map(String).sort())
  return await until(`a DM with ${userIds.join(', ')}`, async () => {
    const list = (await apiGet(device, '/chat/conversations')).body as Array<{
      id: string
      kind: string
      closed: boolean
    }>
    if (!Array.isArray(list)) return undefined
    for (const chat of list) {
      if (chat.kind !== 'dm' || chat.closed) continue
      const members = (
        await apiGet(device, `/chat/conversations/${chat.id}/members`)
      ).body as Array<{ userId: string }>
      if (!Array.isArray(members)) continue
      const ids = members.map(member => String(member.userId)).sort()
      if (JSON.stringify(ids) === wanted) return chat.id
    }
    return undefined
  })
}

/** Whether the chat `id` in the device's list is closed. */
export async function isClosed(device: Device, id: string): Promise<boolean> {
  const list = (await apiGet(device, '/chat/conversations')).body as Array<{
    id: string
    closed: boolean
  }>
  return (
    Array.isArray(list) && list.find(chat => chat.id === id)?.closed === true
  )
}

/**
 * Waits for the Chat tab's list, which the tab draws once the device is set
 * up for chat (after a link, or a reset), whatever chats it holds.
 */
export async function waitForChatList(device: Device): Promise<void> {
  await until(`the chat list on ${device.key}`, async () => {
    const text = await bodyText(device)
    return (
      (await device.page.$(CHAT_LIST)) != null && !text.includes('Opening chat')
    )
  })
}

/** Opens the Chat tab, which sets the device up for chat, and waits. */
export async function openChatTab(
  devices: Devices,
  device: Device
): Promise<void> {
  await go(devices, device, '/chat')
  await waitForChatList(device)
}

/** The page's address, read in the page: a leased browser's page has no `url()`. */
export async function addressOf(device: Device): Promise<string> {
  return await device.page.evaluate(() => location.href)
}

/** Waits for the page to be on one conversation. */
export async function untilInChat(
  device: Device,
  what = 'the DM'
): Promise<void> {
  await until(what, async () =>
    /\/chat\/cnv_[^/]+$/.test(await addressOf(device))
  )
}

/** Opens the authorized conversation's row, independent of its scope labels. */
export async function openChat(
  devices: Devices,
  device: Device,
  title: string
): Promise<void> {
  await openChatTab(devices, device)
  const id = await chatIdOf(device, title)
  await tapMarked(
    device,
    `the chat ${title} in the list`,
    `${CHAT_LIST} [data-testid="chat-conversation-${id}"]`,
    '() => true'
  )
  await untilInChat(device, `the chat ${title}`)
  await until(
    'the chat to load',
    async () =>
      (await device.page.$('[data-testid="chat-message-history"]')) != null
  )
  await notNow(device)
}

/** Taps the row of the chat `id` in the device's list. */
export async function tapChatRow(device: Device, id: string): Promise<void> {
  await tapMarked(
    device,
    `the chat row ${id}`,
    `${CHAT_LIST} [data-testid="chat-conversation-${id}"]`,
    '() => true'
  )
}

const COMPOSER = 'textarea[aria-label="Message"]'

/** Types a message into the composer and sends it. */
export async function send(device: Device, text: string): Promise<void> {
  await until(
    `an enabled composer on ${device.key}`,
    async () => (await device.page.$(`${COMPOSER}:not([readonly])`)) != null
  )
  await device.m.tapOn({ css: `${COMPOSER}:not([readonly])`, timeout: 10000 })
  await device.m.inputText({ text })
  await press(device, 'Send')
  await until(
    `"${text}" sent`,
    async () =>
      await device.page
        .$eval(COMPOSER, node => node.value === '')
        .catch(() => false)
  )
}

/** Whether a composer that takes words is on the page. */
export async function hasComposer(device: Device): Promise<boolean> {
  return (await device.page.$(COMPOSER)) != null
}

/**
 * A message's desktop actions, through the hover control: the pointer onto
 * the message's words, then the action in its row once it has faded in.
 */
export async function messageAction(
  device: Device,
  words: string,
  action = 'More message actions'
): Promise<void> {
  const token = randomUUID().slice(0, 8)
  await until(`"${words}" in a message row on ${device.key}`, async () => {
    const result = await device.m.evalBrowserScript({
      script: `
      for (const old of document.querySelectorAll('[data-e2e-row]')) old.removeAttribute('data-e2e-row')
      for (const old of document.querySelectorAll('[data-e2e-words]')) old.removeAttribute('data-e2e-words')
      const words = ${scriptLiteral(words)}
      for (const row of document.querySelectorAll('[data-testid^="chat-message-row-"]')) {
        if (!String(row.textContent).includes(words)) continue
        let node = row
        for (;;) {
          const next = Array.from(node.children).find(child => String(child.textContent).includes(words))
          if (next === undefined) break
          node = next
        }
        node.scrollIntoView({ block: 'center', behavior: 'instant' })
        row.setAttribute('data-e2e-row', ${scriptLiteral(token)})
        node.setAttribute('data-e2e-words', ${scriptLiteral(token)})
        return 'marked'
      }
      return 'none'`
    })
    return result?.data === 'marked'
  })
  const row = `[data-e2e-row="${token}"]`
  await device.m.hoverOn({ css: `[data-e2e-words="${token}"]`, timeout: 5000 })
  const button = `${row} [aria-label=${JSON.stringify(action)}]`
  await until(
    'the message hover actions',
    async () =>
      await device.page
        .$eval(
          button,
          node =>
            node.parentElement !== null &&
            getComputedStyle(node.parentElement).opacity === '1'
        )
        .catch(() => false),
    10000
  )
  await device.m.tapOn({ css: button, timeout: 5000 })
}

/** The id of the message row holding `words`. */
export async function messageIdOf(
  device: Device,
  words: string
): Promise<string> {
  const id = await device.page.evaluate((wanted: string) => {
    for (const row of document.querySelectorAll(
      '[data-testid^="chat-message-row-"]'
    )) {
      if (String(row.textContent).includes(wanted))
        return row
          .getAttribute('data-testid')!
          .slice('chat-message-row-'.length)
    }
    return null
  }, words)
  assert(id != null, `the message row holding "${words}"`)
  assert.match(id, /^msg_[a-z2-7]{26}$/)
  return id
}

/** The six digits in the first `[aria-label^="<prefix>"]`, once it is there. */
export async function codeOn(device: Device, prefix: string): Promise<string> {
  return await until(`the six digits on ${device.key}`, async () => {
    const label = await device.page
      .$eval(`[aria-label^="${prefix}"]`, node =>
        node.getAttribute('aria-label')
      )
      .catch(() => null)
    return /(\d{6})$/.exec(label ?? '')?.[1]
  })
}

/** Runs a statement on the stack's own database. */
export async function sql(
  ctx: HarnessContext,
  text: string,
  values: unknown[] = []
): Promise<Array<Record<string, any>>> {
  const control = ctx.stack.control
  if (typeof control?.sql !== 'function')
    throw new BlockedError(
      "this stack's control routes run no SQL, which these checks read the database with"
    )
  return (await control.sql(text, values)).rows
}

/**
 * The first mail to `address` since `since` that `matches`, from the
 * stack's mail capture. The address is this scenario's own.
 */
export async function mailTo(
  ctx: HarnessContext,
  address: string,
  since: number,
  matches: (mail: { subject: string; body: string }) => boolean
): Promise<{ subject: string; body: string }> {
  const control = ctx.stack.control
  if (control == null)
    throw new BlockedError('this stack has no mail capture to read')
  return await until(
    `the mail to ${address}`,
    async () => {
      const reply = (await control.mail(address, since)) as {
        messages?: Array<{ subject: string; body: string }>
      }
      return (reply.messages ?? []).find(matches)
    },
    120000
  )
}

/** The invitation code in the invitation mailed to `address`. */
export async function mailedInvitation(
  ctx: HarnessContext,
  address: string,
  since: number
): Promise<string> {
  const mail = await mailTo(ctx, address, since, found =>
    /\/i\/[A-Za-z0-9_-]+/.test(found.body)
  )
  const code = /\/i\/([A-Za-z0-9_-]+)/.exec(mail.body)?.[1] ?? ''
  assert.notEqual(code, '')
  return code
}

/** The sign-in code mailed to `address`, from its subject. */
export async function mailedCode(
  ctx: HarnessContext,
  address: string,
  since: number
): Promise<string> {
  const mail = await mailTo(ctx, address, since, found =>
    found.subject.endsWith('is your TeamStation sign-in code')
  )
  return mail.subject.split(/\s/)[0]
}

/**
 * Finishes a new account's onboarding, if it asks, and returns to Home:
 * the durable outcome of an invitation is membership on the home screen.
 */
export async function finishNewAccount(
  devices: Devices,
  device: Device
): Promise<void> {
  await until('new account onboarding or invitation result', async () => {
    const text = await bodyText(device)
    return text.includes('What is your name?') || text.includes('You are in.')
  })
  if ((await bodyText(device)).includes('What is your name?')) {
    await pressText(device, 'Continue')
    await waitForText(device, 'Choose your photo')
    await pressText(device, 'Use my initials')
    await waitForGone(device, 'Choose your photo')
  }
  await go(devices, device, '/')
}

/**
 * A new person, on their invitation's page, joins through it, signing in
 * by the code mailed to them.
 */
export async function joinByInvitation(
  ctx: HarnessContext,
  devices: Devices,
  device: Device,
  name: string,
  address: string
): Promise<void> {
  await typeInto(device, 'Your name', name)
  await typeInto(device, 'E-mail address', address)
  const since = Date.now()
  await pressText(device, 'Send me a sign-in code')
  const signInCode = await mailedCode(ctx, address, since)
  await typeInto(device, 'Sign-in code', signInCode)
  await pressText(device, 'Join')
  await finishNewAccount(devices, device)
}

/**
 * A chat engine standing in for one more device of `person` (`providerFor`),
 * started before any browser of theirs, so it holds their identity and the
 * browsers link to it by their six digits.
 */
export async function chatProvider(
  ctx: HarnessContext,
  person: ChatPerson,
  conversationId: string
): Promise<{
  provider: Awaited<ReturnType<typeof providerFor>>
  keyFile: string
  fixture: ChatLinkFixture
}> {
  const keysDir = ctx.artifact('chat-keys')
  mkdirSync(keysDir, { recursive: true, mode: 0o700 })
  const keyFile = ctx.artifact(`chat-keys/${person.key}.json`)
  const account = { actor: person.key, keyFile }
  const fixture: ChatLinkFixture = {
    origin: ctx.stack.origin.replace(/\/+$/, ''),
    people: {
      [person.key]: {
        userId: asUserId(person.userId),
        name: person.displayName,
        email: person.email,
        password: person.password
      }
    },
    keysDir,
    observer: account,
    sender: account,
    conversationId
  }
  return { provider: await providerFor(fixture, account), keyFile, fixture }
}

/** The identity and device a provider's key record holds. */
export function enrolment(keyFile: string): {
  identity: string
  device: string
} {
  const record = recordFromJson(readFileSync(keyFile, 'utf8'))
  return {
    identity: String(record.identity?.id),
    device: String(record.deviceId)
  }
}

/** Links a browser that shows its six digits to the provider holding its person's identity. */
export async function linkToProvider(
  device: Device,
  provider: Awaited<ReturnType<typeof providerFor>>
): Promise<void> {
  const code = await until(`the six digits on ${device.key}`, async () => {
    const labels = await device.page.$$eval(
      '[aria-label^="Six-digit code "]',
      nodes =>
        nodes.map(node => {
          const label = node.getAttribute('aria-label')
          // No `??` in the page: it has no sucrase helpers.
          // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
          return label === null ? '' : label
        })
    )
    const found = labels
      .map(label => /^Six-digit code (\d{3})\s?(\d{3})$/.exec(label))
      .find(Boolean)
    return found == null ? undefined : found[1] + found[2]
  })
  await provider.approve(code, 'web')
}
