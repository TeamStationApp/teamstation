import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import type { JobPage, MotionJob, MotionStep } from '../core/motionCli'

/**
 * A motion job (`npm run -s motion-check -- e2e/motion/slugMentions.ts`): the
 * chat's mention picker as a slug is looked up in it, at a phone's width and
 * a desktop's: its rows, the line that says what it is doing, and the error
 * of a member the message has no room for. It bundles the picker over a fake
 * engine (`slugScreens.tsx`) as it loads and opens it from the disk, so it
 * needs no stack, and removes the bundle as the process ends.
 */
const out = mkdtempSync(join(tmpdir(), 'slug-mentions-'))
process.once('exit', () => {
  rmSync(out, { recursive: true, force: true })
})
const bundled = spawnSync(
  process.execPath,
  [join(__dirname, 'bundle.mjs'), join(__dirname, 'slugScreens.tsx'), out],
  { stdio: 'inherit' }
)
if (bundled.status !== 0) throw new Error('the screens did not bundle')
const url = `${pathToFileURL(join(out, 'index.html')).href}?screen=mentions`

const FIELD = 'input[aria-label="Search members"]'
/**
 * Part of every member's name or role. The field never goes empty: its Clear
 * control, which every field shares, comes and goes at once.
 */
const EVERYBODY = 'a'

/** Puts `text` in the field in one go, as a paste over what it holds does. */
const paste = async (page: JobPage, text: string): Promise<void> => {
  await page.evaluate(
    (css: string, next: string) => {
      const field = document.querySelector<HTMLInputElement>(css)!
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value'
      )!.set!.call(field, next)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    },
    FIELD,
    text
  )
}
const pasted = (label: string, text: string): MotionStep => ({
  label,
  act: async page => {
    await paste(page, text)
  }
})
const answered = (
  label: string,
  name: 'member' | 'stranger' | 'failed'
): MotionStep => ({
  label,
  act: async page => {
    await page.evaluate((key: string) => {
      window.person(key as Parameters<typeof window.person>[0])
    }, name)
  }
})

const steps: MotionStep[] = [
  pasted('a slug takes the rows and opens the line', 'fref-7k2q9xwd'),
  answered('the member’s row opens and the line closes', 'member'),
  pasted('everybody again', EVERYBODY),
  pasted('a role leaves two', 'player'),
  pasted('another slug is looked for', 'aarj-7k2q9xwd'),
  answered('no member: the line changes', 'stranger'),
  pasted('a third slug: the line changes back', 'shoo-7k2q9xwd'),
  answered('the lookup fails: the line changes', 'failed'),
  pasted('everybody once more, and the line closes', EVERYBODY),
  {
    label: 'a member the message has no room for',
    act: async page => {
      await page.click('[data-testid^="chat-mention-member-"]')
    }
  },
  {
    label: 'there is room again, and the error closes',
    act: async page => {
      await page.evaluate(() => {
        window.room()
      })
    }
  }
]

/** Every step at one width, the first of which opens the page at it. */
const at = (width: number, height: number): MotionStep[] =>
  steps.map((step, index) => ({
    ...step,
    label: `${width}: ${step.label}`,
    prepare: async page => {
      if (index > 0) return
      await page.setViewport({ width, height })
      await page.goto(url)
      await page.waitForSelector(FIELD)
      await paste(page, EVERYBODY)
      // The picker slides up as it opens.
      await new Promise(resolve => setTimeout(resolve, 1000))
    }
  }))

const job: MotionJob = {
  url,
  viewport: { width: 402, height: 874 },
  steps: [...at(402, 874), ...at(1440, 900)]
}

export default job
