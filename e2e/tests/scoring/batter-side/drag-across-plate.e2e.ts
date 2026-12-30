import { expect } from 'chai'

import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  acrossPlate,
  dragOnField,
  jordanBats,
  labelHolding,
  labelled,
  present,
  shot,
  shown,
  waitReady,
  withFieldGame
} from '../../../rigs/scoring/port/batter-and-runners'

/**
 * The leadoff batter, Jordan K., is dragged across the plate to bat from
 * the other side, on the web scorer's 3D field: before the first pitch
 * the drag switches him, and after a pitch the same drag back does
 * nothing.
 *
 * - right-batter, left-batter: a batter who bats from one side gets no
 *   switch-hitter help; dragged across he bats from the other, and after
 *   a Ball the drag back leaves him there.
 * - switch-hitter: a switch hitter's real identity shows with his help
 *   (OK); dragged across he bats left and the help goes; after three
 *   pitches the drag back leaves him left, and the pitches undo one by
 *   one to an empty count. The page writes nothing but saves.
 */
async function draggedBatter(
  ctx: HarnessContext,
  bats: 'right' | 'left'
): Promise<void> {
  const side = bats === 'right' ? 'left' : 'right'
  await withFieldGame(ctx, { bats }, async ({ scorer, page, m }) => {
    await ctx.checkpoint(
      `${bats}-no-switch-help`,
      {
        readBack: async () => {
          expect(await present(page, labelled('OK'))).equals(false)
        }
      },
      m
    )
    const field = scorer.field()
    const { start, end } = await acrossPlate(field, bats)
    await dragOnField(field, start, end)
    await shown(page, jordanBats(side))
    await scorer.click('Ball')
    await waitReady(page)
    await dragOnField(field, end, start)
    await ctx.checkpoint(
      `${bats}-stays-${side}-after-pitch`,
      {
        readBack: async () => {
          expect(await present(page, jordanBats(side))).equals(true)
        }
      },
      m
    )
    await scorer.click('Undo Ball')
  })
}

export default defineHarness({
  id: 'scoring/batter-side/drag-across-plate',
  title:
    'A batter dragged across the plate switches sides before the first pitch only',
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
    'right-batter': async ctx => {
      await draggedBatter(ctx, 'right')
    },
    'left-batter': async ctx => {
      await draggedBatter(ctx, 'left')
    },
    'switch-hitter': async ctx => {
      await withFieldGame(
        ctx,
        { bats: 'switch', observeNetwork: true },
        async ({ scorer, page, m, unexpected }) => {
          // A fresh browser has never dismissed the switch-hitter help.
          await shown(page, jordanBats('right'))
          await shown(page, labelled('OK'))
          await ctx.checkpoint(
            'switch-hitter-identity',
            {
              readBack: async () => {
                expect(await present(page, jordanBats('right'))).equals(true)
                expect(await present(page, labelled('OK'))).equals(true)
              }
            },
            m
          )
          const field = scorer.field()
          const { start, end } = await acrossPlate(field, 'right')
          await dragOnField(field, start, end)
          await shot(ctx, m, 'field')
          await shown(page, jordanBats('left'))
          await ctx.checkpoint(
            'switch-hitter-bats-left',
            {
              readBack: async () => {
                expect(await present(page, labelled('OK'))).equals(false)
              }
            },
            m
          )
          await scorer.click('Ball')
          await scorer.click('Called Strike')
          await scorer.click('Foul Ball')
          await shown(
            page,
            labelHolding('1 balls 2 strikes 0 outs · Pitches 3')
          )
          await dragOnField(field, end, start)
          await ctx.checkpoint(
            'switch-hitter-stays-left-after-pitches',
            {
              readBack: async () => {
                expect(await present(page, jordanBats('left'))).equals(true)
              }
            },
            m
          )
          await scorer.click('Undo Foul Ball')
          await scorer.click('Undo Called Strike')
          await scorer.click('Undo Ball')
          await shown(
            page,
            labelHolding('0 balls 0 strikes 0 outs · Pitches 0')
          )
          await ctx.checkpoint(
            'switch-hitter-pitches-undone',
            {
              readBack: async () => {
                expect(
                  await present(
                    page,
                    labelHolding('0 balls 0 strikes 0 outs · Pitches 0')
                  )
                ).equals(true)
                expect(await unexpected()).deep.equals([])
              }
            },
            m
          )
        }
      )
    }
  }
})
