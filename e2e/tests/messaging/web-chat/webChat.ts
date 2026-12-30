/**
 * What the web chat and reply scenarios share: the `web-chat` world, chat
 * engines acting as its people's own earlier devices (each person's keys
 * kept under the run directory), and a signed-in browser whose chat device
 * those engines approve, as a person's phone approves a new computer.
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import { ChatEngine } from '../../../../src/app/chat/engine/engine'
import {
  approveLink,
  pendingLinkCode
} from '../../../../src/app/chat/engine/links'
import {
  type ChatKeyStore,
  recordFromJson,
  recordToJson
} from '../../../../src/app/chat/keyRecord'
import { TeamStationClient } from '../../../../src/common/api'
import { asUserId } from '../../../../src/common/userId'
import { chatRowById, chatRowSelector } from '../../../../src/test/chatRows'
import type { SeedTablePerson } from '../../../../src/test/chatSeedTable'
import { dismissNotificationAskOn } from '../../../../src/test/notificationAsk'
import { testPasswordKdf } from '../../../../src/test/passwordFixtures'
import type { Emulation } from '../../../core/browserCdp'
import type { HarnessContext, WebSession } from '../../../core/spec'
import { stackFetch } from '../../../rigs/chat/stackFetch'
import { scriptLiteral } from '../../../rigs/pageScript'

export { chatRowById, chatRowSelector, dismissNotificationAskOn }

/** The world's people, by the keys the legacy chat seed gave them. */
const ROLES = {
  Hc: 'hawksCoach',
  Hs: 'hawksSongs',
  Ha: 'hawksAdmin',
  S: 'divisionAdmin',
  L: 'leagueAdmin',
  P: 'player',
  G: 'guardian'
} as const
export type Key = keyof typeof ROLES

/** The covers every web chat spec shares: the workspace and its conversation. */
export const CHAT_COVERS = [
  'src/app/chat/ChatWorkspace.tsx',
  'src/app/chat/ChatListScreen.tsx',
  'src/app/chat/ConversationScreen.tsx',
  'src/app/chat/MessageBubble.tsx',
  'src/app/chat/chatWorkspaceModel.ts'
]

/** A chat page plays no video: stock headless Chromium on a browser droplet. */
export const WEB_SURFACE = {
  'web-chromium': {
    devices: [],
    browser: { role: 'browser', needs: [] }
  }
}

export interface Provider {
  person: SeedTablePerson
  client: TeamStationClient
  engine: ChatEngine
  /** Approves the link request this code names, from a device of `platform`. */
  approve: (code: string, platform?: string) => Promise<void>
}

export interface WebChat {
  origin: string
  /** The API, as the page's own requests reach it. */
  api: string
  ids: Record<string, string>
  people: Record<Key, SeedTablePerson>
  /** Hawks Members, the team chat every Hawks adult is in. */
  members: string
  /** The division's announcements, which only its administrator posts in. */
  announcements: string
  league: string
  /** The person's earlier chat device, started once and kept for the run. */
  provider: (key: Key) => Promise<Provider>
  /** Stops every provider this run started. */
  stop: () => Promise<void>
}

/** Seeds the `web-chat` world on this scenario's stack. */
export async function webChat(ctx: HarnessContext): Promise<WebChat> {
  const world = await ctx.fixture('web-chat')
  const keysDir = join(ctx.runDir, 'chat-keys')
  mkdirSync(keysDir, { recursive: true, mode: 0o700 })
  const person = (role: string): SeedTablePerson => {
    const account = world.accounts[role]
    assert(account != null, `the web-chat world has no ${role}`)
    return {
      userId: asUserId(account.userId),
      name: account.displayName,
      email: account.email,
      password: account.password
    }
  }
  const people: Record<Key, SeedTablePerson> = {
    Hc: person(ROLES.Hc),
    Hs: person(ROLES.Hs),
    Ha: person(ROLES.Ha),
    S: person(ROLES.S),
    L: person(ROLES.L),
    P: person(ROLES.P),
    G: person(ROLES.G)
  }
  const origin = ctx.stack.origin
  const started = new Map<Key, Promise<Provider>>()
  const members = world.ids.hawksMembers
  const announcements = world.ids.divisionAnnouncements
  assert(members != null && announcements != null)
  return {
    origin,
    api: origin + '/api/v1',
    ids: world.ids,
    people,
    members,
    announcements,
    league: world.ids.league,
    provider: async key => {
      let provider = started.get(key)
      if (provider == null) {
        provider = startProvider(origin, people[key], join(keysDir, key))
        started.set(key, provider)
      }
      return await provider
    },
    stop: async () => {
      for (const provider of started.values()) {
        const { engine } = await provider.catch(() => ({ engine: undefined }))
        engine?.stop()
        await engine?.idle()
      }
    }
  }
}

