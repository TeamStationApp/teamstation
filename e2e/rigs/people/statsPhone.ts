import { expect } from 'chai'

import type { FixtureManifest } from '../../core/fixtures'
import { BlockedError } from '../../core/result'
import type { HarnessContext } from '../../core/spec'
import { appLink, openInApp } from '../app/pointAtStack'
import {
  alongRow,
  centreOf,
  type Clearance,
  downPage,
  findText,
  flatten,
  heldLeft,
  type Node,
  READER_LAYOUT,
  type Screen,
  screenOf
} from './statsPhoneLogic'

/**
 * The stats pages on the iPhone a spec's `phone` role leased: in the
 * caller's develop app (`ios-app`) or in Safari (`web-safari-ios`), signed
 * in as one of the world's people. Every step is a maestro-d command; the
 * hierarchy is read to find where a row or a heading is.
 */
export interface StatsPhone {
  m: any
  native: boolean
  screen: Screen
  nodes: () => Promise<Node[]>
  find: (text: string, last?: boolean) => Promise<Node | undefined>
  /** Opens `route` (`/teams/x?tab=stats`) and waits for `text`. */
  open: (route: string, text: string) => Promise<void>
  /** Scrolls the page down, then back up, until `text` is on screen. */
  reach: (text: string, last?: boolean) => Promise<Node>
  /** One swipe up (`down`) or down the page. */
  page: (down: boolean) => Promise<void>
  /**
   * Swipes the row at `y` right to left, at most `tries` times, until
   * `label` is on screen; whether it is.
   */
  swipeRowUntil: (
    y: number,
    label: string,
    options?: { tries?: number; from?: number; to?: number; last?: boolean }
  ) => Promise<boolean>
  /**
   * Swipes the table whose rows include `name` right to left, along that
   * row, until `last` is on screen: whether it is, and whether the name is
   * still at the left of the screen.
   */
  sideways: (
    name: string,
    last: string,
    lastRow?: boolean
  ) => Promise<{ reached: boolean; held: boolean }>
  /** Taps the middle of a node found on screen. */
  tap: (node: Node) => Promise<void>
}

export interface StatsPhoneLayout {
  /**
   * What counts as on the page, in the app and in Safari, given the
   * hierarchy being read.
   */
  clear: (native: boolean, nodes?: Node[]) => Clearance
  /** Where a page swipe runs, as a share of the width. */
  scrollX: (screen: Screen) => number
}

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** Signs `role` in on the surface's own form and returns the phone. */
export async function statsPhone(
  ctx: HarnessContext,
  role: string,
  layout: StatsPhoneLayout
): Promise<StatsPhone> {
  const origin = ctx.stack.origin.replace(/\/+$/, '')
  let m: any
  let appId: string | undefined
  if (ctx.surface === 'ios-app') {
    appId = ctx.app('teamstation-ios')
    m = await ctx.attach('phone', { platform: 'ios', appId })
    await m.launchApp({ appId })
    await ctx.signIn(role, m)
  } else if (ctx.surface === 'web-safari-ios') {
    m = await ctx.mobileBrowser('phone', `${origin}/sign-in`)
    await ctx.signIn(role, m)
  } else {
    throw new BlockedError(`runs on an iPhone, not ${ctx.surface}`)
  }
  const native = appId != null
  const nodes = async (): Promise<Node[]> => flatten(await m.hierarchy())
  const screen = screenOf(await nodes())
  const find = async (
    text: string,
    last = false
  ): Promise<Node | undefined> => {
    const all = await nodes()
    return findText(all, text, screen, layout.clear(native, all), last)
  }
  const page = async (down: boolean): Promise<void> => {
    await m.swipe(downPage(screen, down, layout.scrollX(screen)))
  }
  const phone: StatsPhone = {
    m,
    native,
    screen,
    nodes,
    find,
    open: async (route, text) => {
      if (appId != null) await openInApp(m, appId, appLink(route))
      else await m.openLink({ link: origin + route, browser: true })
      await m.assertVisible({ text, timeout: 20000 })
    },
    reach: async (text, last = false) => {
      for (const down of [true, false])
        for (let i = 0; i < 8; i++) {
          const node = await find(text, last)
          if (node != null) return node
          await page(down)
        }
      expect.fail(`Could not scroll to ${text}`)
    },
    page,
    swipeRowUntil: async (y, label, options = {}) => {
      const { tries = 10, from = 0.8, to = 0.4, last = false } = options
      for (let i = 0; i < tries && (await find(label, last)) == null; i++)
        await m.swipe(alongRow(screen, y, from, to))
      return (await find(label, last)) != null
    },
    sideways: async (name, last, lastRow = false) => {
      const row = await phone.reach(name, lastRow)
      const y = row.bounds!.y + row.bounds!.height / 2
      console.log(
        `sideways: ${name} at y ${row.bounds!.y}–${row.bounds!.y + row.bounds!.height} of ${screen.height} before the swipe`
      )
      const reached = await phone.swipeRowUntil(y, last, { last: lastRow })
      return { reached, held: heldLeft(await find(name, lastRow), screen) }
    },
    tap: async node => {
      await m.tapOn({ point: centreOf(node) })
      await sleep(300)
    }
  }
  return phone
}

/**
 * The `stats-tables` world, and the phone with its reader (a site
 * administrator, and coach of the Valley Pines) signed in, on the frozen
 * tables' layout.
 */
export async function statsReader(
  ctx: HarnessContext
): Promise<{ world: FixtureManifest; phone: StatsPhone }> {
  const world = await ctx.fixture('stats-tables')
  const phone = await statsPhone(ctx, 'reader', READER_LAYOUT)
  return { world, phone }
}
