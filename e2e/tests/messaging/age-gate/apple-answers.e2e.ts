import assert from 'node:assert/strict'

import { navTabId } from '../../../../src/app/components/tabBarModel'
import { lstrings } from '../../../../src/app/locales/strings'
import { GENERIC_WAKE_BODY } from '../../../../src/common/push'
import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  turnWheel,
  wheelAt,
  type WheelNode,
  wheelValue
} from '../../../rigs/iosWheel'
import {
  bodyOf,
  messageOf,
  nextPush,
  registerStandIn,
  stampNow,
  wakeFor
} from '../../../rigs/push/phonePush'
import { chatClientFor, clientFor } from '../../../rigs/push/pushWorld'
import {
  ageGateFixture,
  ageOf,
  agree,
  answerModal,
  chosen,
  enter,
  freshApp,
  locked,
  monthName,
  navigation,
  notNow,
  ok,
  phoneSignIn,
  save,
  sheet,
  shot,
  step,
  years
} from './ageGate'

/** The year wheel, the first of the two on the screen. */
const yearWheel = async (m: any): Promise<WheelNode> => await wheelAt(m, 0)

/**
 * S12, under 13: with Apple's answer standing in as 12, the app shows every
 * tab signed out and signed in; fan F taps Chat and sees the notice, with
 * no 18 or older, and OK closes it.
 */
async function under13Notice(ctx: HarnessContext): Promise<void> {
  const world = await ageGateFixture(ctx)
  const { m } = await freshApp(ctx, 'ios', { TS_DECLARED_AGE_LOWER: '12' })
  await navigation(m)
  await shot(ctx, m, 'ios-under13-nav-after.png')
  await phoneSignIn(m, world.person('fan'))
  await navigation(m)
  await m.tapOn({ id: navTabId('chat') })
  await m.assertVisible({ ...sheet, timeout: 20000 })
  await m.assertVisible({ text: 'Chat Is for Ages 13 and Up' })
  await m.assertNotVisible({ ...agree, timeout: 2000 })
  await shot(ctx, m, 'ios-under13-notice.png')
  await m.tapOn(ok)
  await m.assertNotVisible({ ...sheet, timeout: 10000 })
}

/**
 * S12, 13 to 15: B, with no age, meets the modal with no 18 or older, and a
 * year wheel that offers only the years such an age allows and stops at
 * them; a 16-year-old's January is refused, and the year they save in the
 * range makes them a minor from `apple`.
 */
async function minorRange(ctx: HarnessContext): Promise<void> {
  const world = await ageGateFixture(ctx)
  const minor = world.person('thirdParent')
  const { m } = await freshApp(ctx, 'ios', {
    TS_DECLARED_AGE_LOWER: '13',
    TS_DECLARED_AGE_UPPER: '15'
  })
  await phoneSignIn(m, minor)
  await m.tapOn({ id: navTabId('chat') })
  await m.assertVisible({ ...sheet, timeout: 20000 })
  await m.assertVisible({ text: 'Your Age' })
  await m.assertNotVisible({ ...agree, timeout: 2000 })
  await shot(ctx, m, 'ios-apple-minor.png')
  await answerModal(m, enter, enter)
  // 13 to 15 today: born from this month 16 years ago to this month 13
  // years ago. The wheel starts at the nearest year to 10 years ago.
  const now = new Date()
  const youngest = now.getUTCFullYear() - 13
  const allowed = years(youngest - 3, youngest)
  // It starts at the year and month in range nearest 10 years ago this
  // local month. The range goes by UTC and the start by the local month, so
  // around the turn of a month the start is read, not worked out.
  const startYear = wheelValue(await yearWheel(m), allowed)
  step(`the picker starts in ${startYear}`)
  // Inside the range, at a month the server ages 13 or more: in January
  // the youngest year has none, and it starts a year earlier.
  assert(allowed.includes(startYear), `it starts in range, at ${startYear}`)
  await m.assertVisible({ ...chosen, text: `.* ${startYear}`, timeout: 5000 })
  step(`turn the year wheel down to ${allowed[0]}, and no further`)
  await turnWheel(m, async () => await yearWheel(m), allowed[0], allowed)
  try {
    await turnWheel(
      m,
      async () => await yearWheel(m),
      String(youngest - 4),
      [String(youngest - 4), ...allowed],
      { maxSteps: 3 }
    )
    assert.fail(`the year wheel offered ${youngest - 4}`)
  } catch (error) {
    assert.match(String(error), /stopped at|none of the options/)
  }
  // Born in January of the oldest year is 16 now: outside the range.
  step('turn the month wheel to January')
  await turnWheel(
    m,
    async () => await wheelAt(m, 1),
    monthName(1),
    Array.from({ length: 12 }, (_, at) => monthName(at + 1))
  )
  if (now.getUTCMonth() > 0) {
    await m.assertVisible({ text: lstrings.chat_age_invalid, timeout: 5000 })
    step('a 16-year-old’s January is refused; the next year instead')
    await turnWheel(m, async () => await yearWheel(m), allowed[1], allowed)
  }
  await m.assertNotVisible({ text: lstrings.chat_age_invalid, timeout: 5000 })
  step('Save')
  await m.tapOn(save)
  await m.assertNotVisible({ ...sheet, timeout: 20000 })
  await m.assertNotVisible({ ...locked, timeout: 30000 })
  await notNow(m)
  const given = await ageOf(ctx, minor)
  assert.equal(given.band, 'minor')
  assert.equal(given.ageSource, 'apple')
}

