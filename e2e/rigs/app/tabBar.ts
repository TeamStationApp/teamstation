import assert from 'node:assert/strict'

import type { NavTabId } from '../../../src/app/components/tabBarModel'
import { TeamStationClient } from '../../../src/common/api'
import type {
  FixtureAccount,
  FixtureManifest
} from '../../../src/server/dev/fixtures/accounts'
import { testPasswordKdf } from '../../../src/test/passwordFixtures'
import { launchAppFresh } from '../../core/cloudPhone'
import { masonCommand } from '../../core/masonGap'
import { BlockedError } from '../../core/result'
import type { HarnessContext } from '../../core/spec'
import { clearSignInLimits, flatten, type Node } from '../coach/coachApp'
import { navTab, navTabId, navTabSelected } from './navTab'
import { pointAtStack } from './pointAtStack'
import { chatTabPixelCount } from './tabBarLogic'

/** The maestro-d device a tab-bar scenario drives. */
type Handset = Awaited<ReturnType<HarnessContext['attach']>>

/** The develop app the caller passed for this surface. */
export function tabBarApp(ctx: HarnessContext): string {
  return ctx.app(
    ctx.surface === 'ios-app' ? 'teamstation-ios' : 'teamstation-android'
  )
}

/**
 * How the app is launched for a tab-bar scenario. On iOS the launch says
 * the person's declared age, which a device without an Apple account cannot
 * answer, and asks for the fallback capsule instead of UIKit's bar when
 * `renderer` names it.
 */
export function tabBarLaunch(
  ctx: HarnessContext,
  renderer?: 'capsule'
): Record<string, unknown> {
  if (ctx.surface !== 'ios-app') return { appId: tabBarApp(ctx) }
  return {
    appId: tabBarApp(ctx),
    environment: { TS_DECLARED_AGE_LOWER: '18' },
    ...(renderer === 'capsule'
      ? { arguments: { TSNavRenderer: 'capsule' } }
      : {})
  }
}

/**
 * Points the app at `origin` by the develop build's own server link, then
 * launches it fresh the tab-bar way (`tabBarLaunch`).
 */
export async function pointTabBarAt(
  ctx: HarnessContext,
  handset: Handset,
  origin: string,
  renderer?: 'capsule'
): Promise<void> {
  const appId = tabBarApp(ctx)
  await pointAtStack(handset, origin, appId)
  if (ctx.surface === 'ios-app')
    await handset.launchApp({ ...tabBarLaunch(ctx, renderer), stopApp: true })
}

/**
 * Signs `role` of the `team-with-roster` world in on the scenario's phone,
 * from a cleared app pointed back at the stack. `world` is the world the
 * caller seeded already; one is seeded when it is absent.
 */
export async function openTabBar(
  ctx: HarnessContext,
  options: {
    role?: string
    renderer?: 'capsule'
    world?: FixtureManifest
  } = {}
): Promise<Handset> {
  const role = options.role ?? 'player'
  const world = options.world ?? (await ctx.fixture('team-with-roster'))
  const person = world.accounts[role]
  if (person == null) throw new Error('No tab-bar fixture account for ' + role)
  const appId = tabBarApp(ctx)
  const handset = await ctx.attach('device', {
    platform: ctx.surface === 'ios-app' ? 'ios' : 'android',
    appId
  })
  // The scenario's own clean start; a clear forgets the stack, so the app
  // is pointed back at it after.
  await launchAppFresh(handset, { appId, stopApp: true })
  await pointTabBarAt(ctx, handset, ctx.stack.origin, options.renderer)
  const client = new TeamStationClient({
    baseUrl: ctx.stack.origin + '/api/v1',
    passwordKdf: testPasswordKdf
  })
  if (ctx.stack.attached != null) await clearSignInLimits(ctx)
  await client.signInWithPassword(person.email, person.password)
  if ((await client.myAge()).band === 'unknown')
    await client.setMyAge({ adult: true })
  await ctx.signIn(role, handset)
  if (options.renderer === 'capsule')
    await handset.assertVisible({ id: 'tab-bar-capsule', timeout: 10000 })
  await navTabSelected(handset, 'home')
  return handset
}

type TabGestureDevice = Parameters<typeof navTabSelected>[0] & {
  hierarchy: () => Promise<Node>
  swipe: (options: {
    start: string
    end: string
    duration: number
  }) => Promise<unknown>
}

