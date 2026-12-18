import { expect } from 'chai'

import type { PlayingTimeRules } from '../../../src/common/playingTimeRules'
import type { HarnessContext } from '../../core/spec'
import { exists, waitForCss, type Web } from '../../core/webReads'
import { scriptLiteral } from '../pageScript'
import { contains, readGroup } from './groupPages'

/**
 * Playing Time Rules' navigation and page reads: a group's settings, its
 * rules screen, their switches, pills and steppers, and the rules the API
 * stores. Every tap and drag goes through a Mason step; the page is only
 * read, through the session's `web`. A function sent to the page closes over
 * nothing and uses no `?.` or `??`.
 */

export const DIVISION_SUBTITLE =
  'Configures the playing time rules for this division.'
export const TEAM_SUBTITLE = 'Configures the playing time rules for this team.'

const DETAILS = { division: 'DIVISION DETAILS', team: 'TEAM DETAILS' }

/** A group's settings, with its Details card on screen. */
export async function openSettings(
  ctx: HarnessContext,
  web: Web,
  kind: 'division' | 'team',
  id: string
): Promise<void> {
  await web.m.openLink({
    link: `${ctx.stack.origin}/groups/${kind}/${id}/settings`
  })
  // A checkpoint, not a bare wait: settings the API answered wrongly do not
  // load, and that must fail as what the screen shows.
  await ctx.checkpoint(step(web, `${kind}-settings`), {
    expect: [{ text: DETAILS[kind], timeout: 30000 }]
  })
}

/** How many checkpoints of each name a page has had, so each id is its own. */
const steps = new WeakMap<Web, Map<string, number>>()

/** `name`, numbered from its second use on the page: `division-settings-2`. */
function step(web: Web, name: string): string {
  const counts = steps.get(web) ?? new Map<string, number>()
  steps.set(web, counts)
  const count = (counts.get(name) ?? 0) + 1
  counts.set(name, count)
  return count === 1 ? name : `${name}-${count}`
}

/** Opens the Playing Time Rules row, which reads `detail`, of the settings on screen. */
export async function openRules(
  web: Web,
  detail: string,
  subtitle: string
): Promise<void> {
  const row = `[role="button"][aria-label="Playing Time Rules, ${detail}"]`
  // On a short screen the row starts under the tab bar, which takes the
  // tap: bring it to the middle of its scroller first.
  await waitForCss(web, row, { timeout: 30000 })
  await web.m.evalBrowserScript({
    script: `const row = document.querySelector(${scriptLiteral(row)})
      if (row !== null) row.scrollIntoView({ block: 'center' })`
  })
  await web.m.tapOn({ css: row, timeout: 15000 })
  await contains(web, subtitle)
  // The rows come once the rules have loaded.
  await waitForCss(web, switchOf('Require Defensive Playing Time'), {
    timeout: 30000
  })
}

const switchOf = (label: string): string =>
  `[role="switch"][aria-label="${label}"]`

export async function toggle(web: Web, label: string): Promise<void> {
  await web.m.tapOn({ css: switchOf(label), timeout: 15000 })
}

export async function switched(web: Web, label: string): Promise<boolean> {
  return await web.web.evaluate(
    (css: string) => document.querySelector<HTMLInputElement>(css)!.checked,
    switchOf(label)
  )
}

/** The labels of the switches that cannot be changed now. */
export async function grayed(web: Web): Promise<string[]> {
  return await web.web.evaluate(() =>
    [...document.querySelectorAll<HTMLInputElement>('[role="switch"]')]
      .filter(node => node.disabled)
      .map(node => String(node.getAttribute('aria-label')))
  )
}

/** Saves the rules, and waits for the settings they return to. */
export async function save(
  ctx: HarnessContext,
  web: Web,
  kind: 'division' | 'team'
): Promise<void> {
  // A screen scrolled down can leave Save under the header or the tab bar:
  // bring it to the middle first.
  await web.web.waitFor(
    () =>
      Array.from(document.querySelectorAll('[role="button"]')).some(
        node => String(node.textContent).trim() === 'Save'
      ),
    { timeout: 30000 }
  )
  await web.m.evalBrowserScript({
    script: `const save = Array.from(document.querySelectorAll('[role="button"]')).find(
      node => String(node.textContent).trim() === 'Save')
    if (save !== undefined) save.scrollIntoView({ block: 'center' })`
  })
  await settle()
  await web.m.tapOn({ text: 'Save', role: 'button', timeout: 15000 })
  // Saved rules return to the settings; rules the API did not keep do not.
  await ctx.checkpoint(step(web, `${kind}-rules-saved`), {
    expect: [{ text: DETAILS[kind], timeout: 30000 }]
  })
}

