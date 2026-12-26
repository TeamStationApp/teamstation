import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import { openRadarPublisher } from '../../../rigs/platform/radarPublisher'
import {
  FIELDING,
  lastPitch,
  openScoringRunner,
  pause,
  type ScoringRunner
} from '../../../rigs/platform/scoringRunner'

/** Where the runner is dropped for each base, on the scoring screen. */
const SECOND = '39%,44.5%'
const THIRD = '12%,49%'
const FIRST = '88%,49%'

/**
 * A batted ball through the screen: the result, the fielder (a tap, or a
 * catcher's drag into foul ground), the trajectory, then Finish at-bat unless
 * the play ends the half-inning. Returns the stored play.
 */
async function hit(
  r: ScoringRunner,
  caughtFoul = false,
  out = false
): Promise<any> {
  const before = await r.current()
  const index = before.about.atBatIndex
  const endsHalf = out && before.count.outs === 2
  await r.tap('^Swing in Play$')
  if (out) {
    await r.tap('^Batter Out$')
    await r.tap('^Ball Caught$')
  } else await r.tap('^Single$')
  if (caughtFoul)
    await r.m.dragAndDrop({
      from: await r.at(FIELDING['Host 06']),
      to: { point: '10%,60%' },
      holdDuration: 500,
      duration: 1200
    })
  else await r.m.tapOn(await r.at(FIELDING['Host 08']))
  await r.m.dragAndDrop({
    from: { point: '50%,55%' },
    to: { point: out ? '50%,50%' : '50%,65%' },
    holdDuration: 300,
    duration: 1000
  })
  // The third out completes automatically; other plays expose Finish.
  if (!endsHalf) {
    await r.m.assertVisible({ text: '^Finish at-bat$', timeout: 15000 })
    await r.m.tapOn({ text: '^Finish at-bat$', index: 0 })
  }
  await r.wait('completed batted ball', async () =>
    (await r.read()).plays.some((p: any) => p.about.atBatIndex === index)
  )
  await pause(700)
  return (await r.read()).plays.find((p: any) => p.about.atBatIndex === index)
}

/** The scorer's API token, for the radar's publish socket. */
function tokenOf(r: ScoringRunner): string {
  const token = r.api.token
  if (token == null) throw new Error('the scorer has no API session')
  return token
}

async function failedPickoff(ctx: HarnessContext): Promise<void> {
  const r = await openScoringRunner(ctx)
  const baseline = await r.current()
  const actions = baseline.teamStation.actions.length
  // Dropped back on first: a pickoff throw that missed the runner.
  await r.drag(1, 'stay', FIRST)
  await r.wait(
    'failed pickoff',
    async () =>
      (await r.current()).teamStation.actions.at(-1)?.reason ===
      'Safe from Pickoff'
  )
  await ctx.checkpoint('pickoff-at-first', {
    readBack: async () => {
      const pickoff = await r.current()
      expect(pickoff.count).deep.equals(baseline.count)
      expect(pickoff.runners.at(-1).movement).includes({
        start: '1B',
        end: '1B',
        isOut: false
      })
      expect(pickoff.runners.at(-1).credits).deep.equals([])
    }
  })
  await r.undo(actions)
  for (const [base, target] of [
    [2, SECOND],
    [3, THIRD]
  ] as const) {
    await r.drag(base - 1, 'next', target)
    await r.tap('^Steal$')
    await r.wait(
      'stolen base',
      async () =>
        (await r.current()).runners.at(-1)?.movement.end === `${base}B`
    )
    const advanced = await r.current()
    await r.drag(base, 'stay', target)
    await r.wait(
      'failed pickoff at advanced base',
      async () =>
        (await r.current()).teamStation.actions.at(-1)?.reason ===
        'Safe from Pickoff'
    )
    await ctx.checkpoint(`pickoff-at-base-${base}`, {
      readBack: async () => {
        const attempt = await r.current()
        expect(attempt.count).deep.equals(advanced.count)
        expect(attempt.runners.at(-1).movement).includes({
          start: `${base}B`,
          end: `${base}B`,
          isOut: false
        })
        expect(attempt.runners.at(-1).credits).deep.equals([])
      }
    })
    await r.undo(advanced.teamStation.actions.length)
  }
  await r.undo(actions + 1)
  await r.undo(actions)
  await ctx.checkpoint('pickoffs-undone', {
    readBack: async () => {
      expect(await r.actions()).equals(actions)
    }
  })
}

