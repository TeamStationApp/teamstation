import { expect } from 'chai'

import { readJson } from '../../../core/readback'
import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { filmed } from '../../../rigs/scoring/motionSteps'
import { leaveRosters } from '../../../rigs/scoring/rosterFooter'
import {
  openScorer,
  type Scorer,
  SCORER_ROLE,
  until
} from '../../../rigs/scoring/scorerSheets'

/**
 * Leaving a roster with changes not saved, in the phone apps, on one lineup
 * game (`coach-plan`): "Save or Discard Changes" comes over the scorekeeper's
 * roster sheet and over the coaching screen, from Android's Back on Android
 * and from the coaching screen's chevron on an iPhone. Keep editing keeps the
 * change, Discard leaves the server's lineups alone, and Save saves them.
 */

const WORLD = 'coach-plan'
const QUESTION = 'Save or Discard Changes'
/** Who is left of nine: a phone may list only the rows in view. */
const LEFT = 8

/** The batting orders the server holds, as the scorekeeper reads them. */
async function serverOrders(
  ctx: HarnessContext,
  world: Awaited<ReturnType<HarnessContext['fixture']>>
): Promise<() => Promise<string[][]>> {
  const { signInTestAccount } =
    await import('../../../../src/test/passwordFixtures')
  const origin = ctx.stack.origin
  const token = await signInTestAccount(
    `${origin}/api/v1`,
    world.accounts.scorekeeper
  )
  return async () => {
    const held = (await readJson(
      origin,
      `/api/v1/games/${world.ids.game}/lineups`,
      { headers: { authorization: `Bearer ${token}` } }
    )) as Record<
      'away' | 'home',
      { current: { batters: Array<{ gumboId: number }> } | null }
    >
    return [held.away, held.home].map(({ current }) =>
      (current?.batters ?? []).map(({ gumboId }) => String(gumboId))
    )
  }
}

/** The lineup on screen, top to bottom, as its rows' Remove buttons read. */
async function lineup(s: Scorer): Promise<string[]> {
  return (await s.nodes())
    .flatMap(node => {
      const text = node.text ?? node.accessibilityText ?? ''
      return text.startsWith('Remove ') && node.bounds != null
        ? [{ text, y: node.bounds.y }]
        : []
    })
    .sort((a, b) => a.y - b.y)
    .map(({ text }) => text)
}

/** Takes the leadoff batter out of the order; answers who is left. */
async function edit(s: Scorer): Promise<string[]> {
  await s.tap('Lineup')
  const order = await until(
    async () => await lineup(s),
    rows => rows.length > 1,
    'the lineup'
  )
  await s.tap(order[0])
  const left = await until(
    async () => await lineup(s),
    rows => rows.length > 0 && !rows.includes(order[0]),
    'the order without him'
  )
  await s.shown('^Cancel$')
  return left
}

/** Answers the question; it is gone before this returns. */
async function choose(s: Scorer, label: string): Promise<void> {
  await s.shown(QUESTION)
  await s.tap(label)
  await s.gone(QUESTION)
}

async function openRosters(s: Scorer): Promise<void> {
  await s.menu('Set Team Rosters')
  await s.shown('^Save Rosters$')
}

/** The scoring screen, its help put away. */
async function openScoring(s: Scorer, gameId: string): Promise<void> {
  await s.open(`games/${gameId}/score`)
  await s.shown('Open scoring menu', 60000)
  for (const label of ['OK', 'Close'])
    if ((await s.find(label)) != null) await s.tap(label)
}

async function openCoaching(
  s: Scorer,
  gameId: string,
  teamId: string
): Promise<void> {
  await s.open(`games/${gameId}/coach/${teamId}`)
  await s.shown('^Save Rosters$', 60000)
}

