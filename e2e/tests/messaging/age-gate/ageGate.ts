/**
 * What the age modal specs share: the `age-gate` world, the modal's
 * controls, a person's age as the API reads it, and the app on a hub phone
 * launched with (or without) the stand-in for Apple's age answer. Every
 * step is a maestro-d command; a browser page is only read.
 */
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

import { TeamStationClient } from '../../../../src/common/api'
import type { FixtureAccount } from '../../../../src/server/dev/fixtures/accounts'
import { dismissNotificationAskOn } from '../../../../src/test/notificationAsk'
import { testPasswordKdf } from '../../../../src/test/passwordFixtures'
import { signInOnAnySurface } from '../../../core/signIn'
import type { HarnessContext } from '../../../core/spec'
import { pointAtStack } from '../../../rigs/app/pointAtStack'
import { chatAppKind } from '../../../rigs/chat/messageLinkUi'
import { stackFetch } from '../../../rigs/chat/stackFetch'
import { scriptLiteral } from '../../../rigs/pageScript'

export type AgeGateRole =
  'admin' | 'coach' | 'parent' | 'secondParent' | 'thirdParent' | 'fan'

export interface AgeGate {
  team: string
  person: (role: AgeGateRole) => FixtureAccount
}

/** Seeds `age-gate` for this scenario. */
export async function ageGateFixture(ctx: HarnessContext): Promise<AgeGate> {
  const world = await ctx.fixture('age-gate')
  const team = world.ids.team
  assert(team != null, 'the age-gate world has no team')
  return {
    team,
    person: role => {
      const account = world.accounts[role]
      assert(account != null, `the age-gate world has no ${role}`)
      return account
    }
  }
}

export const sheet = { id: 'chat-age-sheet' }
export const agree = { id: 'chat-age-adult' }
export const enter = { id: 'chat-age-enter' }
export const save = { id: 'chat-age-save' }
// By id: iOS's own "Save Password?" sheet says Not Now too.
export const decline = { id: 'chat-age-close' }
export const ok = { id: 'chat-age-ok' }
export const locked = { id: 'chat-locked' }
export const chosen = { id: 'chat-age-chosen' }

export interface AgeView {
  band: string
  isAdult: boolean
  ageSource: string | null
  birthYear: number | null
}

/** `person`'s age, read through the API with a session of their own. */
export async function ageOf(
  ctx: HarnessContext,
  person: FixtureAccount
): Promise<AgeView> {
  const client = new TeamStationClient({
    baseUrl: `${ctx.stack.origin}/api/v1`,
    // A busy stack can answer later than the app's 10 s offline deadline.
    requestDeadlineMs: 60_000,
    fetch: stackFetch,
    passwordKdf: testPasswordKdf
  })
  await client.signInWithPassword(person.email, person.password)
  return await client.myAge()
}

/** A step's line in the scenario's log, as the legacy run printed it. */
export function step(text: string): void {
  console.log(`$ ${text}`)
}

/** A screenshot, once a sheet or a page has landed, kept as `name`. */
export async function shot(
  ctx: HarnessContext,
  m: any,
  name: string
): Promise<void> {
  // A sheet slides up, and a page slides across: let both land first.
  await delay(1500)
  const path = ctx.artifact(name)
  writeFileSync(path, Buffer.from((await m.screenshot()) as Uint8Array))
  step(`screenshot ${name}`)
}

/**
 * Chat open past its gates asks about notifications, once per person per
 * device: answered Not Now, as nothing here is about it.
 */
export async function notNow(m: any): Promise<void> {
  if (await dismissNotificationAskOn(m)) step('notifications question: Not Now')
}

/**
 * The app on the phone in `role`, cleared, pointed at the stack again and
 * launched with `environment` (Apple's answer standing in, or nothing), and
 * signed out. Returns the device and the app id.
 */
