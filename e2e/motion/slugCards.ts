import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import type { JobPage, MotionJob, MotionStep } from '../core/motionCli'

/**
 * A motion job (`npm run -s motion-check -- e2e/motion/slugCards.ts`): the
 * slug on a hero card, at a phone's width and a desktop's. On the Player page
 * it arrives with the Message pill, is copied, fails to be, and stands under
 * the line a refused conversation opens; on the Team page its line opens when
 * the detail shown had no slug, and closes when a read brings none; on the
 * Division page it comes with the People pill, in one row and, at 320 points,
 * in the two that the longest slug takes. It
 * bundles the screens over fake clients (`slugScreens.tsx`) as it loads and
 * opens them from the disk, so it needs no stack, and removes the bundle as
 * the process ends.
 */
const out = mkdtempSync(join(tmpdir(), 'slug-cards-'))
process.once('exit', () => {
  rmSync(out, { recursive: true, force: true })
})
const bundled = spawnSync(
  process.execPath,
  [join(__dirname, 'bundle.mjs'), join(__dirname, 'slugScreens.tsx'), out],
  { stdio: 'inherit' }
)
if (bundled.status !== 0) throw new Error('the screens did not bundle')
const page = pathToFileURL(join(out, 'index.html')).href

const COPY = '[data-testid="hero-slug-copy"]'
const PILL = '[data-testid="person-message"]'
/** Longer than the copy button says what became of a press. */
const TOLD_MS = 2400

const wait = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** Copies, and watches until the icon has gone back. */
const copied = (label: string, works: boolean): MotionStep => ({
  label,
  // What it says is read out, never seen.
  ignore: ['Slug copied', 'The slug could not be copied'],
  prepare: async tab => {
    await tab.evaluate((on: boolean) => {
      window.mayCopy(on)
    }, works)
  },
  act: async tab => {
    await tab.click(COPY)
    await wait(TOLD_MS)
  }
})
const started = (label: string, refused: boolean): MotionStep => ({
  label,
  prepare: async tab => {
    await tab.evaluate((on: boolean) => {
      window.refuseStart(on)
    }, refused)
  },
  act: async tab => {
    await tab.click(PILL)
  }
})
const teamRead = (label: string, slug: boolean): MotionStep => ({
  label,
  act: async tab => {
    await tab.evaluate((on: boolean) => {
      window.teamHasSlug(on)
    }, slug)
  }
})

const PLAYER: MotionStep[] = [
  {
    label: 'the slug and Message come to the card',
    act: async tab => {
      await tab.evaluate(async () => {
        await window.playerAnswers()
      })
      await tab.waitForSelector(PILL)
    }
  },
  copied('the slug is copied: a check, and the icon again', true),
  copied('it cannot be copied: a cross, and the icon again', false),
  started('a refused conversation opens its line above the row', true),
  started('one that starts closes the line', false)
]
const TEAM: MotionStep[] = [
  teamRead('a read brings a slug the stored detail had not', true),
  teamRead('a read brings none, and the line closes', false)
]

/** A slug's most: a base of 30 characters, a hyphen and a random part. */
const LONGEST = 'silverbrookthunderbirdsofnorth-4f8m'
const divisionRead = (slug: string): MotionStep[] => [
  {
    label: 'the slug comes to the card, and People joins the pills',
    act: async tab => {
      await tab.evaluate((given: string) => {
        window.divisionAnswers(given)
      }, slug)
      await tab.waitForSelector('[role="tab"][aria-label="People"]')
    }
  }
]

/** A screen's steps at one width, the first of which opens it. */
const at = (
  screen: string,
  steps: MotionStep[],
  width: number,
  height: number
): MotionStep[] =>
  steps.map((step, index) => ({
    ...step,
    label: `${width} ${screen}: ${step.label}`,
    prepare: async (tab: JobPage) => {
      if (index === 0) {
        await tab.setViewport({ width, height })
        await tab.goto(`${page}?screen=${screen}`)
        // Its lists have answered, and nothing moves but what a step changes.
        await tab.waitForSelector('[role="tab"]')
        await wait(1000)
      }
      await step.prepare?.(tab)
    }
  }))

const job: MotionJob = {
  url: `${page}?screen=player`,
  viewport: { width: 402, height: 874 },
  steps: [
    [402, 874],
    [1440, 900]
  ].flatMap(([width, height]) => [
    ...at('player', PLAYER, width, height),
    ...at('team', TEAM, width, height),
    ...at('division', divisionRead('spring-4f8m'), width, height),
    ...(width === 402 ? at('division', divisionRead(LONGEST), 320, 693) : [])
  ])
}

export default job
