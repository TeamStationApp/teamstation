import { expect } from 'chai'

import { eventually } from '../../core/readback'
import type { HarnessContext, WebSession } from '../../core/spec'
import { scriptLiteral } from '../pageScript'
import type { Box } from './geometry'
import { byLabel, openPath, signedInBrowser, waitForText } from './nodeActivity'

/**
 * The People sections of a league, a division and a team, and a person's
 * Affiliations on Account: where they are, and what the page shows of them
 * that maestro-d cannot read (section counts, switches, boxes).
 */

export const DESKTOP = { width: 1280, height: 900 }

export const peoplePath = (
  kind: 'league' | 'division' | 'team',
  id: string
): string => `/groups/${kind}/${id}?tab=${kind === 'team' ? 'team' : 'people'}`

/** Opens a browser, signs `role` in, and opens `path`, waiting for `mark`. */
export async function signedInAt(
  ctx: HarnessContext,
  role: string,
  path: string,
  mark: string
): Promise<WebSession> {
  const web = await signedInBrowser(ctx, role, DESKTOP)
  await openPath(ctx, web, path)
  await waitForText(web, mark)
  return web
}

/** How many leaf elements read exactly `text`: a row of theirs, not a line naming them. */
export async function leafCount(
  web: WebSession,
  text: string
): Promise<number> {
  return await web.page.evaluate(
    (name: string) =>
      [...document.querySelectorAll('*')].filter(
        node => node.childElementCount === 0 && node.textContent === name
      ).length,
    text
  )
}

/** Whether an element labelled `label` is on the page. */
export async function hasLabel(
  web: WebSession,
  label: string
): Promise<boolean> {
  return await web.page.evaluate(
    (css: string) => document.querySelector(css) != null,
    byLabel(label)
  )
}

/** The count beside the section holding `css`, as its header shows it. */
export async function sectionCount(
  web: WebSession,
  css: string
): Promise<string | null> {
  return await web.page.evaluate((selector: string) => {
    const button = document.querySelector(selector)
    let section = button === null ? null : button.parentElement
    while (
      section !== null &&
      section.querySelector('[data-testid="settings-pill-count"]') === null
    )
      section = section.parentElement
    const count =
      section === null
        ? null
        : section.querySelector('[data-testid="settings-pill-count"]')
    return count === null ? null : count.textContent
  }, css)
}

/** The add pill labelled `label` and its section's count, as boxes. */
export async function pillAndCount(
  web: WebSession,
  label: string
): Promise<{ pill: Box; count: Box } | null> {
  return await web.page.evaluate((css: string) => {
    const button = document.querySelector(css)
    let row = button === null ? null : button.parentElement
    while (
      row !== null &&
      row.querySelector('[data-testid="settings-pill-count"]') === null
    )
      row = row.parentElement
    const count =
      row === null
        ? null
        : row.querySelector('[data-testid="settings-pill-count"]')
    if (button === null || count === null) return null
    const box = (node: Element): Box => {
      const rect = node.getBoundingClientRect()
      return {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height
      }
    }
    return { pill: box(button), count: box(count) }
  }, byLabel(label))
}

/** Add People's switches, in order: each one's label, and whether on and locked. */
export async function switchesOf(
  web: WebSession
): Promise<Array<{ label: string | null; on: boolean; locked: boolean }>> {
  return await web.page.evaluate(() =>
    [...document.querySelectorAll('[role="switch"]')].map(node => ({
      label: node.getAttribute('aria-label'),
      on:
        (node as HTMLInputElement).checked ||
        node.getAttribute('aria-checked') === 'true',
      locked:
        (node as HTMLInputElement).disabled ||
        node.getAttribute('aria-disabled') === 'true'
    }))
  )
}

/** What Account's Affiliations section says, once it is drawn. */
export async function affiliationsText(web: WebSession): Promise<string> {
  let text = ''
  await eventually(async () => {
    text = await web.page.evaluate(
      // No ?? or ?. in the page: sucrase turns them into helpers it lacks.
      () => {
        const list = document.querySelector(
          '[data-testid="account-affiliations"]'
        )
        return list === null ? '' : String(list.textContent)
      }
    )
    expect(text, 'the Affiliations list').not.equals('')
  }, 30_000)
  return text
}

/** Whether Affiliations sits below Account's Add email address. */
export async function affiliationsBelowAddEmail(
  web: WebSession
): Promise<boolean> {
  return await web.page.evaluate(() => {
    const add = [...document.querySelectorAll('[role="button"]')].find(
      node => node.textContent === 'Add email address'
    )
    const list = document.querySelector('[data-testid="account-affiliations"]')
    return (
      add !== undefined &&
      list !== null &&
      add.getBoundingClientRect().bottom <= list.getBoundingClientRect().top
    )
  })
}

/** The label of the Affiliations row that opens a player named `first…`. */
export async function playerRowLabel(
  web: WebSession,
  first: string
): Promise<string | null> {
  return await web.page.evaluate(
    // No ?? or ?. in the page: sucrase turns them into helpers it lacks.
    (css: string) => {
      const row = document.querySelector(css)
      return row === null ? null : row.getAttribute('aria-label')
    },
    `[data-testid="account-affiliations"] [aria-label^="Open ${first}"]`
  )
}

/** Scrolls the leaf reading exactly `text` to the top of the window. */
export async function scrollToLeaf(
  web: WebSession,
  text: string
): Promise<void> {
  await web.m.evalBrowserScript({
    script: `const node = [...document.querySelectorAll('*')].find(candidate =>
        candidate.childElementCount === 0 &&
        candidate.textContent === ${scriptLiteral(text)})
      if (node !== undefined) node.scrollIntoView({ block: 'start' })
      return true`
  })
}

/** Scrolls Account's Affiliations list to the middle of the window. */
export async function centreAffiliations(web: WebSession): Promise<void> {
  await web.m.evalBrowserScript({
    script: `const list = document.querySelector('[data-testid="account-affiliations"]')
      if (list !== null) list.scrollIntoView({ block: 'center' })
      return true`
  })
}

/**
 * Whether the AFFILIATIONS heading and the whole list under it are in the
 * window and uncovered (the top bar draws over what scrolls under it).
 */
export async function affiliationsInView(web: WebSession): Promise<boolean> {
  // No ?? or ?. in the page: sucrase turns them into helpers it lacks.
  return await web.page.evaluate(() => {
    const heading = [...document.querySelectorAll('*')].find(
      node =>
        node.childElementCount === 0 && node.textContent === 'AFFILIATIONS'
    )
    const list = document.querySelector('[data-testid="account-affiliations"]')
    if (heading === undefined || list === null) return false
    const shown = (node: Element, x: number, y: number): boolean => {
      const hit = document.elementFromPoint(x, y)
      return hit !== null && node.contains(hit)
    }
    const a = heading.getBoundingClientRect()
    const b = list.getBoundingClientRect()
    return (
      a.top >= 0 &&
      b.bottom <= window.innerHeight &&
      shown(heading, a.left + a.width / 2, a.top + a.height / 2) &&
      shown(list, b.left + 8, b.top + 8) &&
      shown(list, b.left + 8, b.bottom - 8)
    )
  })
}
