import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import type { JobPage, MotionJob, MotionStep } from '../core/motionCli'

/**
 * A motion job (`npm run -s motion-check -- e2e/motion/assignPitcher.ts`):
 * "Team pitches to itself" in the Assign pitcher sheet, coming and going as
 * the game's rules change under the open sheet, and faint, chosen, while the
 * game is read again (the fill of the chosen card is a colour, which the
 * check does not sample: `scoringUiPolish.test.tsx` holds its easing); and "Team" at P on the Defense tab, cleared, brought
 * back by Cancel, and dropped on by a fielder. It bundles both
 * (`assignPitcherScreens.tsx`) and opens them from the disk, so it needs no
 * stack, and removes the bundle as the process ends.
 */
const out = mkdtempSync(join(tmpdir(), 'assign-pitcher-'))
process.once('exit', () => {
  rmSync(out, { recursive: true, force: true })
})
const bundled = spawnSync(
  process.execPath,
  [
    join(__dirname, 'bundle.mjs'),
    join(__dirname, 'assignPitcherScreens.tsx'),
    out
  ],
  { stdio: 'inherit' }
)
if (bundled.status !== 0) throw new Error('the sheet did not bundle')
const url = pathToFileURL(join(out, 'index.html')).href

const CARD = '[aria-label^="Team pitches to itself"]'

/** Calls one of the page's switches (`window.sheet`). */
async function call(
  page: JobPage,
  name: keyof Window['sheet'],
  on: boolean
): Promise<void> {
  await page.evaluate(
    (key: string, value: boolean) => {
      ;(window.sheet as unknown as Record<string, (given: boolean) => void>)[
        key
      ](value)
    },
    name,
    on
  )
}
const square = (position: string): string =>
  `[data-roster-target="defense-${position}"]`
async function click(page: JobPage, selector: string): Promise<void> {
  await page.waitForSelector(selector)
  await page.evaluate((wanted: string) => {
    document.querySelector<HTMLElement>(wanted)!.click()
  }, selector)
}
const wait = async (page: JobPage, ms: number): Promise<void> => {
  await page.evaluate(
    async (time: number) =>
      await new Promise(resolve => setTimeout(resolve, time)),
    ms
  )
}
async function centre(
  page: JobPage,
  selector: string
): Promise<{ x: number; y: number }> {
  return await page.evaluate((wanted: string) => {
    const box = document.querySelector(wanted)!.getBoundingClientRect()
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  }, selector)
}
const step = (
  label: string,
  name: keyof Window['sheet'],
  on: boolean
): MotionStep => ({
  label,
  act: async page => {
    await call(page, name, on)
  }
})

const job: MotionJob = {
  url,
  viewport: { width: 390, height: 844 },
  quietMs: 500,
  stripAlways: true,
  steps: [
    {
      label: 'the card leaves as the rules stop allowing it',
      prepare: async page => {
        await page.waitForSelector(CARD)
        // The sheet has risen.
        await wait(page, 900)
      },
      act: async page => {
        await call(page, 'offer', false)
      }
    },
    step('the card arrives as the rules allow it', 'offer', true),
    {
      label: 'the chosen card goes faint as the game is read again',
      prepare: async page => {
        await click(page, CARD)
        await page.waitForSelector(`${CARD}[aria-selected="true"]`)
        await wait(page, 500)
      },
      act: async page => {
        await call(page, 'refresh', true)
      }
    },
    step('the card comes back', 'refresh', false),
    {
      label: 'defense: a tap empties P',
      prepare: async page => {
        await page.goto(`${url}?screen=defense`)
        await click(page, '[aria-label="Defense"]')
        await page.waitForSelector(square('P'))
        await wait(page, 900)
      },
      act: async page => {
        await click(page, square('P'))
      }
    },
    {
      label: 'defense: Cancel brings Team back',
      act: async page => {
        await click(page, '[aria-label="Cancel"]')
      }
    },
    {
      label: 'defense: a fielder dropped on Team',
      prepare: async page => {
        const from = await centre(page, square('C'))
        const to = await centre(page, square('P'))
        await page.mouse.move(from.x, from.y)
        await page.mouse.down()
        await page.mouse.move(to.x, to.y, { steps: 12 })
        await wait(page, 500)
      },
      act: async page => {
        await page.mouse.up()
      }
    },
    {
      label: 'defense: Clear empties the field',
      act: async page => {
        await click(page, '[aria-label="Clear Defense"]')
      }
    }
  ]
}

export default job
