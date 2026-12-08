import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { navTab } from '../../../rigs/app/navTab'
import {
  footerHeight,
  lastDay,
  movedPast,
  pastStored,
  pillsTop,
  PINNED_SLACK,
  rowShift,
  scaleOf,
  tallestRow,
  type ViewNode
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

/** How long Retry has to read the next page once the network is back. */
const RETRY_READ_MS = 30000

/** Swipes on an iPhone from Retry to the stored page's very end. */
const END_SWIPES = 4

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
  // An upcoming list runs on into next year's months.
  const fromMonth = new Date().getMonth()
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
  // Where it ends, so a row read after it can be told from its own: on
  // Android, whose tree holds the screen alone, by its last row's date; on
  // an iPhone, whose tree dates no row and lists Legend List's whole pool of
  // them, by the rows shown at its very end, where a scroll moves nothing.
  const android = phone.android
  let storedLast = -Infinity
  let storedEnd: ViewNode[] = []
  let atEnd = false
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
    if (android) {
      storedLast = lastDay(await all(m), fromMonth)
      return
    }
    storedEnd = await all(m)
    for (let swipe = 0; swipe < END_SWIPES && !atEnd; swipe++) {
      await scrollDown(m, 1)
      const next = await all(m)
      atEnd = rowShift(storedEnd, next) === 0
      storedEnd = next
    }
  })
  // Back on the network, the next page is read: on Retry, or by the app on
  // its own once it hears the network is back, which a phone can take some
  // seconds to notice. Read means a row past the stored page's end: Retry
  // is tapped while it shows, the page is moved on towards its end, and the
  // wait is bounded and timed.
  if (android)
    expect(storedLast, 'a dated row on the stored page').greaterThan(-Infinity)
  else
    expect(
      atEnd,
      `the stored page ends within ${END_SWIPES} swipes of Retry`
    ).equals(true)
  const back = Date.now()
  let read = false
  let tapped = 0
  let before = storedEnd
  let failedGone: number | undefined
  while (!read && Date.now() - back < RETRY_READ_MS) {
    if (await shown(m, 'Retry', 500)) {
      // The app can read on its own between seeing Retry and the tap, and
      // take Retry away: only then is a failed tap no failure.
      try {
        await m.tapOn({ text: 'Retry', timeout: 1000 })
        tapped++
      } catch (error) {
        if (await shown(m, 'Retry', 500)) throw error
      }
    }
    const nodes = await all(m)
    if (
      failedGone == null &&
      !nodes.some(node => node.id === 'paged-list-end-failed')
    )
      failedGone = Date.now() - back
    read = android
      ? pastStored(nodes, fromMonth, storedLast)
      : movedPast(storedEnd, before, nodes)
    before = nodes
    if (!read) await scrollDown(m, 1)
  }
  const took = Date.now() - back
  const end = android
    ? `last dated ${storedLast}`
    : `footer ${footerHeight(storedEnd) ?? 'none'}, a row ${tallestRow(storedEnd)} (device units)`
  writeFileSync(
    ctx.artifact('retry-read.txt'),
    `${ctx.surface}: a row past the stored page's end (${end}) ${read ? `in ${took} ms` : `not within ${took} ms`}, Retry tapped ${tapped} times, its failed end gone ${failedGone == null ? 'never' : `in ${failedGone} ms`}\n`
  )
  expect(
    read,
    `a row past the stored page's end within ${RETRY_READ_MS / 1000} s of the network coming back`
  ).equals(true)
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
  // The scenarios that shape the phone's link through Mason (phoneNetwork).
  scenarioNeeds: {
    'offline-schedule': ['network-shaping']
  },
  scenarios: {
    'offline-schedule': offlineSchedule
  }
})
