import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { SAVED_PLAY } from '../../../rigs/scoring/gameWrites'
import {
  type ScoringWeb,
  withScoring
} from '../../../rigs/scoring/port/offline'

/**
 * An unscored game opens to full-screen scoring, and the browser's Back
 * leaves it without asking once the plays are saved. A ball the server holds
 * back waits on the tab's own queue of writes: Back still leaves without
 * asking, the ball is there on the way back in (read from the tab's own
 * copy), and it reaches the server once the server answers. `screen-gone`
 * waits for the scoring screen to have gone before opening it again.
 */

const FIELD = '[aria-label^="Baseball field"]'

/**
 * Back to the Score screen, then Full game scoring again: at once, or once
 * the scoring screen has gone. Answers whether the field came back as the
 * same canvas (`shown again`) or a new one (`opened anew`).
 */
async function backAndReturn(
  ctx: HarnessContext,
  s: ScoringWeb,
  step: string,
  gone: boolean
): Promise<'shown again' | 'opened anew'> {
  const canvas = await s.page.$('canvas')
  await s.back()
  await s.shown('[aria-label="Full game scoring"]')
  await ctx.checkpoint(`${step}-back-without-asking`, {
    expect: [{ text: '^Discard and Exit$', absent: true }],
    readBack: async () => {
      expect(await s.pathname()).equals(s.path('/score-game'))
    }
  })
  if (gone) await s.gone(FIELD)
  await s.tap('Full game scoring')
  await s.at(s.path('/score'))
  await s.shown('canvas')
  const same = await s.page.evaluate(
    (old: Element | null) => document.querySelector('canvas') === old,
    canvas
  )
  await canvas?.dispose()
  return same ? 'shown again' : 'opened anew'
}

async function heldBallBack(ctx: HarnessContext, gone: boolean): Promise<void> {
  const setup = {
    path: (game: string) => `/games/${game}`,
    watchWrites: 'bodies' as const
  }
  await withScoring(ctx, setup, async s => {
    await s.startScoring()
    await s.shown('canvas')
    // The game page slides away under the scorer; on a busy machine its
    // Schedule button can outlast the field's first frame.
    await s.gone('[aria-label="Schedule"]', 10000)
    await s.tap('Ball')
    await s.shown('[aria-label="Undo Ball"]')
    await ctx.checkpoint('first-ball-saved', {
      expect: [{ text: '^Undo Ball$' }],
      readBack: async () => {
        await eventually(async () => {
          expect((await s.serverCount())?.balls).equals(1)
        }, 15000)
      }
    })
    // Saved: Back leaves without asking.
    await s.gone('[aria-label="Save status"]')
    await backAndReturn(ctx, s, 'saved', gone)

    // Held back by the server: the ball has not reached it.
    await s.hang(true)
    await s.tap('Ball')
    await s.shown('[aria-label="Undo Ball"]')
    await s.shown('[aria-label*="2 balls"]')
    const returned = await backAndReturn(ctx, s, 'held', gone)
    console.log(`Scoring ${returned} after Back with a held ball`)
    // The screen shown again keeps its own Undo history; one opened anew
    // offers the plays it opened with as the last play, as any game opened
    // with plays does.
    const undo = returned === 'opened anew' ? 'Undo Last play' : 'Undo Ball'
    await s
      .shown('[aria-label*="2 balls"]', 20000)
      .catch(async (error: unknown) => {
        await s.shot(gone ? 'back-screen-gone' : 'back-shown-again')
        throw error
      })
    await s.shown(`[aria-label="${undo}"]`)
    await s.shot(gone ? 'back-screen-gone' : 'back-shown-again')

    // The server answers: the held ball is saved, not only drawn.
    await s.hang(false)
    await ctx.checkpoint('held-ball-saved', {
      expect: [{ text: `^${undo}$` }],
      readBack: async () => {
        await eventually(async () => {
          expect((await s.serverCount())?.balls).equals(2)
        }, 20000)
        const { game } = s.scorer
        // The first ball, then the held one: once, and again each time its
        // request was cut, until the server answers it. How often depends on
        // how long it was held, so each of those is checked to be that same
        // ball, byte for byte, the save's id with it.
        const sent = (await s.page.evaluate(
          'window.__requestWatch.sent.length'
        )) as number
        const saves = await game.settle({
          writes: [game.saves(sent)],
          changes: {
            ...SAVED_PLAY,
            'events.currentPlay': after => {
              expect(after.about.atBatIndex).equals(0)
              expect(after.count).include({ balls: 2, strikes: 0, outs: 0 })
            }
          }
        })
        const [first, held, ...again] = saves.map(({ body }) => body)
        expect(held).a('string').not.equals(first)
        for (const body of again) expect(body).equals(held)
      }
    })
  })
}

export default defineHarness({
  id: 'scoring/offline/back-keeps-held-ball',
  title:
    'Browser Back leaves scoring without asking, and a held ball is kept and saved',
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
  minutes: 5,
  guards: [],
  // The held server is set by the scenarios themselves.
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'screen-shown-again': async ctx => {
      await heldBallBack(ctx, false)
    },
    'screen-gone': async ctx => {
      await heldBallBack(ctx, true)
    }
  }
})
