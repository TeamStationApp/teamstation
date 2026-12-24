import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  byId,
  centre,
  openingRow,
  pillsBottom,
  PINNED_SLACK,
  rowsOf,
  scaleOf,
  screenOf,
  type ScreenRow,
  type ViewNode
} from '../../../rigs/app-shell/longListsLogic'
import {
  all,
  drag,
  fling,
  openPath,
  openPhone,
  pause,
  settled,
  signInPerson,
  turnColumn,
  visible
} from '../../../rigs/app-shell/longListsPhone'
import { personApi } from '../../../rigs/app-shell/personApi'
import {
  turnWheel,
  wheelAt,
  type WheelNode,
  wheelValue
} from '../../../rigs/iosWheel'

/**
 * The long lists' steps that bring up the app's notification ask, on a phone,
 * against the `long-lists` world, signed in as its person: an RSVP on a team
 * schedule's row, answered Not Now, whose answer stays on the row when it
 * leaves the list and comes back; and the league's Umpire Management
 * Notifications, whose Missing slots switch asks, Continue and the system's
 * Allow, then the days wheel. Their own file, as a cloud phone refuses the
 * system's notification prompts. Converted from E6's RSVP and E15 of
 * `src/app/screens/longListsNative.e2e.ts`.
 */

const FLING_POINTS = 420
const FLING_MS = 90
const DRAG_POINTS = 350
/** Where a row is clear of the tab bar, in points. */
const LOWEST_ROW = 700
/** Far enough under the pills that the list has opened at the next game. */
const OPENS_UNDER_PILLS = 300

/**
 * Answers the app's notification ask Not Now if it comes up within ten
 * seconds, as `dismissNotificationAskOn` (`src/test/notificationAsk.ts`)
 * does; that module's imports reach the app's storage, and through it
 * modules a cloud phone's scan refuses.
 */
async function notNow(m: any): Promise<boolean> {
  try {
    await m.assertVisible({ id: 'notification-ask-not-now', timeout: 10000 })
  } catch {
    return false
  }
  // The sheet slides up: a tap while it moves can land beside the button.
  await pause(800)
  await m.tapOn({ id: 'notification-ask-not-now', timeout: 5000 })
  return true
}

