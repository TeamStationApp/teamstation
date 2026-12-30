import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import { navTabId } from '../../../../src/app/components/tabBarModel'
import { asUserId } from '../../../../src/common/userId'
import type { SeedTablePerson } from '../../../../src/test/chatSeedTable'
import type { HarnessContext, WebSession } from '../../../core/spec'
import {
  type ChatLinkFixture,
  providerFor
} from '../../../rigs/chat/messageLinkFixture'
import { type ChatDevice, chatLinkUi } from '../../../rigs/chat/messageLinkUi'
import {
  appBack,
  flattenPublicHierarchy,
  type PublicNode
} from '../../../rigs/chat2Maestro'

/** The window the approval scenarios read the chat in, a large phone's. */
export const PHONE_WINDOW = { width: 430, height: 932 }

/** The `device-approval` world's division chats start with this title. */
export const DIVISION_TITLE = 'Spring 2027 - Harbor League.*'

export type Provider = Awaited<ReturnType<typeof providerFor>>

export interface ApprovalWorld {
  f: ChatLinkFixture
  /** The approver's own team. */
  teamId: string
  /** The approver's direct conversation with Lou. */
  conversationId: string
  /** The division's Announcements chat. */
  divisionConversationId: string
  /** The app's short labels for the two teammates: `Lou G`, `Willie M`. */
  lou: string
  willie: string
  /** Lou's full name, which a direct conversation's identity shows. */
  louName: string
}

/** The app's short label for a person: first name and last initial. */
export function shortLabel(person: SeedTablePerson): string {
  const [first, ...rest] = person.name.split(' ')
  const last = rest.join(' ')
  assert(first !== '' && last !== '', 'a fixture person has two names')
  return `${first} ${last[0]}`
}

/**
 * The `device-approval` world seeded on this scenario's stack: the
 * approver is the chat's observer and Lou its sender, so a provider for
 * either holds that person's chat identity under the run directory.
 */
export async function approvalWorld(
  ctx: HarnessContext
): Promise<ApprovalWorld> {
  const world = await ctx.fixture('device-approval')
  const keysDir = join(ctx.runDir, 'chat-keys')
  mkdirSync(keysDir, { recursive: true, mode: 0o700 })
  const people: Record<string, SeedTablePerson> = {}
  for (const actor of ['approver', 'lou', 'willie']) {
    const account = world.accounts[actor]
    assert(account != null, `the device-approval world has no ${actor}`)
    people[actor] = {
      userId: asUserId(account.userId),
      name: account.displayName,
      email: account.email,
      password: account.password
    }
  }
  const conversationId = world.ids.conversation
  const divisionConversationId = world.ids.divisionConversation
  const teamId = world.ids.team
  assert(
    teamId != null && conversationId != null && divisionConversationId != null
  )
  return {
    f: {
      origin: ctx.stack.origin,
      people,
      keysDir,
      observer: { actor: 'approver', keyFile: join(keysDir, 'approver.json') },
      sender: { actor: 'lou', keyFile: join(keysDir, 'lou.json') },
      conversationId
    },
    teamId,
    conversationId,
    divisionConversationId,
    lou: shortLabel(people.lou),
    willie: shortLabel(people.willie),
    louName: people.lou.name
  }
}

/** Runs `body` with providers for the approver and Lou, stopped after. */
export async function withProviders(
  w: ApprovalWorld,
  body: (approver: Provider, lou: Provider) => Promise<void>
): Promise<void> {
  const approver = await providerFor(w.f, w.f.observer)
  try {
    const lou = await providerFor(w.f, w.f.sender)
    try {
      await body(approver, lou)
    } finally {
      lou.engine.stop()
      await lou.engine.idle()
    }
  } finally {
    approver.engine.stop()
    await approver.engine.idle()
  }
}

export type ChatPlatform = 'ios' | 'android' | 'web'

export function platformOf(ctx: HarnessContext): ChatPlatform {
  return ctx.surface === 'ios-app'
    ? 'ios'
    : ctx.surface === 'android-app'
      ? 'android'
      : 'web'
}

/**
 * The approver's chat on this surface, signed in and approved by the
 * approver's provider, opened at their conversation with Lou. A browser
 * reads it in a window of `size`, a phone's by default.
 */
export async function approvedChat(
  ctx: HarnessContext,
  w: ApprovalWorld,
  approver: Provider,
  size = PHONE_WINDOW
): Promise<{ m: ChatDevice; web?: WebSession; platform: ChatPlatform }> {
  const platform = platformOf(ctx)
  const ui = await chatLinkUi(
    ctx,
    w.f,
    approver,
    platform,
    undefined,
    undefined,
    size
  )
  await ui.enter()
  return { m: ui.m, web: ui.web, platform }
}

/**
 * A browser signed in as the approver, its session cookie set before its
 * first page, that has not asked to read the chats yet.
 */
export async function unapprovedBrowser(
  ctx: HarnessContext,
  w: ApprovalWorld,
  approver: Provider
): Promise<{ m: ChatDevice; web: WebSession }> {
  const ui = await chatLinkUi(
    ctx,
    w.f,
    approver,
    'web',
    undefined,
    undefined,
    PHONE_WINDOW
  )
  assert(ui.web != null)
  return { m: ui.m, web: ui.web }
}

/**
 * Runs `script`'s body in the page and answers what it returned, through
 * maestro-d's `evalBrowserScript`.
 */
export async function readPage<T>(m: ChatDevice, script: string): Promise<T> {
  const result = await m.evalBrowserScript({
    script: `return JSON.stringify(await (async () => {${script}})())`
  })
  return JSON.parse(String(result.data)) as T
}

/** Answers the app's notification ask Not Now if it comes up within `ms`. */
export async function dismissNotificationAsk(
  m: ChatDevice,
  ms = 10000
): Promise<void> {
  try {
    await m.assertVisible({ id: 'notification-ask-not-now', timeout: ms })
  } catch {
    return
  }
  // The sheet slides up: a tap while it moves can land beside the button.
  await delay(800)
  await m.tapOn({ id: 'notification-ask-not-now', timeout: 5000 })
}

/**
 * Brings the phone from a conversation back to the chat list, as a person
 * does: the app's own Back while there is one, then the Chat tab. The
 * system's Back is never pressed: at the app's root it closes the app.
 */
export async function nativeChatList(m: ChatDevice): Promise<void> {
  await m.hideKeyboard()
  const screen = (nodes: PublicNode[]): string =>
    nodes.map(node => `${node.id ?? ''}|${node.text ?? ''}`).join('\n')
  for (let depth = 0; depth < 3; depth++) {
    const nodes = flattenPublicHierarchy(await m.hierarchy())
    const back = appBack(nodes)?.bounds
    if (back == null) break
    const before = screen(nodes)
    await m.tapOnPoint({
      point: `${Math.round(back.x + back.width / 2)},${Math.round(back.y + back.height / 2)}`
    })
    // A screen on its way out still lists its Back: read again only once the
    // screen has changed, so a stale Back is never pressed twice.
    const end = Date.now() + 3000
    while (
      Date.now() < end &&
      screen(flattenPublicHierarchy(await m.hierarchy())) === before
    );
  }
  await m.tapOn({ id: navTabId('chat'), timeout: 15000 })
}
