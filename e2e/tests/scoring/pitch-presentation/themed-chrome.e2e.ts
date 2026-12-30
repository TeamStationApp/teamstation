import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  checkpoint,
  chooseHit,
  gone,
  labelled,
  openField,
  present,
  press,
  shown,
  tap
} from '../../../rigs/scoring/port/scoring-port-small'

/**
 * The scoring screen's own chrome: no zoom buttons, a menu and an outcome
 * list each dismissed by their own control, a Swing in Play button that
 * selects no text and says it drags up, and a hit's correction toast that
 * explains the runners and closes with Finish at-bat, after which the hit
 * can be undone by its angle. Nothing but saves is written.
 */

const TOAST = labelled('Time to edit play')

/** How the Swing in Play button is styled and described. */
const SWING_STYLE = `(() => {
  const play = document.querySelector('[aria-label="Swing in Play"]')
  return {
    select: getComputedStyle(play.parentElement).userSelect,
    dragUp: String(play.getAttribute('title')).includes('drag up')
  }
})()`

export default defineHarness({
  id: 'scoring/pitch-presentation/themed-chrome',
  title: 'The scoring screen uses themed chrome and closes a hit with Done',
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
    'themed-chrome-and-done-toast': async ctx => {
      const f = await openField(ctx, { observeNetwork: true })
      await shown(f, labelled('Open scoring menu'), 30000)
      await checkpoint(
        f,
        'no-zoom-buttons',
        async () => {
          expect(await present(f, labelled('Zoom in'))).equals(false)
        },
        [{ id: 'Zoom in', absent: true }]
      )
      await tap(f, 'Open scoring menu')
      await tap(f, 'Dismiss scoring menu')
      await gone(f, labelled('Settings'))
      await tap(f, 'Swing in Play')
      await tap(f, 'Dismiss outcomes')
      await gone(f, '[data-outcome]')
      const styles = await f.page.evaluate(SWING_STYLE)
      await checkpoint(f, 'menus-dismissed', async () => {
        expect(await present(f, labelled('Settings'))).equals(false)
        expect(await present(f, '[data-outcome]')).equals(false)
        expect(styles).deep.equals({ select: 'none', dragUp: true })
      })

      await chooseHit(f, 'Single')
      await shown(f, TOAST, 30000)
      await checkpoint(f, 'toast-explains-runners', async () => {
        expect(await f.page.evaluate('document.body.textContent')).includes(
          'Drag any other runners to advance them or have them called out'
        )
      })
      await tap(f, 'Finish at-bat')
      await shown(f, '[aria-label*="Batter Player 2"]')
      // The hit, at whatever angle the screen started it at.
      const hitUndo = (await f.page.evaluate(
        `document.querySelector('[aria-label^="Undo "]').getAttribute('aria-label')`
      )) as string
      await checkpoint(f, 'toast-closed', async () => {
        expect(await present(f, TOAST)).equals(false)
        expect(hitUndo).matches(/^Undo -?\d+° /)
      })
      await press(f, labelled(hitUndo), hitUndo)
      await checkpoint(f, 'nothing-but-saves', async () => {
        expect(await f.unexpected()).deep.equals([])
      })
    }
  }
})
