import { expect } from 'chai'
import { JSDOM } from 'jsdom'
import { afterEach, beforeEach, describe, it } from 'mocha'

import type { Box, MotionSamples } from '../../../e2e/core/motion'
import { stubGlobal } from '../../../e2e/rigs/scoring/port/stubGlobal'
import { STEAL_NOT_RECORDED } from '../../common/scoring/session'
import type { ConcurrentScoringRig } from './concurrentScoring'
import { assertBarStill, watchWords, wordsGo } from './steal'

const restores: Array<() => void> = []

/** Time that passes as fast as what waits for it can run. */
function quickTime(): void {
  const waiting: Array<{ at: number; run: () => void }> = []
  let now = 0
  let over = false
  const next = (): void => {
    if (over) return
    waiting.sort((a, b) => a.at - b.at)
    const first = waiting.shift()
    if (first != null) {
      now = first.at
      first.run()
    }
    setImmediate(next)
  }
  class QuickDate extends Date {
    static now(): number {
      return now
    }
  }
  restores.push(
    stubGlobal('Date', QuickDate),
    stubGlobal('setTimeout', (run: () => void, ms = 0) => {
      waiting.push({ at: now + ms, run })
    }),
    () => {
      over = true
    }
  )
  next()
}

/** The scorer's page, whose bar shows the words from `from` to `to`. */
function told(from: number, to: number): ConcurrentScoringRig {
  const { window } = new JSDOM('<div data-testid="scoringNotice"></div>')
  const bar = window.document.querySelector('div')!
  restores.push(
    stubGlobal('window', window),
    stubGlobal('document', window.document)
  )
  setTimeout(() => {
    bar.textContent = `Saving…${STEAL_NOT_RECORDED}`
  }, from)
  // The bar gives up its name as it starts to leave, its words still in it.
  setTimeout(() => {
    bar.removeAttribute('data-testid')
  }, to)
  const page = {
    evaluate: async (run: (...args: unknown[]) => unknown, ...args: any[]) =>
      run(...args)
  }
  return { clients: [{ page }] } as unknown as ConcurrentScoringRig
}

const failure = async (rig: ConcurrentScoringRig): Promise<string> =>
  await wordsGo(rig).then(
    () => 'none',
    (error: unknown) => String(error)
  )

describe('the time the scorer is told for', function () {
  beforeEach(quickTime)
  afterEach(function () {
    while (restores.length > 0) restores.pop()!()
  })

  it('runs from the words’ coming to their going, whenever it is read', async function () {
    const rig = told(700, 8700)
    await watchWords(rig)
    await new Promise<void>(resolve => {
      setTimeout(resolve, 12000)
    })
    expect(await failure(rig)).equals('none')
  })

  it('fails words that go early, stand on or never go', async function () {
    for (const [stood, says] of [
      [5000, /stood (49|50)\d\d ms/],
      [7400, /stood 7[34]\d\d ms/],
      [10500, /stood 10[45]\d\d ms/],
      [60000, /Timed out: the words gone/]
    ] as const) {
      const rig = told(700, 700 + stood)
      await watchWords(rig)
      expect(await failure(rig)).match(says)
    }
  })
})

/**
 * The sampler's record of the bar on a page slowed three times: its words
 * change at 200 ms and it slides out from `leaves`, `down` being how far below
 * its place it is drawn at each time before that.
 */
function sampled(
  down: (t: number) => number,
  leaves = 200 + 8000 / 3
): MotionSamples {
  const frames: MotionSamples['frames'] = []
  for (let t = 0; t <= leaves + 200; t += 5) {
    const slid = t < leaves ? down(t) : Math.min(40, (t - leaves) / 3)
    const box = (top: number): Box => [0, top + slid, 393, 40, 1, 1]
    frames.push({
      t,
      boxes: { bar: box(812), ...(t < 200 ? {} : { told: box(824) }) }
    })
  }
  frames.push({ t: leaves + 205, boxes: {} })
  return {
    frames,
    tracks: {
      bar: { label: 'scoringNotice', text: false },
      told: { label: STEAL_NOT_RECORDED, text: true }
    },
    viewport: { width: 393, height: 852 }
  }
}

describe('the bar the words change in', function () {
  const fails = (samples: MotionSamples, says: RegExp): void => {
    expect(() => {
      assertBarStill(samples)
    }).throws(says)
  }

  it('passes at rest, to a pixel, until it slides out after its time', function () {
    assertBarStill(sampled(() => 0))
    assertBarStill(sampled(t => (t % 10 === 0 ? 0.6 : 0)))
  })

  it('fails when it slides down and comes back, whenever it does', function () {
    for (const from of [150, 1000, 2500])
      fails(
        sampled(t =>
          t < from || t > from + 300
            ? 0
            : 30 * Math.sin((Math.PI * (t - from)) / 300)
        ),
        /stood at 812 and moved to 81\d/
      )
  })

  it('fails when it starts out early, or was never sampled', function () {
    fails(
      sampled(() => 0, 200 + 5000 / 3),
      /stood still (49|50)\d\d ms/
    )
    fails(
      sampled(t => (t < 1000 ? 0 : 10)),
      /stood still 2[34]\d\d ms/
    )
    fails({ ...sampled(() => 0), tracks: {} }, /were sampled/)
  })
})
