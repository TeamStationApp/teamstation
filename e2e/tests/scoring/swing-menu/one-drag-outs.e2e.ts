import { expect } from 'chai'

import {
  defineHarness,
  type HarnessContext,
  type HarnessScenario
} from '../../../core/spec'
import { placeOffered, setTrajectory } from '../../../rigs/fieldPointer'
import { SAVED_PLAY } from '../../../rigs/scoring/gameWrites'
import {
  centre,
  openRosters,
  type Rosters,
  WORLD
} from '../../../rigs/scoring/port/rosters-and-defense'
import { fieldDriver } from '../../../rigs/scoring/scoringPage'

/**
 * Swing in Play's menu under one held drag on a desktop window: dragged up
 * it opens, Batter Out opens its submenu, moving right onto Single closes
 * it and coming back opens it again; carried across at Batter Out's height
 * and down to an out, the release opens the fielding prompt with no Back
 * button. The fielder placed and the trajectory dragged down to 5°, a caught
 * ball is no lower than a line drive (10°) and a ground out a ground ball
 * (5°); Undo takes the trajectory back, a ground out's while it is drawn and
 * a catch's once it has closed the at-bat. The page sends one save for each
 * of those steps and nothing else, and the game is left with the bare swing.
 */

const label = (name: string): string => `[aria-label="${name}"]`

const at = async (
  r: Rosters,
  name: string
): Promise<{ x: number; y: number }> => centre(await r.still(label(name)))

function oneDrag(out: 'Ball Caught' | 'Ground Out'): HarnessScenario {
  return async (ctx: HarnessContext) => {
    const r = await openRosters(
      ctx,
      { width: 1200, height: 900 },
      { watchWrites: true }
    )
    await r.shown(label('Swing in Play'))
    const button = await at(r, 'Swing in Play')
    await r.down(button)
    try {
      await r.move({ x: button.x, y: button.y - 20 }, 3)
      await r.shown(label('Batter Out'))
      const parent = await at(r, 'Batter Out')
      await r.move(parent, 3)
      await r.shown(label('Ground Out'))
      const right = await at(r, 'Single')
      await r.move(right, 3)
      await r.gone(label('Ground Out'))
      await r.move(parent, 3)
      await r.shown(label('Ball Caught'))
      const leaf = await at(r, out)
      // The submenu sits beside the main menu: a diagonal crosses the main
      // menu's rows, which closes it. Across at Batter Out's height, then
      // along the submenu to the leaf.
      await r.move({ x: leaf.x, y: parent.y }, 4)
      await r.move(leaf, 4)
    } finally {
      await r.up()
    }
    await r.shown(
      '[aria-label^="Tap or drag a player to where the ball was fielded"]'
    )
    await r.check('fielding-prompt-without-back', async () => {
      expect(
        await r.read(
          () => document.querySelector('[aria-label="Back"]') != null
        )
      ).equals(false)
    })
    await r.shown('canvas[data-field-ready="true"]')
    const field = fieldDriver(r.m)
    await placeOffered(field)
    // Dragged down to 5°: a caught ball goes no lower than a line drive.
    await setTrajectory(field, 5)
    const angle = out === 'Ball Caught' ? '10° Line Drive' : '5° Ground Ball'
    await r.shown(label(`Undo ${angle}`))
    // A catch with nobody on closes by itself; its Undo waits for that, so
    // that what the page saves does not hang on how soon the press lands.
    const caught = out === 'Ball Caught'
    if (caught) await r.shown('[aria-label*="Batter Player 2"]', 30000)
    await r.tap(`Undo ${angle}`)
    await r.shown('[aria-label^="Drag up and down for ball trajectory."]')
    await r.check('trajectory-undone', async () => {
      const { game } = r.scorer
      await game.settle({
        // The out chosen, its trajectory, the catch closing, and the Undo.
        writes: [game.saves(caught ? 4 : 3)],
        changes: {
          ...SAVED_PLAY,
          'events.currentPlay': after => {
            expect(after.about.atBatIndex).equals(0)
            expect(after.teamStation.actions).deep.equals([
              { type: 'ballInPlay', contact: 'swing' }
            ])
          },
          // The at-bat the Undo reopened keeps its row, and counts as open.
          ...(caught
            ? {
                'events.plays': (after: any) => {
                  expect(
                    after.map((row: any) => row.gumbo.about.atBatIndex)
                  ).deep.equals([0])
                }
              }
            : {})
        }
      })
    })
    await r.scorer.finished()
  }
}

export default defineHarness({
  id: 'scoring/swing-menu/one-drag-outs',
  title:
    "An out opens under one drag through Swing in Play's menu and returns right without Back",
  kind: 'e2e',
  covers: ['src/app/scoring/**', 'src/app/field/**'],
  stack: 'isolated',
  fixtures: [WORLD],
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
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'ball-caught': oneDrag('Ball Caught'),
    'ground-out': oneDrag('Ground Out')
  }
})
