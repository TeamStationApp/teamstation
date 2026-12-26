import { writeFileSync } from 'fs'
import { join } from 'path'

import { defineHarness } from '../../../core/spec'
import { framesText, recordScreen } from '../../../core/video'
import {
  focusField,
  openPasswordForm,
  PASSWORD_FORM_DEVICES
} from '../../../rigs/app/passwordForm'
import { pinUnderHeader } from '../../../rigs/platform/existingPlayerNative'

/**
 * The password form's preparing line on Account in the TeamStation app on
 * iOS and Android, read from a screen recording. A cloud phone cannot record
 * its screen, and the runner keeps a spec that records off cloud phones, so
 * this row has a spec of its own: account/password/native-form's rows, which
 * record nothing, keep them.
 */

/** How much of preparing.mp4 is read for the preparing line, and how densely. */
const PREPARING_SECONDS = 6
const PREPARING_FPS = 60

export default defineHarness({
  id: 'account/password/native-preparing',
  title:
    "The app's password form shows that it is preparing password security as it opens",
  kind: 'e2e',
  covers: [
    'src/app/screens/AccountScreen.tsx',
    'src/app/components/NewPasswordFields.tsx',
    'src/app/platform/passwordKdf.native.ts',
    'src/app/platform/passwordKdfNative.ts',
    'src/common/passwordCalibration.ts'
  ],
  stack: 'isolated',
  fixtures: ['team-with-roster'],
  exclusive: false,
  surfaces: PASSWORD_FORM_DEVICES,
  services: [],
  apps: ['teamstation-ios', 'teamstation-android'],
  secrets: [],
  costUsd: 0,
  minutes: 4,
  guards: [],
  faults: ['app-crash'],
  manual: false,
  scenarios: {
    'preparing-while-typing': async ctx => {
      // The form calibrates the device's costs as it opens (local work, no
      // request), and the line shows until that ends. An Android phone is
      // still at it once the form has eased open; an iPhone 15 is done in
      // about 67 ms, before its form can be read, and never needs the line.
      // So the screen is recorded from before the tap on "Set password"
      // through the first keys in "New password", the line is read from
      // every frame of the recording's first PREPARING_SECONDS, and an
      // iPhone that shows none must have finished preparing.
      const { m } = await openPasswordForm(ctx, { open: false })
      // The line sits under "Confirm new password": with "Set password" low
      // on the screen the form opens under the floating tab bar and the line
      // is never on screen to record. Pinned under the header, the form
      // opens above the bar.
      await pinUnderHeader(m, 'Set password', { header: ['Account'] })
      const recording = await recordScreen(
        m,
        ctx.runDir,
        'preparing',
        async () => {
          // Android's recorder gives its first frame about a second in: a tap
          // at once opened the form, and its line went, before it.
          await new Promise(resolve => setTimeout(resolve, 1500))
          await m.tapOn({ text: 'Set password' })
          await focusField(m, 'New password')
          await m.inputText({ text: 'Exam' })
        }
      )
      const frames = framesText(
        recording.file,
        join(ctx.runDir, 'scratch'),
        0,
        PREPARING_SECONDS,
        PREPARING_FPS
      )
      const seen = frames.find(frame =>
        frame.lines.some(line => line.includes('Preparing password security'))
      )
      if (seen == null && ctx.surface !== 'ios-app')
        throw new Error(
          `No frame of the first ${PREPARING_SECONDS} s of preparing.mp4 (${frames.length} read, ${PREPARING_FPS} a second) shows "Preparing password security"`
        )
      const said =
        seen == null
          ? 'prepared before the form had opened: no frame shows the line'
          : `"Preparing password security" read at ${seen.atSec.toFixed(2)} s of preparing.mp4`
      writeFileSync(ctx.artifact('preparing.txt'), `${said}\n`)
      console.log(said)
      await ctx.checkpoint('preparing', {
        expect: [
          { text: 'New password' },
          { text: 'Confirm new password' },
          { text: 'Preparing password security.*', absent: true },
          { text: 'Retry password preparation', absent: true }
        ]
      })
    }
  }
})
