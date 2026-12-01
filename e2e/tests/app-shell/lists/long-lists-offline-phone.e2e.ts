import { expect } from 'chai'

import { navTab } from '../../../../src/test/navTab.e2e'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  pillsTop,
  PINNED_SLACK,
  scaleOf
} from '../../../rigs/app-shell/longListsLogic'
import {
  all,
  openPhone,
  pause,
  type Phone,
  scrollDown,
  settled,
  shown,
  signInPerson,
  tap,
  visible
} from '../../../rigs/app-shell/longListsPhone'
import { drop, whileShaped } from '../../../rigs/platform/phoneNetwork'

/**
 * Schedule on a phone with no network: the `long-lists` world's person opens
 * Schedule once, so the phone stores its first page; in airplane mode it
 * paints that page again, and after a relaunch with no network it paints it
 * under the offline banner and offers Retry where the next page would be,
 * which reads it once the network is back. Between the two, the When pills
 * pin under the header and hold their place through every pill. Converted
 * from E5 of `src/app/screens/longListsNative.e2e.ts`, whose fixture cut the
 * phone off at its own proxy: here maestro-d's airplane mode does, so this
 * spec is its own file and needs a phone that allows it.
 */

/** A row of the upcoming list, whichever day the run is. */
const ROW_TEXT = 'Demo Hawks'
/** Swipes that pass the end of a first page of 50 rows. */
const SWIPES_PAST_A_PAGE = 24

/**
 * Runs `step` with the phone's traffic dropped through maestro-d's shaper,
 * cleared before and after (iOS has no airplane mode in maestro-d, and a
 * phone's airplane mode can leave its Wi-Fi up). A phone whose host has no
 * shaper for it blocks.
 */
async function offline(phone: Phone, step: () => Promise<void>): Promise<void> {
  await whileShaped(phone.m, async () => {
    await drop(phone.m)
    await step()
  })
  await pause(3000)
}

async function offlineSchedule(ctx: HarnessContext): Promise<void> {
  await ctx.fixture('long-lists')
  const phone = await openPhone(ctx)
  const { m, appId } = phone
  await signInPerson(ctx, phone)
  const onSchedule = async (): Promise<void> => {
    await navTab(m, 'schedule')
    await visible(m, 'Upcoming')
  }
  const top = async (): Promise<number> => pillsTop(await all(m))
  const slack = PINNED_SLACK * scaleOf(await all(m))

  // A phone stores Schedule's first page when it is first opened.
  await onSchedule()
  await visible(m, ROW_TEXT, 30000)
  await navTab(m, 'home')
  await visible(m, 'Your Home')
  await pause(2000)
  await offline(phone, async () => {
    await onSchedule()
    await visible(m, ROW_TEXT)
    await ctx.checkpoint('offline-schedule-stored', {
      expect: [{ text: ROW_TEXT }]
    })
  })

  // The pills go up with the page, pin, and hold their place on every pill.
  await tap(m, 'Past')
  await visible(m, 'Demo Owls')
  const atRest = await top()
  await scrollDown(m, 1)
  const pinned = await top()
  expect(pinned, 'the pills went up with the page').lessThan(atRest)
  await scrollDown(m, 5)
  expect(
    Math.abs((await top()) - pinned),
    'the pills stay pinned at depth'
  ).lessThanOrEqual(slack)
  await visible(m, ROW_TEXT)
  for (const pill of ['All', 'Past', 'All', 'Upcoming', 'Past']) {
    await tap(m, pill)
    await pause(500)
    expect(
      Math.abs((await top()) - pinned),
      `${pill} holds the pills`
    ).lessThanOrEqual(slack)
    await visible(m, ROW_TEXT)
    await visible(m, 'games')
  }
  // The page dragged back, and the head comes down with it.
  await m.swipe({ start: '50%, 30%', end: '50%, 80%', duration: 300 })
  await m.swipe({ start: '50%, 30%', end: '50%, 80%', duration: 300 })
  await pause(800)
  expect(
    Math.abs((await top()) - atRest),
    'the pills come back down at the top'
  ).lessThanOrEqual(slack)

  // Relaunched with no network: the stored first page, and Retry past it.
  await offline(phone, async () => {
    await m.stopApp({ appId })
    await m.launchApp({ appId, stopApp: true })
    await visible(m, 'Your Home', 30000)
    // The offline banner moves the tab bar when the cached Home opens.
    await m.assertVisible({ id: 'offlineBannerText', timeout: 30000 })
    await settled(m)
    await onSchedule()
    await visible(m, ROW_TEXT, 30000)
    await pause(1500)
    await ctx.checkpoint('offline-paint', { expect: [{ text: ROW_TEXT }] })
    await scrollDown(m, SWIPES_PAST_A_PAGE)
    await visible(m, 'Could not load more', 30000)
    await visible(m, 'Retry')
    await ctx.checkpoint('offline-retry', {
      expect: [{ text: 'Could not load more' }, { text: 'Retry' }]
    })
  })
  await tap(m, 'Retry')
  await pause(2000)
  expect(
    await shown(m, 'Could not load more', 1000),
    'Retry reads the next page'
  ).equals(false)
}

export default defineHarness({
  id: 'app-shell/lists/long-lists-offline-phone',
  title:
    'Schedule paints its stored first page offline and after an offline relaunch, and Retry reads on',
  kind: 'e2e',
  covers: ['src/app/screens/**', 'src/app/components/**', 'src/app/sync/**'],
  stack: 'isolated',
  fixtures: ['long-lists'],
  exclusive: false,
  surfaces: {
    'ios-app': {
      devices: [{ role: 'phone', needs: ['ios-phone'], simulator: 'never' }]
    },
    'android-app': {
      devices: [{ role: 'phone', needs: ['android-phone'], simulator: 'never' }]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: ['api-500', 'api-hang'],
  manual: false,
  sendsNoMail: true,
  quarantine: {
    reason:
      "offline-schedule never passed on iOS: after the shape clears, Retry's page read outlasts a fixed 2 s pause; the follow-up waits on the condition (≤30 s) and records how long iOS takes. Android passes",
    since: '2026-12-04',
    scenarios: ['offline-schedule']
  },
  scenarios: {
    'offline-schedule': offlineSchedule
  }
})
