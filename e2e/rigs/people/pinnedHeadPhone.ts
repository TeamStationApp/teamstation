import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { FixtureManifest } from '../../core/fixtures'
import type { HarnessContext } from '../../core/spec'
import {
  type Bounds,
  centre,
  type DeviceLayout,
  deviceLayout,
  flatten,
  type HierarchyNode,
  TEAM_CARD_SELECTOR,
  TOLERANCE,
  unitsPerPoint
} from './pinnedHeadLogic'

/**
 * The phone app's team screen on the `team-schedule` world, as the
 * `people/team-screen/pinned-head-device*` specs drive it through
 * maestro-d: the phone the runner attached, signed in through the app's own
 * password form, each screen opened by the develop build's own link, its
 * layout read from the hierarchy, in points on iOS and pixels on Android.
 */

/** The develop build's link scheme (`rigs/app/pointAtStack.ts`'s `PHONE_SCHEME`). */
const SCHEME = 'teamstation-develop'

/** What the scenario holds of the phone it was handed. */
export interface Phone {
  ctx: HarnessContext
  m: any
  ios: boolean
  appId: string
  width: number
  height: number
  /** Hierarchy units per point. */
  scale: number
  tolerance: number
  lines: string[]
}

export const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** Records a check and fails the scenario on it. */
export function check(phone: Phone, ok: boolean, message: string): void {
  phone.lines.push(`${ok ? 'ok' : 'FAIL'}: ${message}`)
  expect(ok, message).equals(true)
}

export async function nodesOf(phone: Phone): Promise<HierarchyNode[]> {
  return flatten((await phone.m.hierarchy()) as HierarchyNode)
}

export async function read(phone: Phone): Promise<DeviceLayout> {
  return deviceLayout(await nodesOf(phone))
}

/** Waits until two reads 500 ms apart agree, so a fling has stopped. */
export async function settled(phone: Phone): Promise<DeviceLayout> {
  let last = JSON.stringify(await read(phone))
  for (let i = 0; i < 12; i++) {
    await pause(500)
    const now = JSON.stringify(await read(phone))
    if (now === last) return JSON.parse(now) as DeviceLayout
    last = now
  }
  expect.fail('The screen never settled')
}

/**
 * The phone the runner attached, with `role` signed in through the app's
 * own password form, and its screen measured: iOS's from its hierarchy's
 * root, Android's from the device, whose root has no box.
 */
async function signedIn(
  ctx: HarnessContext,
  role: 'member' | 'coach',
  lines: string[]
): Promise<Phone> {
  const ios = ctx.surface === 'ios-app'
  const appId = ctx.app(ios ? 'teamstation-ios' : 'teamstation-android')
  const m = ctx.attached('phone')
  await ctx.signIn(role, m)
  let width: number
  let height: number
  if (ios) {
    // The screen is the largest box: a tree can start unbounded (AppiumAUT, Root).
    const root = flatten((await m.hierarchy()) as HierarchyNode)
      .filter(node => node.bounds != null)
      .sort(
        (a, b) =>
          b.bounds!.width * b.bounds!.height -
          a.bounds!.width * a.bounds!.height
      )[0]?.bounds
    if (root == null) expect.fail('the screen has no box')
    width = root.width
    height = root.height
  } else {
    const info = (await m.platformInfo()) as {
      screenWidth?: number
      screenHeight?: number
    }
    width = info.screenWidth ?? 0
    height = info.screenHeight ?? 0
    expect(width * height, 'the screen’s size').greaterThan(0)
  }
  const scale = unitsPerPoint(ios, width)
  return {
    ctx,
    m,
    ios,
    appId,
    width,
    height,
    scale,
    tolerance: TOLERANCE * scale,
    lines
  }
}

/**
 * Opens a page of the app by its link from a stopped app, so the launch
 * reads it, and waits for its card: a team's record, or how a player bats
 * and throws.
 */
export async function open(
  phone: Phone,
  path: string,
  card = TEAM_CARD_SELECTOR
): Promise<DeviceLayout> {
  const { m, appId } = phone
  await m.stopApp({ appId })
  await m.openLink({ link: `${SCHEME}://${path}` })
  // iOS may ask once whether to open the link in the app.
  const asked: boolean = await m
    .assertVisible({ text: '^Open$', timeout: 2500 })
    .then(
      () => true,
      () => false
    )
  if (asked) await m.tapOn({ text: '^Open$' })
  await m.assertVisible({ text: card, timeout: 30000 })
  await pause(1500)
  return await settled(phone)
}

export async function tapAt(phone: Phone, box: Bounds): Promise<void> {
  await phone.m.tapOn({ point: centre(box) })
}

/** Seeds the world, signs `role` in, runs `body`, and keeps its log. */
export async function onPhone(
  ctx: HarnessContext,
  scenario: string,
  role: 'member' | 'coach',
  body: (phone: Phone, world: FixtureManifest) => Promise<void>
): Promise<void> {
  const world = await ctx.fixture('team-schedule')
  const lines: string[] = []
  try {
    await body(await signedIn(ctx, role, lines), world)
  } finally {
    writeFileSync(ctx.artifact(`${scenario}.txt`), lines.join('\n') + '\n')
  }
}