/** What a group's detail says of its rules, to its reader. */
export interface RulesRead {
  playingTimeRules: PlayingTimeRules | null
  divisionPlayingTimeRules: { rules: PlayingTimeRules } | null
}

/** A group's rules, as the API stores them, read as the signed-in reader. */
export async function readRules(
  web: Web,
  kind: 'division' | 'team',
  id: string
): Promise<RulesRead> {
  return await readGroup<RulesRead>(
    web,
    `/${kind === 'division' ? 'divisions' : 'teams'}/${id}`
  )
}

/** A pill's tab list. */
export const pill = (row: string): string =>
  `[role="tablist"][aria-label="${row}"]`

/** A row's label for a large roster's block. */
export const large = (label: string): string => `${label} (large rosters)`

/** Taps `label` on the pill of `row`, and waits for it to be chosen. */
export async function choose(
  web: Web,
  row: string,
  label: string
): Promise<void> {
  const tab = `${pill(row)} [role="tab"][aria-label="${label}"]`
  await web.m.tapOn({ css: tab, timeout: 15000 })
  await waitForCss(web, `${tab}[aria-selected="true"]`, { timeout: 30000 })
}

/**
 * Drags along the pill of `row` from the tab `from` to the tab `to`, as a
 * finger would, and waits for `to` to be chosen.
 */
export async function drag(
  web: Web,
  row: string,
  from: string,
  to: string
): Promise<void> {
  const tab = (label: string): string =>
    `${pill(row)} [role="tab"][aria-label="${label}"]`
  await web.m.dragAndDrop({
    from: { css: tab(from) },
    to: { css: tab(to) },
    holdDuration: 50,
    duration: 800
  })
  await waitForCss(web, `${tab(to)}[aria-selected="true"]`, { timeout: 30000 })
}

/** The label of a pill's selected tab, and whether it can change. */
export async function holds(
  web: Web,
  row: string
): Promise<{ selected: string; disabled: boolean }> {
  return await web.web.evaluate((css: string) => {
    const node = document.querySelector(css)!
    const tab = node.querySelector('[role="tab"][aria-selected="true"]')
    return {
      selected: String(tab == null ? null : tab.textContent),
      disabled: node.closest('[aria-disabled="true"]') != null
    }
  }, pill(row))
}

/** A pill's tab labels, left to right. */
export async function labels(web: Web, row: string): Promise<string[]> {
  return await web.web.evaluate(
    (css: string) =>
      [...document.querySelectorAll(css)].map(node => String(node.textContent)),
    `${pill(row)} [role="tab"]`
  )
}

/** Whether anything labelled `label` is on the page. */
export async function shown(web: Web, label: string): Promise<boolean> {
  return await exists(web, `[aria-label="${label}"]`)
}

/** The page's whole text. */
export async function bodyText(web: Web): Promise<string> {
  return await web.web.evaluate(() => String(document.body.textContent))
}

/** Each short pill tab's label, whether it fits, and whether it clears the pill's round end. */
export async function pillTabs(
  web: Web
): Promise<Array<{ text: string; fits: boolean; clear: boolean }>> {
  return await web.web.evaluate(() =>
    [
      ...document.querySelectorAll(
        '[data-testid="segmented-pill"] [role="tab"]'
      )
    ].map(node => {
      const label = node.firstElementChild as HTMLElement
      const box = node.getBoundingClientRect()
      return {
        text: String(label.textContent),
        fits: label.scrollWidth <= label.clientWidth,
        clear: parseFloat(getComputedStyle(node).paddingLeft) >= box.height / 2
      }
    })
  )
}

/** Where one pill sits in its row. */
export interface Placed {
  row: string
  /** At its row's right edge. */
  right: boolean
  /** Wholly right of its name. */
  clear: boolean
  /** Wholly under its name. */
  below: boolean
  /** Its selected region has slid to cover the selected tab. */
  covers: boolean
  nameWidth: number
  /** How many lines its name's title takes. */
  lines: number
}

/** Every pill on screen, once its slide (220 ms) is done. */
export async function placed(web: Web): Promise<Placed[]> {
  await new Promise(resolve => setTimeout(resolve, 600))
  return await web.web.evaluate(() =>
    [...document.querySelectorAll('[data-testid="segmented-pill"]')].map(
      node => {
        const box = node.getBoundingClientRect()
        const row = node.parentElement!
        const rowBox = row.getBoundingClientRect()
        const pad = parseFloat(getComputedStyle(row).paddingRight)
        const name = row.firstElementChild!
        const label = name.getBoundingClientRect()
        const range = document.createRange()
        range.selectNodeContents(name.firstElementChild!)
        const tops = new Set(
          [...range.getClientRects()].map(rect => Math.round(rect.top))
        )
        const tab = node.querySelector('[role="tab"][aria-selected="true"]')!
        const fill = node.querySelector('[data-testid="segmented-pill-fill"]')!
        const tabBox = tab.getBoundingClientRect()
        const fillBox = fill.getBoundingClientRect()
        return {
          row: String(node.getAttribute('aria-label')),
          right: Math.abs(rowBox.right - pad - box.right) < 1,
          clear: label.right <= box.left,
          below: label.bottom <= box.top,
          covers:
            Math.abs(fillBox.left - tabBox.left) < 1 &&
            Math.abs(fillBox.width - tabBox.width) < 1,
          nameWidth: label.width,
          lines: tops.size
        }
      }
    )
  )
}

