import { strict as assert } from 'node:assert'

import { checkMotion } from '../../../core/motion'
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
  basesOf,
  gone,
  labelled,
  overrideBases,
  resize,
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

/** How many times slower the page's motion plays while it is measured. */
const SLOWER = 3

/**
 * Slows the page's animations alike: the clock Reanimated reads, and the
 * browser's own slide of a modal, which takes 250 ms. Every move keeps its
 * path and has more frames to be judged by, on a machine that draws a page
 * only some fifteen times a second. (DevTools' playback rate would not do:
 * it slows the time a frame is given, not `performance.now`, and Reanimated
 * then stands still.)
 */
async function slowMotion(s: Scoring): Promise<void> {
  await s.page.evaluate(`(() => {
    const now = performance.now.bind(performance)
    const frame = window.requestAnimationFrame.bind(window)
    const start = now()
    const slowed = t => start + (t - start) / ${SLOWER}
    performance.now = () => slowed(now())
    window.requestAnimationFrame = run => frame(t => run(slowed(t)))
    const style = document.createElement('style')
    style.textContent = '* { animation-duration: ${250 * SLOWER}ms !important }'
    document.head.append(style)
  })()`)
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
    await slowMotion(s)
    await eachStep(s, async (label, act) => {
      const check = await checkMotion(s.page, label, act, {
        dir: ctx.artifact(`motion-${reducedMotion ? 'reduced' : 'normal'}`),
        reducedMotion,
        strict: !reducedMotion,
        strip: false,
        maxMs: 6000 * SLOWER,
        ignore: [
          // The field's own: the runner under the scorer's finger, the
          // players' nameplates and the targets he is dropped on.
          /^(Player|#)\s?\d/,
          /^(Safe|Out)( drag target)?$/,
          // React Native for Web names a modal's own box only once it is up;
          // the sheet in it is what is drawn.
          '[dialog]'
        ]
      })
      assert(check.changed, `${label} was sampled`)
      // With Reduce Motion the sheet takes the next question's height at once,
      // and only the fades play: nothing slides.
      if (reducedMotion)
        assert.deepEqual(
          check.flags.filter(flag => flag.kind === 'reduced-slide'),
          [],
          `${label} only fades`
        )
    })
  })
}

/** The same steps again, on film, as slow. */
async function filmed(ctx: HarnessContext): Promise<void> {
  const path = ctx.artifact('decision-sheet-motion.mp4')
  await withScoring(ctx, { size: PHONE }, async s => {
    await slowMotion(s)
    let rolling = false
    await eachStep(s, async (_, act) => {
      if (!rolling) await s.m.startRecording({ path })
      rolling = true
      await act()
      // Long enough to see each at rest.
      await new Promise(resolve => setTimeout(resolve, 900))
    })
    await s.m.stopRecording({ path })
  })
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
      const size = { width: 844, height: 844 }
      await withScoring(ctx, { size }, async s => {
        await overrideBases(s, basesOf(1))
        await shown(s, `${labelled('Ball')}:not([aria-disabled="true"])`, 30000)
        await tap(s, 'Ball')
        const steal = await openReasons(s, 'Safe')
        // A phone on its side.
        await resize(s, { width: 844, height: 390 })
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
      await sampled(ctx, true)
      await filmed(ctx)
    }
  }
})
