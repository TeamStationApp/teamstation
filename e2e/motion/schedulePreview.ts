import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import type { Accepted } from '../core/motion'
import type { JobPage, MotionJob, MotionStep } from '../core/motionCli'

/**
 * A motion job (`npm run -s motion-check -- e2e/motion/schedulePreview.ts
 * [--out <dir>]`, on a test machine): each change of a schedule's preview and
 * of the Auto-Scheduler's build that `schedule/auto-scheduler/build-together`
 * makes, whose shared browsers can't sample frames. It bundles both screens
 * over an invented league (`schedulePreviewScreens.tsx`), so it needs no
 * stack, and removes the bundle as the process ends.
 */
const out = mkdtempSync(join(tmpdir(), 'schedule-preview-'))
process.once('exit', () => {
  rmSync(out, { recursive: true, force: true })
})
const bundled = spawnSync(
  process.execPath,
  [
    join(__dirname, 'bundle.mjs'),
    join(__dirname, 'schedulePreviewScreens.tsx'),
    out
  ],
  { stdio: 'inherit' }
)
if (bundled.status !== 0) throw new Error('the preview did not bundle')
const url = pathToFileURL(join(out, 'index.html')).href

const RED = 'Option 1 · Recommended'

const settled = async (page: JobPage, ms = 900): Promise<void> => {
  await page.evaluate(
    async (wait: number) =>
      await new Promise(resolve => setTimeout(resolve, wait)),
    ms
  )
}

/** Clicks the last thing on the page with this name, its label or its text. */
const tap = async (page: JobPage, name: string): Promise<void> => {
  const found = await page.evaluate((wanted: string) => {
    const nodes = Array.from(
      document.querySelectorAll<HTMLElement>(
        '[role="button"], [role="tab"], [role="radio"], [aria-label]'
      )
    ).filter(
      node =>
        node.closest('[aria-hidden="true"], [inert]') === null &&
        (node.getAttribute('aria-label') === wanted ||
          node.innerText.trim() === wanted)
    )
    const last = nodes[nodes.length - 1]
    if (last === undefined) return false
    last.click()
    return true
  }, name)
  if (!found) throw new Error(`Nothing to tap: ${name}`)
}

const show = async (page: JobPage, text: string): Promise<void> => {
  await page.evaluate((wanted: string) => {
    const node = Array.from(
      document.querySelectorAll<HTMLElement>('div, span')
    ).find(each => each.childElementCount === 0 && each.textContent === wanted)
    if (node === undefined) throw new Error(`Not on the page: ${wanted}`)
    node.scrollIntoView({ block: 'center' })
  }, text)
  await settled(page, 500)
}

/** Stands at the page's own foot, without the room the bundle keeps under it. */
const toFoot = async (page: JobPage): Promise<void> => {
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-page-end', '')
  })
  await show(page, 'Publish this option')
}

const opened = async (page: JobPage, query: string): Promise<void> => {
  await page.goto(`${url}${query}`)
  await page.waitForFunction(
    () =>
      document.body.innerText.includes('Publish this option') ||
      document.body.innerText.includes('Build Schedule'),
    { polling: 50, timeout: 20_000 }
  )
  await settled(page)
}

/** A dialog's own frame draws nothing: its backdrop and its card ease. */
const FRAME = ['[dialog]']
/**
 * What a turn of the page moves with no motion of its own. The pinned rows are
 * measured at once inside the box that eases over them, and nothing is drawn in
 * the room at the page's foot. The options ride the page that slides in, whose
 * pill is a new one at its side.
 */
const TURN: Accepted[] = [
  'previewPinnedRows',
  'pinnedSpacer',
  'glass-tab-pill',
  'glass-tab-face-active',
  RED
]
/** A cell of the grid gives its place to its field at once, as a table's does. */
const CELLS: Accepted[] = [/^grid-cell-/, /^\d+$/]