export async function signedInClient(
  origin: string,
  person: SeedTablePerson
): Promise<{ client: TeamStationClient; token: string }> {
  assert(
    /@(?:[^@]+\.)?example\.(com|test)$/.test(person.email),
    'Expected a synthetic chat account'
  )
  const client = new TeamStationClient({
    baseUrl: origin + '/api/v1',
    // A busy stack can answer later than the app's 10 s offline deadline.
    requestDeadlineMs: 60_000,
    fetch: stackFetch,
    passwordKdf: testPasswordKdf
  })
  const { token } = await client.signInWithPassword(
    person.email,
    person.password
  )
  return { client, token }
}

async function startProvider(
  origin: string,
  person: SeedTablePerson,
  keyBase: string
): Promise<Provider> {
  const { client } = await signedInClient(origin, person)
  const keyFile = keyBase + '.json'
  const store: ChatKeyStore = {
    exists: async () => existsSync(keyFile),
    load: async () =>
      existsSync(keyFile)
        ? recordFromJson(readFileSync(keyFile, 'utf8'))
        : undefined,
    save: async record => {
      const file = keyFile + '.' + randomUUID()
      writeFileSync(file, recordToJson(record), { mode: 0o600, flag: 'wx' })
      renameSync(file, keyFile)
    },
    wipe: async () => {
      throw new Error('Expected the synthetic person’s own key record')
    }
  }
  const setup = {
    client,
    store,
    userId: person.userId,
    device: { name: 'Web chat test provider', platform: 'web' as const }
  }
  const engine = new ChatEngine(setup)
  try {
    assert.equal(await engine.start(), 'ready', 'The provider must enroll')
    return {
      person,
      client,
      engine,
      approve: async (code, platform = 'web') => {
        const requests = (await client.chatLinks()).filter(
          link =>
            link.newDevice.platform === platform &&
            pendingLinkCode(link) === code
        )
        assert.equal(
          requests.length,
          1,
          'Expected only the request shown on the test surface'
        )
        const record = await store.load(person.userId)
        assert(record?.userId === person.userId)
        await approveLink(setup, record, requests[0])
      }
    }
  } catch (error) {
    engine.stop()
    throw error
  }
}

/** Waits until `conversationId` is in the provider's list and opens it. */
export async function openRoom(
  provider: Provider,
  conversationId: string
): Promise<void> {
  const deadline = Date.now() + 30000
  while (
    !provider.engine.conversations().some(room => room.id === conversationId)
  ) {
    assert(Date.now() < deadline, 'The provider must see the conversation')
    await provider.engine.refresh()
    await delay(250)
  }
  await provider.engine.open(conversationId)
}

/** Sends as `provider`, quoting `quoteId` once the engine holds it. */
export async function providerSend(
  provider: Provider,
  conversationId: string,
  body: string,
  quoteId?: string
): Promise<string> {
  await openRoom(provider, conversationId)
  if (quoteId != null) {
    for (let page = 0; page < 10; page++) {
      if (
        provider.engine
          .view(conversationId)
          ?.messages.some(message => message.id === quoteId) === true
      )
        break
      await provider.engine.loadEarlier(conversationId)
    }
  }
  const sent = await provider.engine.sendText(conversationId, body, {
    quoteId
  })
  assert(sent?.id != null, 'The provider’s post must be sent')
  return sent.id
}

/** The device the harness's browser gives, with the maestro-d commands used. */
export type WebDevice = WebSession['m']

export interface OpenWeb {
  web: WebSession
  m: WebDevice
}

/**
 * A tap the tab bar or another layer covers brings its target to the
 * middle and is tried once more, as a reader scrolls to what they press.
 */
function revealCoveredTaps(m: WebDevice): void {
  const tapOn = m.tapOn.bind(m) as (
    args: Record<string, unknown>
  ) => Promise<unknown>
  m.tapOn = async (args: Record<string, unknown>) => {
    try {
      return await tapOn(args)
    } catch (error) {
      if (!String(error).includes('blocked by overlay')) throw error
      // The notification ask comes up on its own time once chat's gates are
      // done (NotificationAskHost), over whatever is on show: answered Not
      // Now, the tap is tried again.
      if (await dismissNotificationAskOn(m, 1000)) return await tapOn(args)
      const target = {
        css: typeof args.css === 'string' ? args.css : null,
        text: typeof args.text === 'string' ? args.text : null
      }
      const moved: boolean = await m
        .evalBrowserScript({
          script: `const target=${scriptLiteral(target)};let nodes=[];if(target.css!==null)nodes=[...document.querySelectorAll(target.css)];else{const whole=new RegExp('^(?:'+target.text+')$');nodes=[...document.querySelectorAll('*')].filter(node=>{const label=node.getAttribute('aria-label');return (label!==null&&whole.test(label))||(node.childElementCount===0&&whole.test((node.textContent??'').trim()))})}for(const node of nodes){const box=node.getBoundingClientRect();if(box.width===0||box.height===0)continue;node.scrollIntoView({block:'center',inline:'center'});return true}throw new Error('no target')`
        })
        .then(
          () => true,
          () => false
        )
      if (!moved) throw error
      return await tapOn(args)
    }
  }
}

