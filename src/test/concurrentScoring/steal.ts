/* eslint-disable @typescript-eslint/prefer-optional-chain -- Browser probes cannot reference transpiler helpers. */
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'

import { type MotionSamples, seriesOf } from '../../../e2e/core/motion'
import {
  atRest,
  dropRunner,
  type FieldDriver,
  measuredBoard
} from '../../../e2e/rigs/fieldPointer'
import { THREE_STATE } from '../../../e2e/rigs/fieldScene.cjs'
import {
  filmed,
  normalMotion,
  sampleStep,
  SLOWER,
  slowMotion
} from '../../../e2e/rigs/scoring/motionSteps'
import { fieldDriver } from '../../../e2e/rigs/scoring/scoringPage'
import { BASES } from '../../app/field/fieldModel'
import { replayPlays } from '../../common/scoring/gumbo'
import {
  STEAL_NOT_RECORDED,
  type StoredGame
} from '../../common/scoring/session'
import type { ConcurrentScoringRig } from './concurrentScoring'

/** Scorer A, whose steal another scorer's play beats, and scorer B. */
const A = 0
const B = 1
const BAR_ID = 'scoringNotice'
const BAR = `[data-testid="${BAR_ID}"]`
/** The bar and its words, by the names the motion check reads. */
const BAR_PARTS =
  /^scoringNotice$|^scoring-notice-strip$|The play moved on|Saving…|Offline/
/** How long the bar's words stand. */
const TOLD_MS = 8000

type Page = NonNullable<ConcurrentScoringRig['clients'][number]['page']>

const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

async function until(
  check: () => Promise<boolean>,
  label: string,
  ms = 20000
): Promise<void> {
  const end = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`Timed out: ${label}`)
    await pause(100)
  }
}

const pageOf = (rig: ConcurrentScoringRig, index: number): Page => {
  const { page } = rig.clients[index]
  assert(page != null, 'These journeys read a browser')
  return page
}
const fieldOf = (rig: ConcurrentScoringRig, index: number): FieldDriver =>
  fieldDriver(rig.clients[index].m)
const stored = async (rig: ConcurrentScoringRig): Promise<StoredGame> =>
  await rig.api.gameEvents(rig.fixture.ids.game)

/** How many steals the server's game holds. */
function steals(rig: ConcurrentScoringRig, game: StoredGame): number {
  let count = 0
  replayPlays(game, rig.savedContext, (_state, _atBat, _time, action) => {
    if (action.type === 'runnerMovement' && action.reason === 'Steal') count++
  })
  return count
}

/** Runs one scoring step and waits for the server to accept a save of it. */
async function accepted(
  rig: ConcurrentScoringRig,
  step: () => Promise<void>,
  label: string
): Promise<void> {
  const before = JSON.stringify((await stored(rig)).scoringMutation)
  await step()
  await until(
    async () => JSON.stringify((await stored(rig)).scoringMutation) !== before,
    `${label} accepted`
  )
}

/** How many of the game's plays are over. */
const completed = ({ plays, currentPlay }: StoredGame): number =>
  plays.filter(play => play.about.atBatIndex !== currentPlay?.about.atBatIndex)
    .length

/** The words standing in A's bar, or none. */
const words = async (rig: ConcurrentScoringRig): Promise<string> =>
  await pageOf(rig, A).evaluate(selector => {
    const node = document.querySelector(selector)
    return node == null || node.textContent == null ? '' : node.textContent
  }, BAR)

/** B puts the batter on first; both screens then stand between pitches. */
async function runnerOnFirst(rig: ConcurrentScoringRig): Promise<void> {
  const over = completed(await stored(rig))
  await rig.more(B, 'Hit by Pitch')
  await until(
    async () => completed(await stored(rig)) > over,
    'the batter on first'
  )
  await rig.converge(B, 'a runner on first')
  await atRest(fieldOf(rig, A))
  await atRest(fieldOf(rig, B))
}