/** An answered RSVP stays on its row as the row leaves the list and comes back. */
async function rsvpAsk(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('long-lists')
  const phone = await openPhone(ctx)
  const { m, android } = phone
  await signInPerson(ctx, phone)
  await openPath(phone, `teams/${world.ids.team}?tab=schedule`)
  await visible(m, 'Stats')
  await pause(2500)
  // The list opens at the next game once its rows are read, and a reader
  // who moves it before then keeps it where it is (`usePagedFollow`): at the
  // top of the first page, among games played that ask nothing, which is
  // where a cloud phone stood after a fling 2.5 s in. So the fling waits for
  // the opening.
  const nextControl = `schedule-rsvp-control-${world.ids.nextGame}`
  const opened = async (): Promise<boolean> => {
    const nodes = await settled(m)
    const scale = scaleOf(nodes)
    const opening = openingRow(
      nodes,
      nextControl,
      android,
      PINNED_SLACK * scale
    )
    // Under the pills, not merely somewhere in a tree that holds rows off
    // the screen too.
    return (
      opening != null &&
      opening.under >= -PINNED_SLACK * scale &&
      opening.under <= OPENS_UNDER_PILLS * scale
    )
  }
  let open = await opened()
  for (let wait = 0; wait < 30 && !open; wait++) {
    await pause(1000)
    open = await opened()
  }
  expect(open, "the list opens at the next game's row").equals(true)
  // Past the rows kept drawn around the next game, so that it can leave.
  await fling(phone, -FLING_POINTS, FLING_MS)
  const nodes = await settled(m)
  const scale = scaleOf(nodes)
  const screen = screenOf(nodes)
  const control = nodes.find(
    node =>
      node.id?.startsWith('schedule-rsvp-control-') === true &&
      node.bounds != null &&
      node.bounds.y > pillsBottom(nodes) + 40 * scale &&
      node.bounds.y < screen.y + 600 * scale
  )
  expect(control?.bounds, 'an RSVP on the screen').not.equals(undefined)
  await m.tapOnPoint({ point: centre(control!.bounds!) })
  await pause(1200)
  await m.tapOn({ text: 'Yes for .*', index: 0, timeout: 10000 })
  await pause(800)
  await m.tapOn({ text: 'Done', timeout: 10000 })
  // An RSVP asks about notifications once per person per device.
  await notNow(m)
  await pause(800)
  const rowId = control!.id!
  const answer = rowsOf(await settled(m), android).find(({ ids }) =>
    ids.includes(rowId)
  )
  expect(
    answer?.ids.includes('schedule-rsvp-avatars'),
    'the answer shows on the row'
  ).equals(true)
  await ctx.checkpoint('rsvp-answered', { expect: [{ id: rowId }] })
  await fling(phone, -FLING_POINTS, FLING_MS)
  await fling(phone, -FLING_POINTS, FLING_MS)
  expect(
    (await settled(m)).some(node => node.id === rowId),
    'the answered row has left the list'
  ).equals(false)
  let back: ScreenRow | undefined
  // An Android fling goes further than the rows looked at, so that it can
  // pass the row between one look and the next: there it is dragged back.
  for (let step = 0; step < 40 && back == null; step++) {
    if (android) await drag(phone, DRAG_POINTS, 1600)
    else await fling(phone, FLING_POINTS / 2, FLING_MS)
    const now = await settled(m)
    const top = screenOf(now).y
    back = rowsOf(now, android).find(
      ({ ids, y }) =>
        ids.includes(rowId) && y > top && y < top + LOWEST_ROW * scale
    )
  }
  expect(back, 'the answered row came back').not.equals(undefined)
  await pause(1500)
  const again = rowsOf(await settled(m), android).find(({ ids }) =>
    ids.includes(rowId)
  )
  expect(
    again?.ids.includes('schedule-rsvp-avatars'),
    'the answer stays'
  ).equals(true)
  expect(again!.replies, 'the counts stay').equals(answer!.replies)
  await ctx.checkpoint('rsvp-kept', { expect: [{ id: rowId }] })
}