/**
 * A browser of the harness's, signed in as `key` by its session cookie
 * before the first navigation, at `path`. A chat device it shows a link
 * code for is approved by the person's provider; the read-your-chats ask
 * is answered Later and the notification ask Not Now. It returns once
 * `ready` has been on the page for a second and a half, or, with
 * `link: false`, as soon as the page is open, approving nothing.
 */
export async function openWeb(
  ctx: HarnessContext,
  chat: WebChat,
  key: Key,
  size: { width: number; height: number },
  path: string,
  options: {
    emulation?: Emulation
    ready?: string
    link?: boolean
  } = {}
): Promise<OpenWeb> {
  const web = await ctx.browser(size, options.emulation)
  const m = web.m
  revealCoveredTaps(m)
  const { token } = await signedInClient(chat.origin, chat.people[key])
  await m.setCookies({
    cookies: [
      {
        name: 'ts_session',
        value: token,
        domain: new URL(chat.origin).hostname,
        path: '/',
        httpOnly: true,
        secure: true,
        sameSite: 'Lax'
      }
    ]
  })
  await m.grantPermissions({
    origin: chat.origin,
    permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite']
  })
  await m.openLink({ link: chat.origin + path })
  if (options.link === false) return { web, m }
  const provider = await chat.provider(key)
  await settle(
    web,
    provider,
    options.ready ??
      '[data-testid="chat-conversation-list"],[data-testid="chat-composer"]'
  )
  return { web, m }
}

/** Answers what chat asks of a new browser until `ready` has settled. */
export async function settle(
  web: WebSession,
  provider: Provider,
  ready: string
): Promise<void> {
  const { m } = web
  let approved = false
  let readySince: number | undefined
  const deadline = Date.now() + 90000
  while (Date.now() < deadline) {
    const shown = await web.web.evaluate(
      (readyCss: string) => ({
        dialogs: [
          ...document.querySelectorAll('[role="dialog"],[aria-modal="true"]')
        ].map(dialog => String(dialog.textContent)),
        age: document.querySelector('[data-testid="chat-age-adult"]') !== null,
        notificationAsk:
          document.querySelector('[data-testid="notification-ask-not-now"]') !==
          null,
        codes: [
          ...document.querySelectorAll('[aria-label^="Six-digit code "]')
        ].map(node => String(node.getAttribute('aria-label'))),
        ready: document.querySelector(readyCss) !== null
      }),
      ready
    )
    const code = sixDigits(shown.codes)
    if (
      shown.dialogs.some(
        text =>
          text.includes('asks to read your chats') && text.includes('Later')
      )
    ) {
      await m.tapOn({ text: '^Later$', timeout: 5000 })
      readySince = undefined
    } else if (shown.age) {
      await m.tapOn({ id: 'chat-age-adult' })
      readySince = undefined
    } else if (shown.notificationAsk) {
      await dismissNotificationAskOn(m, 2000)
      readySince = undefined
    } else if (!approved && code != null) {
      await provider.approve(code)
      approved = true
    } else if (shown.ready) {
      if (readySince != null && Date.now() - readySince > 1500) return
      readySince ??= Date.now()
    }
    await delay(300)
  }
  throw new Error('The signed-in synthetic chat did not open: ' + ready)
}

/** The digits of the first label that reads as a link code. */
function sixDigits(labels: string[]): string | undefined {
  const match = labels
    .map(label => /^Six-digit code (\d{3})\s?(\d{3})$/.exec(label))
    .find(Boolean)
  return match == null ? undefined : match[1] + match[2]
}

/** The six-digit code a browser shows when it asks to be linked. */
export async function linkCode(web: WebSession): Promise<string | undefined> {
  return sixDigits(
    await web.web.evaluate(() =>
      [...document.querySelectorAll('[aria-label^="Six-digit code "]')].map(
        node => String(node.getAttribute('aria-label'))
      )
    )
  )
}

