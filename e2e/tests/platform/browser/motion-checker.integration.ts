import { randomUUID } from 'node:crypto'

import { expect } from 'chai'

import {
  checkMotion,
  type MotionPage,
  type MotionReport
} from '../../../core/motion'
import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { motionPage } from '../../../rigs/app/motionPage'
import { SLOWER, slowMotion } from '../../../rigs/scoring/motionSteps'

type Case = 'sameFrame' | 'nextFrame' | 'late'

const nested = (levels: number, inner: string): string =>
  '<div>'.repeat(levels) + inner + '</div>'.repeat(levels)

/**
 * A row that stands at 300 and is moved to 340 and back, three ways. A case
 * makes its observers when it is called, after the checker's, and its change
 * five frames on, once each observer has had the call every new one gets.
 *
 * `drawn` is the page's own reading, apart from the checker's: where the row
 * stood once each frame was done, from a message each frame's callback posts.
 * The change is made right after such a reading, so no reading falls between
 * the change and the frame that draws it.
 */
const PAGE = `<!doctype html><html><body style="margin:0">
  <h1 style="margin:0">Motion checker</h1>
  ${nested(10, '<div id="upper" style="width:50px;height:10px"></div>')}
  ${nested(25, '<div id="lower" data-testid="lower" style="width:20px;height:20px"></div>')}
  <div id="row" data-testid="row" style="position:absolute;left:20px;top:300px;width:200px;height:40px;background:#345"></div>
  <script>
    const $ = id => document.getElementById(id)
    const move = y => { $('row').style.top = y + 'px' }
    // 4 px, which the checker sees and does not flag.
    const resize = () => { $('lower').style.height = '24px' }
    const onResize = (id, then) => {
      let calls = 0
      new ResizeObserver(() => { if (calls++ > 0) then() }).observe($(id))
    }
    let drawn = [], change
    const frames = new MessageChannel()
    frames.port1.onmessage = () => {
      drawn.push($('row').getBoundingClientRect().top)
      if (change !== undefined && drawn.length === 5) change()
    }
    const frame = () => { frames.port2.postMessage(0); requestAnimationFrame(frame) }
    requestAnimationFrame(frame)
    const cases = {
      // Put right in the same frame: never drawn out of its place.
      sameFrame: () => {
        onResize('lower', () => move(300))
        return () => { resize(); move(340) }
      },
      // Put right by the observer of an element above the one whose resize
      // moved it, which the browser leaves to the next frame.
      nextFrame: () => {
        onResize('upper', () => move(300))
        onResize('lower', () => { move(340); $('upper').style.width = '60px' })
        return resize
      },
      // Put right by the callback of the frame after the one that drew it.
      late: () => () => {
        move(340)
        requestAnimationFrame(() => requestAnimationFrame(() => move(300)))
      }
    }
    window.start = name => { change = cases[name](); drawn = [] }
    window.outOfPlace = () => drawn.slice(5).filter(y => y !== 300).length
  </script></body></html>`

/** Opens the page, served by the stack's `pages` stand-in under a folder of this run's own. */
async function open(ctx: HarnessContext): Promise<MotionPage> {
  const control = ctx.stack.control
  const pagesOrigin = ctx.stack.pagesOrigin
  if (control == null || pagesOrigin == null)
    throw new BlockedError('this stack has no pages stand-in')
  const path = `/motion-checker-${randomUUID()}`
  await control.pages.script({
    [path]: {
      type: 'text/html',
      body: PAGE,
      headers: { 'Cache-Control': 'no-store' }
    }
  })
  const session = await ctx.browser({ width: 900, height: 600 })
  await session.m.openLink({
    link: `${pagesOrigin.replace(/\/+$/, '')}${path}`
  })
  await session.m.assertVisible({ text: 'Motion checker' })
  return motionPage(session.m)
}

/** Runs one case under the checker: its report, and in how many frames the row was drawn out of its place. */
async function check(
  ctx: HarnessContext,
  page: MotionPage,
  name: Case,
  slower = 1
): Promise<{ report: MotionReport; outOfPlace: number }> {
  const report = await checkMotion(
    page,
    name,
    async () => {
      await page.evaluate(`window.start('${name}')`)
    },
    { dir: ctx.artifact('motion'), strip: false, maxMs: 6000 * slower }
  )
  expect(report.settled, `${name} settled`).deep.equals({
    before: true,
    after: true
  })
  expect(report.changed, `${name} was sampled`).equals(true)
  const outOfPlace = (await page.evaluate('window.outOfPlace()')) as number
  return { report, outOfPlace }
}

function expectNeverDrawn({
  report,
  outOfPlace
}: Awaited<ReturnType<typeof check>>): void {
  expect(outOfPlace, 'frames that drew the row out of its place').equals(0)
  expect(
    report.flags.map(flag => flag.detail),
    'flags for a place no frame drew'
  ).deep.equals([])
}

function expectDrawnOnce({
  report,
  outOfPlace
}: Awaited<ReturnType<typeof check>>): void {
  expect(outOfPlace, 'frames that drew the row out of its place').equals(1)
  // Out of its place in one frame and back in the next.
  expect(
    report.flags.map(flag => `${flag.kind}: ${flag.elements.join()}`),
    'flags for the frame that drew it'
  ).deep.equals(['snap: row', 'snap: row'])
}

/**
 * What the motion checker reads of a frame in a real browser: what the frame
 * drew, no place put right before the paint, and without changing when the
 * browser tells the page of a resize.
 */
export default defineHarness({
  id: 'platform/browser/motion-checker',
  title: 'The motion checker reads what each frame drew',
  kind: 'integration',
  covers: ['e2e/core/motion.ts'],
  stack: 'isolated',
  fixtures: [],
  // The stack's pages stand-in holds one script: another spec's would replace this page.
  exclusive: true,
  surfaces: {
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 1,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'same-frame': async ctx => {
      const page = await open(ctx)
      expectNeverDrawn(await check(ctx, page, 'sameFrame'))
    },
    'left-to-next-frame': async ctx => {
      const page = await open(ctx)
      expectDrawnOnce(await check(ctx, page, 'nextFrame'))
    },
    'one-frame-late': async ctx => {
      const page = await open(ctx)
      expectDrawnOnce(await check(ctx, page, 'late'))
    },
    'slowed-clock': async ctx => {
      const page = await open(ctx)
      await slowMotion(page)
      expectNeverDrawn(await check(ctx, page, 'sameFrame', SLOWER))
      expectDrawnOnce(await check(ctx, page, 'late', SLOWER))
    }
  }
})
