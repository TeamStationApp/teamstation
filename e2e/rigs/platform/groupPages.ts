import { expect } from 'chai'

import { BlockedError } from '../../core/result'
import type { HarnessContext, StackControl, WebSession } from '../../core/spec'
import type { GoldenOptions } from '../../core/visual'
import type { Web } from '../../core/webReads'
import { scriptLiteral } from '../pageScript'

/**
 * What the group hierarchy's web specs share: an iPhone-sized touch page on
 * the stack, signed in as a world's role, and the page reads both specs
 * make. The page is read through the session's `web`, never acted on: every
 * tap, scroll and resize goes through a Mason step or the session. A function
 * sent to the page closes over nothing and uses no `?.` or `??`.
 */

/** An iPhone's window, as the legacy passes drove it. */
export const PHONE = { width: 402, height: 874 }

/**
 * A touch page of `size`, signed in as `role` of the world seeded last.
 * `timeZone` is the zone the page draws its hours in; without one it is the
 * browser's own, which on a shared browser is its machine's.
 */
export async function signedInPage(
  ctx: HarnessContext,
  role: string,
  size = PHONE,
  options: { timeZone?: string } = {}
): Promise<WebSession> {
  const web = await ctx.browser(size, {
    touch: size,
    ...(options.timeZone == null ? {} : { timeZone: options.timeZone })
  })
  await web.m.openLink({ link: `${ctx.stack.origin}/sign-in` })
  await ctx.signIn(role, web.m)
  return web
}

/** Opens `path` on the stack and waits for `text` on it. */
export async function open(
  ctx: HarnessContext,
  web: Web,
  path: string,
  text: string
): Promise<void> {
  await web.m.openLink({ link: `${ctx.stack.origin}${path}` })
  await contains(web, text)
}

/**
 * Waits for `text` on the page as shown: `innerText`, so a hidden tab pane
 * or a scene behind the top one does not count.
 */
export async function contains(web: Web, text: string): Promise<void> {
  await web.web.waitFor(
    (wanted: string) => document.body.innerText.includes(wanted),
    { timeout: 30000 },
    text
  )
}

/** Fails when `text` is anywhere in the page. */
export async function absent(web: Web, text: string): Promise<void> {
  const body = await web.web.evaluate(() => String(document.body.textContent))
  expect(body, `"${text}" is not on the page`).not.includes(text)
}

/** Brings the first leaf reading exactly `text` to the middle of its scroller. */
export async function scrollTo(web: Web, text: string): Promise<void> {
  await web.m.evalBrowserScript({
    script: `const leaf = Array.from(document.querySelectorAll('body *')).find(
      node => node.children.length === 0 && node.textContent === ${scriptLiteral(text)})
    if (leaf !== undefined) leaf.scrollIntoView({ block: 'center' })`
  })
}

/** The attribute `stableGolden` marks what differs from seed to seed with. */
export const VOLATILE = 'data-e2e-volatile'

/**
 * The tile the app draws a picture's initials on (`Emblem`, test id
 * `emblem`), tinted from its group's or person's id.
 */
const INITIALS_TILE = '[data-testid="emblem"]'

/**
 * A golden for the screen as it is now, with what differs between two seeds
 * of the same world masked: every name and every field's value carrying the
 * world's nonce, and every initials tile, whose tint is drawn from its id.
 * Only a tile's letters mark it: a count, a jersey number or a position code
 * elsewhere, as short as initials, is compared, and so is the row it is in.
 * They are marked with an attribute, which draws nothing, so one CSS mask
 * finds them all. `also` names more of what varies, as CSS selectors each
 * of whose drawn matches is masked: rows whose order follows their ids.
 * `texts` are patterns for leaf texts that follow the clock the world was
 * seeded at, such as an event's day and time. With `cutLines`, a line of text
 * wider than the box that cuts it has that box masked whole, in place of the
 * line: such a line (a person's affiliations) pans through its box, and a
 * golden would catch it part way.
 */
