import { expect } from 'chai'

import { checkMotion, type MotionPage } from '../../core/motion'
import type { HarnessContext } from '../../core/spec'
import type { Web } from '../../core/webReads'
import { stackSql } from '../umpires/seed'

/**
 * What the slug scenarios share: the slug of a group or person as the stack's
 * database holds it, text put in a field in one go, as a paste does, and a
 * change watched frame by frame in a Mason browser.
 */

/** The slug of a group, a season or a person. */
export async function slugIn(
  ctx: HarnessContext,
  kind: 'team' | 'league' | 'division' | 'season' | 'user',
  id: string
): Promise<string> {
  const { rows } = await stackSql(ctx)(
    `select slug from slugs where ${kind}_id = $1`,
    [id]
  )
  expect(rows.length, `one slug for ${kind} ${id}`).equals(1)
  return String(rows[0].slug)
}

/**
 * Takes the scroll bar off the page open in `web`. This browser gives one 15
 * points of the page, so one that comes or goes moves everything; a phone's
 * lies over it, and so do a Mac's.
 */
export async function withoutScrollBar(web: Web): Promise<void> {
  await web.web.evaluate(() => {
    const style = document.createElement('style')
    style.textContent = '* { scrollbar-width: none !important }'
    document.head.append(style)
  })
}

/**
 * Puts `text` in the field `css` names in place of what it holds, as a paste
 * over a selection does: one change, where typing makes one a letter.
 */
export async function paste(
  web: Web,
  css: string,
  text: string
): Promise<void> {
  await web.m.evalBrowserScript({
    script: `const field = document.querySelector(${JSON.stringify(css)})
      field.focus()
      field.select()
      document.execCommand('insertText', false, ${JSON.stringify(text)})
      return field.value`
  })
  await web.web.waitFor(
    (selector: string, wanted: string) =>
      document.querySelector<HTMLInputElement>(selector)!.value === wanted,
    { timeout: 5000 },
    css,
    text
  )
}

/**
 * What `checkMotion` needs of a page, of a Mason browser: each script goes
 * out as source, in one `evalBrowserScript`.
 */
export function motionPageOf(m: Web['m']): MotionPage {
  return {
    evaluate: async script => {
      const answer = (await m.evalBrowserScript({
        script: `const value = ${script}; return JSON.stringify({ value: value === undefined ? null : value })`
      })) as { data?: unknown }
      if (typeof answer.data !== 'string')
        throw new Error(`The page answered ${JSON.stringify(answer.data)}`)
      return (JSON.parse(answer.data) as { value: unknown }).value
    }
  }
}

/**
 * How a sheet and the button in it change on the web, in one frame (#686):
 * `known` leaves these out, and nothing that moves.
 */
const KNOWN = ['pop-in', 'pop-out', 'exit-snap', 'swap']

/**
 * The tab bar and its words, which shrink and grow by themselves as a page
 * scrolls, by the app or because it became shorter.
 */
export const TAB_BAR = [/^tab-/, 'Home', 'Videos', 'Schedule', 'Search', 'Chat']

/**
 * The app's offline banner and the tab bar it lifts. In a long run on a stack
 * far away a request can fail to arrive, and the banner comes and goes within
 * a recording that has nothing to do with it.
 */
const OFFLINE = ['offlineBanner', 'offlineBannerText']
const onlyOffline = (elements: string[]): boolean =>
  elements.every(name =>
    [...OFFLINE, ...TAB_BAR].some(one =>
      typeof one === 'string' ? one === name : one.test(name)
    )
  )

/**
 * Runs `act`, which changes what the page shows, and fails unless something
 * moved, the page came to rest, and `checkMotion` flags no frame of it.
 */
export async function movesWell(
  ctx: HarnessContext,
  web: Web,
  label: string,
  act: () => Promise<unknown>,
  {
    known = false,
    dips = false,
    drifts = false,
    ...options
  }: {
    maxMs?: number
    ignore?: Array<string | RegExp>
    known?: boolean
    /** What is below may go up a little before it goes down. */
    dips?: boolean
    /** A long line on the page goes on scrolling: it need not rest. */
    drifts?: boolean
  } = {}
): Promise<void> {
  const report = await checkMotion(motionPageOf(web.m), label, act, {
    dir: ctx.artifact('motion'),
    strip: false,
    ...options
  })
  expect(report.changed, `${label}: something changed`).equals(true)
  if (!drifts)
    expect(
      report.settled,
      `${label}: the page rests before and after`
    ).deep.equals({ before: true, after: true })
  const offline = report.flags.some(({ elements }) =>
    elements.some(name => OFFLINE.includes(name))
  )
  expect(
    report.flags
      .filter(flag => !offline || !onlyOffline(flag.elements))
      .filter(flag => !known || !KNOWN.includes(flag.kind))
      .filter(flag => !dips || flag.kind !== 'backwards')
      .map(flag => `${flag.kind}: ${flag.detail}`),
    `${label}: ${report.report}`
  ).deep.equals([])
}
