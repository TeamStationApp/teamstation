import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { withField } from '../../../rigs/scoring/port/controls-and-layout-a'

/**
 * A long away team name stays on one line inside its half of the roster
 * editor's Away/Home pill: both halves the same size, their names the same
 * height, and the name the whole of the team's.
 */

const LONG_NAME = 'The Extremely Long Named Visiting Squadron'

interface Half {
  width: number
  height: number
  textHeight: number
}

export default defineHarness({
  id: 'scoring/team-pill/long-name-one-line',
  title: 'A long team name keeps to one line inside its half of the team pill',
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
    'long-away-name': async ctx => {
      await withField(
        ctx,
        { size: { width: 390, height: 844 }, awayName: LONG_NAME },
        async f => {
          await f.click('Open scoring menu')
          await f.click('Set Team Rosters')
          await f.shown('[data-testid="Roster selector captions"]')
          // The sheet slides in: measured once the pill holds still.
          await f.still('[aria-label="Away Team"]')
          const halves = await f.read<Half[]>(
            `[...document.querySelectorAll('[role="tab"]')].slice(0, 2).map(n => {
              const r = n.getBoundingClientRect()
              const text = n.firstElementChild.getBoundingClientRect()
              return { width: r.width, height: r.height, textHeight: text.height }
            })`
          )
          const name = await f.read<string>(
            `document.querySelector('[aria-label="Away Team"]').textContent`
          )
          await ctx.checkpoint(
            'team-pill',
            {
              readBack: async () => {
                expect(halves[0].width).closeTo(halves[1].width, 1)
                expect(halves[0].height).closeTo(halves[1].height, 1)
                expect(halves[0].textHeight).closeTo(halves[1].textHeight, 1)
                expect(name).equals(LONG_NAME)
              }
            },
            f.session.m
          )
          await f.click('Cancel')
        }
      )
    }
  }
})
