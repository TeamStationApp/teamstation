import { randomBytes } from 'node:crypto'

import { expect } from 'chai'

import { launchAppFresh } from '../../core/cloudPhone'
import type { FixtureManifest } from '../../core/fixtures'
import { eventually } from '../../core/readback'
import type { HarnessContext, WebSession } from '../../core/spec'
import { appLink, openInApp, pointAtStack } from '../app/pointAtStack'
import { type apiAs, tapAboveTabBar } from '../platform/existingPlayerNative'

/**
 * The Game Rules specs' screens (`app-shell/settings/game-rules` and its
 * narrow-screen spec): one person's page on the surface the scenario runs
 * on, and the season of Spring and Fall they set up through the API.
 */

export type Api = Awaited<ReturnType<typeof apiAs>>

/** One person's screen, on the surface the scenario runs on. */
export interface RulesPage {
  m: any
  /** The browser page, on the web. */
  web?: WebSession
  /** Opens `path` on the stack and waits for `text`. */
  open: (path: string, text: string) => Promise<void>
  /** Waits for `text` on the screen. */
  shows: (text: string) => Promise<void>
  /** `text` is nowhere on the screen. */
  absent: (text: string) => Promise<void>
  /**
   * Taps the control `label` names: exactly, or a row reading `label, …`,
   * clear of the floating tab bar.
   */
  tap: (label: string) => Promise<void>
  /** Opens the rule sections `titles` name, which start closed. */
  expand: (...titles: string[]) => Promise<void>
  /** Picks `option` from the choice row `row`. */
  choose: (row: string, option: string) => Promise<void>
  /** What a rule's row and meta read, by its switch. */
  rule: (key: string) => Promise<string>
  /** Whether Save can be pressed. */
  saveEnabled: () => Promise<boolean>
  /** Writes a proving frame. */
  frame: (file: string) => Promise<void>
}

const app = (ctx: HarnessContext): boolean =>
  ctx.surface === 'ios-app' || ctx.surface === 'android-app'

interface Flat {
  text?: string
  accessibilityText?: string
  id?: string
  bounds?: { x: number; y: number; width: number; height: number }
  children?: Flat[]
}
const flat = (node: Flat): Flat[] => [
  node,
  ...(node.children ?? []).flatMap(flat)
]
const words = (node: Flat): string =>
  flat(node)
    .map(one => one.text ?? one.accessibilityText ?? '')
    .filter(text => text !== '')
    .join(' ')

/**
 * How many drags a native search makes, down and then back up: Game Rules
 * fully open is about eight phone screens, and each drag moves about 0.4 of
 * one.
 */
const NATIVE_DRAGS = 40

/**
 * The screen's own size: the root's bounds (the app, 393×852 on a test
 * iPhone). The tallest node is not the screen once a section is open: it
 * is the scroll content (3291 pt in a device run), and a pill
 * on screen then counted as under the header.
 */
const screen = (root: Flat): { width: number; height: number } => {
  if ((root.bounds?.width ?? 0) > 0 && (root.bounds?.height ?? 0) > 0)
    return { width: root.bounds!.width, height: root.bounds!.height }
  const nodes = flat(root)
  return {
    width: Math.max(0, ...nodes.map(node => node.bounds?.width ?? 0)),
    height: Math.max(0, ...nodes.map(node => node.bounds?.height ?? 0))
  }
}

