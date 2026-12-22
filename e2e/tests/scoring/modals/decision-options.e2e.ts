import { strict as assert } from 'node:assert'

import type { HarnessContext } from '../../../core/spec'
import { defineHarness } from '../../../core/spec'
import {
  cancelSheet,
  type DecisionSheet,
  eachDecisionSheet,
  openReasons,
  PHONE,
  sheetStill,
  whoPutOut
} from '../../../rigs/scoring/decisionSheets'
import {
  rest,
  sampleStep,
  slowMotion,
  startFilm
} from '../../../rigs/scoring/motionSteps'
import {
  basesOf,
  gone,
  labelled,
  overrideBases,
  type Scoring,
  shot,
  shown,
  tap,
  withScoring
} from '../../../rigs/scoring/port/home-runs-a'

/**
 * The sheets that ask the scorer about a play, in a browser's window of a
 * phone's size: each answer a gray pill of its own, spaced from the next, in
 * a sheet that fits them up to 80% of the window; no End Game among them;
 * and the sheet's motion as it opens, goes from one question to the next and
 * leaves, sampled frame by frame with Reduce Motion off and on.
 */

interface Option {
  label: string
  left: number
  top: number
  right: number
  bottom: number
  fill: string
  text: string
  radius: number
}

interface Drawn {
  /** The sheet, and the box its content scrolls in. */
  sheet: { top: number; bottom: number }
  scrolls: boolean
  window: { width: number; height: number }
  options: Option[]
  buttons: string[]
}

/** The sheet up now, with the pills in it: its gray buttons. */
const DRAWN = `(() => {
  const sheet = [...document.querySelectorAll('[data-testid="Scoring sheet"]')].at(-1)
  if (sheet == null) return null
  const content = sheet.querySelector('[data-testid="Scoring sheet content"]')
  const buttons = [...sheet.querySelectorAll('[role="button"], button')]
  const box = node => {
    const { left, top, right, bottom } = node.getBoundingClientRect()
    return { left, top, right, bottom }
  }
  return {
    sheet: box(sheet),
    scrolls: content.scrollHeight > content.clientHeight + 1,
    window: { width: window.innerWidth, height: window.innerHeight },
    buttons: buttons.map(node => String(node.getAttribute('aria-label'))),
    options: buttons
      .filter(node => content.contains(node))
      .map(node => ({
        label: String(node.getAttribute('aria-label')),
        ...box(node),
        fill: getComputedStyle(node).backgroundColor,
        text: getComputedStyle(node.querySelector('[dir]') ?? node).color,
        radius: parseFloat(getComputedStyle(node).borderTopLeftRadius)
      }))
  }
})()`

async function drawn(s: Scoring): Promise<Drawn> {
  await sheetStill(s)
  const now = (await s.page.evaluate(DRAWN)) as Drawn | null
  assert(now != null, 'a scoring sheet is up')
  return now
}

/** At least this far apart, less what a browser rounds a rem by. */
const GAP = 15.5

function assertPills(sheet: DecisionSheet, now: Drawn): void {
  // The tiebreaker's Set Outs is a setting, drawn as its own control.
  const options = now.options.filter(
    option => !option.label.startsWith('Set Outs')
  )
  assert(options.length > 0, `${sheet}: it has options`)
  for (const option of options) {
    const at = `${sheet}: ${option.label}`
    const height = option.bottom - option.top
    assert.equal(option.fill, 'rgb(102, 102, 102)', `${at}: gray`)
    assert.equal(option.text, 'rgb(255, 255, 255)', `${at}: white text`)
    assert(height >= 47.5, `${at}: ${height} px tall`)
    assert(option.radius >= height / 2, `${at}: a pill`)
  }
  for (const [index, one] of options.entries())
    for (const other of options.slice(index + 1)) {
      const across = Math.max(other.left - one.right, one.left - other.right)
      const down = Math.max(other.top - one.bottom, one.top - other.bottom)
      assert(
        Math.max(across, down) >= GAP,
        `${sheet}: ${one.label} and ${other.label} are ${across} by ${down} px apart`
      )
    }
  if (sheet === 'tiebreaker-runner') {
    const lefts = new Set(options.map(option => Math.round(option.left)))
    assert.equal(lefts.size, 2, 'the runners stand in two columns')
  }
  const height = now.sheet.bottom - now.sheet.top
  assert(
    height <= now.window.height * 0.8 + 1,
    `${sheet}: no taller than 80% of the window (${height})`
  )
  if (!now.scrolls)
    assert(
      now.sheet.bottom - Math.max(...options.map(o => o.bottom)) < 120,
      `${sheet}: it hugs its options`
    )
}

/** Every decision sheet, each looked at while it is up. */
async function everySheet(
  ctx: HarnessContext,
  look: (s: Scoring, sheet: DecisionSheet) => Promise<void>,
  after: (s: Scoring) => Promise<void> = async () => undefined
): Promise<void> {
  await withScoring(ctx, { size: PHONE }, async s => {
    await eachDecisionSheet(s, async sheet => {
      await look(s, sheet)
    })
    await after(s)
  })
  await withScoring(ctx, { size: PHONE }, async s => {
    await whoPutOut(s, async sheet => {
      await look(s, sheet)
    })
  })
}

