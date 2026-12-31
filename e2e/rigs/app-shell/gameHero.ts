/* eslint-disable @typescript-eslint/prefer-nullish-coalescing, @typescript-eslint/strict-boolean-expressions -- Serialized browser callbacks cannot capture Sucrase's generated helper functions. */
import { expect } from 'chai'

import { BlockedError } from '../../core/result'
import type { HarnessContext, WebSession } from '../../core/spec'
import type { Web } from '../../core/webReads'
import type { HeroCard, PillFit, RowMeasurement } from './gameHeroLogic'

/**
 * Drives the game page's hero in a browser for the `game-hero` specs: a
 * window signed in as one of a world's people, and the page measured in
 * place. Every measurement is one read of the page through the session's
 * `web`, by a function that closes over nothing; what it must be is
 * `gameHeroLogic.ts`'s to say. Where the stack keeps covered scenes, the
 * topmost scene's copy of an element is the one measured.
 */

/** A window the hero is read in: a desktop, or a phone with touch. */
export interface HeroWindow {
  name: string
  size: { width: number; height: number }
  touch: boolean
}

export const DESKTOP: HeroWindow = {
  name: 'desktop',
  size: { width: 1440, height: 900 },
  touch: false
}
export const PHONE: HeroWindow = {
  name: 'phone',
  size: { width: 393, height: 852 },
  touch: true
}
/** The two windows each hero check runs in. */
export const WINDOWS = [DESKTOP, PHONE]

/** The stack's web origin, without a trailing slash. */
export const originOf = (ctx: HarnessContext): string =>
  ctx.stack.origin.replace(/\/+$/, '')

/**
 * Clears the stack's sign-in limits: these specs sign several people in
 * one after another from one address.
 */
export async function clearSignInLimits(ctx: HarnessContext): Promise<void> {
  const control = ctx.stack.control
  if (control == null) {
    throw new BlockedError('this stack has no rateLimits control')
  }
  await control.rateLimits({
    clear: ['password', 'passwordParameters', 'emailCode']
  })
}

/**
 * A browser window of `window`'s size, in UTC so a date reads the same
 * everywhere, signed in as `role` of the world seeded last through the
 * real password form; or signed out, for `role` undefined. A spec that reads
 * no date passes `timeZone: undefined`, for a browser that cannot be set to one.
 */
export async function windowAs(
  ctx: HarnessContext,
  role: string | undefined,
  window: HeroWindow,
  emulation: {
    h264?: boolean
    observeNetwork?: boolean
    timeZone?: string
  } = {}
): Promise<WebSession> {
  const session = await ctx.browser(window.size, {
    timeZone: 'UTC',
    ...emulation,
    ...(window.touch ? { touch: window.size } : {})
  })
  try {
    await session.m.openLink({ link: `${originOf(ctx)}/` })
    if (role != null) {
      await clearSignInLimits(ctx)
      await ctx.signIn(role, session.m)
    }
    return session
  } catch (error) {
    await session.close()
    throw error
  }
}

const ACTIONS = '[data-testid="game-hero-actions"]'
const HERO = '[data-testid="event-hero"]'
const SECTIONS = '[aria-label="Game sections"]'

/**
 * The hero's action row: where it starts, its width, padding and gap,
 * every child's top and width, and each button's label, place, width,
 * label width, pill padding and colour. Null while the page has no row
 * (nobody may act on the game).
 */
export async function measureRow(web: Web): Promise<RowMeasurement | null> {
  return await web.web.evaluate((css: string) => {
    const row =
      document.querySelector(`[data-scene-role="top"] ${css}`) ||
      document.querySelector(css)
    if (row === null) return null
    const style = getComputedStyle(row)
    const slots = Array.from(row.children).map(child => {
      const box = child.getBoundingClientRect()
      return { top: box.top, width: box.width }
    })
    const buttons = Array.from(row.querySelectorAll('[role="button"]')).map(
      button => {
        const shell = button.firstElementChild
        const text = shell === null ? null : shell.firstElementChild
        let textWidth = 0
        if (text !== null) {
          const range = document.createRange()
          range.selectNodeContents(text)
          textWidth = range.getBoundingClientRect().width
        }
        const shellStyle = shell === null ? null : getComputedStyle(shell)
        const box = button.getBoundingClientRect()
        return {
          label: button.getAttribute('aria-label') || '',
          left: box.left,
          top: box.top,
          width: box.width,
          textWidth,
          padding: shellStyle === null ? 0 : parseFloat(shellStyle.paddingLeft),
          color: shellStyle === null ? '' : shellStyle.backgroundColor
        }
      }
    )
    const rowBox = row.getBoundingClientRect()
    return {
      width: innerWidth,
      left: rowBox.left,
      rowWidth: rowBox.width,
      padding: parseFloat(style.paddingLeft),
      gap: parseFloat(style.columnGap) || parseFloat(style.gap) || 0,
      slots,
      buttons
    }
  }, ACTIONS)
}

