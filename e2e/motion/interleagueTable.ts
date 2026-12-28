import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { localChrome } from '../core/browserCdp'
import {
  exitCode,
  type JobBrowser,
  type JobPage,
  type JobResult,
  launchOptions,
  type MotionJob,
  type MotionStep,
  parseArgs,
  refusal,
  runJob,
  summaryOf
} from '../core/motionCli'
import type { Run } from './interleagueTableScreens'

/**
 * A motion job (`node -r sucrase/register e2e/motion/interleagueTable.ts
 * [--out <dir>] [--mode motion|reduced|both]`, on a test machine):
 * what the Auto-Scheduler's step 6 never does while it is on show, as groups
 * are made on a page of their own: a group, a league's row and a second
 * division of a league coming and going, each by itself and with what is above
 * the table, a card under it changing its lines as the step's warning comes or
 * goes, and the table coming for the line that stands in its place. It
 * bundles the table over invented leagues (`interleagueTableScreens.tsx`), so
 * it needs no stack, and removes the bundle as the process ends.
 *
 * A league's line eases open and closed with Reduce Motion on too, and what is
 * below it makes room, which the motion check calls a `reduced-slide`. Run by
 * itself the job drops that flag, for a slide no longer than the table and the
 * card under it grew or shrank by; every other flag stands. `motion-check`
 * runs it without that.
 */
const out = mkdtempSync(join(tmpdir(), 'interleague-table-'))
process.once('exit', () => {
  rmSync(out, { recursive: true, force: true })
})
const bundled = spawnSync(
  process.execPath,
  [
    join(__dirname, 'bundle.mjs'),
    join(__dirname, 'interleagueTableScreens.tsx'),
    out
  ],
  { stdio: 'inherit' }
)
if (bundled.status !== 0) throw new Error('the table did not bundle')
const url = pathToFileURL(join(out, 'index.html')).href

const TWO: Run = { leagues: ['Westside', 'Eastside'], groups: ['Majors'] }

/** Lines of the card under the step. */
const ONE = 'Must fix: Westside Majors asks for more games than there are.'
const OTHER = 'Westside Majors plays few games on weekdays.'
const THIRD = 'Eastside Majors has a day with no field.'

const settled = async (page: JobPage): Promise<void> => {
  await page.evaluate(
    async () => await new Promise(resolve => setTimeout(resolve, 800))
  )
}

/** How much the table's and the card's heights change by, in the steps whose own lines come or go. */
const grown = new Map<string, number>()

const open = async (page: JobPage, run: Run): Promise<void> => {
  await page.goto(`${url}?run=${encodeURIComponent(JSON.stringify(run))}`)
  await page.waitForSelector('[dir="auto"]')
  await settled(page)
}

/** The heights of the table and, where there is one, of the card under it. */
const heightsOf = async (page: JobPage): Promise<number[]> => {
  const table = await page.$eval(
    '[data-testid="interleague-table"]',
    node => node.getBoundingClientRect().height
  )
  const cards = await page.$$eval('[data-testid="early-warnings"]', nodes =>
    nodes.map(node => node.getBoundingClientRect().height)
  )
  return [table, cards.reduce((sum, height) => sum + height, 0)]
}

/** One change of the run, the page opened on what it was. */
const change = (label: string, from: Run, to: Run): MotionStep => ({
  label,
  prepare: async page => {
    await open(page, from)
  },
  act: async page => {
    await page.evaluate((run: Run) => {
      window.setRun(run)
    }, to)
  }
})

/** A change and the same one back. */
const both = (
  coming: string,
  going: string,
  less: Run,
  more: Run
): MotionStep[] => [change(coming, less, more), change(going, more, less)]

/** The same for lines that ease: how much they change the heights by is measured first. */
const line = (...args: Parameters<typeof both>): MotionStep[] => {
  const [, , less, more] = args
  return both(...args).map(step => ({
    ...step,
    prepare: async page => {
      await open(page, more)
      const tall = await heightsOf(page)
      await open(page, less)
      const short = await heightsOf(page)
      grown.set(
        step.label,
        tall.reduce((sum, height, n) => sum + Math.abs(height - short[n]), 0)
      )
      await step.prepare?.(page)
    }
  }))
}

