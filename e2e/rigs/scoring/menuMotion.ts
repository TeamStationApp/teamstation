import type { Page } from '../../core/web'
import { scriptLiteral } from '../pageScript'

/**
 * A web scoring menu's panel grows in as it opens and shrinks out as it
 * closes (`MenuPanel`: a CSS transition of the look inside the panel, which
 * `getAnimations` lists). A spec that reads where a menu's rows are draws
 * them mid-growth unless it waits for the panel to stand; one that asks
 * whether a closed menu is gone finds it still shrinking unless it waits
 * for it to be taken off the page.
 */

/**
 * The page script that is true once the first match of `css` is on the
 * page and no animation on it, on anything it is drawn in, or on anything
 * drawn in it (a panel's look, which grows inside it), is still to play or
 * playing.
 */
export function menuStill(css: string): string {
  return `(() => {
  const node = document.querySelector(${scriptLiteral(css)})
  if (node == null) return false
  return document.getAnimations().every(motion => {
    const target = motion.effect == null ? null : motion.effect.target
    if (target == null || !(target.contains(node) || node.contains(target)))
      return true
    return !motion.pending && (motion.playState === 'finished' || motion.playState === 'idle')
  })
})()`
}

/** The page script that is true once nothing on the page matches `css`. */
export function menuRemoved(css: string): string {
  return `document.querySelector(${scriptLiteral(css)}) == null`
}

/** Waits until the first match of `css` stands, its panel grown in. */
export async function menuSettled(
  page: Pick<Page, 'waitForFunction'>,
  css: string,
  timeout = 15000
): Promise<void> {
  await page.waitForFunction(menuStill(css), { timeout })
}

/** Waits until a closed menu's `css` has shrunk out and left the page. */
export async function menuLeft(
  page: Pick<Page, 'waitForFunction'>,
  css: string,
  timeout = 15000
): Promise<void> {
  await page.waitForFunction(menuRemoved(css), { timeout })
}
