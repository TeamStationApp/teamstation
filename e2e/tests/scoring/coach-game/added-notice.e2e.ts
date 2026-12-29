import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { clearSignInLimits, PHONE_WINDOW } from '../../../rigs/coach/coachApp'
import { signInByCookie } from '../../../rigs/cookieSignIn'
import { cutNetwork, holdSearchSockets } from '../../../rigs/networkCut'
import { withReader } from '../../../rigs/readerSession'
import { rest, startFilm } from '../../../rigs/scoring/motionSteps'

/**
 * Coach Game's word that a player added with no signal has landed, in the
 * runner's browser at an iPhone's 402×874: a sheet opened over it for longer
 * than it stands finds it still there as it closes, and in all it can be read
 * for five seconds, as long as with no sheet at all.
 */

const ADD = 'Add Existing Player'
const CREATE = 'Create Player'
const NOTICE = '[data-testid="notice-toast"]'
/** How long each sheet is kept over the notice. */
const COVERED_MS = 7000

/** What a look at the page found: the notice, whether read, and the sheets. */
interface Look {
  at: number
  notice: 'none' | 'covered' | 'readable'
  sheets: number
}

/**
 * Page script: every change of whether the notice on show can be read. A
 * sheet covers it while the sheet is what the page draws at its middle.
 */
const WATCH = `(() => {
  const looks = (window.__noticeLooks = [])
  const look = () => {
    if (window.__noticeLooks !== looks) return
    let notice = 'none'
    for (const node of document.querySelectorAll('${NOTICE}')) {
      if (node.getAttribute('aria-hidden') === 'true') continue
      if (Number(getComputedStyle(node).opacity) <= 0.5) continue
      const box = node.getBoundingClientRect()
      const over = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
      notice = over != null && over.closest('[aria-modal="true"]') != null ? 'covered' : 'readable'
    }
    const sheets = document.querySelectorAll('[aria-modal="true"]').length
    const last = looks[looks.length - 1]
    if (last == null || last.notice !== notice || last.sheets !== sheets)
      looks.push({ at: Date.now(), notice, sheets })
    requestAnimationFrame(look)
  }
  look()
  return ''
})()`

const labelled = (label: string): string =>
  `[aria-label="${label}"]:not([aria-hidden="true"] *)`
const inSheet = (label: string): string =>
  `[aria-modal="true"] [aria-label="${label}"]`

/** What one round measured, judged once all have been. */
interface Round {
  /** How long the notice could be read, in ms. */
  readable: number
  /** For how long a sheet was open. */
  covered: number
  /** The notice as the sheet had gone, and at the end. */
  closed?: Look['notice']
  last: Look['notice']
}

/**
 * One add made with no signal and landed, in a game of its own, with the
 * sheet `opener` opens over its notice, or none. Films it as `film`.
 */
async function round(
  ctx: HarnessContext,
  { m, page }: WebSession,
  name: string,
  opener?: string,
  film?: string
): Promise<Round> {
  const world = await ctx.fixture('existing-player')
  await clearSignInLimits(ctx)
  await signInByCookie(ctx, m, world.accounts.coach)
  const tap = async (css: string): Promise<void> => {
    await m.tapOn({ css, timeout: 20000 })
  }
  const find = async (): Promise<void> => {
    await tap(labelled(ADD))
    await tap(labelled('Search players'))
    await m.inputText({ text: 'Mookie' })
    await m.assertVisible({ css: labelled('Choose Mookie B'), timeout: 20000 })
  }
  await m.openLink({
    link: `${ctx.stack.origin}/games/${world.ids.game}/coach/${world.ids.falcons}`
  })
  await m.assertVisible({ css: labelled('Save Rosters'), timeout: 60000 })
  await holdSearchSockets(m)
  await tap('[role="tab"][aria-label="Roster"]')
  // Found once with the signal there, so that the app keeps him.
  await find()
  await rest()
  await tap(inSheet('Cancel'))
  await rest(1200)
  await cutNetwork(m, true)
  await find()
  await tap(labelled('Choose Mookie B'))
  await tap(labelled('Add to Roster'))
  await page.waitForFunction(
    () => document.querySelector('[aria-modal="true"]') == null,
    { timeout: 20000 }
  )
  await rest(1200)
  await m.scrollUntilVisible({
    element: { css: labelled(opener ?? ADD) }
  })
  const cut =
    film == null ? async () => undefined : await startFilm(ctx, m, film)
  try {
    await page.evaluate(WATCH)
    await cutNetwork(m, false)
    await page.waitForSelector(NOTICE, { timeout: 50000 })
    if (opener != null) {
      await m.tapOn({
        css: labelled(opener),
        timeout: 5000,
        retryTapIfNoChange: false
      })
      await page.waitForSelector(inSheet('Cancel'), { timeout: 5000 })
      await rest(COVERED_MS)
      await tap(inSheet('Cancel'))
      await page.waitForFunction(
        () => document.querySelector('[aria-modal="true"]') == null,
        { timeout: 10000 }
      )
      await m.takeScreenshot({ path: ctx.artifact(`${name}-closed.png`) })
    }
    // Longer than it has left, whatever it stood for before.
    await rest(6500)
  } finally {
    await cut()
  }
  const looks = (await page.evaluate(
    () => (window as any).__noticeLooks
  )) as Look[]
  const until = await page.evaluate(() => Date.now())
  const lasted = (at: number): number =>
    (looks[at + 1]?.at ?? until) - looks[at].at
  const spent = (counts: (look: Look) => boolean): number =>
    looks.reduce((sum, look, at) => sum + (counts(look) ? lasted(at) : 0), 0)
  const result: Round = {
    readable: spent(look => look.notice === 'readable'),
    covered: spent(look => look.sheets > 0),
    closed: looks[looks.findLastIndex(look => look.sheets > 0) + 1]?.notice,
    last: looks[looks.length - 1].notice
  }
  writeFileSync(
    ctx.artifact(`${name}-timeline.json`),
    JSON.stringify({ name, opener: opener ?? null, ...result, looks }, null, 1)
  )
  return result
}

export default defineHarness({
  id: 'scoring/coach-game/added-notice',
  title:
    'Coach Game’s notice that a player was added waits behind a sheet, and can be read for five seconds',
  kind: 'e2e',
  covers: [
    'src/app/components/SuccessToast.tsx',
    'src/app/components/noticeCovers.ts',
    'src/app/screens/CoachGameScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['existing-player'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 10,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'waits-behind-a-sheet': async ctx => {
      const web = withReader(await ctx.browser(PHONE_WINDOW))
      const rounds = {
        add: await round(ctx, web, 'add', ADD, 'added-notice.mp4'),
        create: await round(ctx, web, 'create', CREATE),
        none: await round(ctx, web, 'none')
      }
      for (const [name, { readable, last }] of Object.entries(rounds)) {
        expect(readable, `${name}: how long it could be read`).closeTo(
          5000,
          500
        )
        expect(last, `${name}: at the end`).equals('none')
      }
      for (const name of ['add', 'create'] as const) {
        const { covered, closed } = rounds[name]
        expect(covered, `${name}: the sheet’s time over it`).at.least(
          COVERED_MS
        )
        expect(closed, `${name}: as the sheet has gone`).equals('readable')
      }
      await web.close()
    }
  }
})
