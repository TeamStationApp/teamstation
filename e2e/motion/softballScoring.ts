import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import type { JobPage, MotionJob, MotionStep } from '../core/motionCli'
import { UNSEEN_BOXES } from '../rigs/scoring/motionSteps'

/**
 * A motion job (`npm run -s motion-check -- e2e/motion/softballScoring.ts`):
 * what the scoring screen adds for softball. The message at game start and
 * the one it gives way to, the rule choices sheet with its chosen mark and
 * its error line, a rule notice coming, giving way to the next and leaving,
 * and the held Undo's list with its dim. It bundles those parts over a fake
 * client (`softballScoringScreens.tsx`) and opens them from the disk, so it
 * needs no stack, and removes the bundle as the process ends.
 */
const out = mkdtempSync(join(tmpdir(), 'softball-scoring-'))
process.once('exit', () => {
  rmSync(out, { recursive: true, force: true })
})
const bundled = spawnSync(
  process.execPath,
  [
    join(__dirname, 'bundle.mjs'),
    join(__dirname, 'softballScoringScreens.tsx'),
    out
  ],
  { stdio: 'inherit' }
)
if (bundled.status !== 0) throw new Error('the scoring parts did not bundle')

type Scoring = Window['scoring']

/** Calls one of the page's switches (`window.scoring`). */
const call = async <K extends keyof Scoring>(
  page: JobPage,
  name: K,
  value: Parameters<Scoring[K]>[0]
): Promise<void> => {
  await page.evaluate(
    `window.scoring[${JSON.stringify(name)}](${JSON.stringify(value)})`
  )
}

/** Presses the control whose name starts with `label`, sent as text. */
async function press(page: JobPage, label: string): Promise<void> {
  const found = `[...document.querySelectorAll('[role="button"], [role="radio"]')]
    .find(node => node.closest('[aria-hidden="true"]') === null
      && [node.getAttribute('aria-label'), node.textContent]
        .some(said => said !== null && said.startsWith(${JSON.stringify(label)})))`
  await page.waitForFunction(`${found} !== undefined`, { timeout: 8000 })
  await page.evaluate(`${found}.click()`)
}

const step = (
  label: string,
  act: (page: JobPage) => Promise<unknown>
): MotionStep => ({ label, ignore: UNSEEN_BOXES, act })

/** A pitch button's place, which a notice coming or going never moves. */
const still = async (page: JobPage): Promise<string> =>
  String(
    await page.evaluate(
      `JSON.stringify(document.querySelector('[data-testid="pitch-control"]').getBoundingClientRect())`
    )
  )
/** `act`, with the control above the strip measured before and after it. */
const unmoved = (
  label: string,
  act: (page: JobPage) => Promise<unknown>
): MotionStep => ({
  label,
  act: async page => {
    const before = await still(page)
    await act(page)
    await page.evaluate(
      'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))'
    )
    const after = await still(page)
    if (after !== before) throw new Error(`the control moved: ${after}`)
  }
})

const job: MotionJob = {
  url: pathToFileURL(join(out, 'index.html')).href,
  viewport: { width: 390, height: 844 },
  quietMs: 500,
  stripAlways: true,
  steps: [
    step('the message at game start comes', async page => {
      await call(page, 'message', 'choices')
    }),
    step('it gives way to "Assign a pitcher"', async page => {
      await call(page, 'message', 'pitcher')
    }),
    step('the last message goes', async page => {
      await call(page, 'message', null)
    }),
    step('the rule choices sheet rises', async page => {
      await call(page, 'sheet', true)
    }),
    step('an answer is marked', async page => {
      await press(page, 'Each team its own')
    }),
    step('the mark moves to another answer', async page => {
      await press(page, 'Lower limit')
    }),
    step('a refused answer’s error line grows in', async page => {
      await press(page, 'Start with these rules')
    }),
    step('the next try takes the line away', async page => {
      await press(page, 'Start with these rules')
    }),
    step('the sheet leaves', async page => {
      await call(page, 'sheet', false)
    }),
    unmoved('a rule notice rises', async page => {
      await call(page, 'notice', 'overLimit')
    }),
    unmoved('a second one takes its place', async page => {
      await call(page, 'notice', 'emptySpot')
    }),
    unmoved('the notice leaves on a tap', async page => {
      await press(page, 'Empty spot')
    }),
    step('the held Undo’s list opens', async page => {
      await call(page, 'history', true)
    }),
    step('the list shrinks back', async page => {
      await call(page, 'history', false)
    })
  ]
}

export default job
