import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import { recordScreen } from '../../../core/video'
import { picturesOf } from '../../../rigs/app/pageKeyboard'
import { HISTORY_COLUMNS, historyFilm } from '../../../rigs/scoring/historyFilm'
import {
  type Bounds,
  centre,
  labelOf,
  type Node,
  openPhoneScorer,
  scorePath,
  sleep,
  until
} from '../../../rigs/scoring/phoneScorer'
import { tapPoint } from '../../../rigs/tapPoint'

/**
 * On an Android phone, on `coach-game`'s empty book with two balls scored:
 * Undo is held for a second and let go, fifteen times. Each time the history
 * over it is still open two seconds later, lists both balls, stands 4 points
 * above Undo, and closes only when the scorer taps beside it. The film shows
 * that it comes and goes in place: in every frame its foot is 4 points above
 * Undo and the scrim reaches the foot of the screen.
 */

const HOLDS = 15
const HEADING = 'Tap event to assign a tag.'
const ROW = 'Tag event: '
/** The history's margin from the window's side, in points. */
const MARGIN = 12
/** How far the history's foot stands above Undo, in points. */
const GAP = 4

const rowsIn = (nodes: Node[]): Node[] =>
  nodes.filter(node => labelOf(node).startsWith(ROW) && node.bounds != null)

const headingIn = (nodes: Node[]): boolean =>
  nodes.some(node => labelOf(node) === HEADING)

async function fifteenHolds(ctx: HarnessContext): Promise<void> {
  const world = await ctx.fixture('coach-game')
  const app = await openPhoneScorer(ctx, 'scorekeeper')
  const { m } = app
  const undo = async (): Promise<Bounds | undefined> =>
    (await app.nodes()).find(node => labelOf(node).startsWith('Undo '))?.bounds
  await app.open(scorePath(world.ids.game))
  await m.assertVisible({ text: 'Open scoring menu', timeout: 60000 })
  for (let ball = 0; ball < 2; ball++) {
    await m.tapOn({ text: '^Ball$', enabled: true, timeout: 60000 })
    await until(async () => {
      const button = (await app.nodes()).find(node => labelOf(node) === 'Ball')
      return button?.enabled !== false && (await undo()) != null
    }, 'The ball was not scored')
  }
  const log: string[] = []
  const note = (line: string): void => {
    log.push(line)
    writeFileSync(ctx.artifact('history-holds.log'), log.join('\n') + '\n')
  }
  let stayed = 0
  // Where Undo and each open history stood, in the phone's units.
  const places: Array<{ undoTop: number; margin: number; width: number }> = []
  const { file } = await recordScreen(m, ctx.runDir, 'history', async () => {
    for (let hold = 1; hold <= HOLDS; hold++) {
      const button = await undo()
      if (button == null) throw new Error('Undo is not on the screen')
      await m.tapOnPoint({ ...tapPoint(centre(button)), duration: 1000 })
      await sleep(2000)
      const nodes = await app.nodes()
      const rows = rowsIn(nodes)
      const open = headingIn(nodes) && rows.length === 2
      const frame = nodes.find(
        node => node.id === 'scoring-tag-history'
      )?.bounds
      let gap: number | undefined
      if (open && frame != null) {
        // The margin is drawn in the phone's pixels, so it gives their scale.
        const scale = frame.x / MARGIN
        places.push({
          undoTop: button.y,
          margin: frame.x,
          width: frame.width + 2 * frame.x
        })
        gap = (button.y - frame.y - frame.height) / scale
        expect(gap, `hold ${hold}: points above Undo`).closeTo(GAP, 1)
      }
      if (open) stayed++
      note(
        `hold ${hold}: ${open ? 'open' : 'CLOSED'}, ${rows.length} events` +
          (gap == null ? '' : `, ${gap.toFixed(1)} points above Undo`)
      )
      if (!headingIn(nodes)) continue
      // Beside it: the field above the history, over the scrim.
      await m.tapOnPoint(
        tapPoint({ x: button.x + button.width / 2, y: button.y / 3 })
      )
      await until(
        async () => !headingIn(await app.nodes()),
        `hold ${hold}: a tap beside the history did not close it`
      )
      // Its window goes a moment after it does, and would take the next hold.
      await sleep(500)
    }
  })
  note(`${stayed} of ${HOLDS} holds stayed open`)
  await ctx.checkpoint(
    'every-hold-stays-open',
    {
      readBack: async () => {
        expect(stayed, log.join('; ')).equals(HOLDS)
      }
    },
    m
  )
  expect(places, 'holds whose history was measured').has.length(HOLDS)
  const { undoTop, margin, width } = places[0]
  const film = await picturesOf(file, HISTORY_COLUMNS)
  const rows = film.width / width
  const seen = historyFilm(
    film.pictures,
    undoTop * rows,
    (margin / MARGIN) * rows
  )
  note(
    `film: ${seen.openings} openings, ${seen.moving} frames on the way in or out, ` +
      (seen.faults.length === 0 ? 'none out of place' : seen.faults.join('; '))
  )
  await ctx.checkpoint(
    'opens-and-closes-in-place',
    {
      readBack: async () => {
        expect(seen.faults).deep.equals([])
        expect(seen.openings).equals(HOLDS)
        expect(seen.moving, 'frames of its motion').at.least(HOLDS)
      }
    },
    m
  )
}

export default defineHarness({
  id: 'scoring/undo-history/stays-open',
  title: 'The history over Undo stays open on Android until it is closed',
  kind: 'e2e',
  covers: [
    'src/app/scoring/ScoringHistory.tsx',
    'src/app/field/BaseballScreen.tsx'
  ],
  stack: 'isolated',
  fixtures: ['coach-game'],
  exclusive: false,
  surfaces: {
    // The scoring screen draws in 3D (gpu): a physical phone.
    'android-app': {
      devices: [
        {
          role: 'device',
          needs: ['android-phone', 'gpu'],
          simulator: 'never'
        }
      ]
    }
  },
  services: [],
  apps: ['teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 12,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: { 'fifteen-holds': fifteenHolds }
})
