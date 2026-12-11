import { expect } from 'chai'

import { defineHarness } from '../../../core/spec'
import { scriptLiteral } from '../../../rigs/pageScript'
import {
  act,
  checkpoint,
  fieldReady,
  openField,
  ready,
  shown,
  tap
} from '../../../rigs/scoring/port/scoring-port-small'

/**
 * Each pitch plays its picture and real sounds: every sound buffer that
 * starts is heard (its peak above 0.1), rapid taps while a pitch plays are
 * ignored, the menu's sound toggle mutes the next pitch, and Undo of a pitch
 * still playing cancels it.
 */

interface Cue {
  time: number
  peak: number
}

/**
 * Notes each sound the page starts, with its loudest sample, on
 * `window.pitchCues`: the browser's own audio factory, wrapped before the
 * page's first script.
 */
const LISTEN = `(() => {
  window.pitchCues = []
  const original = AudioContext.prototype.createBufferSource
  AudioContext.prototype.createBufferSource = function () {
    const source = original.call(this)
    const start = source.start.bind(source)
    source.start = (...args) => {
      const data = source.buffer == null ? [] : source.buffer.getChannelData(0)
      let peak = 0
      for (let i = 0; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i]))
      window.pitchCues.push({ time: performance.now(), peak })
      start(...args)
    }
    return source
  }
})()`

/**
 * The pitch and two rapid taps in one task: a pitch's picture lasts 280 ms,
 * shorter than two Mason steps.
 */
function tripleTap(label: string): string {
  return `(() => {
  const button = document.querySelector('[aria-label=${scriptLiteral(label)}]')
  button.click()
  button.click()
  button.click()
})()`
}

const cues = async (page: {
  evaluate: (script: string) => Promise<unknown>
}): Promise<Cue[]> => (await page.evaluate('window.pitchCues')) as Cue[]

export default defineHarness({
  id: 'scoring/pitch-presentation/pitch-cues',
  title:
    'Each pitch plays real sounds, ignores rapid taps, mutes and cancels on Undo',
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
    'sounds-gates-mutes-and-undoes': async ctx => {
      const f = await openField(ctx, { beforeLoad: LISTEN })
      await fieldReady(f)
      const lockedAfterTaps: boolean[] = []
      let pitch = 0
      for (const label of [
        'Ball',
        'Called Strike',
        'Swing and Miss',
        'Foul Ball'
      ]) {
        await ready(f)
        await act(f, tripleTap(label))
        lockedAfterTaps.push(
          (await f.page.evaluate(
            `document.querySelector('[aria-label="Ball"]').getAttribute('aria-disabled')`
          )) === 'true'
        )
        await ready(f)
        pitch++
        await shown(f, `[aria-label*="Pitches ${pitch}"]`)
      }
      const heard = await cues(f.page)
      await checkpoint(f, 'four-pitches-heard', async () => {
        // Each pitch locked the controls, and the rapid taps counted once.
        expect(lockedAfterTaps).deep.equals([true, true, true, true])
        expect(await f.page.$('[aria-label*="Pitches 4"]')).not.equals(null)
        expect(heard).has.length(9)
        expect(heard.every(cue => cue.peak > 0.1)).equals(true)
      })

      await tap(f, 'Open scoring menu')
      await tap(f, 'Settings')
      await tap(f, 'Toggle scoring sound')
      await tap(f, 'Done')
      await tap(f, 'Ball')
      await ready(f)
      await shown(f, '[aria-label*="Pitches 5"]')
      await checkpoint(f, 'muted-pitch-silent', async () => {
        expect(await cues(f.page)).has.length(9)
      })

      await tap(f, 'Foul Ball')
      await tap(f, 'Undo Foul Ball')
      await ready(f)
      await shown(f, '[aria-label*="Pitches 5"]')
      await checkpoint(f, 'undo-cancelled-the-pitch', async () => {
        expect(await f.page.$('[aria-label*="Pitches 5"]')).not.equals(null)
        expect(await f.page.$('[aria-label*="Pitches 6"]')).equals(null)
      })
    }
  }
})
