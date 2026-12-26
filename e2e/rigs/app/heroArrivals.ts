import { readFileSync } from 'node:fs'

import type { FixtureManifest } from '../../core/fixtures'
import { MOTION_FRAMES_GAP, pageFor } from '../../core/masonGap'
import {
  checkMotion,
  type MotionPage,
  type MotionReport,
  type MotionSamples,
  spreadFrames
} from '../../core/motion'
import type { HarnessContext, WebSession } from '../../core/spec'
import { type Drawn, type HeroCard, rested, rowOf } from './heroPage'
import {
  apartProblems,
  discOf,
  heroProblems,
  overName,
  type Piece,
  rowProblems
} from './heroPillsLogic'

/**
 * A hero card as something arrives, leaves or changes on it while it is on
 * show, in a browser: each change is checked by the motion checker and kept
 * with its flags, and judged here by what a person sees of the card's pieces,
 * its name's lines, and where all of it rests.
 */

export interface Arrivals {
  ctx: HarnessContext
  world: FixtureManifest
  web: WebSession
  reduced: boolean
  /** Runs a change with the page scrolled as on a phone. */
  around: <T>(web: WebSession, act: () => Promise<T>) => Promise<T>
  problems: string[]
  reports: MotionReport[]
}

export interface Change {
  /** Names the change, its report and its strip. */
  label: string
  act: () => Promise<unknown>
  /** The card as it rests before, and after. */
  before: HeroCard
  after: HeroCard
  /** What each piece but the band of tabs does. */
  pieces: Piece[]
  /** Where the name is after: beside the controls, or below them. */
  name: 'beside' | 'below'
  /**
   * How many lines a name that stays has before and after, where they must
   * differ. One that stays may take another number once, and one that comes
   * or goes keeps its own.
   */
  rewraps?: [before: number, after: number]
  /** Buttons that take one another's place. */
  together?: ReadonlyArray<Omit<Piece, 'does'>>
  /** Keeps a strip of the whole change under this name. */
  strip?: string
}

/** One text's runs of frames with the same lines, as `watchLines` saw them. */
interface Lines {
  words: string
  runs: Array<{ lines: number; left: number }>
}

/**
 * Reads on every frame how many lines each text that reads one of `names` has
 * and where they start, for those drawn from `top` to `bottom`. Runs in the
 * page.
 */
function watchLines(names: string[], top: number, bottom: number): boolean {
  const kept = new Map<Element, Lines>()
  const state = { on: true, kept }
  ;(window as unknown as Record<string, unknown>).__heroLines = state
  const drawn = (node: Element): boolean => {
    let opacity = 1
    for (let at: Element | null = node; at !== null; at = at.parentElement)
      opacity *= Number(getComputedStyle(at).opacity)
    return opacity > 0.02
  }
  const read = (): void => {
    if (!state.on) return
    for (const node of document.querySelectorAll('[dir="auto"]')) {
      const words = String(node.textContent)
      if (!names.includes(words) || !drawn(node)) continue
      const range = document.createRange()
      range.selectNodeContents(node)
      const rects = [...range.getClientRects()]
      if (rects.length === 0) continue
      if (rects[0].top < top || rects[0].top >= bottom) continue
      const now = {
        lines: new Set(rects.map(rect => Math.round(rect.top))).size,
        left: Math.round(rects[0].left)
      }
      let text = kept.get(node)
      if (text === undefined) {
        text = { words, runs: [] }
        kept.set(node, text)
      }
      const { runs } = text
      const { length } = runs
      if (
        length === 0 ||
        runs[length - 1].lines !== now.lines ||
        runs[length - 1].left !== now.left
      )
        runs.push(now)
    }
    requestAnimationFrame(read)
  }
  read()
  return true
}

/** Stops `watchLines`, and answers what it saw. Runs in the page. */
function linesSeen(): Lines[] {
  const state = (window as unknown as Record<string, unknown>).__heroLines as {
    on: boolean
    kept: Map<Element, Lines>
  }
  state.on = false
  return [...state.kept.values()]
}

/** The page's words in the card that end in " played": a team's record. */
export async function recordOf(web: WebSession): Promise<string> {
  return await web.web.evaluate(() => {
    const box = document.querySelector('[data-testid="team-hero-words"]')
    const line =
      box === null
        ? undefined
        : [...box.querySelectorAll('[dir="auto"]')].find(node =>
            String(node.textContent).endsWith(' played')
          )
    return line === undefined ? '' : String(line.textContent)
  })
}

/** The top of the band of tabs under the card. */
async function tabsTop(web: WebSession, kind: string): Promise<number> {
  return await web.web.evaluate((label: string) => {
    const bands = [
      ...document.querySelectorAll(`[aria-label="${label} sections"]`)
    ].filter(node => node.getClientRects().length > 0)
    if (bands.length === 0) throw new Error(`No ${label} sections`)
    return bands[bands.length - 1].getBoundingClientRect().top
  }, kind)
}

interface Film {
  page: MotionPage
  shots: Array<{ t: number; data: string }>
}

/** The page, with every screencast frame the motion checker is sent kept. */
function filmed(web: WebSession): Film {
  const page = pageFor(
    web,
    MOTION_FRAMES_GAP
  ) as unknown as Required<MotionPage>
  const shots: Film['shots'] = []
  return {
    shots,
    page: {
      evaluate: async script => await page.evaluate(script),
      browser: () => page.browser(),
      createCDPSession: async () => {
        const cdp = await page.createCDPSession()
        cdp.on('Page.screencastFrame', ({ data, metadata }) => {
          shots.push({ t: (metadata.timestamp ?? 0) * 1000, data })
        })
        return cdp
      }
    }
  }
}

