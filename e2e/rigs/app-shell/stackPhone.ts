import { appendFileSync, writeFileSync } from 'node:fs'

import { expect } from 'chai'

import type { FixtureManifest } from '../../core/fixtures'
import { BlockedError } from '../../core/result'
import type { HarnessContext } from '../../core/spec'
import { decodeFirstFrame } from '../../core/video'
import { navTab } from '../app/navTab'
import { appLink, openInApp } from '../app/pointAtStack'
import { tapSection } from '../platform/existingPlayerNative'
import { darkAt, flatten, topOf, type ViewNode } from './stackMotionLogic'

/**
 * Drives the phone of the native navigation specs
 * (`app-shell/navigation/*-phone`) through maestro-d alone: the develop
 * app the runner pointed at the stack, signed in as the
 * `stack-transitions` world's reader, taken to his team, its player or
 * its game. Nothing here resets the app: the runner hands each scenario an
 * app pointed at the stack and signed out.
 */

export interface NavigationPhone {
  m: any
  platform: 'ios' | 'android'
  appId: string
  world: FixtureManifest
  /** Waits for `text` on screen. */
  visible: (text: string, timeout?: number) => Promise<void>
  /** Whether `text` comes on screen within `timeout`. */
  shown: (text: string, timeout?: number) => Promise<boolean>
  /** A tap, then long enough for any push, cover or page slide to finish. */
  tap: (text: string) => Promise<void>
  /**
   * A tap that opens `then`. A list that re-renders as its read lands can
   * swallow the first tap, so a tap that opened nothing is tried again.
   */
  open: (text: string, then: string) => Promise<void>
  /** Closes a debug build's warning toast where it covers the tab bar. */
  closeWarnings: () => Promise<void>
  /** The tab bar's `id` tab, the toast closed first. */
  tab: (id: 'home' | 'schedule') => Promise<void>
  /** Home, then the world's team. */
  openTeam: () => Promise<void>
  /** The team's Team pill, then its player. */
  openPlayer: () => Promise<void>
  /** The world's game, by the app's own link. */
  openGame: () => Promise<void>
  /** Back to a clean Home whatever the last step left. */
  pastHome: () => Promise<void>
  /** The top of the first on-screen node reading `text`. */
  topOf: (text: string) => Promise<number>
  /** A line of the scenario's log, `native-<platform>.log`. */
  note: (line: string) => void
}

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** The surface's platform, or blocked on a surface without the app. */
export function platformOf(ctx: HarnessContext): 'ios' | 'android' {
  if (ctx.surface === 'ios-app') return 'ios'
  if (ctx.surface === 'android-app') return 'android'
  throw new BlockedError(`runs in the phone app, not on ${ctx.surface}`)
}

/**
 * Seeds `stack-transitions`, attaches the `phone` role's device to the
 * surface's develop app and signs the world's reader in, on Home.
 */
export async function navigationPhone(
  ctx: HarnessContext
): Promise<NavigationPhone> {
  const platform = platformOf(ctx)
  const appId = ctx.app(
    platform === 'ios' ? 'teamstation-ios' : 'teamstation-android'
  )
  const world = await ctx.fixture('stack-transitions')
  const { ids } = world
  const m = await ctx.attach('phone', { platform, appId })
  await m.launchApp({ appId })
  await ctx.signIn(ids.readerRole, m)
  const log = ctx.artifact(`native-${platform}.log`)
  const visible = async (text: string, timeout = 15000): Promise<void> => {
    await m.assertVisible({ text, timeout })
  }
  const shown = async (text: string, timeout = 3000): Promise<boolean> =>
    await m.assertVisible({ text, timeout }).then(
      () => true,
      () => false
    )
  const tap = async (text: string): Promise<void> => {
    await m.tapOn({ text, timeout: 15000 })
    await sleep(700)
  }
  const phone: NavigationPhone = {
    m,
    platform,
    appId,
    world,
    visible,
    shown,
    tap,
    note: line => {
      appendFileSync(log, line + '\n')
    },
    open: async (text, then) => {
      for (let tries = 0; ; tries++) {
        await tap(text)
        if (await shown(then, 5000)) return
        if (tries === 2) await visible(then)
        phone.note(`  ${text} opened nothing; tapping again`)
      }
    },
    // A debug build's warning toast (the scorer's field logs a three.js
    // deprecation) sits over the tab bar in a window of its own that no
    // hierarchy shows. It is a dark bar where every page is light, so a
    // dark pixel in its body says it is there, and its close button goes.
    closeWarnings: async () => {
      const shot = ctx.artifact(`${platform}-warnings.png`)
      writeFileSync(shot, await m.screenshot())
      const size = { width: 100, height: 200 }
      const rgb = await decodeFirstFrame(shot, { pixFmt: 'rgb24', ...size })
      if (rgb == null || !darkAt(rgb, size.width, size.height, 0.85, 0.925))
        return
      phone.note('  closing the warning toast over the tab bar')
      await m.tapOn({ point: '92%, 92.5%' })
      await sleep(500)
    },
    tab: async id => {
      await phone.closeWarnings()
      await navTab(m, id)
    },
    openTeam: async () => {
      await phone.tab('home')
      await visible('Your Home')
      await tap(ids.teamAName)
      await visible('Team sections')
    },
    openPlayer: async () => {
      await phone.openTeam()
      // The Team tab: the hero card's kind pill reads Team as well.
      await tapSection(m, 'Team')
      // Clear of the tab bar, and of Android's own buttons under it.
      await m.scrollUntilVisible({
        element: { text: ids.playerName },
        centerElement: true,
        timeout: 15000
      })
      await phone.open(ids.playerName, 'Player sections')
    },
    openGame: async () => {
      await openInApp(m, appId, appLink(`games/${ids.game}`))
      await visible(ids.visitorsName, 30000)
    },
    pastHome: async () => {
      await phone.tab('home')
      await phone.tab('home')
      await visible('Your Home')
    },
    topOf: async text => {
      const y = topOf(flatten((await m.hierarchy()) as ViewNode), text)
      if (y == null) expect.fail(`No ${text} on screen`)
      return y
    }
  }
  await visible('Your Home', 30000)
  phone.note(`${platform}: signed in as ${ids.readerRole}`)
  return phone
}
