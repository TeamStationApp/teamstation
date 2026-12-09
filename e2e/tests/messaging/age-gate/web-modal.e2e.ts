import assert from 'node:assert/strict'

import { navTabId } from '../../../../src/app/components/tabBarModel'
import type { FixtureAccount } from '../../../../src/server/dev/fixtures/accounts'
import { signInOnAnySurface } from '../../../core/signIn'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import {
  ageGateFixture,
  type AgeView,
  agree,
  decline,
  enter,
  locked,
  notNow,
  ok,
  save,
  sheet,
  shot,
  step
} from './ageGate'

interface WebAge {
  web: WebSession
  m: any
  origin: string
}

/** A browser of this scenario's own, signed in as `person` by password. */
async function webSignIn(
  ctx: HarnessContext,
  person: FixtureAccount
): Promise<WebAge> {
  const web = await ctx.browser({ width: 1280, height: 900 })
  const origin = ctx.stack.origin
  step(`sign in as ${person.role}`)
  await web.m.openLink({ link: `${origin}/` })
  await signInOnAnySurface(web.m, person)
  return { web, m: web.m, origin }
}

/** The signed-in person's age, read by the page with its session. */
async function age(w: WebAge): Promise<AgeView> {
  return (await w.web.page.evaluate(
    async (url: string) =>
      await (await fetch(url, { credentials: 'include' })).json(),
    `${w.origin}/api/v1/me/account/age`
  )) as AgeView
}

/**
 * Types into one of the modal's fields, its text replaced: tapped, emptied
 * (a field holds at most four digits) and typed into, as a person would.
 */
async function typeField(w: WebAge, id: string, text: string): Promise<void> {
  step(`type ${text} into ${id}`)
  await w.m.tapOn({ id })
  await w.m.eraseText({ characters: 8 })
  await w.m.inputText({ text })
}

/** Whether the modal's Save can be pressed. */
async function saveOn(w: WebAge): Promise<boolean> {
  return await w.web.page.evaluate(() => {
    const button = document.querySelector('[data-testid="chat-age-save"]')
    return button != null && button.getAttribute('aria-disabled') !== 'true'
  })
}

async function address(w: WebAge): Promise<string> {
  return await w.web.page.evaluate(() => location.pathname + location.search)
}

async function chatTab(w: WebAge): Promise<void> {
  step('tap the Chat tab')
  await w.m.tapOn({ css: `[data-testid="${navTabId('chat')}"]` })
}

/**
 * C, with no age, taps Chat and meets the modal, closes it back to Home,
 * meets it again from Hawks' Chats pill and closes it back to the tab before,
 * then enters a year and month: Save stays off for a three-digit year and
 * for month 13. Chat opens, and no modal comes after a reload.
 */
async function birthYearAndMonth(ctx: HarnessContext): Promise<void> {
  const world = await ageGateFixture(ctx)
  const parent = world.person('parent')
  const w = await webSignIn(ctx, parent)
  assert.equal((await age(w)).band, 'unknown', 'C starts with no age')
  await chatTab(w)
  await w.m.assertVisible({ ...sheet, timeout: 20000 })
  await w.m.assertVisible({ text: 'Your Age' })
  await w.m.assertVisible({ text: 'Enter Birth Year and Month' })
  await w.m.assertVisible({ text: 'I’m 18 or Older' })
  await w.m.assertVisible({ text: '.*keep chat respectful.*' })
  await shot(ctx, w.m, 'web-chat-tap-after.png')
  step('close')
  await w.m.tapOn(decline)
  await w.m.assertNotVisible({ ...sheet, timeout: 10000 })
  assert.equal(await address(w), '/', 'closing returns to Home')

  step(`open /teams/${world.team}?tab=schedule, then its Chats pill`)
  await w.m.openLink({ link: `${w.origin}/teams/${world.team}?tab=schedule` })
  await w.m.assertVisible({ text: 'Team sections', timeout: 20000 })
  await w.m.tapOn({ text: 'Chats' })
  await w.m.assertVisible({ ...sheet, timeout: 20000 })
  await w.m.tapOn(decline)
  await w.m.assertNotVisible({ ...sheet, timeout: 10000 })
  assert.match(await address(w), /tab=schedule/, 'back on the tab before Chats')

  await chatTab(w)
  await w.m.assertVisible({ ...sheet, timeout: 20000 })
  step('Enter Birth Year and Month')
  await w.m.tapOn(enter)
  await w.m.assertVisible({ id: 'chat-age-year', timeout: 10000 })
  const order = await w.web.page.evaluate(() =>
    Array.from(
      document.querySelectorAll('[data-testid="chat-age-sheet"] input')
    ).map(
      field =>
        String(field.getAttribute('data-testid')) +
        ' ' +
        String(field.getAttribute('inputmode'))
    )
  )
  assert.deepEqual(order, ['chat-age-year numeric', 'chat-age-month numeric'])
  await shot(ctx, w.m, 'web-age-entry.png')
  await typeField(w, 'chat-age-year', '202')
  await typeField(w, 'chat-age-month', '6')
  assert.equal(await saveOn(w), false, 'a three-digit year is refused')
  await typeField(w, 'chat-age-year', '2009')
  await typeField(w, 'chat-age-month', '13')
  assert.equal(await saveOn(w), false, 'month 13 is refused')
  await typeField(w, 'chat-age-month', '6')
  assert.equal(await saveOn(w), true)
  step('Save')
  await w.m.tapOn(save)
  await w.m.assertNotVisible({ ...sheet, timeout: 20000 })
  await w.m.assertNotVisible({ ...locked, timeout: 20000 })
  await notNow(w.m)
  const given = await age(w)
  assert.equal(given.birthYear, 2009)
  assert.equal(given.ageSource, 'self')
  step('reload, and Chat again')
  await w.m.openLink({ link: `${w.origin}/` })
  await chatTab(w)
  await w.m.assertNotVisible({ ...sheet, timeout: 10000 })
  await w.m.assertNotVisible({ ...locked, timeout: 20000 })
  await notNow(w.m)
}

