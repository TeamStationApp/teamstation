import { expect } from 'chai'

import { createPlayers } from '../../../../src/app/field/fieldModel'
import { defineHarness } from '../../../core/spec'
import { groundPoint } from '../../../rigs/fieldPointer'
import {
  labelHas,
  labelIs,
  labelStarts,
  UNDO,
  withFieldPlays
} from '../../../rigs/scoring/port/field-plays'

const NEXT = labelStarts('Tap or drag the next defender')
const FINISH =
  '[aria-label="Finish defensive play"]:not([aria-disabled="true"])'

/** Where the fielder at `id` stands before a play, from the field's own model. */
function spot(id: string): { x: number; z: number } {
  const player = createPlayers().find(item => item.id === id)
  if (player == null) throw new Error(`No ${id} on the field`)
  return player.position
}

/**
 * Batter interference relayed by two taps on the first and second basemen
 * and a drag from the shortstop to where he took the throw: each throw is
 * its own Undo with the batter still up, Finish then retires him for one
 * out, and Undo reopens the relay.
 */
export default defineHarness({
  id: 'scoring/batter-interference/relay-recipients',
  title:
    'Batter interference relays through two taps and a dragged recipient to one out',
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
  minutes: 4,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'two-taps-and-a-drag': async ctx => {
      await withFieldPlays(ctx, {}, async f => {
        await f.chooseHit('Batter Interference')
        await f.shown(NEXT)
        for (const [id, name] of [
          ['1B', 'Player 3'],
          ['2B', 'Player 4']
        ] as const) {
          const { x, z } = spot(id)
          await f.field.tap(await groundPoint(f.field, x, z, 6))
          await f.shown(labelIs(`Undo Throw to ${name}`))
          await f.shown(FINISH)
          const batterUp = await f.has(labelHas('Batter Jordan K'))
          await f.verify(`throw-to-${id.toLowerCase()}`, () => {
            expect(batterUp, 'the batter is still up').equals(true)
          })
        }
        const shortstop = spot('SS')
        await f.field.drag(
          await groundPoint(f.field, shortstop.x, shortstop.z, 6),
          await groundPoint(f.field, -10, -35, 6)
        )
        await f.shown(labelIs('Undo Throw to Player 5'))
        await f.shown(FINISH)
        await f.click('Finish defensive play')
        await f.shown(labelHas('Batter Player 2'), 30000)
        await f.shown(labelHas('1 outs'))
        await f.verify('interference-one-out', async () => {
          expect(await f.has(labelHas('1 outs'))).equals(true)
        })
        await f.shown(UNDO)
        await f.m.tapOn({ css: UNDO, timeout: 15000 })
        await f.shown(NEXT)
        const nextUp = await f.has(labelHas('Batter Player 2'))
        await f.verify('undo-reopens-relay', () => {
          expect(nextUp, 'the next batter is not up').equals(false)
        })
      })
    }
  }
})
