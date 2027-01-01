import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

import type { FixtureManifest } from '../../../core/fixtures'
import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { peakLevel, recordMeasured } from '../../../core/video'
import { appLink } from '../../../rigs/app/pointAtStack'
import {
  openPitchScorer,
  recordPitch,
  scorePitch,
  SILENT_DB
} from '../../../rigs/scoring/pitchSound'

/**
 * The field sounds come back with the app never closed, after iOS restarts its
 * media services (iPhone Settings > Developer > Reset Media Services), and
 * after a replay with its crowd sounding. The replay's player leaves the
 * session in playback as it closes, so this guards the way back from a replay;
 * a session switched off while it still reads ambient is the controller's unit
 * tests' to show. The pitch before it must have sound too, or the phone cannot
 * show the difference. The second pitch after it is the one heard: a recording
 * that starts before the app sounds again is silent even when the first pitch
 * works, which those unit tests cover.
 */

const SETTINGS = 'com.apple.Preferences'
/** The row is many screens down a page that the phone scrolls slowly. */
const FIND_ROW_MS = 120_000
const FIND_ROW_SCROLLS = 60
/** For iOS to restart the services and tell the app. */
const RESET_MS = 4000
/** The replay's crowd, long enough to be heard. */
const REPLAY_MS = 5000

/** Scrolls Settings until a row shows; a phone without it is blocked. */
async function findSetting(
  m: any,
  text: string,
  centerElement: boolean
): Promise<void> {
  try {
    await m.scrollUntilVisible({
      element: { text },
      direction: 'DOWN',
      centerElement,
      maxScrolls: FIND_ROW_SCROLLS,
      speed: 90,
      timeout: FIND_ROW_MS
    })
  } catch (error) {
    throw new BlockedError(
      `this iPhone's Settings shows no ${text}: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}

/** Resets the phone's media services, which nothing on the screen confirms. */
async function resetMediaServices(m: any): Promise<void> {
  await m.launchApp({ appId: SETTINGS, stopApp: true })
  // The list's last row: on to the end, clear of the Search field that floats
  // over the list and takes no tap for the row beneath its edge.
  await findSetting(m, '^Developer$', false)
  await m.scroll({})
  await m.tapOn({ text: '^Developer$' })
  await m.assertVisible({ text: '^Enable UI Automation$', timeout: 10000 })
  await findSetting(m, '^Reset Media Services$', true)
  await m.tapOn({ text: '^Reset Media Services$' })
  await new Promise(resolve => setTimeout(resolve, RESET_MS))
}

/** Plays a replay with its crowd, heard in a recording, and closes it. */
async function playReplay(
  m: any,
  ctx: HarnessContext,
  { ids }: FixtureManifest
): Promise<void> {
  await m.openLink({ link: appLink(`games/${ids.finalGame}/replay`) })
  await m.assertVisible({ id: 'replay-pause', timeout: 30000 })
  await m.tapOn({ id: 'replay-speaker' })
  await m.assertVisible({ text: 'Mute game sounds', timeout: 5000 })
  const { file } = await recordMeasured(
    m,
    ctx.runDir,
    'sounds-recover-replay',
    async () => {
      await new Promise(resolve => setTimeout(resolve, REPLAY_MS))
    }
  )
  if ((peakLevel(file) ?? -Infinity) < SILENT_DB)
    throw new BlockedError('the replay made no sound, so it took no session')
  await m.tapOn({ id: 'replay-exit' })
  await m.openLink({ link: appLink(`games/${ids.inProgressGame}/score`) })
}

/** Pitches are heard before and after `between`, in the same run of the app. */
async function heardAgain(
  ctx: HarnessContext,
  what: string,
  between: (
    m: any,
    opened: { appId: string; world: FixtureManifest }
  ) => Promise<void>
): Promise<void> {
  const { m, ...opened } = await openPitchScorer(ctx)
  const logFile = ctx.artifact('sounds-recover.log')
  await scorePitch(m, 'Ball')
  const before = await recordPitch(
    m,
    ctx.runDir,
    'sounds-recover-before',
    'Called Strike'
  )
  writeFileSync(logFile, before.log)
  if (!before.heard)
    throw new BlockedError(
      `this phone's recording has no sound before ${what}:\n${before.log}`
    )

  await between(m, opened)
  await m.assertVisible({ text: '^Ball$', timeout: 30000 })

  await scorePitch(m, 'Ball')
  const after = await recordPitch(
    m,
    ctx.runDir,
    'sounds-recover-after',
    'Foul Ball'
  )
  const log = `${before.log}-- ${what}\n${after.log}`
  writeFileSync(logFile, log)
  assert.ok(after.heard, `no sound after ${what}:\n${log}`)
}

export default defineHarness({
  id: 'scoring/field-sounds/sounds-recover',
  title:
    'The field sounds come back after iOS restarts its audio, and after a replay',
  kind: 'e2e',
  covers: [
    'src/app/scoring/cueSoundsController.ts',
    'src/app/scoring/NativeCueSounds.ts',
    'ios/TeamStation/RCTCueSounds.mm'
  ],
  stack: 'isolated',
  fixtures: ['replay-games'],
  exclusive: false,
  surfaces: {
    // A physical iPhone: its Developer settings, its sound and 3D drawing.
    'ios-app': {
      devices: [
        { role: 'device', needs: ['ios-phone', 'gpu'], simulator: 'never' }
      ]
    }
  },
  services: [],
  apps: ['teamstation-ios'],
  secrets: [],
  costUsd: 0,
  minutes: 9,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'after-trigger': async ctx => {
      await heardAgain(ctx, 'Reset Media Services', async (m, { appId }) => {
        await resetMediaServices(m)
        // No link opens the scorer again: it shows only if the app stayed open.
        await m.launchApp({ appId, stopApp: false })
      })
    },
    'after-replay': async ctx => {
      await heardAgain(ctx, 'a replay', async (m, { world }) => {
        await playReplay(m, ctx, world)
      })
    }
  }
})
