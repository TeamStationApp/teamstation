import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

import { TeamStationClient } from '../../../../src/common/api'
import type { FixtureAccount } from '../../../../src/server/dev/fixtures/accounts'
import { testPasswordKdf } from '../../../../src/test/passwordFixtures'
import type { MaestroDevice } from '../../../core/maestro'
import { BlockedError } from '../../../core/result'
import { signedInMark } from '../../../core/signIn'
import type { HarnessContext, WebSession } from '../../../core/spec'
import { stackFetch } from '../../../rigs/chat/stackFetch'
import { signInByCookie } from '../../../rigs/cookieSignIn'
import { scriptLiteral } from '../../../rigs/pageScript'

/**
 * Why a scenario that serves the pinned `chat-history-before-recovery`
 * build beside the stack's own is parked (2026-12-09).
 */
export const BASELINE_PREDATES_CHAT_AGE =
  'setup-gap:baseline-predates-chat-age: the chat-history-before-recovery baseline, like every commit before chat history recovery, predates the chat-age change, so its web build shows a Before You Chat sheet that cannot be passed and its API reads columns that no longer exist; it needs an age stand-in route served beside a baseline build'

/**
 * Parks a scenario that serves a baseline build: called first, before any
 * build is requested, it blocks with BASELINE_PREDATES_CHAT_AGE. The
 * scenario's code after it is what runs once a baseline build can be
 * served beside an age stand-in route, when this call is removed.
 */
export function parkedBeforeChatAge(): void {
  throw new BlockedError(BASELINE_PREDATES_CHAT_AGE)
}

/** One browser profile: a person's own key store, kept for the whole scenario. */
export interface Profile {
  key: string
  label: string
  m: MaestroDevice
  web: WebSession
  /** Whether the application is closed in it (the person is offline). */
  away: boolean
}

/**
 * The `chat-recovery` world on this scenario's stack, and the browsers its
 * people use. A profile, once made, keeps its key store until the scenario
 * ends: `close` takes its person offline by leaving the application, and
 * `attach` with the same label brings them back, the application starting
 * again from what that profile retained.
 */
export interface Recovery {
  origin: string
  api: string
  people: Record<string, FixtureAccount>
  ids: Record<string, string>
  /** A signed-in API client of the person `key`, for setup and reading. */
  as: (key: string) => Promise<TeamStationClient>
  attach: (key: string, label: string) => Promise<Profile>
  close: (p: Profile) => Promise<void>
  /** Closes the browser for good: a device that is replaced, never back. */
  discard: (p: Profile) => Promise<void>
  open: (p: Profile, conversationId: string) => Promise<void>
  body: (p: Profile) => Promise<string>
  /** No locked message is left, a second at most after the last one opened. */
  unlocked: (p: Profile) => Promise<void>
  message: (p: Profile, text: string) => Promise<void>
  send: (p: Profile, text: string) => Promise<void>
  locked: (p: Profile, texts: string[]) => Promise<void>
  /** "I can’t reach my other devices", then "Reset chat on this device". */
  reset: (p: Profile) => Promise<void>
  /** How many history rows hold each text, in order. */
  counts: (p: Profile, texts: string[]) => Promise<number[]>
  writable: (p: Profile) => Promise<boolean>
  read: (p: Profile, script: string) => Promise<string>
  shot: (p: Profile, file: string) => Promise<void>
  record: (file: string, value: unknown) => void
}

const ROW = '[data-testid^="chat-message-row-"]'

