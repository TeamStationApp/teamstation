import type { StackControl } from '../../core/spec'
import { stackMedia } from './stackSpace'

/**
 * The recordings the sponsor scenarios and captures play: `recordGame`
 * uploads one to the stack's own Space, and `syntheticClipArgs` builds the
 * arguments of a synthetic clip. Each is the same on a stack of the base and
 * one of the branch, so a before and its after differ only in the sponsor
 * setup made through the API ahead of them.
 */

/** One angle of an uploaded recording. */
export interface RecordedAngle {
  title: string
  durationSec: number
}

/**
 * "Home Plate" long enough for the previews' 30:00–32:00 window, and three
 * ten-minute angles beside it.
 */
export const SPONSOR_ANGLES: readonly RecordedAngle[] = [
  { title: 'Home Plate', durationSec: 40 * 60 },
  { title: 'First Base', durationSec: 10 * 60 },
  { title: 'Third Base', durationSec: 10 * 60 },
  { title: 'Outfield', durationSec: 10 * 60 }
]

/**
 * A synthetic clip: the moving test pattern (its own counter is the burned-in
 * clock) and a tone, 640 × 360 at 30 fps, H.264 and AAC.
 */
export function syntheticClipArgs(
  durationSec: number,
  file: string,
  tone = 440
): string[] {
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    `testsrc2=size=640x360:rate=30:duration=${durationSec}`,
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=${tone}:sample_rate=48000:duration=${durationSec}`,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-pix_fmt',
    'yuv420p',
    '-g',
    '60',
    '-b:v',
    '600k',
    // A cap, not just an average: a reel may be at most 1.7 Mbit/s
    // (REEL_MAX_BITRATE), and an average alone let one encode reach 2 Mbit/s.
    '-maxrate',
    '800k',
    '-bufsize',
    '1600k',
    '-c:a',
    'aac',
    '-b:a',
    '64k',
    '-shortest',
    '-movflags',
    '+faststart',
    file
  ]
}

/**
 * An uploaded recording of `gameId`, made on the stack through its control
 * route alone: for each angle, the stack's `recording` action cuts the
 * media catalogue's 640x360 recording to the angle's length (no encode) and
 * takes it in with the app's own `ingestVideoFile`, as an upload is, from
 * `startAt`, so the game is given its sponsor logos as an upload's is.
 * Answers each angle's video id by title. `stackControl(ctx)` is the control.
 */
export async function recordGame(
  control: Pick<StackControl, 'remux'>,
  options: {
    gameId: string
    startAt: Date
    angles?: readonly RecordedAngle[]
  }
): Promise<Record<string, string>> {
  const media = stackMedia(control)
  const videos: Record<string, string> = {}
  for (const angle of options.angles ?? SPONSOR_ANGLES) {
    const made = await media.recording({
      gameId: options.gameId,
      title: angle.title,
      startAt: options.startAt.toISOString(),
      seconds: angle.durationSec
    })
    videos[angle.title] = made.videoId
  }
  return videos
}
