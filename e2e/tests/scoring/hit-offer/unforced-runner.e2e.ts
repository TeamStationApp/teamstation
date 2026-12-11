import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  checkpoint,
  chooseHit,
  type Field,
  gone,
  holdRunner,
  labelled,
  openField,
  overrideBases,
  present,
  runnerNear,
  runnerReaches,
  shown,
  tap
} from '../../../rigs/scoring/port/scoring-port-small'

/**
 * A single with a runner on second who is not forced: the screen sends him
 * on to third and asks nothing (no Safe or Out), and a drag of him back to
 * second keeps him there with no Safe or Out strip. With the bases loaded,
 * every runner is forced, and the one scoring from third is asked about at
 * the plate with no Back.
 */

const PHONE = { width: 390, height: 844 }
const TOAST = labelled('Time to edit play')
const NEXT_BATTER = '[aria-label*="Batter Player 2"]'

/** A single with Player 7 on second, its correction toast up. */
async function singleWithSecond(f: Field): Promise<void> {
  await overrideBases(f, [['Second base', 'Player 7']])
  await chooseHit(f, 'Single')
  await shown(f, TOAST, 30000)
}

/** Drags the runner on third back to second, checking no strip while held. */
async function sendBack(f: Field): Promise<void> {
  const held = await holdRunner(f, 3, 2, 'touch')
  try {
    await checkpoint(
      f,
      'retreat-held',
      async () => {
        // A retreat on the hit's offer mounts no Safe or Out.
        expect(await present(f, labelled('Safe drag target'))).equals(false)
        expect(await present(f, labelled('Out drag target'))).equals(false)
      },
      [
        { id: 'Safe drag target', absent: true },
        { id: 'Out drag target', absent: true }
      ]
    )
  } finally {
    await held.release()
  }
  await runnerReaches(f, 2)
}

async function finishAtBat(f: Field): Promise<void> {
  await tap(f, 'Finish at-bat')
  await shown(f, NEXT_BATTER, 30000)
}

async function autoAdvanced(f: Field): Promise<void> {
  await checkpoint(
    f,
    'auto-advanced',
    async () => {
      // Auto-advanced: no forced Safe or Out, and the runner is on third.
      expect(await present(f, labelled('Safe'))).equals(false)
      expect(await present(f, labelled('Out'))).equals(false)
      expect(await runnerNear(f, 3)).equals(true)
    },
    [{ id: 'Time to edit play' }]
  )
}

export default defineHarness({
  id: 'scoring/hit-offer/unforced-runner',
  title: 'An unforced runner on a single is offered, kept or sent back',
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
    'auto-advance-then-send-back': async ctx => {
      const f = await openField(ctx, { size: PHONE, touch: true })
      await singleWithSecond(f)
      await autoAdvanced(f)
      await sendBack(f)
      await finishAtBat(f)
      await checkpoint(f, 'kept-on-second', async () => {
        expect(await runnerNear(f, 2)).equals(true)
        expect(await present(f, NEXT_BATTER)).equals(true)
        expect(await present(f, TOAST)).equals(false)
      })
    },

    'auto-advance-kept-without-a-drag': async ctx => {
      const f = await openField(ctx)
      await singleWithSecond(f)
      await checkpoint(f, 'no-safe-offered', async () => {
        expect(await present(f, labelled('Safe'))).equals(false)
        expect(await runnerNear(f, 3)).equals(true)
      })
      await finishAtBat(f)
      await checkpoint(f, 'kept-on-third', async () => {
        expect(await runnerNear(f, 3)).equals(true)
        expect(await present(f, NEXT_BATTER)).equals(true)
      })
    },

    'retreat-without-safe-out-strip': async ctx => {
      const f = await openField(ctx, { size: PHONE, touch: true })
      await singleWithSecond(f)
      await checkpoint(f, 'on-third', async () => {
        expect(await runnerNear(f, 3)).equals(true)
      })
      await sendBack(f)
      await finishAtBat(f)
      await checkpoint(f, 'back-on-second', async () => {
        expect(await runnerNear(f, 2)).equals(true)
        expect(await present(f, NEXT_BATTER)).equals(true)
      })
    },

    'bases-loaded-still-forces': async ctx => {
      const f = await openField(ctx)
      await overrideBases(f, [
        ['First base', 'Player 6'],
        ['Second base', 'Player 7'],
        ['Third base', 'Player 8']
      ])
      await chooseHit(f, 'Single')
      await shown(f, labelled('Home plate decision for Player 8'), 30000)
      await checkpoint(
        f,
        'forced-at-the-plate',
        async () => {
          // Forced advances leave no Back for the runner scoring from third.
          expect(await present(f, labelled('Back'))).equals(false)
        },
        [
          { id: 'Home plate decision for Player 8' },
          { id: 'Back', absent: true }
        ]
      )
      await tap(f, 'Safe')
      await shown(f, TOAST, 30000)
      await finishAtBat(f)
      await shown(f, '[aria-label*="Owls 1 · Hawks 0"]')
      await gone(f, TOAST)
      await checkpoint(f, 'run-scored', async () => {
        expect(await present(f, '[aria-label*="Owls 1 · Hawks 0"]')).equals(
          true
        )
      })
    }
  }
})
