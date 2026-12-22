import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { dropOfferedRunner } from '../../../rigs/fieldPointer'
import {
  check,
  type Desk,
  gone,
  key,
  labelled,
  overrideBases,
  present,
  press,
  pressUncovered,
  ready,
  shown,
  withGame
} from '../../../rigs/scoring/port/corrections-and-more'

/**
 * With Player 6 on first after a ball, the runner dragged to second onto
 * Safe drafts a move and asks why (Steal). Cancel, a tap outside the sheet
 * and Escape each throw the whole draft away: no targets, no Safe, and the
 * ball is still the last thing done. Steal commits it as one edit, which a
 * single Undo takes back.
 */

const STEAL = labelled('Steal')

async function propose(desk: Desk): Promise<void> {
  await dropOfferedRunner(desk.field, 'Safe', true)
  await shown(desk, STEAL)
  await shown(desk, '[role="dialog"]')
}

async function draftGone(desk: Desk, id: string): Promise<void> {
  await check(desk, id, async () => {
    expect(await present(desk, labelled('Safe drag target'))).equals(false)
    expect(await present(desk, labelled('Safe'))).equals(false)
    expect(await present(desk, labelled('Undo Ball'))).equals(true)
  })
}

export default defineHarness({
  id: 'scoring/runner-draft/cancel-and-commit',
  title:
    'A runner draft is cancelled whole by its button, outside or Escape, and commits as one edit',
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
  minutes: 5,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'cancelled-three-ways-then-stolen': async ctx => {
      await withGame(ctx, {}, async desk => {
        await overrideBases(desk, [['First base', 'Player 6']])
        await press(desk, 'Ball')
        await ready(desk)
        for (const how of ['Cancel', 'Dismiss sheet', 'Escape']) {
          await propose(desk)
          if (how === 'Escape') await key(desk, 'escape')
          else if (how === 'Cancel') await press(desk, how)
          else await pressUncovered(desk, labelled(how))
          await gone(desk, STEAL)
          await draftGone(
            desk,
            `cancelled-by-${how.toLowerCase().replace(' ', '-')}`
          )
        }
        await propose(desk)
        await press(desk, 'Steal')
        await ready(desk)
        await press(desk, 'Undo Steal')
        await draftGone(desk, 'steal-undone')
      })
    }
  }
})
