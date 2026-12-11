import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  boxScore,
  clearFirstBase,
  nextBatter,
  openGround,
  outAtFirst,
  outsShown,
  place,
  present,
  shown,
  tapEither
} from '../../../rigs/scoring/port/ground-outs'

/**
 * Who gets the putout on an Out at First, on the web scoring screen in a
 * phone-sized window: a ball the shortstop fields goes to first with no
 * receiver to choose, the shortstop assisting and the first baseman taking
 * the putout; a ball the first baseman fields asks who took it; with nobody
 * at first a nameless stand-in takes the throw and nobody is credited. Each
 * play's fielding credits are read back from the book the stack's API keeps,
 * and written to the run directory as `box-<scenario>.txt`.
 */

const NEXT_DEFENDER = '[aria-label^="Tap or drag the next defender"]'

export default defineHarness({
  id: 'scoring/fielding-credits/out-at-first-putouts',
  title: 'Out at First credits the fielder and whoever took the throw',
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
  minutes: 16,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'shortstop-to-first': async ctx => {
      const g = await openGround(ctx)
      await outAtFirst(g, 5)
      await outsShown(g, 1)
      await ctx.checkpoint(
        'thrown-to-first-unasked',
        {
          readBack: async () => {
            expect(
              await present(g.page, NEXT_DEFENDER),
              'No receiver is asked for'
            ).equals(false)
          }
        },
        g.m
      )
      await nextBatter(g)
      await ctx.checkpoint(
        'ss-assist-1b-putout',
        {
          readBack: async () => {
            expect(await boxScore(g, 'shortstop-to-first')).deep.equals([
              'A SS Player 5',
              'PO 1B Player 3'
            ])
          }
        },
        g.m
      )
    },

    'first-baseman-own-ball': async ctx => {
      const g = await openGround(ctx)
      await outAtFirst(g, 3)
      await shown(g.page, NEXT_DEFENDER)
      await ctx.checkpoint(
        'receiver-asked',
        {
          readBack: async () => {
            // Nobody is out until the scorer says who took it.
            expect(
              await present(g.page, '[aria-label*=" 1 out"]'),
              'Nobody is out yet'
            ).equals(false)
          }
        },
        g.m
      )
      // The pitcher covers first: first among the players the field offers.
      await place(g, 1)
      await tapEither(g, 'Finish defensive play')
      await outsShown(g, 1)
      await nextBatter(g)
      await ctx.checkpoint(
        '1b-assist-p-putout',
        {
          readBack: async () => {
            expect(await boxScore(g, 'first-baseman-own-ball')).deep.equals([
              'A 1B Player 3',
              'PO P Player 1'
            ])
          }
        },
        g.m
      )
    },

    'empty-first-stand-in': async ctx => {
      const g = await openGround(ctx)
      await clearFirstBase(g)
      // The players on the field come first: P, C, 2B, SS.
      await outAtFirst(g, 4)
      await outsShown(g, 1)
      await ctx.checkpoint(
        'thrown-to-the-stand-in-unasked',
        {
          readBack: async () => {
            expect(
              await present(g.page, NEXT_DEFENDER),
              'No receiver is asked for'
            ).equals(false)
          }
        },
        g.m
      )
      await nextBatter(g)
      await ctx.checkpoint(
        'ss-assist-nobody-putout',
        {
          readBack: async () => {
            await shown(g.page, '[aria-label="Assign 1B"]')
            expect(await boxScore(g, 'empty-first-stand-in')).deep.equals([
              'A SS Player 5',
              'PO 1B (nobody)'
            ])
          }
        },
        g.m
      )
    }
  }
})