export async function freshApp(
  ctx: HarnessContext,
  platform: 'ios' | 'android',
  environment: Record<string, string>
): Promise<{ m: any; appId: string }> {
  const m = ctx.attached('phone')
  const appId = ctx.app(chatAppKind(platform))
  step(`clearState; launchApp ${scriptLiteral(environment)}`)
  await m.launchApp({ appId, clearState: true })
  await pointAtStack(m, ctx.stack.origin, appId)
  await m.launchApp({ appId, stopApp: true, environment })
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

/** Signs the app in as `person` by password; iOS's save offer declined. */
export async function phoneSignIn(
  m: any,
  person: FixtureAccount
): Promise<void> {
  step(`sign in as ${person.role}`)
  await signInOnAnySurface(m, person)
  // iOS offers to save the password; the age modal's own close is by id.
  await tapIfShown(m, { text: 'Not Now' }, 5000)
}

/** The tabs every person sees, signed in or not. */
export async function navigation(m: any): Promise<void> {
  for (const label of ['Home', 'Videos', 'Schedule', 'Search', 'Chat']) {
    step(`assertVisible ${label}`)
    await m.assertVisible({ text: label, timeout: 20000 })
  }
}

/**
 * Taps one of the age modal's controls on a phone, once it has landed, until
 * it has done its work (`gone`, the modal going, unless given). iOS's own
 * "Save Password?" sheet can come up a moment after a sign-in and take the
 * next tap, so a tap that left things as they were is logged and made
 * again, once.
 */
export async function answerModal(
  m: any,
  target: Record<string, unknown>,
  gone: object = sheet
): Promise<void> {
  // A tap while the modal is still sliding in can land beside its button.
  await delay(1000)
  await m.tapOn(target)
  try {
    await m.assertNotVisible({ ...gone, timeout: 10000 })
    return
  } catch {
    // Either the tap missed (iOS’s own sheet took it), and the control is
    // still there to tap again, or the modal is slow to leave.
    if (await tapIfShown(m, target, 2000))
      step('the tap did not reach the age modal; again')
    else step('the age modal is still leaving')
  }
  await m.assertNotVisible({ ...gone, timeout: 20000 })
}

/** How the native picker names a month: the device's own long name. */
export const monthName = (month: number): string =>
  new Date(2000, month - 1, 1).toLocaleString('en-US', { month: 'long' })

/** The year and month the picker first shows: 10 years ago, this month. */
export function tenYearsAgo(): { year: number; month: number } {
  const now = new Date()
  return { year: now.getFullYear() - 10, month: now.getMonth() + 1 }
}

/**
 * The year and month the picker first shows, as the phone reads them: ten
 * years before the phone's own today. The phone's clock may already be in
 * the next month (or still in the last) while the runner's is not, so this
 * looks for each month that is "this month" somewhere on Earth now and
 * returns the one the picker shows.
 */
export async function pickerStart(
  m: any
): Promise<{ year: number; month: number }> {
  const now = Date.now()
  const hour = 3600000
  const options = [now - 12 * hour, now, now + 14 * hour]
    .map(at => new Date(at))
    .map(day => ({
      year: day.getUTCFullYear() - 10,
      month: day.getUTCMonth() + 1
    }))
  options.unshift(tenYearsAgo())
  const unique = options.filter(
    (one, at) =>
      options.findIndex(o => o.year === one.year && o.month === one.month) ===
      at
  )
  const deadline = Date.now() + 10000
  for (;;) {
    for (const one of unique) {
      const shown: boolean = await m
        .assertVisible({
          ...chosen,
          text: `${monthName(one.month)} ${one.year}`,
          timeout: 500
        })
        .then(
          () => true,
          () => false
        )
      if (shown) {
        step(`the picker starts at ${monthName(one.month)} ${one.year}`)
        return one
      }
    }
    if (Date.now() >= deadline) break
  }
  const names = unique.map(o => `${monthName(o.month)} ${o.year}`)
  throw new Error(`The picker must start at one of ${names.join(', ')}`)
}

/** The picker's line under its wheels reads `month year`. */
export async function picked(
  m: any,
  year: number,
  month: number
): Promise<void> {
  step(`assertVisible the picker at ${monthName(month)} ${year}`)
  await m.assertVisible({
    ...chosen,
    text: `${monthName(month)} ${year}`,
    timeout: 10000
  })
}

/** Every year the year wheel offers, oldest first, as the wheel reads them. */
export function years(from: number, to: number): string[] {
  return Array.from({ length: to - from + 1 }, (_, at) => String(from + at))
}
