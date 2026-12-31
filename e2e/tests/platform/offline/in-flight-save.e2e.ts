import { writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

import { expect } from 'chai'

import { REQUEST_DEADLINE_MS } from '../../../../src/common/api'
import type { FixtureAccount } from '../../../core/fixtures'
import { readJson } from '../../../core/readback'
import { BlockedError, HarnessError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { appLink } from '../../../rigs/app/pointAtStack'
import {
  COACH_APP,
  type CoachApp,
  labelOf,
  openCoachApp,
  openFullGameScoring
} from '../../../rigs/coach/coachApp'
import {
  answeredBy,
  boardMissed,
  boardPictured,
  boardUpBy
} from '../../../rigs/platform/boardShots'
import { tapPoint } from '../../../rigs/tapPoint'

/**
 * A pitch whose save is still on its way when the scorer leaves, and
 * scoring opened again once the screen has gone (#358, the in-flight save).
 *
 * The stack's fault server holds the Ball's request (`api-hang`): the
 * server has not answered when the scorer leaves and comes back, inside the
 * phone's request deadline (10 s). Scoring opens at once on the phone's own
 * copy, which is to hold that Ball, and a Strike scored on it goes behind
 * it. (On the stack base it sat loading until the deadlines passed, then
 * opened with the Ball: `in-flight-save-before.log`.) Once the fault is cleared the held request
 * is dropped, and the queue sends what it holds: the server ends with every
 * pitch, in order, and nothing is refused.
 *
 * Each step's board and screenshot are recorded (`observations.json`)
 * before anything is asserted, so a run on a build without the fix records
 * what that build does.
 */

/**
 * The pictures taken once scoring is opened again, a third of a second or
 * more apart. The first few come with the tap's own request: what a request
 * brings back is timed with it, and the board is usually up by then. The
 * rest are taken only when it is not, to go on past the held request's
 * deadline.
 */
const SHOTS = Array.from({ length: 8 }, (_, i) => `reopening-${i}`)
const LATER_SHOTS = Array.from({ length: 32 }, (_, i) => `reopening-${i + 8}`)

/** A picture each, and up to half a second between two: a wait may end sooner though the loading screen's spinner still turns. */
const picturing = (names: string[]): Array<Record<string, unknown>> =>
  names.flatMap(name => [
    { takeScreenshot: name },
    { waitForAnimationToEnd: { timeout: 500 } }
  ])

interface World {
  scorekeeper: FixtureAccount
  game: string
  coach: { email: string; password: string }
}

async function worldOf(ctx: HarnessContext): Promise<World> {
  const world = await ctx.fixture('coach-game')
  const coach = world.accounts.coach
  return {
    game: world.ids.game,
    scorekeeper: world.accounts.scorekeeper,
    coach: { email: coach.email, password: coach.password }
  }
}

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** Reads `path` from the stack's API as the home team's coach. */
async function asCoach(
  ctx: HarnessContext,
  world: World,
  path: string
): Promise<unknown> {
  const { signInTestAccount } =
    await import('../../../../src/test/passwordFixtures')
  const token = await signInTestAccount(
    `${ctx.stack.origin}/api/v1`,
    world.coach
  )
  return await readJson(ctx.stack.origin, `/api/v1${path}`, {
    headers: { authorization: `Bearer ${token}` }
  })
}

/** The pitch calls the server holds for the game, in order. */
async function callsOnServer(
  ctx: HarnessContext,
  world: World
): Promise<string[]> {
  const events = JSON.stringify(
    await asCoach(ctx, world, `/games/${world.game}/events`)
  )
  return [...events.matchAll(/"call":\{"code":"([A-Z*]+)"/g)].map(
    found => found[1]
  )
}

/** The board's count as the screen reads it out, or what it shows instead. */
async function board(app: CoachApp): Promise<string> {
  const labels = (await app.nodes()).map(labelOf)
  const count = labels.find(label => / balls? /.test(label))
  if (count != null) return count
  return labels.find(label => /Unable to load|Retry/.test(label)) ?? 'no board'
}

/** Whether a node with this id is on screen. */
async function shownId(app: CoachApp, id: string): Promise<boolean> {
  return (await app.nodes()).some(node => node.id === id)
}

export default defineHarness({
  id: 'platform/offline/in-flight-save',
  title:
    'A pitch still being saved when the scorer leaves is on the board when scoring opens again, and reaches the server in order',
  kind: 'e2e',
  covers: [
    'src/app/sync/outbox.ts',
    'src/app/sync/cachingClient.ts',
    'src/app/scoring/ScoringScreen.tsx',
    'src/common/scoring/session.ts'
  ],
  stack: 'isolated',
  fixtures: ['coach-game'],
  // The scenario sets `api-hang` on the whole stack.
  exclusive: true,
  surfaces: {
    'ios-app': {
      // The scoring screen draws in 3D: a GPU, so a physical iPhone.
      devices: [
        { role: 'device', needs: ['ios-phone', 'gpu'], simulator: 'never' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  // The scenario sets and clears `api-hang` itself, as setup.
  faults: [],
  manual: false,
  scenarios: {
    'reopen-gone': async ctx => {
      const setFault = ctx.stack.setFault
      if (setFault == null)
        throw new BlockedError('needs a stack whose fault server can be set')
      const world = await worldOf(ctx)
      const app = await openCoachApp(ctx, world.scorekeeper)
      const { m } = app
      const seen: Array<Record<string, unknown>> = []
      const note = async (step: string): Promise<void> => {
        await m.takeScreenshot({ path: ctx.artifact(`${step}.png`) })
        seen.push({
          step,
          at: new Date().toISOString(),
          board: await board(app),
          heldGameNotice: await shownId(app, 'heldGameMessage'),
          saveStatus: (await app.nodes())
            .filter(node => node.id === 'scoringNotice')
            .map(labelOf)
        })
        writeFileSync(
          ctx.artifact('observations.json'),
          JSON.stringify(seen, null, 2)
        )
      }
      await openFullGameScoring(app, world.game)
      await m.tapOn({ id: 'Ball' })
      let online = await callsOnServer(ctx, world)
      for (let i = 0; i < 15 && online.length === 0; i++) {
        await sleep(1000)
        online = await callsOnServer(ctx, world)
      }
      expect(online, 'the first Ball reached the server').deep.equals(['B'])
      // The button: the undo bar above it names the first pitch, Ball, too.
      const ball = (await app.nodes()).find(
        node => node.id === 'Ball' && node.type === 'Button'
      )
      expect(ball?.bounds, 'where Ball is').not.equals(undefined)
      let cleared = false
      await setFault('api-hang')
      try {
        // The second Ball's request is held: no answer has come. Leaving and
        // opening scoring again happen inside the request deadline (10 s),
        // while the send is still in flight: past it the phone takes the
        // send as no signal and queues it.
        // One request, run on the device's host: driven step by step through
        // the hub it takes longer than the deadline.
        // Nothing in it reads the scoring screen's tree, which takes some
        // phones seconds: Ball is tapped where it was read, and pictures say
        // that scoring was left and when its board was up again.
        const at = ball!.bounds!
        const steps = [
          {
            tapOnPoint: {
              ...tapPoint({
                x: at.x + at.width / 2,
                y: at.y + at.height / 2
              }),
              waitToSettleTimeoutMs: 0,
              retryTapIfNoChange: false
            }
          },
          { openLink: appLink(`games/${world.game}`) },
          { waitForAnimationToEnd: { timeout: 800 } },
          { takeScreenshot: 'left' },
          { openLink: appLink(`games/${world.game}/score`) },
          ...picturing(SHOTS)
        ]
        const tapped = Date.now()
        const cwd = dirname(ctx.artifact('left.png'))
        const pictured = (
          names: string[],
          count: number
        ): Array<{ step: number; board: boolean }> =>
          names.map((name, i) => ({
            step: count - 2 * (names.length - i),
            board: boardPictured(ctx.artifact(`${name}.png`))
          }))
        const savedAfter = (names: string[]): number =>
          answeredBy(names.map(name => ctx.artifact(`${name}.png`))) - tapped
        let results: Array<{ durationMs: number }> | undefined = (
          await m.run(steps, { cwd })
        )?.results
        let count = steps.length
        let elapsed = savedAfter(['left', ...SHOTS])
        let pictures = pictured(SHOTS, count)
        if (!pictures.some(picture => picture.board)) {
          const later = (await m.run(picturing(LATER_SHOTS), { cwd }))?.results
          // Without both runs' times no picture can be placed.
          results =
            results == null || later == null
              ? undefined
              : [...results, ...later]
          count += 2 * LATER_SHOTS.length
          elapsed = savedAfter(LATER_SHOTS)
          pictures = [...pictures, ...pictured(LATER_SHOTS, count)]
        }
        seen.push({
          step: 'reopened-after-ms',
          ms: boardUpBy(elapsed, count, results, pictures),
          missed: boardMissed(REQUEST_DEADLINE_MS, results, pictures),
          elapsed,
          // Not the answers themselves: a picture's holds all of it.
          steps: results?.map(step => step.durationMs)
        })
        if (boardPictured(ctx.artifact('left.png')))
          throw new HarnessError(
            'scoring was still on screen when it was opened again'
          )
        await m.extendedWaitUntil({ visible: { id: 'Ball' }, timeout: 30000 })
        await note('reopened')
        // The board is up here: where its words cannot be read even now, the
        // pictures before say nothing of the app.
        if (!boardPictured(ctx.artifact('reopened.png')))
          throw new HarnessError(
            "the board's words cannot be read in a picture"
          )
        // Past the request deadline, still held.
        await sleep(15000)
        await note('after-deadline')
        // A pitch scored on what the screen opened on.
        await m.tapOn({ text: 'Called Strike' })
        await sleep(2000)
        await note('strike-while-held')
        await setFault(null)
        cleared = true
      } finally {
        if (!cleared) await setFault(null)
      }
      // The held request is dropped; behind and back in front, the queue
      // sends what it holds.
      await m.pressKey({ key: 'home' })
      await sleep(2000)
      await m.launchApp({ appId: ctx.app(COACH_APP), stopApp: false })
      const end = Date.now() + 120000
      let calls = await callsOnServer(ctx, world)
      while (Date.now() < end && calls.length < 3) {
        await sleep(5000)
        calls = await callsOnServer(ctx, world)
      }
      await sleep(5000)
      await note('after-send')
      seen.push({ step: 'server', calls: await callsOnServer(ctx, world) })
      writeFileSync(
        ctx.artifact('observations.json'),
        JSON.stringify(seen, null, 2)
      )
      const at = (step: string): Record<string, unknown> | undefined =>
        seen.find(entry => entry.step === step)
      // The native board draws its count on the field, with no label to
      // read: its screenshots (`reopened.png`, `strike-while-held.png`) show
      // it. What is read: the board was up again, with no word that it could
      // not load, while the held request was still in flight (the phone's
      // request deadline), timed from just before the device's own run that
      // taps Ball. How fast it opened is a comparison
      // with develop on the same phone (`observations.json` keeps the
      // timings), not a fixed limit.
      const opened = at('reopened-after-ms')
      expect(
        opened?.missed,
        `a picture surely past the held request's ${REQUEST_DEADLINE_MS} ms deadline shows no board yet`
      ).equals(false)
      if (opened?.ms == null || Number(opened.ms) >= REQUEST_DEADLINE_MS)
        throw new HarnessError(
          `the pictures do not say whether the board was up before the held request's ${REQUEST_DEADLINE_MS} ms deadline: up by ${String(opened?.ms)} ms at most`
        )
      expect(at('reopened')?.board, 'what the board read once up again')
        .a('string')
        .not.matches(/Unable to load|Retry/)
      expect(
        await callsOnServer(ctx, world),
        'every pitch, in order, on the server'
      ).deep.equals(['B', 'B', 'C'])
      expect(at('after-send')?.heldGameNotice, 'nothing refused').equals(false)
      expect(at('after-send')?.saveStatus, 'the queue has drained').deep.equals(
        []
      )
    }
  }
})