const escaped = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** A browser page, or the app on a phone, signed in as `role`. */
export async function rulesPage(
  ctx: HarnessContext,
  role: string,
  size = { width: 1280, height: 800 },
  fresh = false
): Promise<RulesPage> {
  const origin = ctx.stack.origin.replace(/\/+$/, '')
  let m: any
  let web: WebSession | undefined
  let open: (path: string) => Promise<void>
  if (app(ctx)) {
    const appId = ctx.app('teamstation-ios')
    m = await ctx.attach('phone', { appId })
    if (fresh) {
      // A second person on the same phone: the app fresh, on this stack.
      await launchAppFresh(m, { appId })
      await pointAtStack(m, origin, appId)
    }
    open = async path => {
      await openInApp(m, appId, appLink(path))
    }
    await ctx.signIn(role, m)
  } else {
    web = await ctx.browser(size)
    m = web.m
    open = async path => {
      await m.openLink({ link: origin + path })
    }
    await open('/')
    await ctx.signIn(role, m)
  }
  // Read through Mason's page reader, which any Mason browser serves, a mesh
  // browser among them: a puppeteer page is the CDP path's alone.
  const page = web?.web
  /**
   * Scrolls the app until `element` (a whole-text pattern, or an id) is on
   * screen, below the header, by slow drags of about 0.4 of a screen read
   * one at a time. A node the hierarchy already holds off screen sets the
   * way; otherwise it searches down until the page stops moving, then up
   * (Rule set, after a step further down the page). `scrollUntilVisible`
   * gave up 1.6 screens short of a section's pill below an opened one
   * (Show Baserunning, in a device run on a 393×852 iPhone), and is
   * only the last word here.
   */
  const seek = async (
    element: { text?: string; id?: string },
    timeout: number
  ): Promise<void> => {
    const pattern =
      element.text == null ? null : new RegExp(`^(?:${element.text})$`, 's')
    const matches = (node: Flat): boolean =>
      element.id != null
        ? node.id === element.id
        : [node.text, node.accessibilityText].some(
            said => said != null && pattern!.test(said)
          )
    let way: 'down' | 'up' = 'down'
    let last = ''
    for (let drag = 0; drag < NATIVE_DRAGS; drag++) {
      const root = (await m.hierarchy()) as Flat
      const nodes = flat(root)
      const { width, height } = screen(root)
      const found = nodes.find(
        node => (node.bounds?.height ?? 0) > 0 && matches(node)
      )?.bounds
      if (found != null) {
        if (found.y >= height * 0.12 && found.y + found.height <= height) return
        way = found.y < height * 0.12 ? 'up' : 'down'
      } else {
        const seen = nodes
          .map(node => `${node.text ?? ''}@${node.bounds?.y ?? ''}`)
          .join('|')
        if (seen === last) {
          // The page did not move: its end, that way.
          if (way === 'up') break
          way = 'up'
        }
        last = seen
      }
      const x = Math.round(width / 2)
      const [from, to] = way === 'down' ? [0.65, 0.25] : [0.3, 0.7]
      await m.swipe({
        startX: x,
        startY: Math.round(height * from),
        endX: x,
        endY: Math.round(height * to),
        duration: 800
      })
      await m.waitForAnimationToEnd().catch(() => undefined)
    }
    await m.scrollUntilVisible({ element, direction: 'UP', timeout })
  }
  const shows = async (text: string): Promise<void> => {
    if (page == null) {
      await seek({ text: `.*${escaped(text)}.*` }, 30000)
      return
    }
    await page
      .waitFor(
        (wanted: string) => document.body.innerText.includes(wanted),
        { timeout: 30000 },
        text
      )
      .catch(async (error: unknown) => {
        console.error(
          'Missing text',
          text,
          await page.evaluate(() => document.body.innerText)
        )
        expect.fail(`The page never showed "${text}": ${String(error)}`)
      })
  }
  const tap = async (label: string, inSheet = false): Promise<void> => {
    // Anchored: the device driver may match a label inside a longer text,
    // and Rule set and iPride would then hit the inherited summary card
    // ("Rule set version …", "iPride · Division A").
    const text = `^${escaped(label)}(, .*)?$`
    if (page == null && inSheet) {
      // A choice sheet's option: the sheet covers the tab bar, and a drag
      // would close it.
      await m.tapOn({ text, timeout: 20000 })
    } else if (page == null) {
      await seek({ text }, 20000)
      // scrollUntilVisible can stop with the control under the floating tab
      // bar, and a tap there opens the bar's tab (Chats, season-pairs in a
      // device run on an iPhone): drag it clear first, from above the bar.
      await tapAboveTabBar(m, text)
    } else {
      const quoted = JSON.stringify(label)
      const prefix = JSON.stringify(`${label}, `)
      const selector = `[aria-label=${quoted}], [aria-label^=${prefix}]`
      // The middle of the page, clear of the header and the tab bar. No
      // optional chaining in the page: sucrase's helper is not there.
      const named = await page.evaluate((css: string) => {
        const node = document.querySelector(css)
        if (node === null) return false
        node.scrollIntoView({ block: 'center' })
        return true
      }, selector)
      if (named) await m.tapOn({ css: selector, timeout: 20000 })
      else await m.tapOn({ text: label, role: 'button', timeout: 20000 })
    }
    await m.waitForAnimationToEnd().catch(() => undefined)
  }
  const rule = async (key: string): Promise<string> => {
    const id = `game-rule-${key}`
    if (page != null)
      return await page.evaluate((css: string) => {
        const node = document.querySelector<HTMLElement>(css)
        return node == null ? '' : node.innerText
      }, `[data-testid="${id}"]`)
    await seek({ id }, 20000)
    const nodes = flat((await m.hierarchy()) as Flat)
    const node = nodes.find(one => one.id === id)
    if (node == null) return ''
    const own = words(node)
    if (own !== '' || node.bounds == null) return own
    // iOS lists a row's texts beside its view, not under it: read the texts
    // of the row's container whose centres fall inside the row.
    const box = node.bounds
    const parent = nodes.find(one => one.children?.includes(node) === true)
    return flat(parent ?? node)
      .filter(one => one !== node && one.bounds != null)
      .filter(one => {
        const x = one.bounds!.x + one.bounds!.width / 2
        const y = one.bounds!.y + one.bounds!.height / 2
        return (
          x >= box.x &&
          x <= box.x + box.width &&
          y >= box.y &&
          y <= box.y + box.height
        )
      })
      .map(one => one.text ?? one.accessibilityText ?? '')
      .filter(text => text !== '')
      .join(' ')
  }
  return {
    m,
    web,
    open: async (path, text) => {
      await open(path)
      await shows(text)
    },
    shows,
    absent: async text => {
      if (page != null) {
        expect(
          await page.evaluate(() => document.body.innerText),
          text
        ).not.includes(text)
        return
      }
      expect(words((await m.hierarchy()) as Flat), text).not.includes(text)
    },
    tap: async label => {
      await tap(label)
    },
    expand: async (...titles) => {
      for (const title of titles) await tap(`Show ${title}`)
    },
    choose: async (row, option) => {
      await tap(row)
      await tap(option, true)
    },
    rule,
    saveEnabled: async () => {
      if (page == null) return true
      return await page.evaluate(() => {
        const save = [
          ...document.querySelectorAll<HTMLElement>('[role="button"]')
        ].find(node => node.textContent === 'Save')
        return save != null && save.getAttribute('aria-disabled') !== 'true'
      })
    },
    frame: async file => {
      await m.waitForAnimationToEnd().catch(() => undefined)
      await m.takeScreenshot(ctx.artifact(file))
    }
  }
}

export interface Stored {
  gameRules?: { preset?: string; overrides?: Record<string, unknown> } | null
  resolvedGameRules?: { summary: string }
  divisionPairs?: unknown[] | null
}

/** Reads a level back as `api`'s account until `check` holds. */
export async function readBack(
  api: Api,
  path: string,
  check: (stored: Stored) => void
): Promise<void> {
  await eventually(async () => {
    check((await api(path)) as Stored)
  }, 15000)
}

/** A season of Spring and Fall, made through the API. */
export async function seasonOfBoth(
  api: Api,
  world: FixtureManifest
): Promise<string> {
  const season = (await api('/seasons', {
    method: 'POST',
    body: {
      leagueId: world.ids.league,
      name: 'Spring 2027',
      startsOn: '2027-03-01',
      endsOn: '2027-05-31',
      timezone: 'UTC',
      idempotencyKey: randomBytes(12).toString('hex')
    }
  })) as { id: string }
  for (const id of [world.ids.spring, world.ids.fall])
    await api(`/groups/division/${id}`, {
      method: 'PUT',
      body: { seasonId: season.id }
    })
  return season.id
}