/**
 * On a 402-point phone every pill is beside its name. On a narrower screen
 * a pill may take its own line under its name, which keeps at least 120
 * points. Either way the name's title takes two lines at most.
 */
export async function expectPlaced(web: Web, narrow = false): Promise<void> {
  const pills = await placed(web)
  expect(pills.length).greaterThan(0)
  for (const one of pills) {
    expect(one.right, `${one.row} at the right`).equals(true)
    expect(one.covers, `${one.row} slid to its choice`).equals(true)
    if (narrow) {
      expect(
        one.clear || one.below,
        `${one.row} beside or under its name`
      ).equals(true)
      expect(one.nameWidth, `${one.row}'s name`).greaterThanOrEqual(119.5)
    } else expect(one.clear, `${one.row} beside its label`).equals(true)
    expect(one.lines, `${one.row}'s lines`).lessThanOrEqual(2)
  }
}

/**
 * Every stepper row: its name's width, and whether − and + sit beside it or
 * under it, at the row's right.
 */
export async function steppers(
  web: Web
): Promise<
  Array<{ row: string; right: boolean; placed: boolean; nameWidth: number }>
> {
  return await web.web.evaluate(() =>
    [
      ...document.querySelectorAll('[role="button"][aria-label^="Increase "]')
    ].map(node => {
      const stepper = node.parentElement!
      const row = stepper.parentElement!
      const rowBox = row.getBoundingClientRect()
      const box = stepper.getBoundingClientRect()
      const pad = parseFloat(getComputedStyle(row).paddingRight)
      const label = row.firstElementChild!.getBoundingClientRect()
      return {
        row: String(node.getAttribute('aria-label')),
        right: Math.abs(rowBox.right - pad - box.right) < 1,
        placed: label.right <= box.left || label.bottom <= box.top,
        nameWidth: label.width
      }
    })
  )
}

/**
 * Shows the top of the scroller around the leaf reading `text`. A checkpoint
 * frames the browser's window, which stays the phone's size, so a long
 * screen is checked a part at a time.
 */
export async function showTop(web: Web, text: string): Promise<void> {
  await web.m.evalBrowserScript({
    script: scrollerScript(text, 'node.scrollTop = 0')
  })
  await settle()
}

/** Brings the first element `css` finds to the middle of its scroller. */
export async function showMiddle(web: Web, css: string): Promise<void> {
  await waitForCss(web, css, { timeout: 30000 })
  await web.m.evalBrowserScript({
    script: `const node = document.querySelector(${scriptLiteral(css)})
      if (node !== null) node.scrollIntoView({ block: 'center' })`
  })
  await settle()
  // The floating tab bar folds to icons after 48 px of travel down and
  // opens again after 24 px up, so a jump down can leave it either way.
  // A short climb in three steps opens it, whatever the jump left.
  for (let step = 0; step < 3; step++) {
    await web.m.evalBrowserScript({
      script: `let box = document.querySelector(${scriptLiteral(css)})
        while (box !== null && !(['auto', 'scroll'].includes(getComputedStyle(box).overflowY) &&
          box.scrollHeight > box.clientHeight)) box = box.parentElement
        ;(box ?? document.scrollingElement)?.scrollBy(0, -16)`
    })
    await new Promise(resolve => setTimeout(resolve, 150))
  }
  await settle()
}

async function settle(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 600))
}

/** A script that finds the scroller around the leaf reading `text`, then runs `then` on it. */
function scrollerScript(text: string, then: string, otherwise = ''): string {
  return `const leaf = [...document.querySelectorAll('body *')].find(
      each => each.children.length === 0 && each.textContent === ${scriptLiteral(text)})
    let node = leaf == null ? null : leaf.parentElement
    const scrolls = each => ['auto', 'scroll'].includes(getComputedStyle(each).overflowY) &&
      each.scrollHeight > each.clientHeight
    while (node != null && !scrolls(node)) node = node.parentElement
    if (node == null) { ${otherwise} } else { ${then} }`
}