/** C, with no age, answers I’m 18 or Older: chat opens, an adult by their word. */
async function adultAnswer(ctx: HarnessContext): Promise<void> {
  const world = await ageGateFixture(ctx)
  const w = await webSignIn(ctx, world.person('parent'))
  await chatTab(w)
  await w.m.assertVisible({ ...sheet, timeout: 20000 })
  step('I’m 18 or Older')
  await w.m.tapOn(agree)
  await w.m.assertNotVisible({ ...sheet, timeout: 20000 })
  await w.m.assertNotVisible({ ...locked, timeout: 20000 })
  await notNow(w.m)
  const given = await age(w)
  assert.equal(given.isAdult, true)
  assert.equal(given.ageSource, 'self')
}

/**
 * Coach Hc, with no age, opens parent A's page from the team and taps
 * Message: the modal asks first, and closing it makes no DM. Once Hc
 * answers 18 or older, the DM with A opens.
 */
async function messageAsksFirst(ctx: HarnessContext): Promise<void> {
  // A coach opens a parent's page from the team; a parent cannot open a
  // coach's. With no age, Hc can list no chats, so no DM is made until the
  // age is given: the DM that opens then is the first.
  const world = await ageGateFixture(ctx)
  const w = await webSignIn(ctx, world.person('coach'))
  const parent = world.person('secondParent')
  const page = `/teams/${world.team}/people/${parent.userId}`
  step(`open parent A's page ${page}`)
  await w.m.openLink({ link: w.origin + page })
  await w.m.assertVisible({ id: 'person-message', timeout: 30000 })
  await w.m.tapOn({ id: 'person-message' })
  await w.m.assertVisible({ ...sheet, timeout: 20000 })
  await shot(ctx, w.m, 'web-message-after.png')
  await w.m.tapOn(decline)
  await w.m.assertNotVisible({ ...sheet, timeout: 10000 })
  await w.m.tapOn({ id: 'person-message' })
  await w.m.assertVisible({ ...sheet, timeout: 20000 })
  await w.m.tapOn(agree)
  await w.m.assertVisible({ id: 'chat-composer', timeout: 30000 })
  await notNow(w.m)
  assert.match(await address(w), /^\/chat\//, 'the DM with A opened')
}

/**
 * A web build of the stack's own commit with the stand-in for Apple's age
 * answer (`TS_DECLARED_AGE_LOWER` and `_UPPER`, which a production build
 * defines empty; `src/buildTestOptIns.mjs`), made on the stack and served
 * at its origin.
 */
async function standInServe(
  ctx: HarnessContext,
  lower: string,
  upper?: string
): Promise<void> {
  const name = upper == null ? `age-${lower}` : `age-${lower}-${upper}`
  await ctx.stack.builds.build(name, {
    webEnv: {
      TS_DECLARED_AGE_STANDIN: '1',
      TS_DECLARED_AGE_LOWER: lower,
      ...(upper == null ? {} : { TS_DECLARED_AGE_UPPER: upper })
    }
  })
  await ctx.stack.builds.serve({ web: name })
}

/**
 * With Apple's 18 or older standing in, Chat opens for C with no modal, and
 * the account reads `apple`.
 */
async function appleAdult(ctx: HarnessContext): Promise<void> {
  const world = await ageGateFixture(ctx)
  await standInServe(ctx, '18')
  const w = await webSignIn(ctx, world.person('parent'))
  await chatTab(w)
  await w.m.assertNotVisible({ ...sheet, timeout: 10000 })
  await w.m.assertNotVisible({ ...locked, timeout: 30000 })
  await notNow(w.m)
  await shot(ctx, w.m, 'web-apple-adult-no-modal.png')
  const given = await age(w)
  assert.equal(given.band, 'adult')
  assert.equal(given.isAdult, true)
  assert.equal(given.ageSource, 'apple')
}

/** This month's year and month `years` ago, as the modal's fields take them. */
function yearsAgo(years: number): { year: string; month: string } {
  const now = new Date()
  return {
    year: String(now.getFullYear() - years),
    month: String(now.getMonth() + 1)
  }
}

/**
 * With Apple's 13 to 15 standing in, C's modal has no 18 or older; a
 * 17-year-old's year is refused and a 14-year-old's taken, a minor from
 * `apple`.
 */
async function appleMinor(ctx: HarnessContext): Promise<void> {
  const world = await ageGateFixture(ctx)
  await standInServe(ctx, '13', '15')
  const w = await webSignIn(ctx, world.person('parent'))
  await chatTab(w)
  await w.m.assertVisible({ ...sheet, timeout: 20000 })
  await w.m.assertVisible({ text: 'Your Age' })
  await w.m.assertNotVisible({ ...agree, timeout: 2000 })
  await shot(ctx, w.m, 'web-apple-minor.png')
  step('Enter Birth Year and Month')
  await w.m.tapOn(enter)
  await w.m.assertVisible({ id: 'chat-age-year', timeout: 10000 })
  const seventeen = yearsAgo(17)
  await typeField(w, 'chat-age-year', seventeen.year)
  await typeField(w, 'chat-age-month', seventeen.month)
  assert.equal(await saveOn(w), false, 'a 17-year-old’s year is refused')
  const fourteen = yearsAgo(14)
  await typeField(w, 'chat-age-year', fourteen.year)
  await typeField(w, 'chat-age-month', fourteen.month)
  assert.equal(await saveOn(w), true, 'a 14-year-old’s year is taken')
  step('Save')
  await w.m.tapOn(save)
  await w.m.assertNotVisible({ ...sheet, timeout: 20000 })
  await w.m.assertNotVisible({ ...locked, timeout: 30000 })
  await notNow(w.m)
  const given = await age(w)
  assert.equal(given.band, 'minor')
  assert.equal(given.birthYear, Number(fourteen.year))
  assert.equal(given.ageSource, 'apple')
}

/**
 * With Apple's under 13 standing in, fan F sees the Chat tab, then the
 * notice, with no 18 or older; OK returns to Home.
 */
async function appleUnder13(ctx: HarnessContext): Promise<void> {
  const world = await ageGateFixture(ctx)
  await standInServe(ctx, '12')
  const w = await webSignIn(ctx, world.person('fan'))
  await w.m.assertVisible({
    css: `[data-testid="${navTabId('chat')}"]`,
    timeout: 20000
  })
  await chatTab(w)
  await w.m.assertVisible({ ...sheet, timeout: 20000 })
  await w.m.assertVisible({ text: 'Chat Is for Ages 13 and Up' })
  await w.m.assertNotVisible({ ...agree, timeout: 2000 })
  await shot(ctx, w.m, 'web-under13-notice.png')
  step('OK')
  await w.m.tapOn(ok)
  await w.m.assertNotVisible({ ...sheet, timeout: 10000 })
  assert.equal(await address(w), '/', 'OK returns to Home')
}

export default defineHarness({
  id: 'messaging/age-gate/web-modal',
  title:
    'On the web, chat asks a person with no age on file for it first, from every entry point',
  kind: 'e2e',
  covers: [
    'src/app/chat/AgeSheet.tsx',
    'src/app/chat/AgeGate.tsx',
    'src/app/chat/AgeEntry.tsx',
    'src/app/chat/DeclaredAgeGate.tsx',
    'src/app/chat/declaredAge.ts',
    'src/app/chat/PersonMessageButton.tsx',
    'src/common/age.ts',
    'src/server/routes/account.ts'
  ],
  stack: 'isolated',
  fixtures: ['age-gate'],
  // The Apple scenarios serve a stand-in web build on the stack (`stack-builds`).
  exclusive: true,
  surfaces: {
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: [] }
    }
  },
  services: ['stack-builds'],
  apps: [],
  secrets: [],
  costUsd: 0,
  // A cold stack build may take BUILD_TIMEOUT_MS (25 min); the sweep's ceiling, 3 × minutes, covers it and the scenario.
  minutes: 11,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'birth-year-and-month': birthYearAndMonth,
    'adult-answer': adultAnswer,
    'message-asks-first': messageAsksFirst,
    'apple-adult': appleAdult,
    'apple-minor': appleMinor,
    'apple-under-13': appleUnder13
  }
})
