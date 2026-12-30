import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import {
  act,
  checkpoint,
  fieldReady,
  gone,
  openField,
  ready,
  shown,
  tap,
  tapText
} from '../../../rigs/scoring/port/scoring-port-small'

/**
 * The field's WebGL context lost in the middle of a pitch: a first sustained
 * loss remounts the field by itself, and a second, on the replacement,
 * offers the scorer Try again. The pitch is kept once, never replayed, and
 * the next one counts.
 */

/** Loses the WebGL context of the ready field, as the GPU dropping it does. */
const LOSE_CONTEXT = `(() => {
  const canvas = document.querySelector('canvas[data-field-ready="true"]')
  canvas.getContext('webgl2').getExtension('WEBGL_lose_context').loseContext()
})()`

/** The ready field's context is live: the lost one may still be leaving. */
const LIVE_FIELD = `(() => {
  const field = document.querySelector('canvas[data-field-ready="true"]')
  const gl = field == null ? null : field.getContext('webgl2')
  return gl != null && !gl.isContextLost()
})()`

export default defineHarness({
  id: 'scoring/pitch-presentation/context-loss',
  title:
    'A lost WebGL context during a pitch recovers without replaying the pitch',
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
    'recovers-without-replaying-the-pitch': async ctx => {
      const f = await openField(ctx, { observeNetwork: true })
      await fieldReady(f)
      await tap(f, 'Ball')
      await act(f, LOSE_CONTEXT)
      // The first loss remounts the field on its own.
      await f.page.waitForFunction(LIVE_FIELD, { timeout: 30000 })
      await act(f, LOSE_CONTEXT)
      // The second offers the scorer a retry, with no field drawn.
      await gone(f, 'canvas', 30000)
      await checkpoint(f, 'try-again-offered', async () => {}, [
        { text: 'Try again' }
      ])
      await tapText(f, 'Try again')
      await fieldReady(f)
      await ready(f)
      await shown(f, '[aria-label*="1 balls 0 strikes 0 outs · Pitches 1"]')
      await tap(f, 'Ball')
      await ready(f)
      await shown(f, '[aria-label*="2 balls 0 strikes 0 outs · Pitches 2"]')
      await checkpoint(f, 'pitch-kept-once', async () => {
        expect(await f.unexpected()).deep.equals([])
        expect(
          await f.page.$('[aria-label*="2 balls 0 strikes 0 outs · Pitches 2"]')
        ).not.equals(null)
      })
    }
  }
})