async function misplayCredit(ctx: HarnessContext): Promise<void> {
  const r = await openScoringRunner(ctx)
  const actions = await r.actions()
  for (const reason of ['Throwing Error', 'Fielding Error']) {
    const key = reason === 'Throwing Error' ? 'throwing' : 'fielding'
    const credited = async (): Promise<void> => {
      await r.choose(reason)
      await ctx.checkpoint(`${key}-error-choice`, {
        expect: [
          {
            text: `Tap the defender who made the ${reason.toLowerCase()}.`
          }
        ],
        golden: await r.golden()
      })
      await r.m.tapOn(await r.at(FIELDING['Host 05']))
      await r.wait(
        'defender credit',
        async () => (await r.current()).runners?.at(-1)?.credits?.length === 1
      )
    }
    // The floating Cancel grows as the reason is chosen, and leaves as the
    // defender is tapped.
    if (key === 'throwing')
      await recordScreen(r.m, ctx.runDir, 'error-cancel', credited)
    else await credited()
    const credit = (await r.current()).runners.at(-1).credits[0]
    expect(credit.credit).equals(
      reason === 'Throwing Error' ? 'f_throwing_error' : 'f_fielding_error'
    )
    for (const reuse of [true, false]) {
      await pause(500)
      await r.drag(2, 'next', THIRD)
      await r.tap(`^${reason}$`)
      await r.m.tapOn(await r.at(FIELDING['Host 05']))
      await ctx.checkpoint(`${key}-error-reuse-${reuse ? 'shared' : 'own'}`, {
        expect: [{ text: 'Was this the same error?' }],
        golden: await r.golden()
      })
      await r.tap(reuse ? '^Use previous error$' : '^Record another error$')
      await r.wait(
        'error advance persisted',
        async () =>
          (await r.current()).teamStation.actions.length === actions + 2
      )
      await ctx.checkpoint(`${key}-error-${reuse ? 'shared' : 'separate'}`, {
        readBack: async () => {
          const movements = (await r.current()).runners
          expect(
            movements
              .flatMap((m: any) => m.credits)
              .filter((c: any) => c.credit === credit.credit)
          ).has.length(reuse ? 1 : 2)
          expect(
            movements.at(-1).details.playIndex ===
              movements.at(-2).details.playIndex
          ).equals(reuse)
        }
      })
      await r.undo(actions + 1)
    }
    await r.undo(actions)
  }
}

async function passedBallWildPitch(ctx: HarnessContext): Promise<void> {
  const r = await openScoringRunner(ctx)
  const baseline = await r.current()
  const actions = baseline.teamStation.actions.length
  // On the first pitch of an at-bat, a passed ball asks which pitch it was.
  await r.choose('Passed Ball')
  await ctx.checkpoint('passed-ball-first-pitch', {
    expect: [
      {
        text: 'Tap Ball, Called Strike, or Swing and Miss for the passed ball.'
      }
    ],
    golden: await r.golden()
  })
  await r.tap('^Called Strike$')
  await r.wait(
    'passed-ball strike',
    async () => (await r.current()).count.strikes === 1
  )
  await ctx.checkpoint('passed-ball-strike', {
    readBack: async () => {
      expect((await r.current()).count.balls).equals(baseline.count.balls)
    }
  })
  await r.undo(actions)
  await r.sendPitch('Ball')
  const prior = await r.current()
  const priorActions = prior.teamStation.actions.length
  // After a pitch, it asks whether that pitch was the passed ball.
  for (const answer of ['YES', 'NO']) {
    await r.choose('Passed Ball')
    await ctx.checkpoint(`passed-ball-previous-${answer.toLowerCase()}`, {
      expect: [{ text: `^${answer}$` }],
      golden: await r.golden()
    })
    await r.tap(`^${answer}$`)
    if (answer === 'NO') await r.tap('^Swing and Miss$')
    await r.wait(
      'passed ball saved',
      async () => (await r.current()).runners?.at(-1)?.movement?.end === '2B'
    )
    await ctx.checkpoint(`passed-ball-saved-${answer.toLowerCase()}`, {
      readBack: async () => {
        expect((await r.current()).count.strikes).equals(
          answer === 'NO' ? 1 : 0
        )
      }
    })
    await r.undo(priorActions)
  }
  for (const choice of [
    'Use previous pitch as wild pitch',
    'Add a pitched ball to the count'
  ]) {
    const added = choice.startsWith('Add')
    await r.choose('Wild Pitch')
    await ctx.checkpoint(`wild-pitch-${added ? 'add' : 'previous'}`, {
      expect: [{ text: `^${choice}$` }],
      golden: await r.golden()
    })
    await r.tap(`^${choice}$`)
    await r.wait(
      'wild pitch saved',
      async () => (await r.current()).runners?.at(-1)?.movement?.end === '2B'
    )
    await ctx.checkpoint(`wild-pitch-saved-${added ? 'add' : 'previous'}`, {
      readBack: async () => {
        expect((await r.current()).count.balls).equals(
          prior.count.balls + (added ? 1 : 0)
        )
      }
    })
    await r.undo(priorActions)
  }
}

