import { expect } from 'chai'

import type { GameRecap, RecapDocument } from '../../../src/common/gameRecap'
import type { FixtureManifest } from '../../core/fixtures'
import type { HarnessContext } from '../../core/spec'
import { api, sql } from '../eventWeb'
import { stackControl, stackMedia } from '../media/stackSpace'
import { recapModel } from './recapApp'

/**
 * A `recap-game` game made ready to play its sentences: filmed by a stand-in
 * with a clock burned into its picture, and told in an article long enough to
 * scroll, whose every link is a paragraph of its own, so a phone's
 * accessibility tree names it.
 */

/** How the pictures are made, and what reads their clock. */
export type ClipMedia =
  /** An hour of 640x360 H.264, which every browser plays. */
  | 'recording'
  /** The 1080p60 HEVC test pattern, whose large counter a screenshot is read by. */
  | 'test-pattern'

/** A sentence that opens a clip. */
export interface LinkedSentence {
  text: string
  play: number
  start: number
  end: number
}

export interface ClipGame {
  id: string
  videoId: string
  document: RecapDocument
  /** In the order they are read. */
  links: LinkedSentence[]
  /** Sentences that are never links: of several plays, and of one on no video. */
  plain: string[]
}

/** How many plays are told: those with the shortest clips, shortest first. */
const LINKS = 9

async function recapOf(
  ctx: HarnessContext,
  world: FixtureManifest,
  gameId: string
): Promise<GameRecap> {
  const { status, body } = await api(
    ctx,
    world.accounts.scorer,
    'GET',
    `/games/${gameId}/recap`
  )
  expect(status, JSON.stringify(body)).equals(200)
  return body as GameRecap
}

/** A paragraph of statistics, to read past. */
const filler = (at: number): string =>
  `Between those plays both teams kept working the count, and part ${at + 1} of this story is only here to be scrolled past. The infield stayed busy, the dugouts stayed loud, and nobody in the stands was in a hurry to leave.`

/** The article the scenarios read: each link its own paragraph. */
function articleOf(
  dateLine: string,
  links: LinkedSentence[],
  unfilmed: number
): { document: RecapDocument; plain: string[] } {
  const several = `The bats answered twice, on plays ${links[0].play} and ${links[1].play} together.`
  const early = `Play ${unfilmed} came before the cameras were set up.`
  const document: RecapDocument = {
    headline: 'Foxes and Herons Trade Big Innings',
    dateLine,
    paragraphs: [
      [
        {
          text: several,
          kind: 'summary',
          plays: [links[0].play, links[1].play]
        },
        { text: early, kind: 'play', plays: [unfilmed] }
      ],
      ...links.flatMap(({ text, play }, at): RecapDocument['paragraphs'] => [
        [{ text, kind: 'play', plays: [play] }],
        ...(at === links.length - 1
          ? []
          : [[{ text: filler(at), kind: 'totals' as const, plays: [] }]])
      ])
    ]
  }
  return { document, plain: [several, early] }
}

/**
 * Films the world's `game` from `filmStart` in place of the videos its rows
 * only name, and writes its article. `live` leaves the recording as a camera
 * still filming: its sentences are plain until `setVideoStatus` says ready.
 */
export async function clipGame(
  ctx: HarnessContext,
  world: FixtureManifest,
  options: { game?: 'final' | 'filming'; media: ClipMedia; live?: boolean }
): Promise<ClipGame> {
  // The world's own recaps are written first, or one could replace this.
  await recapModel(ctx, world)
  const id = world.ids[options.game ?? 'final']
  await sql(ctx, 'delete from videos where game_id = $1', [id])
  const media = stackMedia(stackControl(ctx))
  const film = {
    gameId: id,
    title: 'Home plate',
    startAt: world.ids.filmStart
  }
  const { videoId } =
    options.media === 'recording'
      ? await media.recording({ ...film, seconds: 3600 })
      : await media.testPattern({ ...film, label: 'Primary' })

  const { clips, document: written } = await recapOf(ctx, world, id)
  const filmed = Object.entries(clips)
    .map(([play, clip]) => ({ play: Number(play), ...clip }))
    .filter(({ start }) => start > 5)
    .sort((a, b) => {
      const longer = a.end - a.start - (b.end - b.start)
      return longer === 0 ? a.play - b.play : longer
    })
    .slice(0, LINKS)
  expect(filmed, 'plays on video').length(LINKS)
  const links = filmed.map(({ play, start, end }) => ({
    text: `Watch play ${play} of the game right here.`,
    play,
    start,
    end
  }))
  const unfilmed = 0
  expect(clips[String(unfilmed)], 'a play on no video').equals(undefined)
  const { document, plain } = articleOf(written!.dateLine, links, unfilmed)
  const kept = await sql(
    ctx,
    'update game_recaps set document = $2 where game_id = $1 returning game_id',
    [id, JSON.stringify(document)]
  )
  expect(kept, 'the stored recap').length(1)
  if (options.live === true)
    await sql(ctx, "update videos set status = 'live' where id = $1", [videoId])
  return { id, videoId, document, links, plain }
}
