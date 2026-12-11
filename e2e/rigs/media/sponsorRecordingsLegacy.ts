import { execFile } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { makeDatabase } from '../../../src/server/db/database'
import { ingestVideoFile } from '../../../src/server/media/ingestFile'
import type { AttachedHandle } from '../../core/attach'
import { nodeDatabaseUrl } from '../../core/dropletStack'
import { requireStreamingHandle } from '../../core/streamingStack'
import {
  type RecordedAngle,
  SPONSOR_ANGLES,
  syntheticClipArgs
} from './sponsorRecordings'
import { stackSpace } from './stackSpaceLegacy'

const run = promisify(execFile)

/** The pinned build's name on this Mac, or `TS_FFMPEG`. */
const ffmpegPath = (): string => process.env.TS_FFMPEG ?? 'ffmpeg'

/**
 * The legacy specs' recording of `gameId`, from before the stack's
 * `recording` action: each angle encoded on this Mac, then taken in by
 * `ingestVideoFile` against the stack's database and Space over SSH, from
 * `startAt`. Answers each angle's video id by title. A converted spec uses
 * `recordGame` (`sponsorRecordings.ts`), which reaches only the stack's
 * control route.
 */
export async function recordGameOverSsh(
  handle: AttachedHandle,
  options: {
    gameId: string
    startAt: Date
    runDir: string
    angles?: readonly RecordedAngle[]
  }
): Promise<Record<string, string>> {
  const streaming = requireStreamingHandle(handle)
  const space = await stackSpace(streaming)
  const db = makeDatabase(nodeDatabaseUrl(streaming.databaseUrl))
  const angles = options.angles ?? SPONSOR_ANGLES
  mkdirSync(options.runDir, { recursive: true })
  try {
    const videos: Record<string, string> = {}
    for (const [index, angle] of angles.entries()) {
      const file = join(
        options.runDir,
        `${angle.title.replace(/\W+/g, '-').toLowerCase()}.mp4`
      )
      await run(
        ffmpegPath(),
        syntheticClipArgs(angle.durationSec, file, 440 + index * 110),
        { maxBuffer: 1 << 24 }
      )
      const ingested = await ingestVideoFile({
        db,
        space,
        ffmpegPath: ffmpegPath(),
        file,
        gameId: options.gameId,
        kind: 'program',
        title: angle.title,
        startAt: options.startAt,
        startAtSource: 'manual',
        log: () => undefined
      })
      videos[angle.title] = ingested.videoId
    }
    return videos
  } finally {
    await db.destroy()
  }
}
