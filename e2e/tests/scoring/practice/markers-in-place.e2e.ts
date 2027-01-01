import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'

import { expect } from 'chai'

import {
  checkMotion,
  drawnFrames,
  type MotionSamples
} from '../../../core/motion'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { motionPage, picturedPage } from '../../../rigs/app/motionPage'
import {
  drawThenJudge,
  firstShownFlag,
  HOLDER,
  markerProblems,
  placesOf
} from '../../../rigs/scoring/markerPlaces'
import {
  fillPlaceholders,
  FOXES,
  openSetup,
  PHONE,
  type PracticeWeb,
  signedInWeb,
  startGame,
  WIDE
} from '../../../rigs/scoring/practiceGame'

/**
 * A practice game opens with every position empty. Each marker (Assign P, C,
 * 1B and the rest) stands in its place on the field in every frame that draws
 * it, from the first, while the page slides in under it.
 */

/** A proof's pictures, in px: three to a row, and a window that holds both rows. */
const PICTURE = 400
const SHEET = {
  phone: { width: 1240, height: 2000 },
  desktop: { width: 1240, height: 760 }
}

/** The notice's places as it opens, on a line: recorded, and not judged. */
function noticeLine(samples: MotionSamples): string {
  const places = placesOf(samples, 'scoring-prompt', HOLDER)
    .flat()
    .map(({ t, x, y }) => ({
      t: Math.round(t),
      at: `${Math.round(x)},${Math.round(y)}`
    }))
  const moves = places.filter(({ at }, i) => at !== places[i - 1]?.at)
  return `notice: ${moves.map(({ t, at }) => `${t} ms at ${at}`).join('; ')}`
}

/**
 * Draws the frame before the first that shows a marker, that frame and the
 * two after it, from their numbers, between the browser's own pictures of
 * the page at rest.
 */
async function picture(
  p: PracticeWeb,
  samples: MotionSamples,
  size: typeof PHONE,
  rest: { before: Uint8Array; after: Uint8Array }
): Promise<void> {
  const flag = firstShownFlag(samples)
  if (flag === undefined) throw new Error('No frame draws a marker')
  const drawn = drawnFrames(samples, [flag])
  const first = `${flag.times[0]} ms, drawn`
  if (!drawn.some(each => each.includes(`<figcaption>${first}`)))
    throw new Error(`No picture is of the first frame with markers, ${first}`)
  const photo = (data: Uint8Array, caption: string): string =>
    `<figure><img src="data:image/png;base64,${Buffer.from(data).toString('base64')}"><figcaption>${caption}</figcaption></figure>`
  const drawer = await p.ctx.browser(
    size === PHONE ? SHEET.phone : SHEET.desktop
  )
  const sheet = await picturedPage(p.m, async () => drawer.m)
    .browser!().newPage()
  await sheet.setContent(
    `<html><body style="margin:0;font:14px sans-serif;background:#fff"><div style="padding:4px">A practice game opens at ${size.width}x${size.height}. The first frame with markers is at ${flag.times[0]} ms.</div><div style="display:flex;gap:8px;align-items:flex-start">${[
      photo(rest.before, 'screenshot, at rest before'),
      ...drawn,
      photo(rest.after, 'screenshot, at rest after')
    ].join(
      ''
    )}</div><style>figure{margin:0}img,svg{display:block;width:${PICTURE}px;box-sizing:border-box;border:1px solid #888}</style></body></html>`
  )
  await sheet.screenshot({
    path: p.ctx.artifact('markers-open.png'),
    fullPage: true
  })
  await sheet.close()
}

async function opens(ctx: HarnessContext, size: typeof PHONE): Promise<void> {
  await ctx.fixture('league-pair')
  const p = await signedInWeb(ctx, 'emptyHome', size)
  await openSetup(p)
  await fillPlaceholders(p)
  await p.reads(FOXES)
  const before = await p.m.screenshot()
  const report = await checkMotion(
    motionPage(p.m),
    'game-opens',
    async () => {
      await startGame(p)
    },
    { dir: ctx.artifact('motion'), painted: true }
  )
  const after = await p.m.screenshot()
  const { samples } = JSON.parse(readFileSync(report.report, 'utf8')) as {
    samples: MotionSamples
  }
  const problems = markerProblems(samples)
  const log = ctx.artifact('markers-in-place.log')
  writeFileSync(
    log,
    [
      `${size.width}x${size.height}: ${report.frames} frames, median ${report.frameMs.median} ms, longest ${report.frameMs.max} ms`,
      noticeLine(samples),
      `marker problems: ${problems.length}`,
      ...problems.map(problem => `  ${problem}`),
      ''
    ].join('\n')
  )
  // Drawn before anything is judged, so a run that fails leaves it too.
  await drawThenJudge(
    async () => {
      await picture(p, samples, size, { before, after })
    },
    () => {
      expect(report.settled.after, 'the page came to rest').equals(true)
      expect(report.changed, 'the page changed').equals(true)
      expect(problems, 'markers drawn away from their places').deep.equals([])
    },
    reason => {
      appendFileSync(log, `no picture: ${reason}\n`)
    }
  )
}

export default defineHarness({
  id: 'scoring/practice/markers-in-place',
  title:
    'As a practice game opens, every empty position’s marker stands in its place from the first frame that draws it',
  kind: 'e2e',
  covers: [
    'src/app/field/FieldScene.tsx',
    'src/app/field/FieldCanvas.tsx',
    'src/app/field/fieldNameplates.ts'
  ],
  stack: 'isolated',
  fixtures: ['league-pair'],
  exclusive: false,
  surfaces: {
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'phone-width': async ctx => {
      await opens(ctx, PHONE)
    },
    'desktop-width': async ctx => {
      await opens(ctx, WIDE)
    }
  }
})
