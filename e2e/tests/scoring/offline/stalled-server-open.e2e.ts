import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import { defineHarness } from '../../../core/spec'
import { withScoring } from '../../../rigs/scoring/port/offline'

/**
 * Scoring opens at once from what the tab stores while the server takes
 * every request and answers none. The away team's default lineup is one
 * this scorer may not see, so the tab stores none of it, as a device's
 * stack answered it.
 */

export default defineHarness({
  id: 'scoring/offline/stalled-server-open',
  title: 'Scoring opens at once from what is stored while the server stalls',
  kind: 'e2e',
  covers: ['src/app/scoring/**', 'src/app/field/**'],
  stack: 'isolated',
  fixtures: ['scoring-field'],
  // It holds the stack's API (api-hang), which every scenario on the stack sees.
  exclusive: true,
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
  // The stalled server is set by the scenario itself.
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'board-from-stored-copy': async ctx => {
      await withScoring(
        ctx,
        {
          path: game => `/games/${game}`,
          hiddenOpponent: true,
          observeNetwork: true
        },
        async s => {
          await s.startScoring()
          await s.shown('canvas')
          await s.tap('Ball')
          await ctx.checkpoint('ball-saved', {
            readBack: async () => {
              await eventually(async () => {
                expect((await s.serverCount())?.balls).equals(1)
              }, 15000)
            }
          })
          await s.back()
          await s.shown('[aria-label="Full game scoring"]')
          await s.gone('[aria-label^="Baseball field"]')

          // The server takes every request from here and answers none.
          await s.hang(true)
          await s.tap('Full game scoring')
          const started = Date.now()
          const shown = await s.shown('[aria-label*=" 1 balls "]', 5000).then(
            () => true,
            () => false
          )
          const elapsed = Date.now() - started
          console.log(
            `Scoring on a stalled server: ${shown ? `board in ${elapsed} ms` : 'no board in 5 s'}`
          )
          // The field draws a moment after the board's label: captured once
          // the canvas is ready, so the picture shows the "1 balls" it says.
          if (shown)
            await s
              .shown('canvas[data-field-ready="true"]', 5000)
              .catch(() => undefined)
          await s.shot('open-stalled-web')
          await ctx.checkpoint('board-within-5s', {
            readBack: async () => {
              expect(shown, 'the board within 5 s, from the tab’s copy').equals(
                true
              )
            }
          })
          await s.hang(false)
          await ctx.checkpoint('server-back', {
            readBack: async () => {
              await eventually(async () => {
                expect((await s.serverCount())?.balls).equals(1)
              }, 15000)
              expect(
                await s.unexpected(),
                'writes that are not saves'
              ).deep.equals([])
            }
          })
        }
      )
    }
  }
})