export async function dragTab(
  handset: TabGestureDevice,
  from: NavTabId,
  to: NavTabId,
  duration = 800
): Promise<void> {
  const root = await handset.hierarchy()
  const window = root.bounds
  if (window == null) throw new Error('The app window has no frame')
  const nodes = flatten(root)
  const centre = (id: NavTabId): string => {
    const box = nodes.find(node => node.id === navTabId(id))?.bounds
    if (box == null) throw new Error('Missing tab frame for ' + id)
    const x = Math.round(
      (100 * (box.x + box.width / 2 - window.x)) / window.width
    )
    const y = Math.round(
      (100 * (box.y + box.height / 2 - window.y)) / window.height
    )
    return `${x}%,${y}%`
  }
  await handset.swipe({ start: centre(from), end: centre(to), duration })
  await navTabSelected(handset, to)
}

export async function chatFixture(ctx: HarnessContext): Promise<{
  world: FixtureManifest
  person: FixtureAccount
  roomId: string
}> {
  const world = await ctx.fixture('team-with-roster')
  const person = world.accounts.coach
  const client = new TeamStationClient({
    baseUrl: ctx.stack.origin + '/api/v1',
    passwordKdf: testPasswordKdf
  })
  await client.signInWithPassword(person.email, person.password)
  await client.setMyAge({ adult: true })
  for (let attempt = 0; attempt < 40; attempt++) {
    const room = (await client.chatConversations()).find(
      item => item.scope?.id === world.ids.team
    )
    if (room != null) {
      await client.updateChatPreferences(room.id, { manualUnread: true })
      return { world, person, roomId: room.id }
    }
    await new Promise(resolve => setTimeout(resolve, 1000))
  }
  throw new Error('The seeded team has no chat conversation')
}

/** Fresh accounts can receive the notification prompt as the chat list first opens. */
export async function openChatList(
  handset: Handset,
  roomId: string
): Promise<void> {
  await navTab(handset, 'chat')
  await handset.assertVisible({
    id: 'chat-conversation-' + roomId,
    timeout: 45000
  })
  const later = { id: 'notification-ask-not-now' }
  const prompt: boolean = await handset
    .assertVisible({ ...later, timeout: 5000 })
    .then(
      () => true,
      () => false
    )
  if (prompt) {
    await handset.tapOn(later)
    await handset.assertNotVisible({ ...later, timeout: 10000 })
  }
}

/** Require a genuine UIKit tab bar containing both ends of the drag. */
export async function requireSystemTabBar(handset: Handset): Promise<void> {
  const { osVersion } = await handset.platformInfo()
  const major = Number.parseInt(osVersion ?? '', 10)
  if (!Number.isFinite(major) || major < 26)
    throw new BlockedError('The UIKit tab bar needs iOS 26 or newer')
  const bar = flatten(await handset.hierarchy()).find(
    node => node.type === 'TabBar'
  )
  assert(bar != null, 'UIKit exposes the native TabBar')
  const children = flatten(bar)
  for (const id of ['tab-home', 'tab-search'])
    assert(
      children.some(node => node.id === id),
      'UIKit TabBar contains ' + id
    )
}

/**
 * `setDarkMode` as Mason sends it, and its refusal on a physical iPhone: the
 * WDA driver answers a plain error with no UNSUPPORTED code.
 */
const DARK_MODE = {
  commands: ['setDarkMode'],
  also: [/is not supported on a physical device with the wda driver/]
}

/**
 * Runs `run` with the system appearance switched through maestro-d, each
 * switch checked, and puts the device back in light appearance afterwards,
 * even if a screenshot assertion fails. A device whose driver cannot switch
 * the appearance (`setDarkMode` refused on a physical iPhone's WDA) is
 * Blocked on it.
 */
export async function withIosAppearance(
  handset: Handset,
  run: (
    setAppearance: (appearance: 'light' | 'dark') => Promise<void>
  ) => Promise<void>
): Promise<void> {
  const set = async (appearance: 'light' | 'dark'): Promise<void> => {
    await masonCommand('ios-dark-mode-device', DARK_MODE, () =>
      handset.setDarkMode({ enabled: appearance === 'dark' })
    )
    if (appearance === 'dark') await handset.assertDarkMode()
    else await handset.assertLightMode()
  }
  try {
    await run(set)
  } finally {
    await masonCommand('ios-dark-mode-device', DARK_MODE, () =>
      handset.setDarkMode({ enabled: false })
    )
    await handset.assertLightMode()
  }
}

/** Measure the painted badge and background within Chat's accessible tab frame. */
export async function chatTabPixels(
  handset: Handset
): Promise<{ red: number; lightFraction: number }> {
  const root = await handset.hierarchy()
  const frame = root.bounds
  const chat = flatten(root).find(node => node.id === 'tab-chat')?.bounds
  assert(frame != null && chat != null, 'Chat has a visible tab frame')
  return chatTabPixelCount(
    new Uint8Array(await handset.screenshot()),
    frame,
    chat
  )
}
