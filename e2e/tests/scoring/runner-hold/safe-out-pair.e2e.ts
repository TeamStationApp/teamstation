import { expect } from 'chai'

import { BASES } from '../../../../src/app/field/fieldModel'
import { eventually } from '../../../core/readback'
import { defineHarness } from '../../../core/spec'
import {
  fieldReady,
  gone,
  hold,
  openScoringScreen,
  overrideBases,
  type Point,
  projected,
  release,
  shown,
  steady
} from '../../../rigs/scoring/port/controls-and-layout-b'

/**
 * A runner held where he stands, on a phone's touch screen: while the
 * finger stays down on the runner at first, one Safe and Out pair shows,
 * Safe straight above Out, to the right of where he was pressed, and no
 * write goes to the server; once the finger lifts, the pair is gone.
 */

interface Box {
  label: string
  x: number
  y: number
  width: number
  height: number
}

export default defineHarness({
  id: 'scoring/runner-hold/safe-out-pair',
  title:
    'A stationary runner presents one Safe and Out pair only while he is held',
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
  minutes: 3,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'one-pair-during-the-hold': async ctx => {
      const s = await openScoringScreen(ctx, {
        size: { width: 390, height: 844 },
        touch: true,
        observeNetwork: true
      })
      await overrideBases(s, [['First base', 'Player 6']])
      await fieldReady(s)
      // The runner at first, where the field draws him once it has framed
      // itself.
      const at = await steady<Point>(
        async () => await projected(s, BASES[1].x, 6, BASES[1].z),
        'the runner at first',
        (a, b) => Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5
      )
      await hold(s, at, 'touch')
      let positions: Box[]
      try {
        await shown(s, '[aria-label="Safe drag target"]')
        positions = await s.page.evaluate(() =>
          ['Safe drag target', 'Out drag target'].map(label => {
            const e = document.querySelector(`[aria-label="${label}"]`)!
            const r = e.getBoundingClientRect()
            return { label, x: r.x, y: r.y, width: r.width, height: r.height }
          })
        )
        await ctx.checkpoint(
          'pair-while-held',
          {
            readBack: async () => {
              const stray = await s.unexpected()
              expect(stray, stray.join(', ')).deep.equals([])
              expect(positions[0].x).equals(positions[1].x)
              expect(positions[0].y + positions[0].height).at.most(
                positions[1].y
              )
              expect(positions[0].x).greaterThan(at.x)
            }
          },
          s.m
        )
      } finally {
        await release(s)
      }
      await ctx.checkpoint(
        'gone-once-lifted',
        {
          readBack: async () => {
            await gone(s, '[aria-label="Safe drag target"]')
            await eventually(async () => {
              expect(await s.page.$('[aria-label="Safe drag target"]')).equals(
                null
              )
            })
          }
        },
        s.m
      )
    }
  }
})