/** A drags the runner on first to Safe at second: "Runner advance" is open. */
async function runnerAdvance(rig: ConcurrentScoringRig): Promise<void> {
  await dropRunner(fieldOf(rig, A), 1, 'Safe')
  await rig.clients[A].m.assertVisible({ text: '^Steal$', timeout: 15000 })
}

const pickSteal = async (rig: ConcurrentScoringRig): Promise<void> => {
  await rig.tap(A, '^Steal$')
}

/** B moves the runner standing at `base` on, for another reason. */
async function moveOn(rig: ConcurrentScoringRig, base: 1 | 2): Promise<void> {
  await accepted(
    rig,
    async () => {
      await dropRunner(fieldOf(rig, B), base, 'Safe')
      await rig.tap(B, '^Other$')
    },
    "B's move"
  )
}

/** Both screens and the server's game agree, and it holds `count` steals. */
async function agreed(
  rig: ConcurrentScoringRig,
  count: number,
  label: string
): Promise<void> {
  await rig.converge(B, label)
  const game = await stored(rig)
  await writeFile(
    rig.ctx.artifact(`${label.replaceAll(' ', '-')}.json`),
    JSON.stringify(game, null, 2)
  )
  assert.equal(await rig.summary(A), rig.savedSummary(game))
  assert.equal(await rig.summary(B), rig.savedSummary(game))
  assert.equal(steals(rig, game), count, `${label}: steals recorded`)
}

/** Takes A's browser off the network, or puts it back on. */
async function offline(
  rig: ConcurrentScoringRig,
  value: boolean
): Promise<void> {
  const { m } = rig.clients[A]
  await m.setNetworkConditions({ offline: value })
  // The notification a phone's browser delivers when its network is back,
  // which the emulation does not.
  if (!value)
    await m.evalBrowserScript({
      script: "window.dispatchEvent(new Event('online'))"
    })
}

/** Where A's field and controls stand. */
const CONTROLS = [
  'canvas[data-field-ready="true"]',
  '[aria-label="Open scoring menu"]',
  '[aria-label="Ball"]',
  '[data-testid="scoring-log-band"]'
]

/**
 * Where A's field, the board in it, and `parts` stand: the controls, and the
 * panel of the other scorer's plays, which grows with them.
 */
async function layout(
  rig: ConcurrentScoringRig,
  parts: string[]
): Promise<unknown> {
  const boxes = await pageOf(rig, A).evaluate(
    selectors =>
      selectors.map(selector => {
        const node = document.querySelector(selector)
        if (node == null) return [selector]
        const box = node.getBoundingClientRect()
        return [selector, box.x, box.y, box.width, box.height]
      }),
    parts
  )
  return { boxes, board: await measuredBoard(fieldOf(rig, A)) }
}

/** The layout once two reads in a row are equal: the field has come to rest. */
async function restingLayout(
  rig: ConcurrentScoringRig,
  parts: string[]
): Promise<unknown> {
  await atRest(fieldOf(rig, A))
  let last = await layout(rig, parts)
  await until(async () => {
    const next = await layout(rig, parts)
    const still = JSON.stringify(next) === JSON.stringify(last)
    last = next
    return still
  }, 'the field at rest')
  return last
}

/** A reads exactly the words, whole in the window, with nothing in front. */
async function toldWhole(rig: ConcurrentScoringRig): Promise<void> {
  await until(
    async () => (await words(rig)) === STEAL_NOT_RECORDED,
    'the scorer told'
  )
  // Once the bar has slid in and the sheet A picked from has gone.
  await until(
    async () =>
      await pageOf(rig, A).evaluate(selector => {
        const node = document.querySelector(selector)
        if (node == null) return false
        const box = node.getBoundingClientRect()
        return (
          box.left >= 0 &&
          box.right <= window.innerWidth &&
          box.bottom <= window.innerHeight + 1 &&
          document.querySelector('[aria-modal="true"]') == null
        )
      }, BAR),
    'the words whole, with nothing in front',
    5000
  )
}