/** Taps `selector` when it is on screen within `timeout`; a screen without it is the ordinary case. */
export async function tapIfShown(
  m: WebDevice,
  selector: Record<string, unknown>,
  timeout: number
): Promise<void> {
  let shown = true
  try {
    await m.assertVisible({ ...selector, timeout })
  } catch {
    shown = false
  }
  if (shown) await m.tapOn(selector)
}

/** Runs a page script through maestro-d and answers its JSON or plain value. */
export async function read<T>(m: WebDevice, script: string): Promise<T> {
  const result = (await m.evalBrowserScript({ script })) as { data: unknown }
  if (typeof result.data !== 'string') return result.data as T
  try {
    return JSON.parse(result.data) as T
  } catch {
    return result.data as T
  }
}

/** Writes a picture of the browser to the run's artifacts. */
export async function picture(
  ctx: HarnessContext,
  m: WebDevice,
  name: string
): Promise<void> {
  writeFileSync(ctx.artifact(name + '.png'), await m.screenshot())
}

/** Select all in a field: the browser runs on Linux, where it is Ctrl+A. */
export const SELECT_ALL = 'Ctrl+A'

export const COMPOSER = '[data-testid="chat-composer"]'

/**
 * The Hawks Members row in the workspace's list, matched by its title as
 * the leading part of `Hawks Members, <latest message>[, <n> unread]`.
 */
export const MEMBERS_ROW = chatRowSelector(
  'Hawks Members',
  '[data-testid="chat-list-pane"]'
)

/**
 * The Conversation actions button of one conversation's list row: inside
 * the row container whose own child is that conversation's row button.
 */
export function conversationActions(conversationId: string): string {
  return `:has(> ${chatRowById(conversationId)}) [aria-label^="Conversation actions: "]`
}

/** A script answering whether something covers the element `css` names. */
export function coveredScript(css: string): string {
  return `const node=document.querySelector(${scriptLiteral(css)});if(!node)return 'false';const box=node.getBoundingClientRect();const hit=document.elementFromPoint(box.left+box.width/2,box.top+box.height/2);return String(!(hit&&node.contains(hit)))`
}

/** Makes the page's media queries answer as a phone's coarse pointer does. */
export const COARSE_POINTER = `const original=window.matchMedia.bind(window);window.matchMedia=q=>q.includes('pointer')&&q.includes('fine')?new Proxy(original(q),{get(t,k){if(k==='matches')return false;const v=Reflect.get(t,k);return typeof v==='function'?v.bind(t):v}}):original(q);return true`

/**
 * Opens a conversation's row menu, sees it offer Mark unread, and closes
 * it. At a narrow width an open conversation is pushed over the list, which
 * then takes no taps, so it taps Back to the list for the menu, and the row
 * again to reopen the conversation unless `stayOnList`.
 */
export async function rowMenu(
  m: WebDevice,
  conversationId: string,
  stayOnList = false
): Promise<void> {
  const css = conversationActions(conversationId)
  const covered = async (): Promise<boolean> =>
    String(await read(m, coveredScript(css))) === 'true'
  const until = async (want: boolean, what: string): Promise<void> => {
    for (let tries = 0; tries < 60; tries++) {
      if ((await covered()) === want) return
      await delay(250)
    }
    throw new Error(`The conversation list never ${what}`)
  }
  const pushed = await covered()
  if (pushed) {
    await m.tapOn({ text: 'Back' })
    await until(false, 'came back on top')
  }
  await m.tapOn({ css })
  await m.assertVisible({ text: 'Mark unread' })
  await m.pressKey({ key: 'Escape' })
  await m.evalBrowserScript({
    script: `for(let attempt=0;attempt<40;attempt++){if(!document.querySelector('[aria-label="Conversation actions"]:not([role="button"])'))return true;await new Promise(resolve=>setTimeout(resolve,50))}throw new Error('Conversation actions did not dismiss')`
  })
  if (pushed && !stayOnList) {
    await m.tapOn({ css: chatRowById(conversationId) })
    await until(true, 'went back under the conversation')
  }
}

/** The displayed message is exactly `text`, any link preview aside. */
export async function assertFixtureBody(
  m: WebDevice,
  id: string,
  text: string
): Promise<void> {
  const selector = `[data-testid="chat-message-body-${id}"]`
  await m.assertVisible({ css: selector, timeout: 60000 })
  const same = await read<boolean | string>(
    m,
    `const body = document.querySelector(${scriptLiteral(selector)})?.cloneNode(true);
      body?.querySelector('[data-testid="chat-link-preview"]')?.remove();
      return body?.textContent === ${scriptLiteral(text)}`
  )
  assert(
    same === true || same === 'true',
    'The displayed message must exactly match the fixture body'
  )
}

