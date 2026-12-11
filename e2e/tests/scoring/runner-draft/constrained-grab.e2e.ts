import { expect } from 'chai'

import { BASES } from '../../../../src/app/field/fieldModel'
import { defineHarness } from '../../../core/spec'
import { groundPoint, runnerAt } from '../../../rigs/fieldPointer'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  boxOf,
  check,
  type Desk,
  hold,
  key,
  labelled,
  movePreview,
  moveTo,
  overrideBases,
  type Point,
  present,
  press,
  ready,
  release,
  shown,
  styleOf,
  undoLabel,
  withGame
} from '../../../rigs/scoring/port/corrections-and-more'
import { tapPoint } from '../../../rigs/tapPoint'

/**
 * Player 6 alone on first, second or third after a ball. A tap on empty
 * ground shows no targets: the runner must be grabbed. Grabbed and dragged
 * off to one side of his base path, out and back, he shows one Safe/Out
 * pair, 66 points tall in 21-point bold, and the preview's marker runs along
 * the path with him: at his base with no line before the drag, part way at
 * a quarter, the next base past halfway, back at the same place (and the
 * targets with it) at a quarter again. Escape before letting go cancels the
 * drag and records nothing.
 */

const SAFE = labelled('Safe drag target')
const NAMES = ['', 'First base', 'Second base', 'Third base'] as const
const PROGRESS = [0.25, 0.75, 0.25, 0]

async function grabAt(desk: Desk, base: 1 | 2 | 3): Promise<void> {
  await overrideBases(desk, [[NAMES[base], 'Player 6']])
  await press(desk, 'Ball')
  await ready(desk)
  const before = await undoLabel(desk)
  const from = BASES[base]
  const to = BASES[(base + 1) % 4]
  // Every point is projected before the grab, through the camera at rest.
  const empty = await groundPoint(desk.field, -60, -60, 0.7)
  const path: Point[] = []
  for (const progress of PROGRESS)
    path.push(
      await groundPoint(
        desk.field,
        from.x + (to.x - from.x) * progress + (to.z - from.z) * 2,
        from.z + (to.z - from.z) * progress - (to.x - from.x) * 2,
        0.7
      )
    )
  await desk.m.tapOnPoint(tapPoint({ x: empty[0], y: empty[1] }))
  await check(desk, `base-${base}-tap-is-no-grab`, async () => {
    expect(await present(desk, SAFE)).equals(false)
  })
  await hold(desk, await runnerAt(desk.field, base))
  // A still grab shows Safe and Out; a small move alone does not, so no
  // redraw drops the touch.
  await shown(desk, SAFE)
  const locations: number[] = []
  for (const [i, progress] of PROGRESS.entries()) {
    await moveTo(desk, path[i])
    await shown(desk, SAFE)
    const count = (await desk.page.evaluate(
      `document.querySelectorAll(${scriptLiteral(SAFE)}).length`
    )) as number
    const preview = await movePreview(desk)
    const height = (await boxOf(desk, SAFE)).height
    const type = await styleOf(desk, SAFE, ['fontSize', 'fontWeight'], true)
    locations.push((await boxOf(desk, SAFE)).y)
    const expected = progress > 0.5 ? 1 : progress
    await check(desk, `base-${base}-at-${i}`, async () => {
      expect(count).equals(1)
      expect(preview.x).closeTo(from.x + (to.x - from.x) * expected, 0.1)
      expect(preview.z).closeTo(from.z + (to.z - from.z) * expected, 0.1)
      expect(preview.line).equals(progress > 0)
      expect({ height, ...type }).deep.equals({
        height: 66,
        fontSize: '21px',
        fontWeight: '700'
      })
    })
  }
  await key(desk, 'escape')
  await release(desk)
  const after = await undoLabel(desk)
  await check(desk, `base-${base}-cancelled`, async () => {
    expect(locations[0]).equals(locations[2])
    expect(locations[0]).not.equals(locations[1])
    expect(await present(desk, SAFE)).equals(false)
    expect(after).equals(before)
  })
}

export default defineHarness({
  id: 'scoring/runner-draft/constrained-grab',
  title:
    'A runner must be grabbed, and his constrained drag at each base shows one target pair',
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
  minutes: 8,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'each-base-one-target-pair': async ctx => {
      // A fresh game for each base, its pitcher batting right.
      for (const base of [1, 2, 3] as const)
        await withGame(ctx, { bats: 'right' }, async desk => {
          await grabAt(desk, base)
        })
    }
  }
})
