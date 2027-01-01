import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { HarnessError } from '../../core/result'
import { recordPitch, scorePitch } from './pitchSound'

describe('a pitch recorded on a phone', function () {
  for (const [what, peak, heard, line] of [
    ['a sound', -5.9, true, 'Called Strike: max_volume: -5.9 dB'],
    ['silence', -91, false, 'Called Strike: max_volume: -91 dB'],
    ['no sound track', null, false, 'Called Strike: no sound track']
  ] as const) {
    it(`is ${heard ? 'heard' : 'not heard'} with ${what}`, async function () {
      const dir = mkdtempSync(join(tmpdir(), 'pitch-sound-'))
      const steps: string[] = []
      const phone = {
        startRecording: async () => steps.push('start'),
        tapOn: async ({ text }: { text: string }) => steps.push(text),
        assertVisible: async ({ text }: { text: string }) => steps.push(text),
        stopRecording: async () => steps.push('stop'),
        artifact: async () => new Uint8Array()
      }
      try {
        const measured: string[] = []
        const pitch = await recordPitch(phone, dir, 'strike', 'Called Strike', {
          peakOf: file => {
            measured.push(file)
            return peak
          },
          wait: async () => {
            steps.push('wait')
          }
        })
        expect(measured).deep.equals([join(dir, 'strike.mp4')])
        expect(steps).deep.equals([
          'start',
          'wait',
          '^Called Strike$',
          'wait',
          '^Undo Called Strike$',
          'stop'
        ])
        expect(pitch).deep.equals({
          heard,
          log: `$ ffmpeg -i strike.mp4 -af volumedetect -f null -\n${line}\n`
        })
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })
  }

  it('fails when the Undo button does not name it', async function () {
    const phone = {
      tapOn: async () => {},
      assertVisible: async ({ text }: { text: string }) => {
        throw new Error(`not visible: ${text}`)
      }
    }
    const failure = await scorePitch(phone, 'Foul Ball', async () => {}).then(
      () => 'passed',
      (error: unknown) => String(error)
    )
    expect(failure).equals('Error: not visible: ^Undo Foul Ball$')
  })

  it('is no failure of the app when the phone loses the recording', async function () {
    const phone = {
      startRecording: async () => {},
      tapOn: async () => {},
      assertVisible: async () => {},
      stopRecording: async () => {
        throw new Error('no recording')
      }
    }
    const failure = await recordPitch(phone, tmpdir(), 'lost', 'Ball', {
      wait: async () => {}
    }).then(
      () => null,
      (error: unknown) => error
    )
    expect(failure).instanceOf(HarnessError)
  })
})