export async function recoveryWorld(ctx: HarnessContext): Promise<Recovery> {
  const world = await ctx.fixture('chat-recovery')
  const origin = ctx.stack.origin
  const api = origin + '/api/v1'
  const away = ctx.stack.pagesOrigin
  assert(away != null, 'the stack has no pages stand-in')
  const profiles = new Map<string, Profile>()

  const as = async (key: string): Promise<TeamStationClient> => {
    const person = world.accounts[key]
    assert(person != null, `the chat-recovery world has no ${key}`)
    const client = new TeamStationClient({
      baseUrl: api,
      // A busy stack can answer later than the app's 10 s offline deadline.
      requestDeadlineMs: 60_000,
      fetch: stackFetch,
      passwordKdf: testPasswordKdf
    })
    await client.signInWithPassword(person.email, person.password)
    return client
  }
  const read = async (p: Profile, script: string): Promise<string> =>
    String((await p.m.evalBrowserScript({ script })).data)
  const yes = (value: string): boolean => value === 'true'

  // Every browser is its own chat device, so it gets its own session.
  const session = async (
    web: WebSession,
    person: FixtureAccount
  ): Promise<void> => {
    await signInByCookie(ctx, web.m, person, async (baseUrl, who) => {
      const client = new TeamStationClient({
        baseUrl,
        // A busy stack can answer later than the app's 10 s offline deadline.
        requestDeadlineMs: 60_000,
        fetch: stackFetch,
        passwordKdf: testPasswordKdf
      })
      return (await client.signInWithPassword(who.email, who.password)).token
    })
  }

  const attach = async (key: string, label: string): Promise<Profile> => {
    const person = world.accounts[key]
    assert(person != null, `the chat-recovery world has no ${key}`)
    const held = profiles.get(label)
    if (held != null) {
      assert.equal(held.key, key, 'A profile belongs to one person')
      assert(held.away, 'The profile is already open')
      held.away = false
      await held.m.openLink({ link: origin })
      // A reset on another device revokes this one and the session bound to
      // it (server chat/keys.ts revokeDevices): the profile comes back
      // signed out with its old keys still stored, and signs in again as a
      // new session, as the legacy run did through the form.
      const signedOut = await read(
        held,
        `for(let n=0;n<120;n++){if(document.querySelector('[aria-label^="Account,"]'))return false;if(document.querySelector('input[aria-label="E-mail address"]'))return true;await new Promise(r=>setTimeout(r,250))}return false`
      )
      if (yes(signedOut)) {
        await session(held.web, person)
        await held.m.openLink({ link: origin })
      }
      await held.m.assertVisible({ text: signedInMark(person), timeout: 30000 })
      await held.m.openLink({ link: origin + '/chat' })
      return held
    }
    const web = await ctx.browser({ width: 1280, height: 900 })
    await session(web, person)
    const p: Profile = { key, label, m: web.m, web, away: false }
    profiles.set(label, p)
    await p.m.openLink({ link: origin })
    await p.m.assertVisible({ text: signedInMark(person), timeout: 30000 })
    await p.m.openLink({ link: origin + '/chat' })
    return p
  }
  const close = async (p: Profile): Promise<void> => {
    // A page outside the application: nothing of it runs while away.
    await p.m.openLink({ link: away + '/offline/' + p.label })
    await p.m.assertVisible({ text: '/offline/' + p.label, timeout: 15000 })
    p.away = true
  }
  const discard = async (p: Profile): Promise<void> => {
    await p.web.close()
    profiles.delete(p.label)
  }
  const open = async (p: Profile, id: string): Promise<void> => {
    await p.m.openLink({ link: origin + '/chat/' + id })
    await p.m.assertVisible({
      css: '[data-testid="chat-message-history"]',
      timeout: 30000
    })
  }
  const body = async (p: Profile): Promise<string> =>
    await read(p, 'return document.body.innerText')
  const unlocked = async (p: Profile): Promise<void> => {
    // The line a recovered message replaces takes a moment to leave.
    const left = await read(
      p,
      "const locked=()=>document.body.innerText.includes('Locked message');for(const until=Date.now()+1000;locked()&&Date.now()<until;)await new Promise(r=>setTimeout(r,50));return String(locked())"
    )
    assert.equal(left, 'false', 'A locked message stayed')
  }
  const message = async (p: Profile, text: string): Promise<void> => {
    const deadline = Date.now() + 30000
    while (Date.now() < deadline) {
      const found = await read(
        p,
        `return [...document.querySelectorAll('${ROW}')].some(row => row.textContent.includes(${scriptLiteral(text)}))`
      )
      if (yes(found)) return
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    throw new Error('Expected message is absent from history: ' + text)
  }
  const send = async (p: Profile, text: string): Promise<void> => {
    await p.m.assertVisible({
      css: 'textarea[aria-label="Message"]:not([readonly])',
      timeout: 30000
    })
    await p.m.tapOn({ css: 'textarea[aria-label="Message"]' })
    await p.m.inputText({ text })
    await p.m.tapOn({ text: 'Send' })
    await message(p, text)
  }
  const locked = async (p: Profile, texts: string[]): Promise<void> => {
    await p.m.assertVisible({ text: 'Locked message', timeout: 30000 })
    const shown = await body(p)
    for (const text of texts)
      assert(!shown.includes(text), 'Old plaintext exposed before approval')
  }
  const reset = async (p: Profile): Promise<void> => {
    await p.m.assertVisible({ text: 'Link this device', timeout: 30000 })
    await p.m.tapOn({ text: 'I can’t reach my other devices' })
    await p.m.tapOn({ text: 'Reset chat on this device' })
    await p.m.assertVisible({
      css: '[data-testid="chat-conversation-list"]',
      timeout: 30000
    })
  }
  const counts = async (p: Profile, texts: string[]): Promise<number[]> =>
    JSON.parse(
      await read(
        p,
        `return JSON.stringify(${scriptLiteral(texts)}.map(text => [...document.querySelectorAll('${ROW}')].filter(row => row.textContent.includes(text)).length))`
      )
    ) as number[]
  const writable = async (p: Profile): Promise<boolean> =>
    yes(
      await read(
        p,
        'return !!document.querySelector(\'textarea[aria-label="Message"]:not([readonly]):not([disabled])\')'
      )
    )
  const shot = async (p: Profile, file: string): Promise<void> => {
    writeFileSync(ctx.artifact(file), await p.m.screenshot())
  }
  const record = (file: string, value: unknown): void => {
    writeFileSync(ctx.artifact(file), JSON.stringify(value, null, 2))
  }
  return {
    origin,
    api,
    people: world.accounts,
    ids: world.ids,
    as,
    attach,
    close,
    discard,
    open,
    body,
    unlocked,
    message,
    send,
    locked,
    reset,
    counts,
    writable,
    read,
    shot,
    record
  }
}

/** Whether every profile has a conversation list on screen. */
export async function listed(...ps: Profile[]): Promise<void> {
  for (const p of ps)
    await p.m.assertVisible({
      css: '[data-testid="chat-conversation-list"]',
      timeout: 30000
    })
}

/**
 * The information panel slides in and loads its members after the safety
 * words appear, and the card moves up when its loading line goes: waits until
 * the Approve button holds still and nothing is loading, so a tap lands on it
 * and the approval picture shows the whole settled card.
 */
export async function settledApproval(
  r: Recovery,
  holder: Profile
): Promise<void> {
  const deadline = Date.now() + 15000
  let last = ''
  let steady = 0
  while (Date.now() < deadline) {
    const position = await r.read(
      holder,
      "const button=document.querySelector('[aria-label^=\"Approve \"]');if(button===null)return JSON.stringify({ready:false});const box=button.getBoundingClientRect();return JSON.stringify({x:box.x,y:box.y,ready:!document.body.innerText.includes('Loading…')})"
    )
    const state = JSON.parse(position) as { ready: boolean }
    steady = state.ready && position === last ? steady + 1 : 0
    last = position
    if (steady >= 3) return
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  throw new Error('The approval panel did not settle')
}

/** Review, then the old safety words, then Approve, on the holder's screen. */
export async function approve(r: Recovery, holder: Profile): Promise<void> {
  await holder.m.tapOn({ text: 'Review', timeout: 30000 })
  await holder.m.assertVisible({ text: 'OLD SAFETY WORDS', timeout: 30000 })
  await settledApproval(r, holder)
  await holder.m.tapOn({ text: 'Approve', timeout: 30000 })
}

/**
 * `wait`, for something only `returning` can cause: a return that fails ends
 * it at once with its own error, and one that succeeds leaves it waiting.
 */
export async function whileReturning(
  returning: Promise<unknown>,
  wait: Promise<void>
): Promise<void> {
  await Promise.race([
    wait,
    new Promise<never>((_resolve, reject) => {
      returning.catch(reject)
    })
  ])
}

export const posts = async (
  client: TeamStationClient,
  id: string
): Promise<number> =>
  (await client.chatMessages(id)).filter(row => row.kind === 'post').length

/** The bodies the segment scenarios send, in their order. */
export const SEGMENT = {
  first: 'History from the first segment',
  second: 'History from the second segment',
  third: 'Current conversation after reset',
  during: 'Sending while part of history remains locked'
}

/**
 * The original recipient Ha and the first holder Hs enroll; Ha makes a
 * direct conversation with Hs, Hk and `extra` through the authorized API and
 * sends the first segment's message, then each of `older`, through the
 * composer, and Hs reads the last one sent. Every message and recovery
 * observation after this goes through the application's own screens.
 */
export async function firstSegment(
  r: Recovery,
  extra: string[] = [],
  older: string[] = []
): Promise<{
  client: TeamStationClient
  dm: { id: string }
  old: Profile
  holderOne: Profile
}> {
  const old = await r.attach('Ha', 'recipient-old')
  const holderOne = await r.attach('Hs', 'first-holder')
  await listed(holderOne, old)
  const client = await r.as('Ha')
  const dm = await client.createDm([
    r.people.Hs.userId,
    r.people.Hk.userId,
    ...extra.map(key => r.people[key].userId)
  ])
  await r.open(old, dm.id)
  await r.send(old, SEGMENT.first)
  for (const text of older) await r.send(old, text)
  await r.open(holderOne, dm.id)
  await r.message(holderOne, older.at(-1) ?? SEGMENT.first)
  return { client, dm, old, holderOne }
}

/**
 * With both first-segment devices offline, Hk enrolls, finds the history
 * locked and starts the second segment.
 */
export async function secondSegment(
  r: Recovery,
  dmId: string
): Promise<Profile> {
  const holderTwo = await r.attach('Hk', 'second-holder')
  await r.open(holderTwo, dmId)
  await holderTwo.m.assertVisible({ text: 'Locked message', timeout: 30000 })
  await r.send(holderTwo, SEGMENT.second)
  assert(!(await r.body(holderTwo)).includes(SEGMENT.first))
  return holderTwo
}
