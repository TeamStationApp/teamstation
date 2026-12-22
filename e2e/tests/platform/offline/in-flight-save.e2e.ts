import { writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

import { expect } from 'chai'

import type { FixtureAccount } from '../../../core/fixtures'
import { readJson } from '../../../core/readback'
import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { appLink } from '../../../rigs/app/pointAtStack'
import {
  COACH_APP,
  type CoachApp,
  labelOf,
  openCoachApp,
  openFullGameScoring
} from '../../../rigs/coach/coachApp'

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

/**
 * The phone's request deadline: the held Ball's request is still in flight
 * until then, so scoring must be open again before it.
 */
const REQUEST_DEADLINE_MS = 10000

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
      let cleared = false
      await setFault('api-hang')
      try {
        // The second Ball's request is held: no answer has come. Leaving and
        // opening scoring again happen inside the request deadline (10 s),
        // while the send is still in flight: past it the phone takes the
        // send as no signal and queues it.
        // One request, run on the device's host: driven step by step through
        // the hub it takes longer than the deadline.
        const tapped = Date.now()
        await m.run(
          [
            { tapOn: { id: 'Ball' } },
            { openLink: appLink(`games/${world.game}`) },
            {
              extendedWaitUntil: { notVisible: { text: 'Ball' }, timeout: 8000 }
            },
            { openLink: appLink(`games/${world.game}/score`) },
            { takeScreenshot: 'reopened-opening' }
          ],
          { cwd: dirname(ctx.artifact('reopened-opening.png')) }
        )
        seen.push({ step: 'reopening-after-ms', ms: Date.now() - tapped })
        // Opened in the window: what the screen shows until the board is up.
        await m.extendedWaitUntil({ visible: { id: 'Ball' }, timeout: 30000 })
        seen.push({ step: 'reopened-after-ms', ms: Date.now() - tapped })
        await note('reopened')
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
      // it. What is read: the board was up again, its step recorded, while
      // the held request was still in flight, timed from just before the
      // device's own run that taps Ball. How fast it opened is a comparison
      // with develop on the same phone (`observations.json` keeps the
      // timings), not a fixed limit.
      const opened = at('reopened-after-ms')
      expect(at('reopened'), 'the board was up again').not.equals(undefined)
      expect(
        Number(opened?.ms),
        `the board was up before the held request's ${REQUEST_DEADLINE_MS} ms deadline (ms from the tap)`
      ).lessThan(REQUEST_DEADLINE_MS)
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