/** Each step of a runner sheet's motion: it opens, asks again, and leaves. */
async function eachStep(
  s: Scoring,
  step: (label: string, act: () => Promise<void>) => Promise<void>
): Promise<void> {
  await overrideBases(s, basesOf(1))
  await shown(s, `${labelled('Ball')}:not([aria-disabled="true"])`, 30000)
  await tap(s, 'Ball')
  let steal = ''
  await step('runner reasons open', async () => {
    steal = await openReasons(s, 'Safe')
  })
  await step('the second question takes their place', async () => {
    await tap(s, 'Passed Ball')
    await shown(s, labelled('YES'))
  })
  // At rest the first question has gone, and the second stands in full.
  await gone(s, steal)
  await s.page.waitForFunction(
    css => {
      let node = document.querySelector(css)
      for (; node != null; node = node.parentElement)
        if (Number(getComputedStyle(node).opacity) < 1) return false
      return document.querySelector(css) != null
    },
    { timeout: 5000 },
    labelled('YES')
  )
  await step('the sheet leaves', async () => {
    await cancelSheet(s, labelled('YES'))
  })
}

/**
 * Those steps measured frame by frame. Nothing films them meanwhile, the
 * check's own strip included, so the page keeps the frames it can draw.
 */
async function sampled(
  ctx: HarnessContext,
  reducedMotion: boolean
): Promise<void> {
  await withScoring(ctx, { size: PHONE, reducedMotion }, async s => {
    await slowMotion(s.page)
    await eachStep(s, async (label, act) => {
      await sampleStep(ctx, s.page, label, act, { reducedMotion })
    })
  })
}

/** The same steps again, on film, as slow. */
async function filmed(ctx: HarnessContext): Promise<void> {
  await withScoring(ctx, { size: PHONE }, async s => {
    await slowMotion(s.page)
    let stop: (() => Promise<void>) | undefined
    await eachStep(s, async (_, act) => {
      stop ??= await startFilm(ctx, s.m, 'decision-sheet-motion.mp4')
      await act()
      await rest()
    })
    await stop?.()
  })
}

/**
 * The same screen, each control it presses first scrolled into its sheet's
 * view: in a window this short Overrides opens with the bases behind the
 * sheet's fixed footer, and a control there reads as covered, which `press`
 * waits out, not as scrolled out of its list, which it would scroll to.
 */
function scrolledTo(s: Scoring): Scoring {
  const press: Scoring['scorer']['press'] = async (css, what) => {
    await shown(s, css)
    await s.page.evaluate(
      `Array.from(document.querySelectorAll(${JSON.stringify(css)})).filter(node => node.checkVisibility()).slice(-1).forEach(node => node.scrollIntoView({ block: 'center' }))`
    )
    await s.scorer.press(css, what)
  }
  // Over the scorer, not a copy: a copy would read what this row never asked for.
  return { ...s, scorer: Object.create(s.scorer, { press: { value: press } }) }
}

export default defineHarness({
  id: 'scoring/modals/decision-options',
  title:
    'A play’s questions show spaced gray options in a sheet that slides both ways',
  kind: 'e2e',
  covers: [
    'src/app/scoring/ScoringDecisionSheet.tsx',
    'src/app/scoring/useHeldSheet.tsx',
    'src/app/scoring/ScoringSheet.tsx',
    'src/app/scoring/RunnerControls.tsx',
    'src/app/scoring/ErrorCreditSheet.tsx',
    'src/app/scoring/TiebreakerSheets.tsx',
    'src/app/scoring/EndGameConfirmation.tsx',
    'src/app/components/Swapped.tsx'
  ],
  stack: 'isolated',
  fixtures: ['scoring-field'],
  exclusive: false,
  surfaces: {
    // The field draws in 3D: the Mac's browser, which has a GPU.
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 12,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'pills-spaced-and-gray': async ctx => {
      await everySheet(ctx, async (s, sheet) => {
        const now = await drawn(s)
        await shot(s, `after-${sheet}`)
        assertPills(sheet, now)
      })
    },
    'long-list-scrolls-at-80': async ctx => {
      // A phone on its side.
      const size = { width: 844, height: 390 }
      await withScoring(ctx, { size }, async s => {
        await overrideBases(scrolledTo(s), basesOf(1))
        await shown(s, `${labelled('Ball')}:not([aria-disabled="true"])`, 30000)
        await tap(s, 'Ball')
        const steal = await openReasons(s, 'Safe')
        const now = await drawn(s)
        const height = now.sheet.bottom - now.sheet.top
        assert(height <= 390 * 0.8 + 1, `the sheet is ${height} px tall`)
        assert(now.scrolls, 'its options scroll')
        await shot(s, 'after-long-list-landscape')
        const last = now.options.at(-1)!
        assert(last.bottom > now.sheet.bottom, 'the last starts out of view')
        // The press scrolls to it.
        await tap(s, last.label)
        await gone(s, steal)
        await shown(s, '[aria-label^="Undo "]')
      })
    },
    'no-end-game': async ctx => {
      await everySheet(
        ctx,
        async (s, sheet) => {
          const { buttons } = await drawn(s)
          assert(buttons.includes('Cancel'), `${sheet}: it can be cancelled`)
          assert(
            buttons.every(label => !label.includes('End Game')),
            `${sheet}: ${buttons.join(', ')}`
          )
        },
        async s => {
          // The error's credit was the last, cancelled: the play as it stood.
          const waiting = '[aria-label^="Tap or drag another defender"]'
          await shown(s, waiting)
          await tap(s, 'Open scoring menu')
          await tap(s, 'End Game')
          await shown(s, labelled('Confirm End Game'))
          await sheetStill(s)
          await shot(s, 'menu-end-game')
          await tap(s, 'Confirm End Game')
          await s.m.assertVisible({ text: 'Game over', timeout: 20000 })
          await tap(s, 'Undo End game')
          await shown(s, waiting, 30000)
        }
      )
    },
    'slides-both-ways': async ctx => {
      await sampled(ctx, false)
      await filmed(ctx)
    },
    // Apart, so that a browser without Reduce Motion still judges the slide.
    'slides-with-reduced-motion': async ctx => {
      await sampled(ctx, true)
    }
  }
})