/**
 * S12, 18 or older: A, with no age, opens Chat with no modal, and their age
 * is an adult's from `apple`.
 */
async function adultNoModal(ctx: HarnessContext): Promise<void> {
  const world = await ageGateFixture(ctx)
  const adult = world.person('secondParent')
  const { m } = await freshApp(ctx, 'ios', { TS_DECLARED_AGE_LOWER: '18' })
  await phoneSignIn(m, adult)
  await m.tapOn({ id: navTabId('chat') })
  await m.assertNotVisible({ ...sheet, timeout: 10000 })
  await m.assertNotVisible({ ...locked, timeout: 30000 })
  await notNow(m)
  await shot(ctx, m, 'ios-apple-adult-no-modal.png')
  const apple = await ageOf(ctx, adult)
  assert.equal(apple.band, 'adult')
  assert.equal(apple.ageSource, 'apple')
}

/** Why the wake row stops short of the phone, until Mason can read an iOS notification. */
const NOTIFICATION_READ_GAP =
  'mason-gap:notification-read: the server sent the generic wake, and push-capture recorded it; Mason cannot read a notification on an iPhone (openNotifications is Android only), and real-push, which would send it to Apple, is not declared while it cannot'

/**
 * S12's wake: the iOS message the server sends for a DM to somebody with no
 * age is a generic wake (`generic`, the alert body "You have a new message",
 * no title and no sender's name). The administrator, who has an age, writes
 * to the coach, who has none, on an iPhone registration the push capture
 * stands in for; the capture must hold that wake. An iPhone would then show
 * it as a notification, which Mason cannot read yet: the row is Blocked
 * there (`NOTIFICATION_READ_GAP`).
 */
async function wakeNotification(ctx: HarnessContext): Promise<void> {
  const world = await ageGateFixture(ctx)
  const coach = world.person('coach')
  const since = Date.now()
  const registration = await registerStandIn(await clientFor(ctx, coach), 'ios')
  const { client, engine } = await chatClientFor(ctx, world.person('admin'))
  try {
    const dm = await client.createDm([coach.userId])
    await engine.open(dm.id)
    await engine.sendText(dm.id, `Wake check ${stampNow()}`)
    const push = await nextPush(
      ctx,
      since,
      registration,
      'the generic wake of a DM to somebody with no age',
      wakeFor(dm.id)
    )
    const wake = bodyOf(push) as ReturnType<typeof bodyOf> & {
      generic?: boolean
    }
    assert.equal(wake.generic, true)
    assert.equal(wake.dm, true)
    assert.equal(wake.title, null)
    assert.equal(wake.from, 'Someone')
    assert.equal(
      (messageOf(push).payload as { aps?: { alert?: { body?: string } } })?.aps
        ?.alert?.body,
      GENERIC_WAKE_BODY
    )
  } finally {
    engine.stop()
  }
  throw new BlockedError(NOTIFICATION_READ_GAP)
}

export default defineHarness({
  id: 'messaging/age-gate/apple-answers',
  title:
    'On an iPhone, Apple’s age answer shows the under-13 notice, narrows the modal to 13 to 15, or opens chat for an adult',
  kind: 'e2e',
  covers: [
    'src/app/chat/AgeSheet.tsx',
    'src/app/chat/AgeGate.tsx',
    'src/app/chat/AgeEntry.native.tsx',
    'src/app/chat/DeclaredAgeGate.tsx',
    'src/app/chat/declaredAge.ts',
    'ios/TeamStation/DeclaredAge/**',
    'src/common/age.ts',
    'src/server/routes/account.ts'
  ],
  stack: 'isolated',
  fixtures: ['age-gate'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'allowed' }]
    }
  },
  // wake-notification reads the stack's push capture (/__e2e/push).
  services: ['push-capture'],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'under-13-notice': under13Notice,
    'minor-range': minorRange,
    'adult-no-modal': adultNoModal,
    'wake-notification': wakeNotification
  }
})
