import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { setTrajectory, tapOffered } from '../../../rigs/fieldPointer'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  centreOf,
  check,
  type Desk,
  labelled,
  onElement,
  present,
  press,
  shown,
  stroke,
  undoLabel,
  withGame
} from '../../../rigs/scoring/port/corrections-and-more'
import { tapPoint } from '../../../rigs/tapPoint'

/**
 * A ground out, through its fielding decisions: the fielder, the
 * trajectory, the next defender. At each step the gray pitch and play
 * buttons are disabled, and a tap, an upward drag, a click and Enter on
 * each one do nothing: no menu opens and the last thing done stays the last.
 */

const GRAY = [
  'Ball',
  'Called Strike',
  'Swing and Miss',
  'Foul Ball',
  'More',
  'Swing in Play',
  'Bunt in Play'
]

async function rejected(desk: Desk, step: string): Promise<void> {
  const undo = await undoLabel(desk)
  const disabled: Record<string, boolean> = {}
  for (const label of GRAY) {
    const css = labelled(label)
    disabled[label] = (await desk.page.evaluate(
      `(() => { const n = document.querySelector(${scriptLiteral(css)}); return n.getAttribute('aria-disabled') === 'true' || (n instanceof HTMLButtonElement && n.disabled) })()`
    )) as boolean
    const [x, y] = await centreOf(desk, css)
    await desk.m.tapOnPoint(tapPoint({ x, y }))
    await stroke(desk, [x, y], [x, y - 30], 1)
    // A click and an Enter as assistive technology and a keyboard send them.
    await onElement(desk, css, 'target.click()')
    await onElement(
      desk,
      css,
      `target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`
    )
  }
  const after = await undoLabel(desk)
  await check(desk, `inert-at-${step}`, async () => {
    for (const label of GRAY) expect(disabled[label], label).equals(true)
    expect(await present(desk, '[role="menu"]')).equals(false)
    expect(after).equals(undo)
  })
}

export default defineHarness({
  id: 'scoring/inert-controls/fielding-decisions',
  title:
    'The gray bottom controls stay inert throughout fielding and trajectory decisions',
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
    'gray-controls-ignore-every-press': async ctx => {
      await withGame(ctx, {}, async desk => {
        await press(desk, 'Swing in Play')
        await press(desk, 'Batter Out')
        await press(desk, 'Ground Out')
        await rejected(desk, 'fielder')
        await tapOffered(desk.field)
        await rejected(desk, 'trajectory')
        await setTrajectory(desk.field)
        await rejected(desk, 'thrown')
        await shown(
          desk,
          '[aria-label^="Tap or drag the next defender"]',
          20000
        )
        await rejected(desk, 'next-defender')
        await desk.scorer.press('[aria-label^="Undo "]', 'Undo')
      })
    }
  }
})
