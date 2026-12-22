import { expect } from 'chai'

import { BASES } from '../../../../src/app/field/fieldModel'
import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  groundPoint,
  placeOffered,
  setTrajectory
} from '../../../rigs/fieldPointer'
import {
  type FieldScorer,
  hidden,
  labelHolding,
  labelled,
  openFieldScorer,
  overrideBases,
  showing,
  visible,
  waitReady
} from '../../../rigs/scoring/port/runner-outs'
import { enabled } from '../../../rigs/scoring/webScorer'

/**
 * A runner held on his base and let go on the Out target beside him, in a
 * phone's window, with the mouse and once with a finger: after a caught fly
 * his out is a return to the base, so the screen asks why (Did Not Tag Up
 * among the return reasons, never Picked Off), and Did Not Tag Up records
 * the double play as the runner doubled off; Cancel leaves him on first.
 * After a single, or between pitches, no tag-up is asked.
 */

const PHONE = { width: 390, height: 844 }
const RETURN_OUT_REASONS = [
  'Did Not Tag Up',
  'Offensive Interference',
  'Out on Appeal',
  'Other'
]
const TIME_TO_EDIT = labelled('Time to edit play')
const NEXT_DEFENDER = '[aria-label^="Tap or drag the next defender"]'
const FIELD_READY = 'canvas[data-field-ready="true"]'

/** The scoring screen on a phone, Player 6 on first. */
async function runnerOnFirst(
  ctx: HarnessContext,
  touch = false
): Promise<FieldScorer> {
  const s = await openFieldScorer(ctx, { size: PHONE, touch })
  await overrideBases(s.scorer, [['First base', 'Player 6']])
  await visible(s.page, FIELD_READY)
  return s
}

/** A fly ball caught by the first fielder the field offers. */
async function caughtFly(s: FieldScorer): Promise<void> {
  await s.scorer.click('Swing in Play')
  await s.scorer.click('Batter Out')
  await s.scorer.click('Ball Caught')
  await visible(s.page, FIELD_READY)
  await placeOffered(s.field)
  await visible(s.page, '[aria-label^="Drag up and down for ball trajectory."]')
  await setTrajectory(s.field)
  await visible(s.page, TIME_TO_EDIT)
}

/** Where `css`'s first match draws its centre. */
async function centreOf(
  s: FieldScorer,
  css: string
): Promise<{ x: number; y: number }> {
  return await s.page.$eval(css, node => {
    const r = node.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })
}

/** Where the runner on `base` stands, once the camera keeps it still. */
async function runnerPoint(
  s: FieldScorer,
  base: 1 | 2
): Promise<[number, number]> {
  const { x, z } = BASES[base]
  let last = await groundPoint(s.field, x, z, 6)
  const end = Date.now() + 10000
  for (;;) {
    const next = await groundPoint(s.field, x, z, 6)
    const still =
      Math.abs(next[0] - last[0]) < 1 && Math.abs(next[1] - last[1]) < 1
    if (still || Date.now() > end) return next
    last = next
  }
}

/**
 * Holds the runner on `base` until the Out target shows beside him, moves
 * onto it and lets go.
 */
async function holdRunnerOut(
  s: FieldScorer,
  base: 1 | 2,
  pointerType: 'mouse' | 'touch' = 'mouse'
): Promise<void> {
  const [x, y] = await runnerPoint(s, base)
  await s.m.pointerDown({
    x: Math.round(x),
    y: Math.round(y),
    pointerType
  })
  try {
    await visible(s.page, labelled('Out drag target'))
    const out = await centreOf(s, labelled('Out drag target'))
    await s.m.pointerMove({ x: Math.round(out.x), y: Math.round(out.y) })
  } finally {
    await s.m.pointerUp({})
  }
}

interface SavedPlay {
  result: { eventType: string }
  runners: Array<{
    movement: { isOut: boolean }
    details: { movementReason?: string | null }
  }>
}

