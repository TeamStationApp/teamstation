import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { ROOT } from '../../../core/manifest'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { readAnswer } from '../../../faults/playlistRecord'
import {
  endLiveStream,
  liveCamera,
  pause,
  until
} from '../../../rigs/media/liveCamera'
import {
  stackApi,
  stackControl,
  type StackMedia,
  stackMedia
} from '../../../rigs/media/stackSpace'
import {
  answerLine,
  describeVerdict,
  joinProblem,
  judgeDeltas,
  readSegments,
  type Reload
} from '../../../rigs/streaming/deltaPlaylist'
import {
  cutScrub,
  deltaKit,
  WEB_SETUP,
  webGrid
} from '../../../rigs/streaming/deltaScenarios'
import { openWorld } from '../../../rigs/streaming/streamingSession'
import {
  runTargeted,
  type TargetedSession
} from '../../../rigs/streaming/targeted'

/**
 * A live game's playlist lists every segment since the start, and a player
 * reloads it every few seconds. A player that asks for a delta update
 * (`_HLS_skip`) gets only the newest two minutes, however old the game is.
 *
 *   contract   the API's answers over ten minutes of a broadcast, whole and
 *              delta, and after its end
 *   web-grid   Chrome on four live cameras: what its reloads got, the
 *              pictures in step 45 s behind, a scrub to the start and back
 *   cut-scrub  the same grid with a camera cut for 45 s, once the cut is
 *              older than a delta lists, and a scrub across it
 */

const REQUEST_EVERY_MS = 10_000
const REQUEST_FOR_MS = 10 * 60_000
/** Requests at once, each on a connection of its own, that every API worker gets some of. */
const FIRST_READS = 12
/** Longer than the requests, so the broadcast outlasts them. */
const BROADCAST_SEC = REQUEST_FOR_MS / 1000 + 120

async function contract(ctx: HarnessContext): Promise<void> {
  const media = stackMedia(stackControl(ctx))
  const api = stackApi(ctx)
  // The world the grid's scenarios seed: a stack takes these scenarios in any order.
  const world = await openWorld({ ctx, cwd: ROOT, synthetic: ['SynthA'] })
  try {
    await contractIn(ctx, api, media, world.ownerToken, world.world.gameId)
  } finally {
    await world.close()
  }
}

