import { expect } from 'chai'

import { BlockedError } from '../../core/result'
import type { HarnessContext, WebSession } from '../../core/spec'
import { scriptLiteral } from '../pageScript'
import { withReader } from '../readerSession'
import type { HeroCard, PillFit, RowMeasurement } from './gameHeroLogic'

/**
 * Drives the game page's hero in a browser for the `game-hero` specs: a
 * window signed in as one of a world's people, and the page measured in
 * place. Every measurement is a read of the page; what it must be is
 * `gameHeroLogic.ts`'s to say.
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
  const session = withReader(
    await ctx.browser(window.size, {
      timeZone: 'UTC',
      ...emulation,
      ...(window.touch ? { touch: window.size } : {})
    })
  )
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

/** The topmost scene's copy of `selector`, where the stack keeps covered scenes. */
function topmost(selector: string): string {
  return `(document.querySelector('[data-scene-role="top"] ${selector}') || document.querySelector('${selector}'))`
}

/**
 * The hero's action row: where it starts, its width, padding and gap,
 * every child's top and width, and each button's label, place, width,
 * label width, pill padding and colour. Null while the page has no row
 * (nobody may act on the game).
 */
export async function measureRow(
  page: WebSession['page']
): Promise<RowMeasurement | null> {
  return (await page.evaluate(`(() => {
    const row = ${topmost('[data-testid="game-hero-actions"]')};
    if (row === null) return null;
    const style = getComputedStyle(row);
    const slots = Array.from(row.children).map(child => {
      const box = child.getBoundingClientRect();
      return { top: box.top, width: box.width };
    });
    const buttons = Array.from(row.querySelectorAll('[role="button"]')).map(button => {
      const shell = button.firstElementChild;
      const text = shell === null ? null : shell.firstElementChild;
      let textWidth = 0;
      if (text !== null) {
        const range = document.createRange();
        range.selectNodeContents(text);
        textWidth = range.getBoundingClientRect().width;
      }
      const shellStyle = shell === null ? null : getComputedStyle(shell);
      const box = button.getBoundingClientRect();
      return {
        label: button.getAttribute('aria-label') || '',
        left: box.left,
        top: box.top,
        width: box.width,
        textWidth,
        padding: shellStyle === null ? 0 : parseFloat(shellStyle.paddingLeft),
        color: shellStyle === null ? '' : shellStyle.backgroundColor
      };
    });
    const rowBox = row.getBoundingClientRect();
    return {
      width: innerWidth,
      left: rowBox.left,
      rowWidth: rowBox.width,
      padding: parseFloat(style.paddingLeft),
      gap: parseFloat(style.columnGap) || parseFloat(style.gap) || 0,
      slots,
      buttons
    };
  })()`)) as RowMeasurement | null
}

/**
 * Each of `labels`' action pills the page has: where it is, what it reads,
 * its pill's height and padding, and its label's width in its own font.
 */
export async function measurePills(
  page: WebSession['page'],
  labels: readonly string[]
): Promise<{ innerWidth: number; pills: PillFit[] }> {
  return (await page.evaluate(`(() => {
    const row = ${topmost('[data-testid="game-hero-actions"]')};
    const pills = [];
    for (const name of ${scriptLiteral(labels)}) {
      const button = row === null ? null : row.querySelector('[role="button"][aria-label="' + name + '"]');
      if (button === null) continue;
      const shell = button.firstElementChild;
      const label = shell === null ? null : shell.firstElementChild;
      if (shell === null || label === null) continue;
      const box = button.getBoundingClientRect();
      const shellBox = shell.getBoundingClientRect();
      const shellStyle = getComputedStyle(shell);
      const context = document.createElement('canvas').getContext('2d');
      context.font = getComputedStyle(label).font;
      pills.push({
        label: String(label.textContent),
        name,
        left: box.left,
        right: box.right,
        height: box.height,
        shellHeight: shellBox.height,
        padding: parseFloat(shellStyle.paddingLeft),
        contentWidth: shellBox.width - parseFloat(shellStyle.paddingLeft) - parseFloat(shellStyle.paddingRight),
        textWidth: context.measureText(String(label.textContent)).width
      });
    }
    return { innerWidth, pills };
  })()`)) as { innerWidth: number; pills: PillFit[] }
}

/** The hero card, its box, everything it says, and each run of text in it. */
export async function readHeroCard(
  page: WebSession['page']
): Promise<HeroCard | null> {
  return (await page.evaluate(`(() => {
    const card = ${topmost('[data-testid="event-hero"]')};
    if (card === null) return null;
    const box = card.getBoundingClientRect();
    const texts = Array.from(card.querySelectorAll('div'))
      .filter(node => node.children.length === 0 && node.textContent !== null && node.textContent !== '')
      .map(node => {
        const rect = node.getBoundingClientRect();
        return { text: String(node.textContent), x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom };
      });
    return {
      box: { x: box.x, y: box.y, width: box.width, height: box.height },
      all: card.innerText,
      texts
    };
  })()`)) as HeroCard | null
}

/** The game's section pills (Info, Box score, Videos), with where each is. */
export async function sectionPills(
  page: WebSession['page']
): Promise<Array<{ label: string; left: number; top: number }>> {
  return (await page.evaluate(`(() => {
    const list = ${topmost('[aria-label="Game sections"]')};
    if (list === null) return [];
    return Array.from(list.querySelectorAll('[role="tab"], [role="button"]')).map(node => {
      const box = node.getBoundingClientRect();
      return { label: node.getAttribute('aria-label') || String(node.textContent), left: box.left, top: box.top };
    });
  })()`)) as Array<{ label: string; left: number; top: number }>
}

/** The top of the hero's `label` action, or undefined without one. */
export async function actionTop(
  page: WebSession['page'],
  label: string
): Promise<number | undefined> {
  return (await page.evaluate(`(() => {
    const row = ${topmost('[data-testid="game-hero-actions"]')};
    const button = row === null ? null : row.querySelector('[role="button"][aria-label="${label}"]');
    return button === null ? undefined : button.getBoundingClientRect().top;
  })()`)) as number | undefined
}

/** What the page shows, as a person reads it. */
export async function shownText(page: WebSession['page']): Promise<string> {
  return (await page.evaluate('document.body.innerText')) as string
}

/** Waits until the page shows `text`. */
export async function waitForText(
  page: WebSession['page'],
  text: string,
  timeout = 20000
): Promise<void> {
  await page.waitForFunction(
    `document.body.innerText.includes(${scriptLiteral(text)})`,
    { timeout }
  )
}

/** Waits until the page's address satisfies `test`. */
export async function waitForPath(
  page: WebSession['page'],
  test: (path: string) => boolean,
  what: string,
  timeout = 20000
): Promise<void> {
  const end = Date.now() + timeout
  for (;;) {
    if (test(new URL(page.url()).pathname)) return
    if (Date.now() > end)
      expect.fail(`Timed out waiting for ${what}; at ${page.url()}`)
    await new Promise(resolve => setTimeout(resolve, 200))
  }
}
