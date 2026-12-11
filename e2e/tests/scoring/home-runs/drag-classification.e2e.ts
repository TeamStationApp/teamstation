import { expect } from 'chai'

import { initialHitTarget } from '../../../../src/app/field/trajectoryGuide'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { groundPoint, setTrajectory } from '../../../rigs/fieldPointer'
import {
  count,
  gone,
  labelHolds,
  labelled,
  moveTo,
  overrideBases,
  pressAt,
  release,
  shown,
  strokeInside,
  tap,
  undo,
  withScoring
} from '../../../rigs/scoring/port/home-runs-a'

/**
 * A home run's landing dragged from away from it: the field moves the
 * landing by the drag's screen displacement from the default landing, not
 * to where the pointer is. The chip reads In-the-park as the press starts,
 * and Home Run once the landing is in the stands; let go and the trajectory
 * accepted, the play scores the batter and every runner by itself (no Safe
 * to answer, no edit window), and Undo takes it back.
 */
async function classifies(
  ctx: HarnessContext,
  outside: boolean,
  loaded: boolean
): Promise<void> {
  await withScoring(ctx, { size: { width: 390, height: 844 } }, async s => {
    if (loaded)
      await overrideBases(s, [
        ['First base', 'Player 6'],
        ['Second base', 'Player 7'],
        ['Third base', 'Player 8']
      ])
    await tap(s, 'Swing in Play')
    await tap(s, 'Home Run')
    await shown(s, 'canvas[data-field-ready="true"]')
    const origin = await groundPoint(s.field, loaded ? 32 : -32, -25, 0)
    const initialTarget = initialHitTarget('R')
    const initial = await groundPoint(
      s.field,
      initialTarget.x,
      initialTarget.z,
      0.7
    )
    const target = await groundPoint(
      s.field,
      0,
      outside ? -133 : -100,
      outside ? 8 : 0.7
    )
    // The drag moves the landing by its displacement, wherever it starts:
    // a stroke that would leave the window (a pointer cannot) is moved,
    // whole, back inside it.
    const [from, to] = strokeInside(
      origin,
      [origin[0] + target[0] - initial[0], origin[1] + target[1] - initial[1]],
      (await s.page.evaluate('[innerWidth, innerHeight]')) as [number, number]
    )
    await pressAt(s, from)
    await shown(s, labelled('Home run type: In-the-park Home Run'))
    await moveTo(s, to, 10)
    const type = `Home run type: ${outside ? 'Home Run' : 'In-the-park Home Run'}`
    await shown(s, labelled(type))
    await release(s)
    await setTrajectory(s.field)
    await shown(s, labelHolds('Batter Player 2'), 45000)
    const score = `Owls ${loaded ? 4 : 1} · Hawks 0`
    await shown(s, labelHolds(score))
    await ctx.checkpoint('scored-by-itself', {
      readBack: async () => {
        expect(await count(s, labelHolds(score)), score).greaterThan(0)
        expect(await count(s, labelled('Safe'))).equals(0)
        expect(await count(s, labelled('Time to edit play'))).equals(0)
      }
    })
    await undo(s)
    await gone(s, labelHolds('Batter Player 2'))
    await ctx.checkpoint('undone', {
      readBack: async () => {
        expect(await count(s, labelHolds('Batter Player 2'))).equals(0)
      }
    })
  })
}

/** A home run's drag says in the park or into the stands, and the play finishes itself. */
export default defineHarness({
  id: 'scoring/home-runs/drag-classification',
  title:
    "A home run's drag classifies it in the park or into the stands, and the play finishes by itself",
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
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'in-park-empty-bases': async ctx => {
      await classifies(ctx, false, false)
    },
    'in-park-loaded-bases': async ctx => {
      await classifies(ctx, false, true)
    },
    'stands-empty-bases': async ctx => {
      await classifies(ctx, true, false)
    },
    'stands-loaded-bases': async ctx => {
      await classifies(ctx, true, true)
    }
  }
})
