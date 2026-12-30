import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import type { JobPage, MotionJob, MotionStep } from '../core/motionCli'
import type { Run } from './interleagueTableScreens'

/**
 * A motion job (`npm run -s motion-check -- e2e/motion/interleagueTable.ts
 * [--out <dir>] --mode motion`, on a test machine, after
 * `npx puppeteer browsers install chrome` on a fresh one):
 * what the Auto-Scheduler's step 6 never does while it is on show, as groups
 * are made on a page of their own: a group, a league's row and a second
 * division of a league coming and going, each by itself and with what is above
 * the table, a card under it changing its lines as the step's warning comes or
 * goes, and the table coming for the line that stands in its place. It
 * bundles the table over invented leagues (`interleagueTableScreens.tsx`), so
 * it needs no stack, and removes the bundle as the process ends.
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

const open = async (page: JobPage, run: Run): Promise<void> => {
  await page.goto(`${url}?run=${encodeURIComponent(JSON.stringify(run))}`)
  await page.waitForSelector('[dir="auto"]')
  await settled(page)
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

const job: MotionJob = {
  url,
  viewport: { width: 1280, height: 900 },
  stripAlways: true,
  steps: [
    ...both('a group comes', 'a group goes', TWO, {
      ...TWO,
      groups: ['Majors', 'Minors']
    }),
    ...both('a row comes', 'a row goes', TWO, {
      ...TWO,
      leagues: ['Westside', 'Eastside', 'Northside']
    }),
    ...both('a second division comes', 'a second division goes', TWO, {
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
    ...both(
      'a warning goes and the card below changes',
      'a warning comes and the card below changes',
      { ...TWO, asks: true, early: [ONE] },
      { ...TWO, early: [OTHER, THIRD] }
    ),
    change('the table comes', { ...TWO, groups: [] }, TWO)
  ]
}

export default job
