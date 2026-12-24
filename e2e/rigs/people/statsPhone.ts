import { expect } from 'chai'

import type { FixtureManifest } from '../../core/fixtures'
import { BlockedError } from '../../core/result'
import type { HarnessContext } from '../../core/spec'
import { appLink, openInApp } from '../app/pointAtStack'
import {
  alongRow,
  centreOf,
  type Clearance,
  clearOfBars,
  clearOfTabBar,
  downPage,
  findText,
  flatten,
  heldLeft,
  type Node,
  READER_LAYOUT,
  reads,
  type Room,
  type Screen,
  screenOf,
  towardMiddle,
  withRoom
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
  /**
   * What counts as on the page: in Safari what is clear of the page's own
   * header and tab bar, measured in `nodes`; in the app the layout's, less
   * what the tab bar covers; the layout's on a page with no such bars.
   */
  clearIn: (nodes: Node[]) => Clearance
  find: (text: string, last?: boolean) => Promise<Node | undefined>
  /** Opens `route` (`/teams/x?tab=stats`) and waits for `text`. */
  open: (route: string, text: string) => Promise<void>
  /**
   * Scrolls the page until `text` is on screen: down, then back up, or in
   * Safari, whose hierarchy holds the whole page, straight to it, with
   * `room` beside it.
   */
  reach: (text: string, last?: boolean, room?: Room) => Promise<Node>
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
  /** Scrolls `text` clear of the bars, waits until it rests, and taps it. */
  tapClear: (text: string, last?: boolean) => Promise<void>
}

export interface StatsPhoneLayout {
  /**
   * What counts as on the page where no bar is measured: in the app all but
   * the tab bar's place, and in Safari a page with no tab bar.
   */
  clear: (native: boolean) => Clearance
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
  const clear = layout.clear(native)
  const clearIn = (all: Node[]): Clearance =>
    (native ? clearOfTabBar : clearOfBars)(all, screen, clear)
  const find = async (
    text: string,
    last = false
  ): Promise<Node | undefined> => {
    const all = await nodes()
    return findText(all, text, screen, clearIn(all), last)
  }
  const page = async (down: boolean): Promise<void> => {
    await m.swipe(downPage(screen, down, layout.scrollX(screen)))
  }
  const phone: StatsPhone = {
    m,
    native,
    screen,
    nodes,
    clearIn,
    find,
    open: async (route, text) => {
      if (appId != null) await openInApp(m, appId, appLink(route))
      else await m.openLink({ link: origin + route, browser: true })
      await m.assertVisible({ text, timeout: 20000 })
    },
    reach: async (text, last = false, room = {}) => {
      if (!native) {
        const scrollX = layout.scrollX(screen)
        for (let i = 0; i < 16; i++) {
          const all = await nodes()
          const bars = clearIn(all)
          const roomy = withRoom(bars, room)
          const node = findText(all, text, screen, roomy, last)
          if (node != null) return node
          const there = all.filter(n => n.bounds != null && reads(n, text))
          const target = last ? there.at(-1) : there[0]
          if (target == null) await page(true)
          else
            await m.swipe(towardMiddle(target.bounds!, screen, bars, scrollX))
        }
        expect.fail(`Could not scroll to ${text}`)
      }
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
      // The table's head, a row or two above, must be clear of the bars too.
      const row = await phone.reach(name, lastRow, { above: 72 })
      const y = row.bounds!.y + row.bounds!.height / 2
      const reached = await phone.swipeRowUntil(y, last, { last: lastRow })
      return { reached, held: heldLeft(await find(name, lastRow), screen) }
    },
    tap: async node => {
      await m.tapOn({ point: centreOf(node) })
      await sleep(300)
    },
    tapClear: async (text, last = false) => {
      for (let i = 0; i < 5; i++) {
        const { bounds } = await phone.reach(text, last)
        await sleep(500)
        const rested = await find(text, last)
        if (rested?.bounds?.y === bounds!.y) {
          await phone.tap(rested)
          return
        }
      }
      expect.fail(`${text} did not come to rest clear of the bars`)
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