/** When A's page first showed the words, and when they went (0: not yet). */
interface Stood {
  from: number
  to: number
}

/**
 * Times the words in A's page, by its own clock, from when they appear there
 * to when they go. To be called before what brings them.
 */
export async function watchWords(rig: ConcurrentScoringRig): Promise<void> {
  await pageOf(rig, A).evaluate(
    (selector, told) => {
      const stood = { from: 0, to: 0 }
      Object.assign(window, { wordsStood: stood })
      const look = (): void => {
        const node = document.querySelector(selector)
        const stand =
          node != null &&
          node.textContent != null &&
          node.textContent.includes(told)
        if (stand && stood.from === 0) stood.from = Date.now()
        if (!stand && stood.from !== 0) stood.to = Date.now()
        else setTimeout(look, 50)
      }
      look()
    },
    BAR,
    STEAL_NOT_RECORDED
  )
}

/** The words go once they have stood their eight seconds in the page. */
export async function wordsGo(rig: ConcurrentScoringRig): Promise<void> {
  const read = async (): Promise<Stood> =>
    await pageOf(rig, A).evaluate(
      () => (window as unknown as { wordsStood: Stood }).wordsStood
    )
  await until(
    async () => (await read()).to !== 0,
    'the words gone',
    TOLD_MS + 4000
  )
  const { from, to } = await read()
  assert(
    to - from > TOLD_MS - 500 && to - from < TOLD_MS + 2000,
    `The words stood ${to - from} ms`
  )
}

/**
 * Gives the bar standing in A's page its test id for a name as well: it gives
 * the id up as it starts to leave, and the motion check, which follows an
 * element by the one or the other, would take it for gone in a frame while it
 * slides out.
 */
async function nameBar(rig: ConcurrentScoringRig): Promise<void> {
  const named = await pageOf(rig, A).evaluate(
    (selector, name) => {
      const node = document.querySelector(selector)
      if (node == null) return false
      node.setAttribute('aria-label', name)
      return true
    },
    BAR,
    BAR_ID
  )
  assert(named, 'The bar stands')
}

/**
 * The bar stood still, to a pixel, from the step's first frame until it slid
 * out, and that only once the words had had their time. A slide down and back
 * has no jump for the motion check to flag. `samples` are its own, taken on a
 * page slowed by `SLOWER`.
 */
export function assertBarStill(samples: MotionSamples): void {
  const all = seriesOf(samples)
  const of = (named: (label: string) => boolean): string | undefined =>
    Object.keys(samples.tracks).find(id => named(samples.tracks[id].label))
  const bar = all.get(of(label => label === BAR_ID) ?? '')
  const told = all.get(of(label => label.includes(STEAL_NOT_RECORDED)) ?? '')
  assert(bar != null && told != null, 'The bar and its words were sampled')
  const tops = bar.map(box => box?.[1])
  const rest = tops[0]
  assert(rest != null, 'The bar stands as the step starts')
  const still = tops.map(top => top != null && Math.abs(top - rest) <= 1)
  const left = still.lastIndexOf(true)
  const moved = still.indexOf(false)
  assert(
    moved === -1 || moved > left,
    `The bar stood at ${rest} and moved to ${tops[moved]} while its words stood`
  )
  const from = told.findIndex(box => box != null)
  const stood = (samples.frames[left].t - samples.frames[from].t) * SLOWER
  assert(
    stood > TOLD_MS - 500,
    `The bar stood still ${Math.round(stood)} ms under its words`
  )
}

/**
 * Follows A's runner farthest from home, frame by frame: answers what
 * stops it and gives each place he was drawn in.
 */
