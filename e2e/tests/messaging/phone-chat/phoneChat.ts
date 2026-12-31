/**
 * What the phone chat specs share: the `phone-chat` world as a chat link
 * fixture, the app on a hub phone signed in through its password form, the
 * Chat tab, and reading a browser page or a phone's screen. Every step is a
 * maestro-d command; a browser page is only read.
 */
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { PNG } from 'pngjs'

import { navTabId } from '../../../../src/app/components/tabBarModel'
import { asUserId } from '../../../../src/common/userId'
import { chatRowText } from '../../../../src/test/chatRows'
import type { SeedTablePerson } from '../../../../src/test/chatSeedTable'
import { signInOnAnySurface } from '../../../core/signIn'
import type { HarnessContext, WebSession } from '../../../core/spec'
import {
  appLink,
  openInApp,
  pointAtStack
} from '../../../rigs/app/pointAtStack'
import type {
  ChatLinkFixture,
  providerFor
} from '../../../rigs/chat/messageLinkFixture'
import { chatAppKind } from '../../../rigs/chat/messageLinkUi'
import { flattenPublicHierarchy, until } from '../../../rigs/chat2Maestro'

export type Platform = 'ios' | 'android'
export type PhoneChatRole = 'admin' | 'coach' | 'first' | 'second'
export type ChatAccount = ChatLinkFixture['observer']
export type Provider = Awaited<ReturnType<typeof providerFor>>

/** The `phone-chat` world, shaped for the chat link rigs. */
export interface PhoneChat extends ChatLinkFixture {
  /** Hawks' Members chat. */
  members: string
  /** Its title as the Chat tab lists it. */
  membersTitle: string
  /** The two parents' direct conversation. */
  dm: string
  team: string
  /** A person's chat device account, its key record under this run. */
  as: (role: PhoneChatRole) => ChatAccount
}

const ROLES: PhoneChatRole[] = ['admin', 'coach', 'first', 'second']

/**
 * Seeds `phone-chat` for this scenario. `observer` is the person a browser
 * page signs in as (`chatLinkUi` sets their session cookie); the
 * conversation the rigs open is Hawks' Members chat.
 */
export async function phoneChatFixture(
  ctx: HarnessContext,
  observer: PhoneChatRole = 'coach'
): Promise<PhoneChat> {
  const world = await ctx.fixture('phone-chat')
  const keysDir = join(ctx.runDir, 'chat-keys')
  mkdirSync(keysDir, { recursive: true, mode: 0o700 })
  const people: Record<string, SeedTablePerson> = {}
  for (const role of ROLES) {
    const account = world.accounts[role]
    assert(account != null, `the phone-chat world has no ${role}`)
    people[role] = {
      userId: asUserId(account.userId),
      name: account.displayName,
      email: account.email,
      password: account.password
    }
  }
  const as = (role: PhoneChatRole): ChatAccount => ({
    actor: role,
    keyFile: join(keysDir, `${role}.json`)
  })
  const { members, dm, team, teamName } = world.ids
  assert(members != null && dm != null && team != null && teamName != null)
  return {
    origin: ctx.stack.origin,
    people,
    keysDir,
    observer: as(observer),
    sender: as('first'),
    conversationId: members,
    members,
    membersTitle: `${teamName} Members`,
    dm,
    team,
    as
  }
}

/** The same world, its browser page signed in as `role`. */
export function pageAs(f: PhoneChat, role: PhoneChatRole): PhoneChat {
  return { ...f, observer: f.as(role) }
}

/**
 * The provider `chatLinkUi` asks for, for a browser that is its person's
 * first chat device: nothing can approve it, and nothing need.
 */
export function firstDeviceOf(f: PhoneChat, role: PhoneChatRole): Provider {
  return {
    person: f.people[role],
    engine: undefined as unknown as Provider['engine'],
    approve: async () => {
      throw new Error(`${role} has no other chat device to approve this one`)
    }
  }
}

export function platformOf(ctx: HarnessContext): Platform {
  return ctx.surface === 'ios-app' ? 'ios' : 'android'
}

/**
 * The phone in `role`, its app pointed at the stack and launched afresh.
 * On iOS it is launched with Apple's age answer standing in as 18 or older,
 * as the legacy runs launched it, so no system prompt comes up over the
 * chat; nobody here is asked their age.
 */
export async function preparePhone(
  ctx: HarnessContext,
  platform: Platform,
  role = 'phone'
): Promise<{ m: any; appId: string }> {
  const m = ctx.attached(role)
  const appId = ctx.app(chatAppKind(platform))
  await pointAtStack(m, ctx.stack.origin, appId)
  await m.launchApp({
    appId,
    stopApp: true,
    ...(platform === 'ios'
      ? { environment: { TS_DECLARED_AGE_LOWER: '18' } }
      : {})
  })
  return { m, appId }
}

/** Taps `selector` if it comes up within `timeout`; says whether it did. */
export async function tapIfShown(
  m: any,
  selector: Record<string, unknown>,
  timeout: number
): Promise<boolean> {
  const shown: boolean = await m.assertVisible({ ...selector, timeout }).then(
    () => true,
    () => false
  )
  if (shown) await m.tapOn(selector)
  return shown
}

