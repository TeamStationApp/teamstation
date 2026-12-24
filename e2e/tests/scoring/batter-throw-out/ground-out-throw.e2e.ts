import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { placeOffered, setTrajectory } from '../../../rigs/fieldPointer'
import { SAVED_PLAY } from '../../../rigs/scoring/gameWrites'
import {
  FIELD_READY,
  labelHas,
  labelIs,
  labelStarts,
  withFieldPlays
} from '../../../rigs/scoring/port/field-plays'

const EDIT = labelIs('Time to edit play')

/**
 * A ground out thrown out at first: the fielder takes the ball, the field
 * asks for the next defender with no edit window, and Finish retires the
 * batter, by an unassisted touch or after a secondary throw, for one out
 * and the next batter up. The page sends a save for each step of the play that
 * scores and nothing else.
 */
async function throwOut(ctx: HarnessContext, assisted: boolean): Promise<void> {
  await withFieldPlays(ctx, { watchWrites: true }, async f => {
    await f.click('Swing in Play')
    await f.click('Batter Out')
    await f.click('Ground Out')
    await f.shown(FIELD_READY)
    await placeOffered(f.field)
    await setTrajectory(f.field)
    await f.shown(labelStarts('Tap or drag the next defender'))
    const editBefore = await f.has(EDIT)
    if (assisted) await placeOffered(f.field, 1)
    await f.click('Finish defensive play')
    const editAfter = await f.has(EDIT)
    await f.verify('no-edit-window-in-throw', () => {
      expect(editBefore, 'no edit window while throwing').equals(false)
      expect(editAfter, 'no edit window once finished').equals(false)
    })
    await f.shown(labelHas('Batter Player 2'), 30000)
    await f.shown(labelHas('1 outs'))
    await f.verify('batter-retired', async () => {
      expect(await f.has(labelHas('1 outs'))).equals(true)
      const { game } = f.scorer
      await game.settle({
        // Ground Out, its trajectory, the out, and the play closing by itself.
        // A throw to the next defender is no save of its own.
        writes: [game.saves(4)],
        changes: {
          ...SAVED_PLAY,
          'events.plays': after => {
            expect(after).length(1)
            const { matchup, runners } = after[0].gumbo
            expect(
              runners
                .filter((row: any) => row.movement.isOut === true)
                .map((row: any) => row.details.runner.id)
            ).deep.equals([matchup.batter.id])
          },
          'events.currentPlay': after => {
            expect(after.about.atBatIndex).equals(1)
            expect(after.count).include({ balls: 0, strikes: 0, outs: 1 })
          },
          'game.awayScore': after => {
            expect(after).equals(0)
          },
          'game.homeScore': after => {
            expect(after).equals(0)
          }
        }
      })
    })
  })
}

/** A batter thrown out on a ground out, retired once the throw completes. */
export default defineHarness({
  id: 'scoring/batter-throw-out/ground-out-throw',
  title: 'A ground-out throw completes before the batter is retired',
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
  minutes: 4,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    unassisted: async ctx => {
      await throwOut(ctx, false)
    },
    'secondary-throw': async ctx => {
      await throwOut(ctx, true)
    }
  }
})