async function followRunner(
  rig: ConcurrentScoringRig
): Promise<() => Promise<Array<[number, number]>>> {
  const field = fieldOf(rig, A)
  await field.evaluate(`(() => {
    ${THREE_STATE}
    const place = o => {
      const at = o.getWorldPosition(three.camera.position.clone())
      return [at.x, at.z]
    }
    let name
    let far = -Infinity
    three.scene.traverse(o => {
      if (!o.name.startsWith('player-offense-')) return
      const [x, z] = place(o)
      const from = (x - ${BASES[0].x}) ** 2 + (z - ${BASES[0].z}) ** 2
      if (from > far) { far = from; name = o.name }
    })
    const places = (window.stealPlaces = [])
    const look = () => {
      if (window.stealPlaces !== places) return
      const runner = three.scene.getObjectByName(name)
      if (runner != null) {
        const at = place(runner)
        const last = places[places.length - 1]
        if (last == null || last[0] !== at[0] || last[1] !== at[1]) places.push(at)
      }
      requestAnimationFrame(look)
    }
    look()
    return true
  })()`)
  return async () =>
    await field.evaluate<Array<[number, number]>>(`(() => {
      const places = window.stealPlaces
      window.stealPlaces = null
      return places
    })()`)
}

/** The runner slid: no frame took him more than a third of his whole way. */
function assertSlid(places: Array<[number, number]>): void {
  const step = (from: [number, number], to: [number, number]): number =>
    Math.hypot(to[0] - from[0], to[1] - from[1])
  const steps = places.slice(1).map((at, i) => step(places[i], at))
  const way = steps.reduce((sum, each) => sum + each, 0)
  assert(way > 0, 'The runner moved')
  assert(
    Math.max(...steps) < way / 3,
    `The runner jumped: ${JSON.stringify(places)}`
  )
}

/** A steal whose reason is picked after B's pitch arrived is recorded. */
export async function stealRecorded(rig: ConcurrentScoringRig): Promise<void> {
  await rig.open()
  await runnerOnFirst(rig)
  await runnerAdvance(rig)
  await accepted(
    rig,
    async () => {
      await rig.pitch(B, 'Ball', true)
    },
    "B's ball"
  )
  await pickSteal(rig)
  await agreed(rig, 1, 'steal recorded')
  const summary = await rig.summary(A)
  assert(summary.includes('1 balls 0 strikes'), summary)
  assert(summary.includes('first base empty'), summary)
  assert(!summary.includes('second base empty'), summary)
  assert.notEqual(await words(rig), STEAL_NOT_RECORDED)
  await rig.capture('steal-after')
}

/**
 * A steal of a runner B has moved on since is not recorded, and A is told so
 * in the bar: nothing else on the screen moves, and the runner slides on to
 * where B has him. Made twice: measured, then filmed.
 */
export async function stealTold(rig: ConcurrentScoringRig): Promise<void> {
  await rig.open()
  const page = pageOf(rig, A)
  await runnerOnFirst(rig)
  const before = await restingLayout(rig, CONTROLS)
  await runnerAdvance(rig)
  await moveOn(rig, 1)
  await moveOn(rig, 2)
  await watchWords(rig)
  await slowMotion(page)
  const followed = await followRunner(rig)
  await sampleStep(
    rig.ctx,
    page,
    'the scorer is told',
    async () => {
      await pickSteal(rig)
      await toldWhole(rig)
    },
    { only: BAR_PARTS }
  )
  await normalMotion(page)
  await atRest(fieldOf(rig, A))
  assertSlid(await followed())
  await rig.capture('steal-told')
  const all = [...CONTROLS, '[data-testid="remote-scoring-updates"]']
  const standing = await restingLayout(rig, all)
  assert.equal(await words(rig), STEAL_NOT_RECORDED)
  await wordsGo(rig)
  assert.deepEqual(await restingLayout(rig, all), standing)
  assert.deepEqual(await restingLayout(rig, CONTROLS), before)
  await agreed(rig, 0, 'steal told')
  assert(!(await rig.summary(A)).includes('third base empty'))

  await runnerOnFirst(rig)
  await runnerAdvance(rig)
  await moveOn(rig, 1)
  await filmed(rig.ctx, rig.clients[A].m, 'steal-told.mp4', async () => {
    await watchWords(rig)
    await pickSteal(rig)
    await toldWhole(rig)
    await wordsGo(rig)
  })
  await agreed(rig, 0, 'steal told on film')
}

