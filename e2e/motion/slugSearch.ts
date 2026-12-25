import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import type { JobPage, MotionJob, MotionStep } from '../core/motionCli'

/**
 * A motion job (`npm run -s motion-check -- e2e/motion/slugSearch.ts`): what an
 * answer changes in the Search tab, at a phone's width and a desktop's: its
 * rows, its place pills and the lines above them. It bundles the screen over
 * a fake search socket (`slugScreens.tsx`) as it loads and opens it from the
 * disk, so it needs no stack, and removes the bundle as the process ends.
 */
const out = mkdtempSync(join(tmpdir(), 'slug-search-'))
process.once('exit', () => {
  rmSync(out, { recursive: true, force: true })
})
const bundled = spawnSync(
  process.execPath,
  [join(__dirname, 'bundle.mjs'), join(__dirname, 'slugScreens.tsx'), out],
  { stdio: 'inherit' }
)
if (bundled.status !== 0) throw new Error('the screens did not bundle')
const url = `${pathToFileURL(join(out, 'index.html')).href}?screen=search`

const FIELD = 'input[aria-label="Search leagues, divisions, teams and people"]'

/** Puts `text` in the field in place of what it holds, which asks for it. */
async function type(page: JobPage, text: string): Promise<void> {
  await page.click(FIELD, { count: 3 })
  await page.keyboard.press('Backspace')
  await page.type(FIELD, text)
}
const answer = async (page: JobPage, name: string): Promise<void> => {
  await page.evaluate((key: string) => {
    window.answer(key as Parameters<typeof window.answer>[0])
  }, name)
}
const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}
const press = async (page: JobPage, label: string): Promise<void> => {
  await page.click(`[aria-label="${label}"]`)
}

/** Asks for `text`, whose answer `name` is the change. */
const answered = (label: string, text: string, name: string): MotionStep => ({
  label,
  prepare: async page => {
    await type(page, text)
  },
  act: async page => {
    await answer(page, name)
  }
})

const steps: MotionStep[] = [
  answered('the first rows open', 'freeman', 'several'),
  answered('several rows become the one a slug finds', 'fref-7k2q9xwd', 'slug'),
  answered('that row becomes none', 'fref-7k2q9xw', 'none'),
  answered('none become several', 'freeman', 'several'),
  {
    label: 'the same rows in another order',
    act: async page => {
      await answer(page, 'reordered')
    }
  },
  answered('several rows become none', 'zzzz', 'none'),
  answered('several once more', 'freeman', 'several'),
  answered('several rows become many', 'free', 'many'),
  answered('many rows become one team', 'freemano-7k2q9xwd', 'teamSlug'),
  answered('one row becomes another', 'shoo-7k2q9xwd', 'stranger'),
  answered('several again', 'freeman', 'several'),
  answered('the place pills come', 'san di', 'places'),
  answered('other place pills', 'san', 'otherPlaces'),
  answered('a slug sends the pills away', 'fref-7k2q9xwd', 'slug'),
  answered('several for the lines', 'freeman', 'several'),
  {
    label: 'a refused follow says so',
    act: async page => {
      await press(page, 'Follow Freeman Hawks')
    }
  },
  {
    label: 'a refused search says so',
    prepare: async page => {
      await type(page, 'freem')
    },
    act: async page => {
      await page.evaluate(() => {
        window.refuse()
      })
    }
  },
  {
    label: 'typing again closes that line',
    act: async page => {
      await page.keyboard.type('a')
    }
  },
  {
    label: 'the connection drops',
    act: async page => {
      await page.evaluate(() => {
        window.online(false)
      })
    }
  },
  {
    label: 'the connection is back',
    act: async page => {
      await page.evaluate(() => {
        window.online(true)
      })
      await page.waitForFunction(
        () =>
          !Array.from(document.querySelectorAll('[role="alert"]')).some(
            node =>
              node.closest('[aria-hidden="true"]') === null &&
              node.textContent === 'Search needs a connection.'
          ),
        { timeout: 20000 }
      )
      await answer(page, 'several')
    }
  }
]

/** Every step at one width, the first of which opens the page at it. */
const at = (width: number, height: number): MotionStep[] =>
  steps.map((step, index) => ({
    ...step,
    label: `${width}: ${step.label}`,
    prepare: async page => {
      if (index === 0) {
        await page.setViewport({ width, height })
        await page.goto(url)
        await page.waitForSelector(FIELD)
        // The socket opens a moment after the screen.
        await pause(300)
      }
      await step.prepare?.(page)
    }
  }))

const job: MotionJob = {
  url,
  viewport: { width: 402, height: 874 },
  steps: [...at(402, 874), ...at(1440, 900)]
}

export default job