/**
 * Each of `labels`' action pills the page has: where it is, what it reads,
 * its pill's height and padding, and its label's width in its own font.
 */
export async function measurePills(
  web: Web,
  labels: readonly string[]
): Promise<{ innerWidth: number; pills: PillFit[] }> {
  return await web.web.evaluate(
    (css: string, names: readonly string[]) => {
      const row =
        document.querySelector(`[data-scene-role="top"] ${css}`) ||
        document.querySelector(css)
      const buttons =
        row === null ? [] : Array.from(row.querySelectorAll('[role="button"]'))
      const pills = []
      for (const name of names) {
        const button = buttons.find(
          node => node.getAttribute('aria-label') === name
        )
        if (button === undefined) continue
        const shell = button.firstElementChild
        const label = shell === null ? null : shell.firstElementChild
        if (shell === null || label === null) continue
        const box = button.getBoundingClientRect()
        const shellBox = shell.getBoundingClientRect()
        const shellStyle = getComputedStyle(shell)
        const context = document.createElement('canvas').getContext('2d')!
        context.font = getComputedStyle(label).font
        pills.push({
          label: String(label.textContent),
          name,
          left: box.left,
          right: box.right,
          height: box.height,
          shellHeight: shellBox.height,
          padding: parseFloat(shellStyle.paddingLeft),
          contentWidth:
            shellBox.width -
            parseFloat(shellStyle.paddingLeft) -
            parseFloat(shellStyle.paddingRight),
          textWidth: context.measureText(String(label.textContent)).width
        })
      }
      return { innerWidth, pills }
    },
    ACTIONS,
    labels
  )
}

/** The hero card, its box, everything it says, and each run of text in it. */
export async function readHeroCard(web: Web): Promise<HeroCard | null> {
  return await web.web.evaluate((css: string) => {
    const card =
      document.querySelector<HTMLElement>(`[data-scene-role="top"] ${css}`) ||
      document.querySelector<HTMLElement>(css)
    if (card === null) return null
    const box = card.getBoundingClientRect()
    const texts = Array.from(card.querySelectorAll('div'))
      .filter(
        node =>
          node.children.length === 0 &&
          node.textContent !== null &&
          node.textContent !== ''
      )
      .map(node => {
        const rect = node.getBoundingClientRect()
        return {
          text: String(node.textContent).trim(),
          x: rect.x,
          y: rect.y,
          right: rect.right,
          bottom: rect.bottom
        }
      })
    return {
      box: { x: box.x, y: box.y, width: box.width, height: box.height },
      all: card.innerText,
      texts
    }
  }, HERO)
}

/** The game's section pills (Info, Box score, Videos), with where each is. */
export async function sectionPills(
  web: Web
): Promise<Array<{ label: string; left: number; top: number }>> {
  return await web.web.evaluate((css: string) => {
    const list =
      document.querySelector(`[data-scene-role="top"] ${css}`) ||
      document.querySelector(css)
    if (list === null) return []
    return Array.from(
      list.querySelectorAll('[role="tab"], [role="button"]')
    ).map(node => {
      const box = node.getBoundingClientRect()
      return {
        label: node.getAttribute('aria-label') || String(node.textContent),
        left: box.left,
        top: box.top
      }
    })
  }, SECTIONS)
}

/** The top of the hero's `label` action, or undefined without one. */
export async function actionTop(
  web: Web,
  label: string
): Promise<number | undefined> {
  return await web.web.evaluate(
    (css: string, name: string) => {
      const row =
        document.querySelector(`[data-scene-role="top"] ${css}`) ||
        document.querySelector(css)
      const button =
        row === null
          ? undefined
          : Array.from(row.querySelectorAll('[role="button"]')).find(
              node => node.getAttribute('aria-label') === name
            )
      return button === undefined
        ? undefined
        : button.getBoundingClientRect().top
    },
    ACTIONS,
    label
  )
}

/** What the page shows, as a person reads it. */
export async function shownText(web: Web): Promise<string> {
  return await web.web.evaluate(() => document.body.innerText)
}

/** Waits until the page shows `text`. */
export async function waitForText(
  web: Web,
  text: string,
  timeout = 20000
): Promise<void> {
  await web.web.waitFor(
    (wanted: string) => document.body.innerText.includes(wanted),
    { timeout },
    text
  )
}

/**
 * Waits until the page's address satisfies `test`, reading it every 200 ms.
 * A read that throws, as one may while the page navigates, counts as not
 * yet; when the last one threw, the wait ends on its error.
 */
export async function waitForPath(
  web: Web,
  test: (path: string) => boolean,
  what: string,
  timeout = 20000
): Promise<void> {
  const end = Date.now() + timeout
  for (;;) {
    let url: string | undefined
    try {
      url = await web.web.url()
    } catch (error) {
      if (Date.now() > end) throw error
    }
    if (url !== undefined) {
      if (test(new URL(url).pathname)) return
      if (Date.now() > end)
        expect.fail(`Timed out waiting for ${what}; at ${url}`)
    }
    await new Promise(resolve => setTimeout(resolve, 200))
  }
}
