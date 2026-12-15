import { randomBytes } from 'node:crypto'

import { expect } from 'chai'

import { launchAppFresh } from '../../core/cloudPhone'
import type { FixtureManifest } from '../../core/fixtures'
import { eventually } from '../../core/readback'
import type { HarnessContext, WebSession } from '../../core/spec'
import { appLink, openInApp, pointAtStack } from '../app/pointAtStack'
import type { apiAs } from '../platform/existingPlayerNative'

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
  /** Taps the control `label` names: exactly, or a row reading `label, …`. */
  tap: (label: string) => Promise<void>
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
  const page = web?.page
  const shows = async (text: string): Promise<void> => {
    if (page == null) {
      await m.scrollUntilVisible({
        element: { text: `.*${escaped(text)}.*` },
        timeout: 30000
      })
      return
    }
    await page
      .waitForFunction(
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
  const tap = async (label: string): Promise<void> => {
    if (page == null) {
      await m.scrollUntilVisible({
        element: { text: `${escaped(label)}(, .*)?` },
        timeout: 20000
      })
      await m.tapOn({ text: `${escaped(label)}(, .*)?`, timeout: 20000 })
    } else {
      const quoted = JSON.stringify(label)
      const prefix = JSON.stringify(`${label}, `)
      const selector = `[aria-label=${quoted}], [aria-label^=${prefix}]`
      const named = await page.evaluate(
        (css: string) => document.querySelector(css) != null,
        selector
      )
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
    await m.scrollUntilVisible({ element: { id }, timeout: 20000 })
    const node = flat((await m.hierarchy()) as Flat).find(one => one.id === id)
    return node == null ? '' : words(node)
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
    tap,
    choose: async (row, option) => {
      await tap(row)
      await tap(option)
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
