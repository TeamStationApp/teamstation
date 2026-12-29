import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import type { JobPage, MotionJob, MotionStep } from '../core/motionCli'

/**
 * A motion job (`npm run -s motion-check -- e2e/motion/playerStats.ts`): a
 * player's Stats tab as its filter moves between a career, softball games and
 * Baseball ones, which bring and take columns, the "Opponent division" table
 * and the pitching card. It bundles the tab (`playerStatsScreens.tsx`) and
 * opens it from the disk, so it needs no stack, and removes the bundle as the
 * process ends.
 */
const out = mkdtempSync(join(tmpdir(), 'player-stats-'))
process.once('exit', () => {
  rmSync(out, { recursive: true, force: true })
})
const bundled = spawnSync(
  process.execPath,
  [
    join(__dirname, 'bundle.mjs'),
    join(__dirname, 'playerStatsScreens.tsx'),
    out
  ],
  { stdio: 'inherit' }
)
if (bundled.status !== 0) throw new Error('the Stats tab did not bundle')

/**
 * Presses the control whose label or words start with `label`. The page is
 * sent it as text: a compiled function may call the compiler's own helpers,
 * which the page has not got.
 */
async function press(page: JobPage, label: string): Promise<void> {
  const found = `[...document.querySelectorAll('[role="button"], [role="radio"], [role="tab"]')]
    .find(node => [node.getAttribute('aria-label'), node.textContent]
      .some(said => said !== null && said.startsWith(${JSON.stringify(label)})))`
  await page
    .waitForFunction(`${found} !== undefined`, { timeout: 8000 })
    .catch(() => {
      throw new Error(`nothing on the page is named ${label}`)
    })
  await page.evaluate(`${found}.click()`)
}

/** The filter moved to `choice`, and the figures it asked for arriving. */
const filtered = (label: string, choice: string): MotionStep => ({
  label,
  prepare: async page => {
    await press(page, 'Filter stats')
    await press(page, choice)
    await press(page, 'Show these')
    await page.waitForFunction('window.stats.waiting()')
    // The sheet has left.
    await page.evaluate(
      async () => await new Promise(resolve => setTimeout(resolve, 900))
    )
  },
  act: async page => {
    await page.evaluate(() => {
      window.stats.answer()
    })
  }
})

const job: MotionJob = {
  url: pathToFileURL(join(out, 'index.html')).href,
  viewport: { width: 390, height: 844 },
  quietMs: 500,
  stripAlways: true,
  setup: async page => {
    await page.waitForSelector('[data-testid="opponent-division"]')
  },
  steps: [
    filtered('a career narrows to softball games', 'Lakeside Softball'),
    filtered('softball games give way to Baseball ones', 'Harbor Baseball'),
    filtered('Baseball games give way to softball ones', 'Lakeside Softball'),
    filtered('back to the career', 'Career')
  ]
}

export default job