/** Signs the app in by password; iOS's offer to save it is declined. */
export async function signInPhone(
  m: any,
  person: SeedTablePerson
): Promise<void> {
  await signInOnAnySurface(m, {
    email: person.email,
    password: person.password,
    displayName: person.name
  })
  // iOS offers to save the password; nothing here needs it.
  await tapIfShown(m, { text: 'Not Now' }, 5000)
}

/**
 * Opens the Chat tab with a tap on its glyph in the floating capsule, and
 * waits for `expect`, a maestro text pattern. iOS's own "Save Password?"
 * sheet can still be over the app right after a sign-in and take the tap,
 * so a tap that did not open Chat is followed by a second, and only then
 * by the tab's own address.
 */
export async function chatTab(
  m: any,
  appId: string,
  expect: string
): Promise<void> {
  for (const tap of [1, 2]) {
    await m.tapOn({ id: navTabId('chat') })
    try {
      await m.assertVisible({ text: expect, timeout: 15000 })
      return
    } catch {
      console.log(`Tap ${tap} on the Chat tab did not open it`)
    }
  }
  console.log('Opening the Chat tab by its address')
  await openInApp(m, appId, appLink('/chat'))
  await m.assertVisible({ text: expect, timeout: 60000 })
}

/** Opens `path` in the app from a stopped app, and waits for `expect`. */
export async function openOnPhone(
  m: any,
  appId: string,
  path: string,
  expect: Record<string, unknown>
): Promise<void> {
  await openInApp(m, appId, appLink(path))
  await m.assertVisible({ timeout: 60000, ...expect })
}

/** The Members row in the Chat tab's list, by its title. */
export function membersRow(f: PhoneChat): string {
  return chatRowText(f.membersTitle, 'ios')
}

// A function sent to the page uses no `?.` or `??`: the test transpiler
// rewrites them into helpers the page does not have.

export async function bodyText(web: WebSession): Promise<string> {
  return await web.web.evaluate(() => document.body.innerText)
}

/** The label of the six digits a linking request shows, or null without one. */
export async function linkCodeLabel(web: WebSession): Promise<string | null> {
  return await web.web.evaluate(() => {
    const node = document.querySelector('[aria-label^="Code "]')
    return node == null ? null : node.getAttribute('aria-label')
  })
}

/**
 * The index, among the matches of `css`, of the first a person can reach:
 * one with a width whose centre nothing covers. -1 without one.
 */
export async function reachable(web: WebSession, css: string): Promise<number> {
  return await web.web.evaluate(selector => {
    const nodes = Array.from(document.querySelectorAll(selector))
    return nodes.findIndex(node => {
      const box = node.getBoundingClientRect()
      const top = document.elementFromPoint(
        box.x + box.width / 2,
        box.y + box.height / 2
      )
      return box.width > 0 && top != null && node.contains(top)
    })
  }, css)
}

/**
 * The index, among the page's buttons, of the first a person can see whose
 * words end with `words` (a button's words follow its icon). -1 without one.
 */
export async function buttonEnding(
  web: WebSession,
  words: string
): Promise<number> {
  return await web.web.evaluate(
    ending =>
      Array.from(document.querySelectorAll('[role="button"]')).findIndex(
        node =>
          node.textContent != null &&
          node.textContent.endsWith(ending) &&
          node.getBoundingClientRect().width > 0
      ),
    words
  )
}

/** How many decrypted pictures the page shows; with `loaded`, only those that have a size. */
export async function blobPictures(
  web: WebSession,
  loaded: boolean
): Promise<number> {
  return await web.web.evaluate(
    sized =>
      Array.from(document.querySelectorAll('img')).filter(
        image =>
          image.src.startsWith('blob:') && (!sized || image.naturalWidth > 0)
      ).length,
    loaded
  )
}

/** Waits until a browser page's text includes `words`. */
export async function pageShows(
  web: WebSession,
  words: string | RegExp,
  what: string,
  timeout = 30000
): Promise<void> {
  await until(
    async () => {
      const text = await bodyText(web)
      const found =
        typeof words === 'string' ? text.includes(words) : words.test(text)
      return found ? true : undefined
    },
    what,
    timeout
  )
}

/** Text anywhere on the phone's screen, from maestro-d's hierarchy. */
export async function phoneText(m: any): Promise<string[]> {
  return flattenPublicHierarchy(await m.hierarchy())
    .map(node => node.text ?? '')
    .filter(text => text !== '')
}

/** A screenshot of `m`, kept in the run directory as `name`. */
export async function shot(
  ctx: HarnessContext,
  m: any,
  name: string
): Promise<Buffer> {
  const bytes = Buffer.from((await m.screenshot()) as Uint8Array)
  writeFileSync(ctx.artifact(name), bytes)
  return bytes
}

/** Two screenshots side by side, top-aligned, as one PNG. */
export function sideBySide(left: Buffer, right: Buffer): Buffer {
  const a = PNG.sync.read(left)
  const b = PNG.sync.read(right)
  const out = new PNG({
    width: a.width + b.width,
    height: Math.max(a.height, b.height)
  })
  out.data.fill(255)
  PNG.bitblt(a, out, 0, 0, a.width, a.height, 0, 0)
  PNG.bitblt(b, out, 0, 0, b.width, b.height, a.width, 0)
  return PNG.sync.write(out)
}