async function radarSpeeds(ctx: HarnessContext): Promise<void> {
  const r = await openScoringRunner(ctx)
  const radar = await openRadarPublisher(ctx.stack.origin, r.game, tokenOf(r))
  try {
    const pitchSpeed = async (): Promise<number | undefined> =>
      lastPitch(await r.current())?.pitchData?.startSpeed
    // A reading after the pitch it belongs to (late).
    await r.sendPitch('Ball')
    await radar.packet({ pitchSpeed: 88 })
    await r.wait('late radar', async () => (await pitchSpeed()) === 88)
    // The same reading again, before the next pitch (repeated).
    await pause(3200)
    await radar.packet({ pitchSpeed: 88 })
    await r.sendPitch('Called Strike')
    await r.wait('repeated radar', async () => (await pitchSpeed()) === 88)
    // A foul keeps the pitch speed and drops the exit velocity.
    await pause(3200)
    await radar.packet({ pitchSpeed: 86, exitVelocity: 99 })
    await r.sendPitch('Foul Ball')
    await r.wait('foul radar', async () => (await pitchSpeed()) === 86)
    await ctx.checkpoint('foul-radar', {
      readBack: async () => {
        expect(lastPitch(await r.current()).hitData?.launchSpeed).equals(
          undefined
        )
      }
    })
    await radar.packet({ pitchSpeed: 84, exitVelocity: 95 })
    const single = await hit(r)
    await ctx.checkpoint('single-radar', {
      readBack: async () => {
        const inPlay = lastPitch(single)
        expect(inPlay.pitchData.startSpeed).equals(84)
        expect(inPlay.hitData.launchSpeed).equals(95)
      }
    })
    for (let out = 0; out < 3; out++) {
      await radar.packet({ pitchSpeed: 80 + out, exitVelocity: 90 + out })
      const play = await hit(r, out === 0, true)
      await ctx.checkpoint(out === 0 ? 'caught-foul-radar' : `out-${out}`, {
        readBack: async () => {
          const pitch = lastPitch(play)
          expect(pitch.pitchData.startSpeed).equals(80 + out)
          expect(pitch.hitData?.launchSpeed).equals(
            out === 0 ? undefined : 90 + out
          )
          if (out === 0) {
            expect(play.teamStation.detail.foulCaught).equals(true)
            expect(play.result.description).equals('Foul ball caught')
          }
        }
      })
    }
    await ctx.checkpoint('half-inning-scored', {
      readBack: async () => {
        expect((await r.current()).about).includes({
          inning: 1,
          halfInning: 'bottom'
        })
      }
    })
  } finally {
    radar.close()
  }
}

async function undoAfterWindow(ctx: HarnessContext): Promise<void> {
  const r = await openScoringRunner(ctx)
  const radar = await openRadarPublisher(ctx.stack.origin, r.game, tokenOf(r))
  try {
    await radar.packet({ pitchSpeed: 86, exitVelocity: 99 })
    await r.sendPitch('Foul Ball')
    await r.wait(
      'foul radar',
      async () => lastPitch(await r.current())?.pitchData?.startSpeed === 86
    )
    const before = await r.actions()
    await r.undo(before - 1)
    // The radar's window after the pitch closes: the undone pitch stays gone.
    await pause(3200)
    await ctx.checkpoint('undo-kept', {
      readBack: async () => {
        expect(await r.actions()).equals(before - 1)
      }
    })
  } finally {
    radar.close()
  }
}

/**
 * Runner plays on the web scoring screen, each on a fresh game with the first
 * visitor walked to first: a failed pickoff at each base, throwing and
 * fielding errors credited once or twice, passed balls and wild pitches
 * against the count, radar speeds through a half-inning, and Undo that stays
 * undone once the radar's window has closed. Each step is read back from the
 * game's stored events.
 */
export default defineHarness({
  id: 'platform/web/scoring-runner-plays',
  title:
    'A scorer records pickoffs, errors, passed balls, wild pitches and radar speeds on the web scoring screen',
  kind: 'e2e',
  covers: [
    'src/app/scoring/ScoringScreen.tsx',
    'src/app/scoring/runnerDrag.ts',
    'src/app/scoring/scoringMachine.ts',
    'src/app/field/BaseballScreen.tsx',
    'src/server/routes/scoreboard.ts'
  ],
  stack: 'isolated',
  fixtures: ['scoring-game'],
  exclusive: false,
  surfaces: {
    'web-safari-ios': {
      devices: [
        { role: 'phone', needs: ['ios-phone', 'gpu'], simulator: 'never' }
      ]
    },
    'web-chromium': {
      devices: [],
      browser: { role: 'browser', needs: ['gpu'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'failed-pickoff': failedPickoff,
    'misplay-credit': misplayCredit,
    'passed-ball-wild-pitch': passedBallWildPitch,
    'radar-speeds': radarSpeeds,
    'undo-after-window': undoAfterWindow
  }
})