/** A button that is at work shows its spinner in its words' place, everywhere. */
const PUBLISHING: Accepted[] = [
  'pinnedSpacer',
  '[progressbar]',
  'Publish this option'
]
/** In a browser the build window goes at once, for the preview or on Cancel. */
const WINDOW: Accepted[] = [
  'schedule-build-modal',
  'schedule-build-log',
  'settings-pill-button',
  'Building schedule',
  'Cancel',
  /Placing practices…$/
]

/** One tap, on a page just opened and brought there by other taps. */
const step = (
  label: string,
  name: string,
  { before = [], query = '', at, foot = false, ignore = [] }: Reached = {}
): MotionStep => ({
  label,
  prepare: async page => {
    await opened(page, query)
    for (const each of before) {
      await tap(page, each)
      await settled(page)
    }
    if (at !== undefined) await show(page, at)
    if (foot) await toFoot(page)
  },
  act: async page => {
    await tap(page, name)
  },
  ignore: [...FRAME, ...ignore]
})
interface Reached {
  /** What is tapped first. */
  before?: string[]
  query?: string
  /** What is scrolled into view. */
  at?: string
  /** At the page's foot. */
  foot?: boolean
  ignore?: Accepted[]
}

/** Add game filled in but for its start, over the Hawks' Wednesday practice. */
const FILLED = [
  'Add game',
  'Home: Choose',
  'Foxes',
  'Away: Choose',
  'Owls',
  'Field: Choose',
  'Example Park/Field 1',
  'Size: Choose',
  '46/60'
]
const DATED = [...FILLED, 'Date: Choose', 'Choose 2027-03-03', 'Use date']
const TIMED = [
  ...DATED,
  'Start: Choose',
  'Hour 05',
  'Minute 00',
  'Period PM',
  'Use time'
]

/**
 * One tap the server answers late, by a whole second and a half, with each
 * game's ✕ held meanwhile. Their faintness is no change of place or of what
 * is drawn, which is all the check flags, so this looks at it itself: every
 * frame's weakest and strongest ✕, which ease down together and back.
 */
const held = (
  label: string,
  name: string,
  { before = [], back, ignore = [] }: Held = {}
): MotionStep => ({
  label,
  prepare: async page => {
    await opened(page, '?slow')
    for (const each of before) {
      if (each === REJECT) await tapReject(page)
      else await tap(page, each)
      await settled(page, each === 'Reject' ? 2500 : 900)
    }
    await page.evaluate(() => {
      document
        .querySelector('[data-testid="preview-week"]')!
        .scrollIntoView({ block: 'start' })
    })
    await settled(page, 500)
  },
  act: async page => {
    await page.evaluate(() => {
      const seen: number[][] = []
      Object.assign(window, { crosses: seen })
      const look = (): void => {
        const all = Array.from(
          document.querySelectorAll('[aria-label^="Reject "]')
        ).map(node => Number(getComputedStyle(node).opacity))
        seen.push([Math.min(...all), Math.max(...all)])
        requestAnimationFrame(look)
      }
      look()
    })
    await tap(page, name)
    if (back !== undefined) {
      await settled(page, 1000)
      await tap(page, back)
    }
    await settled(page, 2500)
    const seen: number[][] = await page.evaluate(
      () => (window as unknown as { crosses: number[][] }).crosses
    )
    const faint = seen.findIndex(([, most]) => most <= 0.4)
    if (faint < 0 || seen[0][0] < 1 || seen[seen.length - 1][0] < 1)
      throw new Error('the ✕ did not go faint and come back')
    const between = (frames: number[][]): number =>
      frames.filter(([least, most]) => most > 0.42 && least < 0.98).length
    const [down, up] = [
      between(seen.slice(0, faint)),
      between(seen.slice(faint))
    ]
    if (down < 3 || up < 3)
      throw new Error(
        `the ✕ jumped: ${down} frames between full and faint going, ${up} coming back`
      )
  },
  ignore: [...FRAME, ...ignore]
})
interface Held {
  /** What is tapped first; `REJECT` is the first game's ✕. */
  before?: string[]
  /** What lets go of them, tapped once they are faint: an answer otherwise. */
  back?: string
  ignore?: Accepted[]
}
const REJECT = 'first ✕'
const tapReject = async (page: JobPage): Promise<void> => {
  await page.evaluate(() => {
    document.querySelector<HTMLElement>('[aria-label^="Reject "]')!.click()
  })
}