/** Each choice in turn from a coaching screen that `leave` leaves. */
async function coachWalk(
  ctx: HarnessContext,
  s: Scorer,
  world: Awaited<ReturnType<HarnessContext['fixture']>>,
  leave: () => Promise<void>
): Promise<void> {
  const orders = await serverOrders(ctx, world)
  const { game, homeTeam } = world.ids
  const before = await orders()
  await openCoaching(s, game, homeTeam)
  const staged = await edit(s)
  await leave()
  await s.shown(QUESTION)
  await s.capture('coach-leave')
  await choose(s, 'Keep editing')
  expect(await lineup(s)).deep.equals(staged)
  await leave()
  await choose(s, 'Discard')
  await s.gone('Save Rosters', 30000)
  expect(await orders()).deep.equals(before)
  await openCoaching(s, game, homeTeam)
  await edit(s)
  await leave()
  await choose(s, 'Save')
  await s.gone('Save Rosters', 30000)
  await until(
    async () => (await orders())[1],
    home => home.length === LEFT,
    'the coach’s order on the server'
  )
}

export default defineHarness({
  id: 'scoring/roster-sheet/leave-with-edits-phone',
  title:
    'In the phone apps, leaving a roster with changes not saved asks to save or discard them',
  kind: 'e2e',
  covers: [
    'src/app/components/UnsavedChangesModal.tsx',
    'src/app/scoring/ScoringScreen.tsx',
    'src/app/screens/CoachGameScreen.tsx',
    'src/app/hooks/useHardwareBack.ts'
  ],
  stack: 'isolated',
  fixtures: [WORLD],
  exclusive: false,
  surfaces: {
    'android-app': {
      devices: [
        {
          role: SCORER_ROLE,
          needs: ['android-phone', 'gpu'],
          simulator: 'never'
        }
      ]
    },
    'ios-app': {
      devices: [
        { role: SCORER_ROLE, needs: ['ios-phone', 'gpu'], simulator: 'never' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 15,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'android-back': async ctx => {
      if (ctx.surface !== 'android-app')
        throw new BlockedError(`runs on android-app, not ${ctx.surface}`)
      const world = await ctx.fixture(WORLD)
      const orders = await serverOrders(ctx, world)
      const s = await openScorer(ctx, 'scorekeeper')
      await openScoring(s, world.ids.game)
      await openRosters(s)
      // Nothing changed: Back closes the sheet, asking nothing.
      await s.m.back()
      await s.gone('Save Rosters')
      const before = await orders()
      await openRosters(s)
      await filmed(ctx, s.m, 'android-back-leave.mp4', async () => {
        const staged = await edit(s)
        await s.m.back()
        await s.shown(QUESTION)
        await s.capture('scoring-leave')
        // Back again is Keep editing.
        await s.m.back()
        await s.gone(QUESTION)
        expect(await lineup(s)).deep.equals(staged)
        await s.m.back()
        await choose(s, 'Discard')
        await s.gone('Save Rosters')
        expect(await orders()).deep.equals(before)
        await openRosters(s)
        await edit(s)
        await s.m.back()
        await choose(s, 'Save')
        await s.gone('Save Rosters')
        await until(
          orders,
          now =>
            JSON.stringify(now) !== JSON.stringify(before) &&
            now.some(order => order.length === LEFT),
          'the scorekeeper’s order on the server'
        )
      })
      const coach = await openScorer(ctx, 'headCoach')
      await filmed(ctx, coach.m, 'android-back-leave-coach.mp4', async () => {
        await coachWalk(ctx, coach, world, async () => {
          await coach.m.back()
        })
      })
    },
    'ios-modal-over-sheet': async ctx => {
      if (ctx.surface !== 'ios-app')
        throw new BlockedError(`runs on ios-app, not ${ctx.surface}`)
      const world = await ctx.fixture(WORLD)
      const coach = await openScorer(ctx, 'headCoach')
      await coachWalk(ctx, coach, world, async () => {
        await coach.tap('Back')
      })
      // The scorekeeper's sheet: Cancel drops a change, then Back closes.
      const s = await openScorer(ctx, 'scorekeeper')
      await openScoring(s, world.ids.game)
      await openRosters(s)
      await edit(s)
      await leaveRosters(s.m)
      await openRosters(s)
      await leaveRosters(s.m)
    }
  }
})