type Sheet = Awaited<
  ReturnType<ReturnType<NonNullable<MotionPage['browser']>>['newPage']>
> & {
  setViewport: (size: { width: number; height: number }) => Promise<void>
}

/** Draws frames side by side, each to `share` of its height, with its time. */
async function drawFrames(
  page: MotionPage,
  file: string,
  frames: Array<{ ms: number; data: string }>,
  share: number
): Promise<void> {
  const sheet = (await page.browser!().newPage()) as Sheet
  try {
    // No taller than its frames: a full page is never less than the window.
    await sheet.setViewport({ width: 800, height: 100 })
    const cells = frames
      .map(
        ({ ms, data }) =>
          `<figure><div><img src="data:image/jpeg;base64,${data}"></div><figcaption>${ms} ms</figcaption></figure>`
      )
      .join('')
    await sheet.setContent(
      `<html><body style="margin:0;font:14px sans-serif;background:#fff"><div style="display:flex;gap:6px;padding:6px;width:max-content">${cells}</div><style>figure{margin:0}img{display:block;width:300px}figure div{overflow:hidden;border:1px solid #888}</style><script>for (const img of document.images) img.parentElement.style.height = Math.round(img.getBoundingClientRect().height * ${share}) + 'px'</script></body></html>`
    )
    await sheet.screenshot({ path: file, fullPage: true })
  } finally {
    await sheet.close().catch(() => undefined)
  }
}

/** Where the name rests: beside the controls, or below every pill. */
function nameProblems(drawn: Drawn, wanted: 'beside' | 'below'): string[] {
  const pills = [drawn.kind, drawn.place, drawn.follow].filter(
    pill => pill != null
  )
  const foot = Math.max(...pills.map(({ box }) => box.y + box.height))
  const at = drawn.name[0].y >= foot ? 'below' : 'beside'
  return at === wanted ? [] : [`the name is ${at} the controls, not ${wanted}`]
}

/** What is wrong with the name's lines over the change. */
function lineProblems(
  seen: Lines[],
  { before, pieces, rewraps }: Change
): string[] {
  const problems: string[] = []
  const stays = pieces.some(
    ({ label, does }) => label === before.name && does === 'stays'
  )
  for (const { words, runs } of seen) {
    const lefts = runs.map(({ left }) => left)
    if (Math.max(...lefts) - Math.min(...lefts) > 1)
      problems.push(`${words} starts at ${[...new Set(lefts)].join(', ')}`)
    const lines = runs
      .map(run => run.lines)
      .filter((count, at, all) => count !== all[at - 1])
    if (rewraps != null && lines.join() !== rewraps.join())
      problems.push(
        `${words} has ${lines.join(', ')} lines, not ${rewraps.join(', ')}`
      )
    else if (lines.length > (stays ? 2 : 1))
      problems.push(`${words} has ${lines.join(', ')} lines`)
  }
  return problems
}

/** Makes one change on a card at rest, and judges it; it answers how it rests. */
export async function change(s: Arrivals, step: Change): Promise<Drawn> {
  const { web, reduced } = s
  const { before, after } = step
  const label = reduced ? `${step.label}-reduced` : step.label
  const first = await rested(web, before)
  const tabsBefore = await tabsTop(web, before.kind)
  const film = filmed(web)
  let started = 0
  const report = await s.around(
    web,
    async () =>
      await checkMotion(
        film.page,
        label,
        async () => {
          await web.web.evaluate(
            watchLines,
            [...new Set([before.name, after.name])],
            first.inner.top - 4,
            tabsBefore
          )
          started = Date.now()
          await step.act()
        },
        {
          dir: s.ctx.artifact('motion'),
          reducedMotion: reduced,
          stripAlways: true
        }
      )
  )
  s.reports.push(report)
  const seen = await web.web.evaluate(linesSeen)
  const last = await rested(web, after)
  const tabsAfter = await tabsTop(web, after.kind)
  const { samples } = JSON.parse(readFileSync(report.report, 'utf8')) as {
    samples: MotionSamples
  }
  const range = {
    top: first.inner.top - 4,
    bottom: Math.max(tabsBefore, tabsAfter) + 1
  }
  const row = rowOf(after, last)
  const found = [
    ...(report.settled.before && report.settled.after
      ? []
      : ['the page never came to rest around it']),
    ...(report.changed ? [] : ['nothing changed']),
    ...heroProblems(
      samples,
      [
        ...step.pieces,
        {
          what: 'the band of tabs',
          label: `${after.kind} sections`,
          does: 'stays',
          slides: Math.abs(tabsAfter - tabsBefore) > 1
        }
      ],
      { reduced, ...range }
    ),
    ...(step.together == null
      ? []
      : apartProblems(samples, step.together, range)),
    ...lineProblems(seen, step),
    ...rowProblems(row),
    ...overName(last.name, [
      ...row.row,
      ...(row.under ?? []),
      ...(row.target == null
        ? []
        : [{ words: 'the gear', box: discOf(row.target) }])
    ]),
    ...nameProblems(last, step.name)
  ]
  s.problems.push(...found.map(problem => `${label}: ${problem}`))
  if (step.strip != null) {
    // The card and what is just under it, of the whole page.
    const { height } = samples.viewport
    await drawFrames(
      film.page,
      s.ctx.artifact(`${step.strip}-strip${reduced ? '-reduced' : ''}.png`),
      spreadFrames(film.shots, started),
      Math.min(1, (range.bottom + 180) / height)
    )
  }
  return last
}