/** A steal recorded offline goes on after the ball B recorded meanwhile. */
export async function stealOfflineJoins(
  rig: ConcurrentScoringRig
): Promise<void> {
  await rig.open()
  await runnerOnFirst(rig)
  await offline(rig, true)
  try {
    await runnerAdvance(rig)
    await pickSteal(rig)
    await accepted(
      rig,
      async () => {
        await rig.pitch(B, 'Ball', true)
      },
      "B's ball"
    )
    assert.equal(steals(rig, await stored(rig)), 0, 'the steal is still held')
  } finally {
    await offline(rig, false)
  }
  await until(
    async () => steals(rig, await stored(rig)) === 1,
    'the steal recorded',
    45000
  )
  await agreed(rig, 1, 'offline steal recorded')
  const summary = await rig.summary(A)
  assert(summary.includes('1 balls 0 strikes'), summary)
  assert(!summary.includes('second base empty'), summary)
  assert.notEqual(await words(rig), STEAL_NOT_RECORDED)
  await rig.capture('steal-offline-after')
}

/**
 * A steal recorded offline, joined after the half inning is over: not
 * recorded, and told by words that take the place of those standing in the
 * bar while the bar stays still, until it slides out. Made twice: measured,
 * then filmed.
 */
export async function stealOfflineLate(
  rig: ConcurrentScoringRig
): Promise<void> {
  await rig.open()
  const page = pageOf(rig, A)
  for (const film of [false, true]) {
    await runnerOnFirst(rig)
    await offline(rig, true)
    try {
      await runnerAdvance(rig)
      await pickSteal(rig)
      for (let out = 0; out < 3; out++) {
        const over = completed(await stored(rig))
        for (let strike = 0; strike < 3; strike++)
          await accepted(
            rig,
            async () => {
              await rig.pitch(B, 'Called Strike', true)
            },
            "B's strike"
          )
        // It closes by itself, or offers its Finish.
        await until(
          async () =>
            completed(await stored(rig)) > over ||
            (await rig.text(B)).includes('Finish at-bat'),
          'the strikeout over'
        )
        if (completed(await stored(rig)) === over) await rig.finish(B)
        await until(
          async () => completed(await stored(rig)) > over,
          'the out closed'
        )
      }
      // The offline words stand in the bar until the queue is answered.
      await until(async () => (await words(rig)) !== '', 'the offline words')
      const back = async (): Promise<void> => {
        await watchWords(rig)
        await offline(rig, false)
        await until(
          async () => (await words(rig)) === STEAL_NOT_RECORDED,
          'the scorer told',
          45000
        )
      }
      if (film)
        await filmed(
          rig.ctx,
          rig.clients[A].m,
          'steal-told-offline.mp4',
          async () => {
            await back()
            await wordsGo(rig)
          }
        )
      else {
        await nameBar(rig)
        await slowMotion(page)
        // The step lasts until the bar leaves: something on the screen may
        // move on past the words' eight seconds, and keep it from settling.
        const { report } = await sampleStep(
          rig.ctx,
          page,
          'the words change and the bar leaves',
          async () => {
            await back()
            await toldWhole(rig)
            await rig.capture('steal-told-offline')
            await wordsGo(rig)
          },
          { only: BAR_PARTS }
        )
        await normalMotion(page)
        const { samples } = JSON.parse(await readFile(report, 'utf8')) as {
          samples: MotionSamples
        }
        assertBarStill(samples)
      }
    } finally {
      await offline(rig, false)
    }
    await agreed(rig, 0, `half inning over ${film ? 'on film' : 'measured'}`)
  }
}
