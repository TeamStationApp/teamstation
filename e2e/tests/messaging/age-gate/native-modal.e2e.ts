import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

import { navTabId } from '../../../../src/app/components/tabBarModel'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  turnWheel,
  wheelAt,
  type WheelNode,
  wheelValue
} from '../../../rigs/iosWheel'
import {
  ageGateFixture,
  ageOf,
  agree,
  answerModal,
  chosen,
  decline,
  enter,
  freshApp,
  locked,
  monthName,
  navigation,
  notNow,
  phoneSignIn,
  picked,
  save,
  sheet,
  shot,
  step,
  tapIfShown,
  tenYearsAgo,
  years
} from './ageGate'

/** The year wheel, the first of the two on the screen. */
const yearWheel = async (m: any): Promise<WheelNode> => await wheelAt(m, 0)

/**
 * S10 (iOS) and S11 (Android), with no stand-in for Apple's answer: C, with
 * no age, meets the modal on Chat, closes it back to Home, then meets it
 * again. On iOS they open the picker, see it at 10 years ago and this month,
 * turn the year wheel to an adult's year and save; on Android they see the
 * picker and go back, then answer 18 or older. Chat opens, and after a
 * relaunch no modal comes.
 */
async function closeThenAnswer(ctx: HarnessContext): Promise<void> {
  const platform = ctx.surface === 'ios-app' ? 'ios' : 'android'
  const world = await ageGateFixture(ctx)
  const parent = world.person('parent')
  assert.equal(
    (await ageOf(ctx, parent)).band,
    'unknown',
    'C starts with no age'
  )
  const { m, appId } = await freshApp(ctx, platform, {})
  if (platform === 'ios') {
    // With no stand-in the app asks Apple as it starts; typing while that
    // settles loses keys, so let it answer first.
    await delay(8000)
  }
  await phoneSignIn(m, parent)
  if (platform === 'ios') {
    // With no stand-in, iOS asks Apple, which may show its own prompt;
    // a simulator with no Apple Account answers without one.
    if (await tapIfShown(m, { text: 'Don.t Share' }, 8000))
      step("Apple's age prompt declined")
  }
  await navigation(m)
  await m.tapOn({ id: navTabId('chat') })
  await m.assertVisible({ ...sheet, timeout: 20000 })
  await m.assertVisible({ text: 'Your Age' })
  await m.assertVisible({ text: 'Enter Birth Year and Month' })
  await m.assertVisible({ text: 'I’m 18 or Older' })
  await answerModal(m, decline)
  // Closing returns to the tab before Chat: Home, signed in.
  await m.assertVisible({ text: 'Your Home', timeout: 10000 })
  await m.tapOn({ id: navTabId('chat') })
  await m.assertVisible({ ...sheet, timeout: 20000 })
  await answerModal(m, enter, enter)
  const start = tenYearsAgo()
  await picked(m, start.year, start.month)
  await m.assertVisible({ id: 'chat-age-save', timeout: 5000 })
  if (platform === 'ios') {
    const shown = await yearWheel(m)
    assert.equal(wheelValue(shown), String(start.year), 'the year wheel')
    assert.equal(
      wheelValue(await wheelAt(m, 1)),
      monthName(start.month),
      'the month wheel'
    )
    await shot(ctx, m, 'age-modal-ios.png')
    const adult = start.year - 10
    step(`turn the year wheel to ${adult}`)
    await turnWheel(
      m,
      async () => await yearWheel(m),
      String(adult),
      years(1900, new Date().getFullYear())
    )
    await picked(m, adult, start.month)
    step('Save')
    await m.tapOn(save)
    await m.assertNotVisible({ ...sheet, timeout: 20000 })
    await m.assertNotVisible({ ...locked, timeout: 30000 })
    await notNow(m)
    const given = await ageOf(ctx, parent)
    assert.equal(given.band, 'adult')
    assert.equal(given.birthYear, adult)
    assert.equal(given.ageSource, 'self')
  } else {
    await shot(ctx, m, 'age-modal-android.png')
    step('Back, then I’m 18 or Older')
    await answerModal(m, { id: 'chat-age-back' }, chosen)
    await answerModal(m, agree)
    await m.assertNotVisible({ ...locked, timeout: 30000 })
    await notNow(m)
    const given = await ageOf(ctx, parent)
    assert.equal(given.isAdult, true)
    assert.equal(given.ageSource, 'self')
  }
  step('stopApp; launchApp, still signed in')
  await m.stopApp({ appId })
  await m.launchApp({ appId })
  await m.assertVisible({ text: 'Account, .*', timeout: 30000 })
  // Chat itself, not just no modal while the answer is pending: the chat
  // list, or this phone's request to link when C already chats on another
  // device. A tap while the relaunched app settles can be lost: once more
  // if so.
  for (const attempt of [1, 2]) {
    await m.tapOn({ id: navTabId('chat') })
    await notNow(m)
    try {
      await m.assertVisible({
        text: '(New message|Link this device.*)',
        timeout: 20000
      })
      break
    } catch (error) {
      if (attempt === 2) throw error
      step('the Chat tab did not open; again')
    }
  }
  await m.assertNotVisible({ ...sheet, timeout: 5000 })
  await m.assertNotVisible({ ...locked, timeout: 5000 })
}

export default defineHarness({
  id: 'messaging/age-gate/native-modal',
  title:
    'In the app, chat asks a person with no age on file for it, and the answer holds after a relaunch',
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
    },
    'android-app': {
      devices: [
        { role: 'phone', needs: ['android-phone'], simulator: 'allowed' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: { 'close-then-answer': closeThenAnswer }
})
