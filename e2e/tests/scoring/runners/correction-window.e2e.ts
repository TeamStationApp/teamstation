import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { expect } from 'chai'
import { PNG } from 'pngjs'

import { eventually } from '../../../core/readback'
import { defineHarness } from '../../../core/spec'
import {
  eachGrayFrame,
  framesText,
  type FrameText,
  frameTimes,
  recordScreen,
  screenshotText,
  videoSeconds,
  videoSize
} from '../../../core/video'
import {
  installSceneProbe,
  maestroDriver,
  playerAt
} from '../../../rigs/fieldPointer'
import {
  bookReader,
  openScorer,
  type Scorer,
  windowOf
} from '../../../rigs/scoring/scorerSheets'
import { enabled, pressControl } from '../../../rigs/scoring/webScorer'
import { tapPoint } from '../../../rigs/tapPoint'

/** Centre of a drawn control, in Mason screen coordinates. */
async function centre(s: Scorer, label: string): Promise<[number, number]> {
  const nodes = await s.nodes()
  const node = nodes.find(n =>
    [n.text, n.accessibilityText, n.id].includes(label)
  )
  if (node?.bounds == null) throw new Error(`Missing bounds for ${label}`)
  const { x, y, width, height } = node.bounds
  return [Math.round(x + width / 2), Math.round(y + height / 2)]
}

const SAMPLE_RATE = 8

interface CounterBox {
  x: number
  y: number
  width: number
  height: number
}

/** Bounds relative to the viewport, so device pixels and the recording's
 * pixels can differ. Only the visible seconds numeral is sampled. */
async function counterBox(s: Scorer): Promise<CounterBox> {
  if (s.web != null) {
    // The instruction can show a render before the countdown's numeral does.
    await s.web.page
      .waitForSelector('[aria-label="Seconds to edit play"]', { timeout: 3000 })
      .catch((error: unknown) => {
        // Only a timeout is the numeral not showing; a closed page or a
        // protocol error is thrown as it is.
        if (!(error instanceof Error && error.name === 'TimeoutError'))
          throw error
        throw new Error(
          "the correction window's countdown numeral never showed"
        )
      })
    return await s.web.page.evaluate(() => {
      const rect = document
        .querySelector('[aria-label="Seconds to edit play"]')!
        .getBoundingClientRect()
      return {
        x: rect.x / innerWidth,
        y: rect.y / innerHeight,
        width: rect.width / innerWidth,
        height: rect.height / innerHeight
      }
    })
  }
  // A phone's hierarchy read can take most of the window, so the numeral is
  // measured on the first screen that shows it rather than on a later read.
  let box: CounterBox | undefined
  await eventually(async () => {
    const nodes = await s.nodes()
    const screen = windowOf(nodes)
    const counter = nodes.find(n =>
      [n.id, n.text, n.accessibilityText].includes('Seconds to edit play')
    )?.bounds
    if (screen == null || counter == null)
      throw new Error('Missing screen or countdown numeral bounds')
    box = {
      x: (counter.x - screen.x) / screen.width,
      y: (counter.y - screen.y) / screen.height,
      width: counter.width / screen.width,
      height: counter.height / screen.height
    }
  }, 30000)
  return box!
}

/** Count distinct numerals and measure their period from the recorded
 * pixels. Full-screen OCR locates the instruction but can miss a lone
 * digit. Compression noise can change a handful of its edge pixels. */
