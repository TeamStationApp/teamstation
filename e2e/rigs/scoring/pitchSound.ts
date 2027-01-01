import { launchAppFresh } from '../../core/cloudPhone'
import type { FixtureManifest } from '../../core/fixtures'
import type { HarnessContext } from '../../core/spec'
import { peakLevel, recordMeasured } from '../../core/video'
import { appLink } from '../app/pointAtStack'
import { clearSignInLimits, serverKeptOnHubPhone } from '../coach/coachApp'

/**
 * Pitches scored on a phone, each in a recording of its own that is measured.
 * A recording that starts before the app's first sound is silent even when
 * the sound works, so score one pitch with none running first. A recording
 * takes the app's sound before the phone's silent switch does, so it says
 * that the app made a sound, not that a person could hear it. An Android
 * recording has none of these sounds, so it says nothing about them.
 */

/** Under this peak, in dBFS, a recording is silent. */
export const SILENT_DB = -50

/** From a pitch to its last sound, with room for the ball's flight. */
const PITCH_MS = 3500

type Wait = (ms: number) => Promise<void>

const pause: Wait = async ms => {
  await new Promise(resolve => setTimeout(resolve, ms))
}

/** The replay game in progress, open in the scorer, as its scorer. */
export async function openPitchScorer(
  ctx: HarnessContext
): Promise<{ m: any; appId: string; world: FixtureManifest }> {
  const world = await ctx.fixture('replay-games')
  const appId = ctx.app(
    ctx.surface === 'android-app' ? 'teamstation-android' : 'teamstation-ios'
  )
  const m = ctx.attached('device')
  await clearSignInLimits(ctx)
  await launchAppFresh(m, { appId })
  // A clear forgets the server: the link points the app back at the stack.
  await serverKeptOnHubPhone(m, appId, ctx.stack.origin)
  await ctx.signIn('scorer', m)
  await m.openLink({ link: appLink(`games/${world.ids.inProgressGame}/score`) })
  await m.assertVisible({ text: '^Ball$', timeout: 30000 })
  return { m, appId, world }
}

/**
 * Scores a pitch, waits out its sounds, and fails unless the Undo button then
 * names it. A pitch like the play before it leaves the same name, so it is
 * not told from a tap that did nothing. The replay game's last play is a Ball.
 */
export async function scorePitch(
  m: any,
  control: string,
  wait: Wait = pause
): Promise<void> {
  await m.tapOn({ text: `^${control}$` })
  await wait(PITCH_MS)
  await m.assertVisible({
    text: `^Undo ${control}$`,
    timeout: 5000
  })
}

/**
 * Scores a pitch in a recording of its own, `<runDir>/<name>.mp4`, and
 * answers whether it has sound, with the lines that show it for a log.
 */
export async function recordPitch(
  m: any,
  runDir: string,
  name: string,
  control: string,
  {
    peakOf = peakLevel,
    wait = pause
  }: { peakOf?: (file: string) => number | null; wait?: Wait } = {}
): Promise<{ heard: boolean; log: string }> {
  const { file } = await recordMeasured(m, runDir, name, async () => {
    await wait(1000)
    await scorePitch(m, control, wait)
  })
  const peak = peakOf(file)
  return {
    heard: peak != null && peak >= SILENT_DB,
    log: `$ ffmpeg -i ${name}.mp4 -af volumedetect -f null -\n${control}: ${
      peak == null ? 'no sound track' : `max_volume: ${peak} dB`
    }\n`
  }
}
