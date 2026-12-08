import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  type EndFacts,
  endFacts,
  expectedGap,
  innerGaps,
  sameEnd
} from '../../../rigs/app-shell/listEndLogic'
import {
  scaleOf,
  screenOf,
  type ViewNode
} from '../../../rigs/app-shell/longListsLogic'
import {
  all,
  openPath,
  openPhone,
  pause,
  type Phone,
  scrollDown,
  settled,
  signInPerson,
  visible
} from '../../../rigs/app-shell/longListsPhone'
import { barScale } from '../../../rigs/people/pinnedHeadLogic'

/**
 * A page's end on a phone: its last card sits one card margin (1 rem, 16
 * points) above the floating tab bar's top, as it sits from the window's
 * sides (#532). Each scenario opens a page of the `long-lists` world,
 * scrolls it to its true end (a further swipe moves nothing), records the
 * screen and what it measures, and then checks the gap.
 */

/** How far a reading may stray from the gap expected. */
const SLACK = 2
/** Swipes a page may take to its end before the check gives up. */
const MAX_SWIPES = 60

/** The world, and its `role` signed in on the phone, at Home. */
async function signedIn(
  ctx: HarnessContext,
  role: 'person' | 'viewer' = 'person'
): Promise<{
  phone: Phone
  world: { ids: Record<string, string> }
}> {
  const world = await ctx.fixture('long-lists')
  const phone = await openPhone(ctx)
  if (role === 'person') await signInPerson(ctx, phone)
  else {
    await ctx.signIn(role, phone.m)
    await phone.m.assertVisible({ text: 'Your Home', timeout: 30000 })
  }
  return { phone, world }
}

/** Device units per point: 1 on an iPhone, the capsule's on Android. */
function unitsOf(phone: Phone, nodes: ViewNode[]): number {
  return phone.android ? (barScale(nodes) ?? scaleOf(nodes)) : 1
}

/** Swipes up the page until a swipe moves nothing, and reads that end. */
async function toEnd(m: any): Promise<ViewNode[]> {
  let before = await settled(m)
  for (let swipe = 0; swipe < MAX_SWIPES; swipe++) {
    await scrollDown(m, 1)
    const after = await settled(m)
    if (sameEnd(before, after)) return after
    before = after
  }
  expect.fail(`the page kept moving after ${MAX_SWIPES} swipes`)
}

/** The screen and its measures, written before the check reads them. */
async function record(
  ctx: HarnessContext,
  m: any,
  name: string,
  facts: EndFacts,
  expected: number
): Promise<void> {
  await m.takeScreenshot(ctx.artifact(`${name}.png`))
  writeFileSync(
    ctx.artifact(`${name}.txt`),
    `${ctx.surface}: last card bottom ${facts.lastBottom}, tab bar top ${facts.barTop}, ` +
      `${facts.scale} units a point, gap ${facts.gap?.toFixed(1)} pt (expected ${expected})\n`
  )
}

/** Opens `path`, waits for `text`, scrolls to the end and checks the gap. */
async function endOf(
  ctx: HarnessContext,
  path: (ids: Record<string, string>) => string,
  text: string,
  role: 'person' | 'viewer' = 'person'
): Promise<void> {
  const { phone, world } = await signedIn(ctx, role)
  const { m } = phone
  await openPath(phone, path(world.ids))
  await visible(m, text, 30000)
  await pause(1500)
  const top = await settled(m)
  const end = await toEnd(m)
  expect(sameEnd(top, end), 'the page is longer than the screen').equals(false)
  // An iPhone's tree is in points; an Android capsule says its own scale.
  const facts = endFacts(end, screenOf(end).height, unitsOf(phone, end))
  const screen = screenOf(end)
  // One card margin over the full bar; iOS's compact bar stands lower.
  const expected = expectedGap(end, screen.width)
  await record(ctx, m, 'gap', facts, expected)
  expect(facts.gap, 'a card above the tab bar').not.equals(undefined)
  expect(
    facts.gap!,
    `the last card ends ${expected} ± ${SLACK} pt above the tab bar`
  ).closeTo(expected, SLACK)
}

/**
 * A schedule's cards in mid-list, each pair the same gap apart: #532 moves
 * the gap between rows, not its size, so the check is that it is even.
 */
async function scheduleMid(ctx: HarnessContext): Promise<void> {
  const { phone, world } = await signedIn(ctx)
  const { m } = phone
  await openPath(phone, `teams/${world.ids.team}?tab=schedule`)
  await visible(m, 'Stats', 30000)
  await pause(2500)
  await scrollDown(m, 2)
  const nodes = await settled(m)
  await m.takeScreenshot(ctx.artifact('mid.png'))
  const scale = unitsOf(phone, nodes)
  const read = await all(m)
  writeFileSync(
    ctx.artifact('mid.txt'),
    `${ctx.surface}: gaps on screen, top to bottom ${read
      .filter(node => node.id === 'list-gap' && node.bounds != null)
      .sort((a, b) => a.bounds!.y - b.bounds!.y)
      .map(node => (node.bounds!.height / scale).toFixed(1))
      .join(', ')} pt\n`
  )
  // The topmost and lowest gaps may be cut by the pills or the screen's edge.
  const gaps = innerGaps(read, scale)
  for (const gap of gaps)
    expect(gap, 'the Team schedule’s gaps between cards, all one size').closeTo(
      gaps[0],
      1
    )
}

export default defineHarness({
  id: 'app-shell/lists/list-end-phone',
  title:
    'A page ends with its last card one card margin above the floating tab bar',
  kind: 'e2e',
  covers: [
    'src/app/components/Screen.tsx',
    'src/app/components/navClearance.ts',
    'src/app/components/listGap.tsx',
    'src/app/components/StickySectionLayout.native.tsx',
    'src/app/screens/HomeScreen.tsx',
    'src/app/screens/NotificationsScreen.tsx',
    'src/app/screens/DivisionPresentation.tsx',
    'src/app/screens/TeamScreen.tsx'
  ],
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
  minutes: 6,
  guards: [],
  faults: ['api-500', 'api-hang'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    home: async ctx => {
      await endOf(ctx, () => 'home', 'Your Home')
    },
    notifications: async ctx => {
      await endOf(ctx, () => 'notifications', 'Pending')
    },
    division: async ctx => {
      await endOf(ctx, ids => `divisions/${ids.playoffs}?tab=schedule`, 'Stats')
    },
    // The same division to someone who does not manage it: no actions follow
    // its schedule, and its last card ends the page. Its games are all ahead,
    // and a member of no team in it has nothing in the past.
    'division-member': async ctx => {
      await endOf(
        ctx,
        ids => `divisions/${ids.playoffs}?tab=schedule&when=upcoming`,
        'Stats',
        'viewer'
      )
    },
    'team-schedule-mid': scheduleMid
  }
})