/** The runner put out returning after a caught fly, and the play saved for it. */
async function doubledOff(
  ctx: HarnessContext,
  pointerType: 'mouse' | 'touch'
): Promise<void> {
  const s = await runnerOnFirst(ctx, pointerType === 'touch')
  await caughtFly(s)
  await holdRunnerOut(s, 1, pointerType)
  for (const reason of RETURN_OUT_REASONS)
    await visible(s.page, labelled(reason))
  await ctx.checkpoint(
    'return-out-reasons',
    {
      readBack: showing(s.page, [
        ...RETURN_OUT_REASONS.map(reason => ({ css: labelled(reason) })),
        { css: labelled('Picked Off'), absent: true }
      ])
    },
    s.m
  )
  await s.scorer.click('Did Not Tag Up')
  await visible(s.page, NEXT_DEFENDER)
  await placeOffered(s.field, 1)
  await s.scorer.click('Finish defensive play')
  await visible(s.page, labelHolding('0 balls 0 strikes 2 outs'))
  await visible(s.page, '[aria-label^="Undo Out by "]')
  await visible(s.page, labelHolding('Batter Player 2'))
  await ctx.checkpoint(
    'doubled-off-recorded',
    {
      readBack: async () => {
        await showing(s.page, [
          { css: labelHolding('0 balls 0 strikes 2 outs') },
          { css: '[aria-label^="Undo Out by "]' },
          { css: labelHolding('Batter Player 2') }
        ])()
        // The outbox saves the closed play on its own schedule.
        await eventually(async () => {
          const stored = await (await s.api()).gameEvents(s.game)
          const play = (stored.plays as unknown as SavedPlay[]).find(
            row => row.result.eventType === 'double_play'
          )
          expect(play, 'saved double play').not.equals(undefined)
          expect(
            play!.runners
              .filter(row => row.movement.isOut)
              .map(row => row.details.movementReason)
          ).includes('r_doubled_off')
        }, 15000)
      }
    },
    s.m
  )
}

export default defineHarness({
  id: 'scoring/return-outs/tag-up-reasons',
  title:
    'A runner put out returning to his base after a caught fly did not tag up, and no other runner out asks it',
  kind: 'e2e',
  covers: ['src/app/scoring/**', 'src/app/field/**'],
  stack: 'isolated',
  fixtures: ['scoring-field'],
  exclusive: false,
  surfaces: {
    // The field draws in 3D: a GPU, so the Mac's Chrome.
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
    'caught-fly-doubled-off': async ctx => {
      await doubledOff(ctx, 'mouse')
    },

    // The same walk with a finger holding him, which needs a touch screen.
    'caught-fly-doubled-off-by-finger': async ctx => {
      await doubledOff(ctx, 'touch')
    },

    'cancel-keeps-runner-on-first': async ctx => {
      const s = await runnerOnFirst(ctx)
      await caughtFly(s)
      await holdRunnerOut(s, 1)
      await visible(s.page, labelled('Did Not Tag Up'))
      await s.scorer.press(enabled('Cancel'), 'Cancel')
      await hidden(s.page, labelled('Did Not Tag Up'))
      await visible(s.page, TIME_TO_EDIT)
      await visible(s.page, labelHolding('Batter Player 2'))
      await visible(s.page, labelHolding('0 balls 0 strikes 1 outs'))
      await ctx.checkpoint(
        'runner-kept',
        {
          readBack: showing(s.page, [
            { css: labelled('Did Not Tag Up'), absent: true },
            { css: labelHolding('Batter Player 2') },
            { css: labelHolding('0 balls 0 strikes 1 outs') }
          ])
        },
        s.m
      )
    },

    'no-reason-after-single': async ctx => {
      const s = await runnerOnFirst(ctx)
      await s.scorer.click('Swing in Play')
      await s.scorer.click('Single')
      await visible(s.page, FIELD_READY)
      await visible(
        s.page,
        '[aria-label^="Tap or drag a player to where the ball was fielded"]'
      )
      await placeOffered(s.field)
      await setTrajectory(s.field)
      await visible(s.page, TIME_TO_EDIT)
      await holdRunnerOut(s, 2)
      await visible(s.page, NEXT_DEFENDER)
      await ctx.checkpoint(
        'out-at-second-asks-nothing',
        {
          readBack: showing(s.page, [
            { css: NEXT_DEFENDER },
            { css: labelled('Did Not Tag Up'), absent: true }
          ])
        },
        s.m
      )
    },

    'no-tag-up-between-pitches': async ctx => {
      const s = await runnerOnFirst(ctx)
      await s.scorer.click('Ball')
      await waitReady(s.page)
      await holdRunnerOut(s, 1)
      await visible(s.page, labelled('Picked Off'))
      await ctx.checkpoint(
        'pickoff-reasons-only',
        {
          readBack: showing(s.page, [
            { css: labelled('Picked Off') },
            { css: labelled('Did Not Tag Up'), absent: true }
          ])
        },
        s.m
      )
    }
  }
})