export async function stableGolden(
  web: Web,
  nonce: string,
  also: string[] = [],
  texts: RegExp[] = [],
  options: { cutLines?: boolean } = {}
): Promise<GoldenOptions> {
  const patterns = scriptLiteral(texts.map(text => [text.source, text.flags]))
  await web.m.evalBrowserScript({
    // A block, so a second run on the same page declares its names afresh.
    // Marks from an earlier checkpoint are cleared, and only what is drawn
    // in the viewport is marked: a mask must find each mark it is given,
    // and a screen the app keeps mounted under this one draws nothing.
    script: `{ const patterns = ${patterns}.map(([source, flags]) => new RegExp(source, flags))
    const tiles = ${scriptLiteral(INITIALS_TILE)}
    for (const old of document.querySelectorAll('[${VOLATILE}]'))
      old.removeAttribute('${VOLATILE}')
    const mark = node => {
      const box = node.getBoundingClientRect()
      const drawn = box.width > 0 && box.height > 0 &&
        box.bottom > 0 && box.right > 0 &&
        box.top < innerHeight && box.left < innerWidth &&
        (typeof node.checkVisibility !== 'function' ||
          node.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
      if (drawn) node.setAttribute('${VOLATILE}', '')
    }
    // The nearest box that clips a line, when the line is wider than it.
    const cutter = line => {
      for (let box = line.parentElement; box !== null; box = box.parentElement) {
        if (!/hidden|clip|auto|scroll/.test(getComputedStyle(box).overflow)) continue
        const room = box.getBoundingClientRect().width
        return line.getBoundingClientRect().width > room + 1 ? box : null
      }
      return null
    }
    for (const node of document.querySelectorAll('body *')) {
      if ('value' in node && String(node.value).includes(${scriptLiteral(nonce)})) {
        mark(node)
        continue
      }
      if (node.children.length !== 0) continue
      const text = String(node.textContent)
      const cut = ${options.cutLines === true} && text !== '' ? cutter(node) : null
      if (cut !== null) {
        mark(cut)
        continue
      }
      if (text.includes(${scriptLiteral(nonce)})) mark(node)
      else if (patterns.some(pattern => pattern.test(text))) mark(node)
      else if (/^[\\p{Lu}\\p{N}]{1,2}$/u.test(text)) {
        const tile = node.closest(tiles)
        if (tile !== null) mark(tile)
      }
    } }`
  })
  return {
    mask: [`[${VOLATILE}]`, ...also].map(css => ({ css, every: true }))
  }
}

/** The id of the box `maskGlow` lays over the header's near corner. */
export const GLOW = 'e2e-glass-glow-mask'

/**
 * Lays a transparent, untappable box over the near corner of a phone's glass
 * header and tab strip, and returns the selector that masks it. A tile
 * scrolled under that glass shines through it, blurred, in its own tint,
 * which follows its id: a glow about 110 px wide outside the tile's mask. The
 * box draws nothing, and the rest of the strip is compared as it is.
 */
export async function maskGlow(web: Web): Promise<string> {
  await web.m.evalBrowserScript({
    script: `{ const cover = document.createElement('div')
      cover.id = ${scriptLiteral(GLOW)}
      cover.style.cssText = 'position:fixed;left:0;top:0;width:130px;height:104px;' +
        'pointer-events:none;z-index:2147483647'
      document.body.appendChild(cover) }
      return true`
  })
  return `#${GLOW}`
}

/** The stack's own database, for setup a scenario makes beside its world. */
export function control(ctx: HarnessContext): StackControl {
  const found = ctx.stack.control
  if (found == null)
    throw new BlockedError('this stack has no control routes to set up with')
  return found
}

/** A group's detail as the signed-in reader's API answers it. */
export async function readGroup<T>(web: Web, path: string): Promise<T> {
  const answer = await web.web.evaluate(async (where: string) => {
    const response = await fetch(where, { credentials: 'include' })
    return { status: response.status, body: await response.text() }
  }, `/api/v1${path}`)
  expect(answer.status, `GET ${path}: ${answer.body}`).equals(200)
  return JSON.parse(answer.body) as T
}