/** Hawks Members' original by the coach and the songkeeper's reply to it. */
export interface MembersFixture {
  conversationId: string
  originalId: string
  originalBody: string
  replyId: string
}

/**
 * The team chat's practice update from the coach, which the songkeeper
 * answers, both made by their providers. Every adult whose browser a
 * scenario opens has a provider first, so the posts are sealed to them.
 */
export async function membersFixture(
  chat: WebChat,
  readers: Key[] = ['Hc', 'Hs']
): Promise<MembersFixture> {
  for (const key of readers)
    await openRoom(await chat.provider(key), chat.members)
  const originalBody = 'Practice update: please bring water and arrive at 5:30.'
  const originalId = await providerSend(
    await chat.provider('Hc'),
    chat.members,
    originalBody
  )
  const replyId = await providerSend(
    await chat.provider('Hs'),
    chat.members,
    'Thanks, I will bring the water cooler.',
    originalId
  )
  return { conversationId: chat.members, originalId, originalBody, replyId }
}

/** The direct conversation between the coach and the songkeeper. */
export async function coachSongsDm(chat: WebChat): Promise<string> {
  const coach = await chat.provider('Hc')
  await chat.provider('Hs')
  const room = await coach.client.createDm([chat.people.Hs.userId])
  await openRoom(coach, room.id)
  await openRoom(await chat.provider('Hs'), room.id)
  return room.id
}

/** The shared reply history: what the legacy history fixture made. */
export interface HistoryFixture {
  conversationId: string
  originalId: string
  originalBody: string
  attachmentId: string
  attachmentReplyId: string
  attachmentReplyBody: string
  replyId: string
  replyBody: string
  fileName: string
  fileBytes: string
  fillerCount: number
}

/**
 * A three-adult conversation of the coach's with Harper and Hugo: a long
 * original, a file and the coach's reply to it, 105 later posts, and last
 * the coach's reply to the original, so the original lies beyond the first
 * page of history. The coach's provider writes it all.
 */
export async function historyFixture(chat: WebChat): Promise<HistoryFixture> {
  const coach = await chat.provider('Hc')
  await chat.provider('Ha')
  await chat.provider('Hs')
  const room = await coach.client.createDm([
    chat.people.Ha.userId,
    chat.people.Hs.userId
  ])
  for (const key of ['Hc', 'Ha', 'Hs'] as const)
    await openRoom(await chat.provider(key), room.id)
  const token = Date.now().toString(36)
  const originalBody = (
    'History original ' +
    token +
    ' ' +
    'Practice notes '.repeat(25)
  ).trim()
  const originalId = await providerSend(coach, room.id, originalBody)
  const file = await coach.engine.attach(room.id, [
    {
      fileName: 'notes.txt',
      contentType: 'text/plain',
      bytes: new TextEncoder().encode('Practice notes')
    }
  ])
  assert(file?.id != null, 'The history file must be sent')
  const attachmentReplyBody = 'History attachment reply ' + token
  const attachmentReplyId = await providerSend(
    coach,
    room.id,
    attachmentReplyBody,
    file.id
  )
  for (let i = 0; i < 105; i++)
    await providerSend(
      coach,
      room.id,
      'History filler ' + (i + 1) + ' ' + token
    )
  const replyBody = 'History reply ' + token
  const replyId = await providerSend(coach, room.id, replyBody, originalId)
  // The coach has read it all, as nativeChatScenes' deep history does: a
  // first visit (read cursor 0) would make the browser's unread discovery
  // page back to seq 1 and hold the original before any jump asks for it.
  const summary = (await coach.client.chatConversations()).find(
    row => row.id === room.id
  )
  assert(summary != null, 'The coach must list the history conversation')
  await coach.client.markChatRead(room.id, summary.lastSeq)
  return {
    conversationId: room.id,
    originalId,
    originalBody,
    attachmentId: file.id,
    attachmentReplyId,
    attachmentReplyBody,
    replyId,
    replyBody,
    fileName: 'notes.txt',
    fileBytes: 'Practice notes',
    fillerCount: 105
  }
}

/** The page's script preamble: `request(method, path, body)` on the API. */
export function apiPreamble(chat: WebChat): string {
  return `async function request(method,path,body){const r=await fetch(${scriptLiteral(chat.api)}+path,{method,credentials:'include',headers:body==null?{}:{'Content-Type':'application/json'},...(body==null?{}:{body:JSON.stringify(body)})});if(!r.ok)throw Error(method+' '+path+' '+r.status);return r.json()}`
}