const SCHEDULER = '?page=scheduler'
const NEITHER = '?page=scheduler&neither'

/** Types a number of games into the Majors' cell, and leaves it. */
const games = async (
  page: JobPage,
  from: number,
  to: number
): Promise<void> => {
  await tap(page, `Majors Games: ${from}`)
  await settled(page, 300)
  await page.keyboard.type(String(to))
}

const job: MotionJob = {
  url,
  viewport: { width: 1280, height: 1400 },
  stripAlways: true,
  steps: [
    step('tab-games', 'Games', { ignore: TURN }),
    step('tab-practices', 'Practices', { before: ['Games'], ignore: TURN }),
    step('tab-fairness', 'Fairness', { before: ['Practices'], ignore: TURN }),
    step('tab-back', 'All Events', { before: ['Fairness'], ignore: TURN }),
    step('fairness-division', 'Minors', { before: ['Fairness'] }),
    step('empty-fairness', 'Fairness', {
      query: '?practices-only',
      ignore: TURN
    }),
    step('option-two', 'Option 2'),
    step('option-without-shortfalls', 'Option 3', { before: ['Option 2'] }),
    step('option-back', RED, { before: ['Option 3'] }),
    step('filter-division', 'Majors'),
    step('filter-to-nothing', 'XMPL PRK/Field 2', {
      before: ['Foxes']
    }),
    step('filter-back', 'All fields', {
      before: ['Foxes', 'XMPL PRK/Field 2']
    }),
    step('shortfalls-open', 'Show all 7 shortfalls'),
    step('add-game-division', 'Division: Majors', { before: ['Add game'] }),
    step('add-game-home', 'Home: Choose', { before: ['Add game'] }),
    step('add-game-home-chosen', 'Foxes', {
      before: ['Add game', 'Home: Choose'],
      // The row's name for a screen reader; the value it shows fades.
      ignore: [/^Home: /]
    }),
    step('add-game-size', 'Size: Choose', { before: FILLED.slice(0, 7) }),
    step('warning-comes', 'Use time', {
      before: TIMED.slice(0, -1),
      // As with Home, only the row's name.
      ignore: [/^Start: /]
    }),
    step('practice-leaves', 'Add this game', { before: TIMED }),
    step('recalculate-line', 'Add this game', {
      before: TIMED,
      foot: true,
      ignore: ['pinnedSpacer']
    }),
    step('publish', 'Publish this option', { ignore: PUBLISHING }),
    step('publish-foot', 'Publish this option', {
      foot: true,
      ignore: PUBLISHING
    }),
    held('publish-late', 'Publish this option', { ignore: PUBLISHING }),
    held('add-game-late', 'Add this game', { before: TIMED }),
    held('recalculate-held', 'Recalculate', {
      before: [REJECT, 'Reject'],
      back: 'Cancel',
      ignore: WINDOW
    }),
    step('question-comes', 'Build Schedule', {
      query: SCHEDULER,
      at: 'Build Schedule'
    }),
    step('question-goes', 'Cancel', {
      query: SCHEDULER,
      before: ['Build Schedule']
    }),
    step('question-answered', 'Work around them', {
      query: SCHEDULER,
      before: ['Build Schedule'],
      at: 'Build Schedule'
    }),
    step('build-canceled', 'Cancel', {
      query: SCHEDULER,
      before: ['Build Schedule', 'Work around them'],
      at: 'Build Schedule',
      ignore: WINDOW
    }),
    {
      label: 'last-warning-goes',
      prepare: async page => {
        await page.setViewport({ width: 1280, height: 3400 })
        await opened(page, NEITHER)
        await games(page, 0, 8)
      },
      act: async page => {
        await page.keyboard.press('Enter')
      },
      ignore: CELLS
    },
    {
      label: 'warning-comes-alone',
      prepare: async page => {
        await games(page, 8, 0)
      },
      act: async page => {
        await page.keyboard.press('Enter')
      },
      ignore: CELLS
    }
  ]
}

export default job
