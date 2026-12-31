import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { fileSafe, type MotionSamples, seriesOf } from '../core/motion'
import {
  type JobPage,
  type MotionJob,
  type MotionStep,
  parseArgs
} from '../core/motionCli'

/**
 * A motion job (`npm run -s motion-check -- e2e/motion/scoringPrompt.ts`): the
 * prompt over the scoring field, the row over the scoring buttons and the box
 * score beside the field, as each comes, goes and changes. It bundles the
 * scoring screen (`scoringPromptScreen.tsx`) as it loads and opens it from the
 * disk, so it needs no stack, and removes the bundle as the process ends.
 *
 * `detail-comes` never settles: the details glow for as long as
 * they show.
 *
 * As it ends it prints how strongly the prompt, Ball and the Done pill were
 * drawn in each frame, for the steps that change them: a button that goes
 * between dim and lit in one frame is not one of the checker's flags.
 */
const out = mkdtempSync(join(tmpdir(), 'scoring-prompt-'))
process.once('exit', () => {
  printStrengths()
  rmSync(out, { recursive: true, force: true })
})
const bundled = spawnSync(
  process.execPath,
  [
    join(__dirname, 'bundle.mjs'),
    join(__dirname, 'scoringPromptScreen.tsx'),
    out
  ],
  { stdio: 'inherit' }
)
if (bundled.status !== 0) throw new Error('the scoring screen did not bundle')
const url = pathToFileURL(join(out, 'index.html')).href

/** The strengths printed: in each step's report, by what names the element. */
const STRENGTHS: Record<string, string[]> = {
  'roster-lands': ['Assign a pitcher', 'Ball'],
  'done-darkens': ['scoring-done-pill'],
  'done-lights': ['scoring-done-pill']
}

function printStrengths(): void {
  const args = parseArgs(process.argv.slice(2))
  for (const [label, names] of Object.entries(STRENGTHS)) {
    // The run with motion on: its reports may have a folder of their own.
    const file = [
      join(args.out, `${fileSafe(label)}.json`),
      join(args.out, 'motion', `${fileSafe(`${label} (motion)`)}.json`)
    ].find(existsSync)
    if (file === undefined) continue
    const { samples } = JSON.parse(readFileSync(file, 'utf8')) as {
      samples: MotionSamples
    }
    const series = seriesOf(samples)
    for (const name of names) {
      const tracks = [...series]
        .filter(([id]) => samples.tracks[id].label === name)
        .map(([, boxes]) => boxes)
      const seen = samples.frames
        .map((frame, i) => ({
          t: Math.round(frame.t),
          // Not on the page, it is drawn at no strength.
          strength: Math.max(0, ...tracks.map(boxes => boxes[i]?.[4] ?? 0))
        }))
        .filter((at, i, all) => i === 0 || at.strength !== all[i - 1].strength)
      console.log(
        `strength ${label}, ${name}: ${seen.map(({ t, strength }) => `${strength} at ${t} ms`).join(', ')}`
      )
    }
  }
}

const PHONE = { width: 402, height: 874 }
const WIDE = { width: 1200, height: 900 }

// The functions a page runs hold no `??` or `?.`: they reach it as built, whose
// helpers for those are not there.

const landRosters = async (page: JobPage): Promise<void> => {
  await page.evaluate(() => {
    window.landRosters()
  })
}

type Props = Parameters<Window['setPrompt']>[0]

const draw =
  (props: Props) =>
  async (page: JobPage): Promise<void> => {
    await page.evaluate(given => {
      window.setPrompt(given)
    }, props)
  }

/** The rosters of a new game land, in a window of this size. */
const landing = (label: string, viewport = PHONE, query = ''): MotionStep => ({
  label,
  prepare: async page => {
    await page.setViewport(viewport)
    await page.goto(`${url}${query}`)
    await page.waitForFunction(
      () => document.body.innerText.includes('Assign a pitcher'),
      { polling: 50, timeout: 20000 }
    )
  },
  act: landRosters
})

/** The surface alone goes from these props to those. */
const change = (label: string, from: Props, to: Props): MotionStep => ({
  label,
  prepare: async page => {
    await page.setViewport(PHONE)
    await page.goto(`${url}?view=prompt`)
    await page.waitForSelector('[aria-label="Ball"]')
    await draw(from)(page)
  },
  act: draw(to)
})

const TRAJECTORY: Props = {
  instruction: 'Drag up and down for ball trajectory.'
}
const DETAILS: Props = {
  ...TRAJECTORY,
  instructionStatus: 'Home Run',
  instructionDetail: '45° Fly Ball'
}
const PLAY: Props = { instruction: 'Tap or drag the next defender' }
const DONE: Props = { ...PLAY, finishes: true, canFinish: true }
const DARK: Props = { ...DONE, canFinish: false }

const job: MotionJob = {
  url,
  viewport: PHONE,
  stripAlways: true,
  steps: [
    landing('roster-lands'),
    landing('short-roster-lands', PHONE, '?short'),
    change('prompt-comes', {}, { instruction: 'Assign a pitcher' }),
    landing('roster-lands-wide', WIDE),
    change('detail-comes', TRAJECTORY, DETAILS),
    change('detail-goes', DETAILS, TRAJECTORY),
    change('song-comes', {}, { song: true }),
    change('song-goes', { song: true }, {}),
    change('done-comes', PLAY, DONE),
    change('countdown-starts', DONE, { ...DONE, remainingMs: 5000 }),
    change('done-leaves', DONE, PLAY),
    change('done-darkens', DONE, DARK),
    change('done-lights', DARK, DONE)
  ]
}

export default job