const job: MotionJob = {
  url,
  viewport: { width: 1280, height: 900 },
  stripAlways: true,
  steps: [
    ...both('a group comes', 'a group goes', TWO, {
      ...TWO,
      groups: ['Majors', 'Minors']
    }),
    ...line('a row comes', 'a row goes', TWO, {
      ...TWO,
      leagues: ['Westside', 'Eastside', 'Northside']
    }),
    ...line('a second division comes', 'a second division goes', TWO, {
      ...TWO,
      second: true
    }),
    ...both('a block above comes', 'a block above goes', TWO, {
      ...TWO,
      above: true
    }),
    ...both('a row and a block above come', 'a row and a block above go', TWO, {
      ...TWO,
      leagues: ['Westside', 'Eastside', 'Northside'],
      above: true
    }),
    ...both(
      'a group and a block above come',
      'a group and a block above go',
      TWO,
      { ...TWO, groups: ['Majors', 'Minors'], above: true }
    ),
    ...line(
      'a warning goes and the card below changes',
      'a warning comes and the card below changes',
      { ...TWO, asks: true, early: [ONE] },
      { ...TWO, early: [OTHER, THIRD] }
    ),
    change('the table comes', { ...TWO, groups: [] }, TWO)
  ]
}

export default job

/** A result without the slides of a line's own ease, and how many it had. */
function judged(result: JobResult): { result: JobResult; dropped: number } {
  const { mode, label, report } = result
  const most = grown.get(label)
  if (mode !== 'reduced' || report === undefined || most === undefined)
    return { result, dropped: 0 }
  // The page has no gap to add; half a pixel is for rounding.
  const flags = report.flags.filter(
    ({ kind, px }) =>
      !(kind === 'reduced-slide' && px !== undefined && px <= most + 0.5)
  )
  return {
    result: { ...result, report: { ...report, flags } },
    dropped: report.flags.length - flags.length
  }
}

async function main(): Promise<void> {
  const { out: reports, modes } = parseArgs([
    __filename,
    ...process.argv.slice(2)
  ])
  const refused = refusal(process.platform, process.env)
  if (refused !== null) throw new Error(refused)
  mkdirSync(reports, { recursive: true })
  const browser = (await localChrome.launch(
    launchOptions(process.getuid?.(), process.env)
  )) as unknown as JobBrowser
  try {
    const all = (
      await runJob(job, browser, reports, modes, () => undefined)
    ).map(judged)
    for (const { result, dropped } of all) {
      const flags = result.report?.flags ?? []
      const said =
        result.error ??
        (flags.length > 0
          ? flags.map(f => `${f.kind}: ${f.detail}`).join('; ')
          : `${result.report?.frames ?? 0} frames, clean`)
      const eased =
        dropped === 0
          ? ''
          : ` (${dropped} slides of its lines' own ${grown.get(result.label) ?? 0} px dropped)`
      console.log(
        `${result.error !== undefined ? 'ERR ' : flags.length > 0 ? 'FLAG' : 'ok  '} ${result.mode.padEnd(7)} ${result.label}: ${said}${eased}`
      )
    }
    const results = all.map(({ result }) => result)
    writeFileSync(
      join(reports, 'summary.json'),
      JSON.stringify(summaryOf(results), null, 1) + '\n'
    )
    const flagged = results.filter(r => (r.report?.flags.length ?? 0) > 0)
    console.log(
      `motion check: ${results.length} checks, ${flagged.length} flagged, ${results.filter(r => r.error !== undefined).length} errors; reports in ${reports}`
    )
    process.exitCode = exitCode(results)
  } finally {
    await browser.close()
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(
      `error: ${error instanceof Error ? error.message : String(error)}`
    )
    process.exit(2)
  })
}
