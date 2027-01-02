import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

import { defineHarness } from '../../../core/spec'
import {
  openPitchScorer,
  recordPitch,
  scorePitch
} from '../../../rigs/scoring/pitchSound'

/**
 * The scoring screen's field sounds on a phone: a called strike, a ball and
 * a foul, which between them play the swish of the release, the pop of the
 * glove and the bat. The scorer opens the replay game in progress straight
 * in the scorer and throws the three pitches, each unlike the play before it,
 * so that the Undo button's name shows it scored. Mason records the ball and
 * the foul, each on its own, `scoring-sounds-<surface>-<pitch>.mp4`. On an
 * iPhone a recording with no sound in it fails the test. On Android Mason's
 * recording has none of these sounds, most likely because the app plays them
 * as interface sounds and not as media: there the test shows the pitches
 * scored, and nothing about their sound.
 */

export default defineHarness({
  id: 'scoring/field-sounds/pitch-sounds',
  title: 'A called strike, a ball and a foul play their field sounds',
  kind: 'e2e',
  covers: [
    'src/app/scoring/cueSoundsController.ts',
    'src/app/scoring/NativeCueSounds.ts',
    'src/app/scoring/scoringCueSamples.ts',
    'ios/TeamStation/RCTCueSounds.mm',
    'android/app/src/main/java/app/teamstation/app/cues/**'
  ],
  stack: 'isolated',
  fixtures: ['replay-games'],
  exclusive: false,
  surfaces: {
    // The scoring screen draws in 3D (gpu), and its sounds are a phone's
    // own speaker: a physical phone, never a simulator.
    'ios-app': {
      devices: [
        { role: 'device', needs: ['ios-phone', 'gpu'], simulator: 'never' }
      ]
    },
    'android-app': {
      devices: [
        { role: 'device', needs: ['android-phone', 'gpu'], simulator: 'never' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'three-pitches': async ctx => {
      const { m } = await openPitchScorer(ctx)
      await m.takeScreenshot({
        path: ctx.artifact(`scoring-sounds-${ctx.surface}-screen.png`)
      })
      await scorePitch(m, 'Called Strike')
      const judged = ctx.surface === 'ios-app'
      const silent: string[] = []
      let log = ''
      for (const control of ['Ball', 'Foul Ball'] as const) {
        const name = `scoring-sounds-${ctx.surface}-${control.toLowerCase().replace(' ', '-')}`
        const pitch = await recordPitch(m, ctx.runDir, name, control)
        log += pitch.log
        if (judged && !pitch.heard) silent.push(control)
      }
      if (!judged) log += 'Sound not judged: an Android recording has none\n'
      writeFileSync(ctx.artifact(`scoring-sounds-${ctx.surface}.log`), log)
      assert.deepEqual(silent, [], `recordings with no sound:\n${log}`)
    }
  }
})