/** Missing slots on through the ask and the system's Allow, then the days wheel. */
async function umpireNotifications(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('long-lists')
  const phone = await openPhone(ctx)
  const { m, platform } = phone
  // The app asks only while notifications are undecided, and an Android
  // phone keeps an earlier run's answer: the permission is taken back first.
  if (phone.android)
    await m.launchApp({
      appId: phone.appId,
      stopApp: true,
      permissions: { notifications: 'unset' }
    })
  await signInPerson(ctx, phone)
  const league = world.ids.league
  const api = await personApi(ctx.stack.origin, world.accounts.person)
  /** The person's own Umpire Management Notifications for the league. */
  const saved = async (): Promise<{
    missingSlots: boolean
    daysBefore: number
  }> => {
    const { status, text } = await api.get(
      `/leagues/${league}/umpire-notifications`
    )
    expect(status, text).equals(200)
    return JSON.parse(text) as { missingSlots: boolean; daysBefore: number }
  }
  const until = async <T>(
    what: string,
    read: () => Promise<T | undefined>
  ): Promise<T> => {
    for (let wait = 0; wait < 30; wait++) {
      const found = await read()
      if (found !== undefined) return found
      await pause(500)
    }
    throw new Error(`Never ${what}`)
  }
  /** A node by its test id, scrolled up until it is above the tab bar. */
  const reach = async (id: string): Promise<ViewNode> => {
    for (let turn = 0; turn < 12; turn++) {
      const nodes = await settled(m)
      const found = byId(nodes, id)
      // Its middle, where it is tapped, clear of the tab bar: the card's
      // last row may sit lower at the page's end.
      const screen = screenOf(nodes)
      if (
        found != null &&
        found.bounds!.y > screen.y &&
        found.bounds!.y + found.bounds!.height / 2 <
          screen.y + LOWEST_ROW * scaleOf(nodes)
      )
        return found
      await m.swipe({ start: '50%, 70%', end: '50%, 40%', duration: 400 })
      await pause(900)
    }
    throw new Error(`Never reached ${id}`)
  }

  // 1. The Umpire Management card's last row opens the screen. The settings
  //    open at their top, at the League age cutoff row; League Management
  //    and the umpire card are further down, below the first screen on a
  //    short phone.
  await openPath(phone, `groups/league/${league}/settings`)
  await m.assertVisible({ id: 'league-age-cutoff-row', timeout: 30000 })
  const send = await reach('umpire-send-me-notifications')
  const credits = (await settled(m)).find(
    node => node.text === 'Enable Team Credits' && node.bounds != null
  )
  expect(
    credits == null || credits.bounds!.y < send.bounds!.y,
    'Send me notifications is under Enable Team Credits'
  ).equals(true)
  await m.tapOnPoint({ point: centre(send.bounds!) })
  await visible(m, 'Umpire Management Notifications', 30000)

  // 2. Missing slots on: the ask, Continue, and the system's Allow.
  const missing = await reach('umpire-notifications-missingSlots')
  const { x, y, width, height } = missing.bounds!
  // Its switch is at the row's right edge.
  await m.tapOnPoint({
    point: `${Math.round(x + width - 40 * scaleOf(await all(m)))},${Math.round(y + height / 2)}`
  })
  await m.assertVisible({ id: 'notification-ask-continue', timeout: 15000 })
  const sheet = (await all(m)).map(node => node.text ?? '').join('\n')
  expect(sheet, 'the ask with its existing words').includes(
    "TeamStation would like to send you notifications for events you've RSVP'd to and for direct messages from other users"
  )
  await ctx.checkpoint('umpire-notifications-ask', {
    expect: [{ id: 'notification-ask-continue' }]
  })
  await m.tapOn({ id: 'notification-ask-continue', timeout: 10000 })
  await m.tapOn({ text: 'Allow', timeout: 15000 })
  await pause(1500)
  const on = await until('saved missing slots on', async () => {
    const now = await saved()
    return now.missingSlots ? now : undefined
  })
  expect(on.daysBefore).equals(7)

  // 3. Days opens a wheel at 7, turned to 3, and Done saves it. iOS's wheel
  //    is the system's; Android's a column of rows.
  const days = await reach('umpire-notifications-days')
  await m.tapOnPoint({ point: centre(days.bounds!) })
  await visible(m, 'Done', 15000)
  const options = Array.from({ length: 30 }, (unused, i) => String(i + 1))
  if (platform === 'ios') {
    const wheel = await wheelAt(m)
    expect(wheelValue(wheel, options), `${wheel.text}`).equals('7')
    await ctx.checkpoint('umpire-notifications-wheel', {
      expect: [{ text: 'Done' }]
    })
    await turnWheel(
      m,
      async (): Promise<WheelNode> => await wheelAt(m),
      '3',
      options
    )
  } else {
    const column = await settled(m)
    expect(
      byId(column, 'umpire-notifications-days-wheel-7'),
      'the column holds 7'
    ).not.equals(undefined)
    await ctx.checkpoint('umpire-notifications-wheel', {
      expect: [{ text: 'Done' }]
    })
    // The column draws three rows around 7: 3 is brought up a row at a time.
    await turnColumn(m, 'umpire-notifications-days-wheel', options, '3')
  }
  await m.tapOn({ text: 'Done', timeout: 10000 })
  await pause(1200)
  await until('the row reading 3', async () =>
    byId(await settled(m), 'umpire-notifications-days')?.text ===
    'Number of days prior: 3'
      ? true
      : undefined
  )
  const after = await until('saved 3 days', async () => {
    const now = await saved()
    return now.daysBefore === 3 ? now : undefined
  })
  expect(after.missingSlots).equals(true)
  await ctx.checkpoint('umpire-notifications-days', {
    expect: [{ id: 'umpire-notifications-days' }]
  })
}

export default defineHarness({
  id: 'app-shell/lists/long-lists-asks-phone',
  title:
    'An RSVP and the umpire notifications ask about notifications on a phone, and keep what was chosen',
  kind: 'e2e',
  covers: ['src/app/screens/**', 'src/app/umpires/**', 'src/app/components/**'],
  stack: 'isolated',
  fixtures: ['long-lists'],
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
  minutes: 10,
  guards: [],
  faults: ['api-500', 'wrong-data', 'not-saved'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'rsvp-ask': rsvpAsk,
    'umpire-notifications': umpireNotifications
  }
})