export async function checkCountdown(
  file: string,
  box: CounterBox,
  frames: FrameText[],
  expected: number
): Promise<{
  duration: number
  period: number
  tickStarts: number[]
}> {
  const showsToast = (frame: { lines: string[] }): boolean =>
    frame.lines.some(line => line.includes('Drag any other runners'))
  const visible = frames.filter(showsToast)
  expect(visible.length, 'recorded countdown toast').to.be.greaterThan(0)
  const start = visible[0].atSec
  const end = visible[visible.length - 1].atSec
  const closed = frames.find(frame => frame.atSec > end)
  expect(closed, 'recording contains the closed play').not.to.equal(undefined)
  const size = videoSize(file)
  const times = frameTimes(file)
  const left = Math.max(0, Math.round(box.x * size.width))
  const right = Math.min(
    size.width,
    Math.round((box.x + box.width) * size.width)
  )
  const top = Math.max(0, Math.round(box.y * size.height))
  const bottom = Math.min(
    size.height,
    Math.round((box.y + box.height) * size.height)
  )
  const ticks: Array<{
    start: number
    end: number
    mask: boolean[]
    samples: number
    edgeFrame?: Buffer
  }> = []
  await eachGrayFrame(file, size, (frame, n) => {
    if (times[n] < start - 1 / SAMPLE_RATE || times[n] > end + 1 / SAMPLE_RATE)
      return
    const pixels: number[] = []
    for (let y = top; y < bottom; y++) {
      for (let x = left; x < right; x++)
        pixels.push(frame.data[y * size.width + x])
    }
    const background = [...pixels].sort((a, b) => a - b)[
      Math.floor(pixels.length / 2)
    ]
    const mask = pixels.map(pixel => Math.abs(pixel - background) > 70)
    if (!mask.includes(true)) return
    const last = ticks.at(-1)
    if (last != null) {
      const ink = mask.filter((bit, i) => bit || last.mask[i]).length
      const changed = mask.filter((bit, i) => bit !== last.mask[i]).length
      if (changed <= ink * 0.12) {
        last.end = times[n]
        last.samples++
        return
      }
    }
    const edge =
      times[n] < start + 1 / SAMPLE_RATE || times[n] > end - 1 / SAMPLE_RATE
    ticks.push({
      start: times[n],
      end: times[n],
      mask,
      samples: 1,
      edgeFrame: edge ? Buffer.from(frame.data) : undefined
    })
  })
  // OCR's resampled timestamps bracket the toast. For a numeral-sized
  // group confined to either boundary, read the instruction on its actual
  // source frame: the scoreboard under the toast can also contain a digit.
  const stable = ticks.filter(t => t.samples >= 2)
  const edges = stable.filter(
    t => t.end < start + 1 / SAMPLE_RATE || t.start > end - 1 / SAMPLE_RATE
  )
  const scoreboard = new Set<number>()
  if (edges.length > 0) {
    const dir = mkdtempSync(join(dirname(file), 'countdown-edges-'))
    try {
      const paths = edges.map((group, i) => {
        const path = join(dir, i + '.png')
        const png = new PNG(size)
        png.data = group.edgeFrame!
        writeFileSync(
          path,
          PNG.sync.write(png, {
            colorType: 0,
            inputColorType: 0,
            inputHasAlpha: false
          })
        )
        return path
      })
      const read = screenshotText(paths)
      for (const [i, path] of paths.entries()) {
        const frame = read.find(f => f.file === path)
        if (frame == null || frame.lines.length === 0)
          throw new Error('Missing OCR for a countdown boundary frame')
        if (!showsToast(frame)) scoreboard.add(edges[i].start)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
  const tickStarts = stable
    .filter(t => !scoreboard.has(t.start))
    .map(t => t.start)
  expect(tickStarts.length, 'distinct displayed countdown ticks').to.equal(
    expected
  )
  const intervals = tickStarts
    .slice(1)
    .map((t, i) => t - tickStarts[i])
    .sort((a, b) => a - b)
  const middle = Math.floor(intervals.length / 2)
  const period =
    intervals.length % 2 === 1
      ? intervals[middle]
      : (intervals[middle - 1] + intervals[middle]) / 2
  const duration = closed!.atSec - start
  expect(
    duration,
    'toast duration relative to its own countdown'
  ).to.be.closeTo(expected * period, period * 0.35 + 2 / SAMPLE_RATE)
  return { duration, period, tickStarts }
}

export default defineHarness({
  id: 'scoring/runners/correction-window',
  title: 'The five-second runner countdown closes the play once',
  kind: 'e2e',
  covers: [
    'src/app/scoring/scoringTypes.ts',
    'src/app/scoring/scoringFlow.ts',
    'src/app/scoring/scoringMachine.ts',
    'src/app/scoring/InstructionToast.tsx',
    'src/app/scoring/useCorrectionClock.ts',
    'src/app/scoring/useScoringClock*'
  ],
  stack: 'isolated',
  fixtures: ['scoring-preview'],
  exclusive: false,
  surfaces: {
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    },
    'ios-app': {
      devices: [
        { role: 'phone', needs: ['ios-phone', 'gpu'], simulator: 'never' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: ['api-500', 'hidden-element'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'five-seconds': async ctx => {
      const world = await ctx.fixture('scoring-preview')
      const game = world.ids.game1
      const read = bookReader(ctx, world.accounts.scorer)
      const s = await openScorer(ctx, 'scorer', { width: 412, height: 915 })
      const tap = async (label: string): Promise<void> => {
        if (s.web == null) await s.tap(label)
        else await pressControl(s.m, s.web.page, enabled(label), label)
      }
      if (s.web != null) await installSceneProbe(s.web.page)
      await s.open(`games/${game}/score`)
      // Each pitch is a separate scorer input. Wait for the count to advance.
      if (s.web == null) await s.shown('^Ball$')
      for (let balls = 1; balls <= 4; balls++) {
        await tap('Ball')
        if (balls < 4) {
          await eventually(async () => {
            expect((await read(game)).currentPlay?.count.balls).equals(balls)
          })
        }
      }
      await eventually(async () => {
        expect(
          (await read(game)).plays.map(p => p.result.eventType)
        ).deep.equals(['walk'])
      })
      await tap('Swing in Play')
      await tap('Single')
      await s.shown('Tap or drag a player to where the ball was fielded')
      // The preview world's eighth home fielder plays centre field.
      const [x, y] =
        s.web == null
          ? await centre(s, 'Player 8')
          : await playerAt(maestroDriver(s.m), 'CF')
      await s.m.dragPath({
        points: [
          [x, y],
          [x, y - 12]
        ].map(p => p.map(Math.round).join(',')),
        holdDuration: 120,
        duration: 450
      })
      await s.shown('Drag up and down for ball trajectory')
      const mid =
        s.web == null
          ? await centre(s, 'scoring-field-holder')
          : await s.web.page.evaluate(() => {
              const r = document
                .querySelector('canvas')!
                .getBoundingClientRect()
              return [r.x + r.width / 2, r.y + r.height / 2]
            })
      let numeral!: CounterBox
      const recording = await recordScreen(
        s.m,
        ctx.runDir,
        'runner-window',
        async () => {
          await s.m.tapOnPoint(tapPoint({ x: mid[0], y: mid[1] }))
          if (s.web != null) await s.shown('Drag any other runners')
          numeral = await counterBox(s)
          await s.m.takeScreenshot({
            path: ctx.artifact('correction-window-after.png')
          })
          if (s.web != null) {
            const max = await s.web.page.evaluate(() =>
              document
                .querySelector('[aria-label="Time to edit play"]')!
                .getAttribute('aria-valuemax')
            )
            expect(max).to.equal('5')
          }
          await eventually(async () => {
            expect(
              (await read(game)).plays.map(p => p.result.eventType)
            ).deep.equals(['walk', 'single'])
            expect((await s.texts()).join(' ')).not.to.include(
              'Drag any other runners'
            )
          }, 30000)
        }
      )
      await ctx.checkpoint('play-closed', {
        // Finishing the countdown restores the pitch controls.
        ...(s.web != null
          ? {
              golden: {
                mask: [
                  { id: 'scoring-control-label-viewport' },
                  { id: 'scoring-undo-description-viewport' }
                ]
              }
            }
          : {}),
        expect: [{ text: 'Called Strike' }],
        readBack: async () => {
          const frames = framesText(
            recording.file,
            ctx.runDir,
            0,
            videoSeconds(recording.file),
            SAMPLE_RATE
          )
          const measurement = await checkCountdown(
            recording.file,
            numeral,
            frames,
            5
          )
          writeFileSync(
            ctx.artifact('countdown-measurement.json'),
            JSON.stringify(measurement, null, 2)
          )
          expect(
            (await read(game)).plays.map(p => p.result.eventType)
          ).deep.equals(['walk', 'single'])
        }
      })
    }
  }
})
