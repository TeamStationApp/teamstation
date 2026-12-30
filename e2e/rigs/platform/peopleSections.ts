import { expect } from 'chai'

import { eventually } from '../../core/readback'
import type { HarnessContext, WebSession } from '../../core/spec'
import { exists } from '../../core/webReads'
import { scriptLiteral } from '../pageScript'
import type { Box } from './geometry'
import { byLabel, openPath, signedInBrowser, waitForText } from './nodeActivity'

/**
 * The People sections of a league, a division and a team, and a person's
 * Affiliations on Account: where they are, and what the page shows of them,
 * read through the session's `web` (section counts, switches, boxes).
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
  return await web.web.evaluate(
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
  return await exists(web, byLabel(label))
}

/** The count beside the section holding `css`, as its header shows it. */
export async function sectionCount(
  web: WebSession,
  css: string
): Promise<string | null> {
  return await web.web.evaluate((selector: string) => {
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
  return await web.web.evaluate((css: string) => {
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

/** A badge in a person's row, with the row and the name, as boxes. */
export interface BadgeRow {
  /** The name's own text. */
  title: string
  row: Box
  name: Box
  badge: Box
  /** Whether the name, or the badge's words, are cut short. */
  nameCut: boolean
  badgeCut: boolean
}

/**
 * Every badge reading `label` in a row that shows a person. The row is the
 * nearest box around the badge that holds the person's picture too, whether
 * or not it opens anything, and the name is its first text after the picture.
 */
export async function badgeRows(
  web: WebSession,
  label: string
): Promise<BadgeRow[]> {
  // No ?? or ?. in the page: sucrase turns them into helpers it lacks.
  return await web.web.evaluate((text: string) => {
    const box = (node: Element): Box => {
      const { left, top, width, height } = node.getBoundingClientRect()
      return { left, top, width, height }
    }
    const leaves = (node: Element): Element[] =>
      [...node.querySelectorAll('*')].filter(
        each => each.childElementCount === 0 && each.textContent !== ''
      )
    const cut = (node: Element): boolean => node.scrollWidth > node.clientWidth
    // The tile of initials, or a photo.
    const picture = '[data-testid="emblem"], img'
    const rows: BadgeRow[] = []
    for (const badge of document.querySelectorAll(
      '[data-testid="settings-pill-badge"]'
    )) {
      if (badge.textContent !== text) continue
      let row = badge.parentElement
      while (row !== null && row.querySelector(picture) === null)
        row = row.parentElement
      if (row === null) continue
      const name = leaves(row).find(each => each.closest(picture) === null)
      const words = leaves(badge)[0]
      if (name === undefined || words === undefined) continue
      rows.push({
        title: String(name.textContent),
        row: box(row),
        name: box(name),
        badge: box(badge),
        nameCut: cut(name),
        badgeCut: cut(words)
      })
    }
    return rows
  }, label)
}

/** Add People's switches, in order: each one's label, and whether on and locked. */
export async function switchesOf(
  web: WebSession
): Promise<Array<{ label: string | null; on: boolean; locked: boolean }>> {
  return await web.web.evaluate(() =>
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
    text = await web.web.evaluate(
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
  return await web.web.evaluate(() => {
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
  return await web.web.evaluate(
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
  return await web.web.evaluate(() => {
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
