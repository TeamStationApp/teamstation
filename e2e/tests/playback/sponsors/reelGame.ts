import { appendFileSync } from 'node:fs'

import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import type { HarnessContext } from '../../../core/spec'
import {
  acceptReel,
  endLive,
  goLive,
  type PageScript,
  type PlayerSample,
  readSlots,
  REEL_MS,
  reelsRead,
  reelWindow,
  rows,
  samples,
  scorer,
  type Sponsored
} from './sponsorGame'

/**
 * What the sponsor reel scenarios (#220) share across their surfaces: the
 * logs they append to, the reads of the game's placements and recordings
 * through the stack's `sql` control route, the wait for a whole reel in a
 * page's samples, and the recorded reel game the layout scenarios seek into.
 */

export const log = (ctx: HarnessContext, name: string, text: string): void => {
  appendFileSync(ctx.artifact(name), text)
}

/** The game's placements, half ends and reels, appended to `reel-slots.log`. */
export const slots = async (setup: Sponsored, step: string): Promise<void> => {
  await readSlots(setup, `${setup.ctx.scenarioId}: ${step}`)
}

/** Waits until the page's players have played a whole reel and come back up. */
export async function wholeReel(
  run: PageScript,
  withinMs: number
): Promise<{
  list: PlayerSample[]
  window: NonNullable<ReturnType<typeof reelWindow>>
}> {
  let found: ReturnType<typeof reelWindow> = null
  let list: PlayerSample[] = []
  await eventually(async () => {
    list = await samples(run)
    found = reelWindow(list)
    expect(found, 'a reel played out and the game came back up').not.equals(
      null
    )
  }, withinMs)
  return { list, window: found! }
}

/** The game's placements of one half, from the stack's database. */
export async function placedFor(
  setup: Sponsored,
  inning: number,
  half: 'top' | 'bottom'
): Promise<Array<{ starts_at: string; placed_at: string }>> {
  return (await rows(
    setup,
    "select starts_at, placed_at from game_reel_placements where game_id = $1 and slot = 'half' and inning = $2 and half = $3",
    [setup.gameId, inning, half]
  )) as Array<{ starts_at: string; placed_at: string }>
}

/** Where the game's recordings start, by id. */
export async function startsOf(setup: Sponsored): Promise<Map<string, number>> {
  const found = await rows(
    setup,
    'select id, start_at from videos where game_id = $1 and hidden = false',
    [setup.gameId]
  )
  return new Map(
    found.map(row => [
      String(row.id),
      new Date((row.start_at as string | null) ?? 0).getTime()
    ])
  )
}

/** Used credits of a reel. */
export async function reelUsed(
  setup: Sponsored,
  reelId: string
): Promise<number> {
  const [row] = await rows(
    setup,
    'select used from sponsor_reels where id = $1',
    [reelId]
  )
  expect(row, 'the reel’s row').not.equals(undefined)
  return Number(row.used)
}

/** A recorded reel game: live with a half-inning's reel, then finished. */
export async function recordedReelGame(setup: Sponsored): Promise<{
  videos: string[]
  reel: { startMs: number }
  offsetOf: (videoId: string, wallMs: number) => number
}> {
  await acceptReel(setup)
  const live = await goLive(setup, 60 * 60_000, 180)
  let reel: { startMs: number }
  try {
    // Recorded for half a minute before the half ends, and after the reel.
    await new Promise(resolve => setTimeout(resolve, 30_000))
    const score = await scorer(setup)
    await score.endHalf()
    reel = (await reelsRead(setup, 1, 30_000)).reels[0]
    await new Promise(resolve =>
      setTimeout(
        resolve,
        Math.max(0, reel.startMs + REEL_MS + 20_000 - Date.now())
      )
    )
  } finally {
    await endLive(setup, live)
  }
  const starts = await startsOf(setup)
  return {
    videos: live.videos,
    reel: reel!,
    offsetOf: (videoId, wallMs) => (wallMs - starts.get(videoId)!) / 1000
  }
}