async function contractIn(
  ctx: HarnessContext,
  api: string,
  media: StackMedia,
  token: string,
  gameId: string
): Promise<void> {
  const camera = await liveCamera(api, token, gameId, 'Home')
  // The catalogue's angle, sent as it is: ten minutes cost the stack no encode.
  const show = await media.testPatternLive({
    url: camera.url,
    label: 'Home',
    seconds: BROADCAST_SEC
  })
  const lines: string[] = []
  const reloads: Reload[] = []
  const joins: string[] = []
  const wholes: Array<{ listed: number; ended: boolean }> = []
  const playlistUrl = async (): Promise<string | undefined> => {
    const answer = await fetch(`${api}/videos/${camera.videoId}/playback`, {
      headers: { authorization: `Bearer ${token}` }
    })
    return ((await answer.json()) as { url?: string }).url
  }
  /** One request, with its line in the log: neither the stack nor the token in it. */
  const request = async (
    skip: boolean
  ): Promise<{ status: number; text: string }> => {
    const url = new URL((await playlistUrl())!)
    if (skip) url.searchParams.set('_HLS_skip', 'YES')
    const at = Date.now()
    const reply = await fetch(url)
    const text = await reply.text()
    const answer = readAnswer(text)
    lines.push(
      `$ curl "$STACK/api/v1/videos/<video>/hls/index.m3u8?<token>${skip ? '&_HLS_skip=YES' : ''}"`,
      `${new Date(at).toISOString()} ${reply.status} ${answer == null ? 'not a playlist' : answerLine(answer)}`
    )
    if (answer != null && !readSegments(text).ended)
      reloads.push({ at, asked: skip, ...answer })
    return { status: reply.status, text }
  }
  let ended: Array<{ status: number; text: string }>
  try {
    await until(
      'the first segment in the live playlist',
      async () => {
        const url = await playlistUrl()
        if (url == null) return false
        // Straight from the playback answer: this is the video's first read.
        return (await (await fetch(url)).text()).includes('#EXTINF:')
      },
      120_000,
      2000
    )
    // Each API worker answers in full until two minutes after it first read the
    // video, and the requests below may be slow to find them all.
    const first = (await playlistUrl())!
    await Promise.all(
      Array.from(
        { length: FIRST_READS },
        async () => await (await fetch(first)).text()
      )
    )
    const startMs = Date.now()
    for (
      let next = startMs;
      next <= startMs + REQUEST_FOR_MS;
      next += REQUEST_EVERY_MS
    ) {
      await pause(next - Date.now())
      const whole = await request(false)
      const delta = await request(true)
      const { segments, ended: over } = readSegments(whole.text)
      wholes.push({ listed: segments.length, ended: over })
      const problem = joinProblem(whole.text, delta.text)
      if (problem != null) joins.push(`${lines.at(-1)}: ${problem}`)
    }
    await media.broadcastStop(show.id)
    expect(
      await endLiveStream(api, token, gameId, camera),
      'the game’s camera ends'
    ).equals(200)
    await until(
      'the closed playlist',
      async () => {
        const url = await playlistUrl()
        return (
          url != null && readSegments(await (await fetch(url)).text()).ended
        )
      },
      120_000,
      2000
    )
    ended = [await request(false), await request(true)]
  } finally {
    writeFileSync(
      ctx.artifact('playlist-reload-bytes.log'),
      `${lines.join('\n')}\n`
    )
    await media.broadcastStop(show.id).catch(() => undefined)
  }
  // A plain answer lists every segment, so each lists at least what the one before did.
  const listed = wholes.map(one => one.listed)
  expect(
    listed.every((count, at) => at === 0 || count >= listed[at - 1]),
    `the whole playlist only grows: ${listed.join(', ')}`
  ).equals(true)
  expect(listed.at(-1), 'the whole playlist after ten minutes').above(
    listed[0] + 100
  )
  expect(
    reloads.filter(one => !one.asked && one.form !== 'full'),
    'a request that asks for no delta gets none'
  ).deep.equals([])
  const verdict = judgeDeltas(reloads)
  expect(verdict.problem, describeVerdict(verdict)).equals(null)
  expect(joins, 'a delta over the whole playlist gives it back').deep.equals([])
  const [whole, asked] = ended
  expect(asked.text, 'both answers once closed').equals(whole.text)
  expect(readAnswer(whole.text)?.form).equals('full')
  expect(
    readSegments(whole.text).segments.length,
    'the closed playlist lists every segment'
  ).least(listed.at(-1)!)
}

/** A scenario on Chrome's live grid. */
function onGrid(
  steps: (
    session: TargetedSession,
    kit: ReturnType<typeof deltaKit>
  ) => Promise<void>
): (ctx: HarnessContext) => Promise<void> {
  return async ctx => {
    const outcome = await runTargeted(ctx, ROOT, WEB_SETUP, async session => {
      await steps(session, deltaKit(ctx))
    })
    expect(
      outcome.failed,
      `watchers that failed a step: see ${outcome.steps}`
    ).deep.equals([])
  }
}

export default defineHarness({
  id: 'playback/live-origin/delta-playlist',
  title:
    'A reload of a live playlist costs a player the same however old the game is, and the grid stays in step through a cut and a scrub',
  kind: 'e2e',
  covers: [
    'src/server/media/skippablePlaylist.ts',
    'src/server/media/livePlaylists.ts',
    'src/server/media/spacesHls.ts',
    'src/server/routes/media.ts',
    'src/app/player/attachHls.ts',
    'src/app/player/wallMapping.ts'
  ],
  stack: 'isolated',
  fixtures: [],
  exclusive: true,
  surfaces: {
    'web-chromium': {
      devices: [],
      // Chrome plays the grid's HEVC cameras.
      browser: { role: 'browser', needs: ['video'], codecs: ['hevc'] }
    }
  },
  services: ['stream-publisher'],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 20,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    contract,
    'web-grid': onGrid(webGrid),
    'cut-scrub': onGrid(cutScrub)
  }
})
