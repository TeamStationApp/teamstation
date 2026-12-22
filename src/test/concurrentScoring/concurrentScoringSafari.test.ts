import assert from 'node:assert/strict'

import { describe, it } from 'mocha'

import { fieldGeometry } from '../../../e2e/rigs/scoring/phoneWebScorer'
import { BASES, createPlayers } from '../../app/field/fieldModel'
import { initialHitTarget } from '../../app/field/trajectoryGuide'
import { ConcurrentScoringSafariRig } from './concurrentScoringSafari'
import type { E2eContext } from './context'

/** The scoring field Safari reports on a 393-pt iPhone. */
const FIELD = { x: 0, y: 119, width: 393, height: 641 }

class SafariRig extends ConcurrentScoringSafariRig {
  // Convergence reads both phones; these tests drive one.
  override async converge(): Promise<void> {}
}

interface Scorer {
  rig: SafariRig
  visible: string[]
  taps: string[]
  drags: Array<{ from: string; to: string }>
}

/** One Safari scorer whose tree has the field and no "#8" plate. */
function safari(): Scorer {
  const visible: string[] = []
  const taps: string[] = []
  const drags: Array<{ from: string; to: string }> = []
  const m = {
    assertVisible: async ({ text }: { text: string }) => {
      visible.push(text)
    },
    hierarchy: async () => ({
      children: [
        { text: 'Baseball field. Tap a player.', bounds: FIELD },
        { text: 'Inning 1 · Batter Logan D., right handed' },
        { text: 'Tap or drag a player to where the ball was fielded.' }
      ]
    }),
    tapOn: async ({ text }: { text: string }) => {
      taps.push(text)
    },
    tapOnPoint: async ({ point }: { point: string }) => {
      taps.push(point)
    },
    dragAndDrop: async ({
      from,
      to
    }: {
      from: { point: string }
      to: { point: string }
    }) => {
      drags.push({ from: from.point, to: to.point })
    }
  }
  const rig = new SafariRig({} as unknown as E2eContext)
  rig.clients.push({ m, page: null })
  return { rig, visible, taps, drags }
}

const at = (p: { x: number; y: number }): string =>
  `${Math.round(p.x)},${Math.round(p.y)}`
const g = fieldGeometry(FIELD)
const spot = (id: string): { x: number; z: number } =>
  createPlayers().find(player => player.id === id)!.position
/** A fielder's nameplate, which the field picks him by. */
const plate = (id: string): string => at(g.project(spot(id).x, spot(id).z, 5))
const base = (n: number): string => at(g.project(BASES[n].x, BASES[n].z, 0))

describe('Safari concurrent-scoring rig on the field', () => {
  it('taps a defender by projecting his position (U8)', async () => {
    const { rig, visible, taps, drags } = safari()
    await rig.defender(0, 8)
    // Jersey 8 plays CF in the concurrent-scoring world.
    assert.deepEqual(taps, [plate('CF')])
    assert.deepEqual(drags, [])
    assert.deepEqual(visible, [
      '^Baseball field\\..*',
      '^Tap or drag a player to where the ball was fielded\\.$'
    ])
  })

  it('drags a defender from his projected spot to a base (U8)', async () => {
    const { rig, visible, taps, drags } = safari()
    await rig.defender(0, 4, 2)
    await rig.defender(0, 3, 1)
    assert.deepEqual(drags, [
      { from: plate('2B'), to: base(2) },
      { from: plate('1B'), to: base(1) }
    ])
    assert.deepEqual(taps, [])
    // A throw follows another decision: it waits for the field alone.
    assert.deepEqual(visible, ['^Baseball field\\..*', '^Baseball field\\..*'])
    assert(visible.every(text => !text.startsWith('^#')))
  })

  it('refuses a jersey no fielder wears', async () => {
    const { rig } = safari()
    await assert.rejects(rig.defender(0, 12), /No fielder wears jersey 12/)
  })

  it('draws a home run through the scoring frame camera (U9)', async () => {
    const { rig, taps, drags } = safari()
    await rig.hit(0, 'Home Run')
    assert.deepEqual(taps, ['^Swing in Play$', '^Home Run$'])
    const initial = initialHitTarget('R')
    const from = g.project(initial.x, initial.z)
    const to = g.project(0, -133, 8)
    const start = {
      x: FIELD.x + FIELD.width * 0.25,
      y: FIELD.y + FIELD.height * 0.64
    }
    // The trajectory drag projects nothing: 0.25 across, 0.6 down the field.
    const trajectory = {
      x: FIELD.x + FIELD.width * 0.25,
      y: FIELD.y + FIELD.height * 0.6
    }
    assert.deepEqual(drags, [
      {
        from: at(start),
        to: at({ x: start.x + to.x - from.x, y: start.y + to.y - from.y })
      },
      { from: at(trajectory), to: at({ ...trajectory, y: trajectory.y - 30 }) }
    ])
  })

  it('fields any other hit with the defender it names (U9)', async () => {
    const { rig, taps, drags } = safari()
    await rig.hit(0, 'Single', 6)
    assert.deepEqual(taps, ['^Swing in Play$', '^Single$', plate('3B')])
    assert.equal(drags.length, 1)
  })
})
