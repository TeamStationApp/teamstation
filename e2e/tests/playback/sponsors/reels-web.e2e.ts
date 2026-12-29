import { writeFileSync } from 'node:fs'

import { expect } from 'chai'

import { eventually } from '../../../core/readback'
import {
  defineHarness,
  type HarnessContext,
  type WebSession
} from '../../../core/spec'
import { pageClockAhead } from '../../../rigs/pageClock'
import {
  log,
  placedFor,
  recordedReelGame,
  reelUsed,
  slots,
  startsOf,
  wholeReel
} from './reelGame'
import {
  acceptReel,
  clientOf,
  DESKTOP,
  endLive,
  goLive,
  type LiveGame,
  type PlayerSample,
  readSlots,
  REEL_MS,
  reelsRead,
  type reelWindow,
  rows,
  sampleLines,
  samples,
  scorer,
  signedInWeb,
  type Sponsored,
  sponsorWorld,
  startSampling,
  webScript
} from './sponsorGame'

/**
 * A league's sponsor reels on the game's clock (#220), in Chrome: placed at
 * the official start of a game being recorded live whose sponsored team has
 * nine players and nothing scored, and ten seconds after each half-inning
 * ends, an undo inside the first nine seconds dropping the slot. The web
 * player plays the same reel at the same moment on every angle, in its
 * layout's reel space (the card's in the board's place), with the game's
 * sound faded to 20% over a second and back, live and recorded.
 *
 * The game's four cameras are published into the stack's own ingest by its
 * broadcaster (HEVC with sound), all four from one T0, and the reel is the
 * stack's own H.264 take. `reel-slots.log` keeps the reads of the
 * placements and half ends through the stack's `sql` control route, and
 * `reel-audio-web.log` the game's volume read every 100 ms.
 */

/** The Yankees player's session on the web, signed in. */
async function playerOnWeb(
  setup: Sponsored,
  size = DESKTOP
): Promise<WebSession> {
  return await signedInWeb(setup.ctx, setup.world.accounts.yankeesPlayer, size)
}

/** The fades and the reel's length, as the samples have them. */
function expectFades(
  window: NonNullable<ReturnType<typeof reelWindow>>,
  list: PlayerSample[]
): void {
  // Down over the second before the reel, not all at once.
  expect(window.low - window.down, 'the fade down').within(600, 1600)
  expect(window.gone - window.shown, 'the reel’s length').within(
    REEL_MS - 1500,
    REEL_MS + 1500
  )
  // Held at 0.2 through it. The volume follows the picture's clock on the
  // frame it reads, and the reel's element comes and goes on the render
  // after, so a sample in the reel's first or last 300 ms may hold either.
  for (const one of list.filter(
    sample =>
      sample.reel != null &&
      sample.at > window.shown + 300 &&
      sample.at < window.gone - 300
  ))
    expect(one.volume, 'quiet under the reel').at.most(0.21)
  // Back to full within the second after.
  expect(window.up - window.gone, 'the fade up').at.most(1600)
}

/** E7: the pre-game reel on the live card, at the official start. */
async function pregameLive(ctx: HarnessContext): Promise<void> {
  const setup = await sponsorWorld(ctx)
  const reelId = await acceptReel(setup)
  const web = await playerOnWeb(setup)
  let live: LiveGame | undefined
  try {
    const going = await goLive(setup, 20_000, 300)
    live = going
    const { startAt, videos } = going
    await web.m.openLink({
      link: `${ctx.stack.origin}/games/${setup.gameId}?video=${videos[0]}`
    })
    const run = webScript(web)
    await startSampling(run)
    const read = await reelsRead(setup, 1, 120_000)
    const pregame = read.reels[0]
    expect(pregame.reelId).equals(reelId)
    // At the official start, or a second after a stream that began late.
    expect(pregame.startMs).at.least(startAt.getTime())
    expect(pregame.startMs).at.most(startAt.getTime() + 5 * 60_000)
    await slots(setup, 'pre-game placed')
    const { list, window } = await wholeReel(run, 120_000)
    log(
      ctx,
      'reel-audio-web.log',
      `\n## ${ctx.scenarioId}: the live card, the pre-game reel\n` +
        `$ readVolume (video.volume every 100 ms through the page)\n${sampleLines(list, window.down - 2000)}\n`
    )
    expectFades(window, list)
    expect(
      list.filter(one => one.reel != null).some(one => one.board),
      'no board over the reel'
    ).equals(false)
  } finally {
    if (live != null) await endLive(setup, live).catch(() => undefined)
  }
}

/**
 * E8: a half-inning's reel ten seconds after its end, on every angle live;
 * with the scoreboard overlay off, still on the card within a second of its
 * placement; then in the recorded game at the same moment, from the offset
 * when sought into, gone when sought out, paused with the game.
 */
async function halfInning(ctx: HarnessContext): Promise<void> {
  const setup = await sponsorWorld(ctx)
  await acceptReel(setup)
  const web = await playerOnWeb(setup)
  const run = webScript(web)
  // The official start an hour away: no pre-game reel.
  const live = await goLive(setup, 60 * 60_000, 480)
  const videos = live.videos
  let cleared = false
  try {
    const score = await scorer(setup)
    await web.m.openLink({
      link: `${ctx.stack.origin}/games/${setup.gameId}?angles=${videos.join(',')}`
    })
    await eventually(async () => {
      const pictures = await web.web.evaluate(
        () =>
          [...document.querySelectorAll('video')].filter(
            video => video.readyState >= 2
          ).length
      )
      expect(pictures, 'four live pictures').at.least(4)
    }, 90_000)
    await startSampling(run)
    const ended = await score.endHalf()
    const read = await reelsRead(setup, 1, 30_000)
    const reel = read.reels[0]
    // Ten seconds after the post that ended the half.
    expect(reel.startMs - ended).within(8_500, 11_500)
    await slots(setup, 'top of the 1st ended, reel placed')
    const { list, window } = await wholeReel(run, 120_000)
    log(
      ctx,
      'reel-audio-web.log',
      `\n## ${ctx.scenarioId}: the live grid of four, the top of the 1st\n` +
        `$ readVolume (video.volume every 100 ms through the page)\n${sampleLines(list, window.down - 2000)}\n`
    )
    expectFades(window, list)
    await web.m
      .takeScreenshot({ path: ctx.artifact('reel-half-inning-live-web.png') })
      .catch(() => undefined)

    // The overlay off on the node: the card still hears of the next reel.
    await setup.control.sql(
      `insert into system_settings (key, value, updated_by) values ($1, $2, null)
         on conflict (key) do update set value = excluded.value`,
      ['scoreboard.overlayStartDate', JSON.stringify('2999-01-01')]
    )
    cleared = true
    // The servers keep their settings for 30 seconds.
    await new Promise(resolve => setTimeout(resolve, 32_000))
    await web.m.openLink({
      link: `${ctx.stack.origin}/games/${setup.gameId}?video=${videos[0]}`
    })
    await web.m.assertVisible({ id: 'gameVideoZones', timeout: 60_000 })
    expect((await setup.player.gameSponsors(setup.gameId)).reels).length(1)
    await score.endHalf()
    let placedAt = 0
    await eventually(async () => {
      const placed = await placedFor(setup, 1, 'bottom')
      expect(placed, 'the bottom of the 1st placed').length(1)
      placedAt = new Date(placed[0].placed_at).getTime()
    }, 30_000)
    await new Promise(resolve => setTimeout(resolve, 3_000))
    const asked = await web.web.evaluate(() =>
      performance
        .getEntriesByType('resource')
        .filter(entry => /\/games\/[^/]+\/sponsors/.test(entry.name))
        .map(entry => performance.timeOrigin + entry.startTime)
    )
    // The page's times are its machine's and the placement's the database's:
    // both are put on this machine's clock. Each is out by no more than half
    // of a round trip, so the reads just before the placement count too; the
    // card's own first read was seconds earlier.
    const pageAhead = await pageClockAhead(web.web)
    const placedHere =
      placedAt -
      (await pageClockAhead({
        evaluate: async () => {
          const [row] = await rows(setup, 'select clock_timestamp() as at')
          return new Date(String(row.at)).getTime()
        }
      }))
    const after = asked
      .map(at => at - pageAhead)
      .filter(at => at >= placedHere - 250)
    expect(after.length, 'a read after the placement').greaterThan(0)
    expect(Math.min(...after) - placedHere, 'read within a second').at.most(
      1000
    )
    await slots(setup, 'overlay off, bottom of the 1st placed')
  } finally {
    if (cleared)
      await setup.control
        .sql('delete from system_settings where key = $1', [
          'scoreboard.overlayStartDate'
        ])
        .catch(() => undefined)
    await endLive(setup, live).catch(() => undefined)
  }

  // The recorded game: the same reel at the same moment.
  const read = await setup.player.gameSponsors(setup.gameId)
  const reel = read.reels[0]
  const starts = await startsOf(setup)
  const first = videos[0]
  const offsetOf = (wallMs: number): number =>
    (wallMs - starts.get(first)!) / 1000
  // The reel as a viewer sees it: the grid from 15 s before it through its
  // end and the board's return, recorded by maestro-d (best effort: the run
  // goes on without it).
  await web.m.openLink({
    link: `${ctx.stack.origin}/games/${setup.gameId}?angles=${videos.join(',')}&t=${offsetOf(reel.startMs - 15_000).toFixed(1)}`
  })
  const recording = ctx.artifact('reel-half-inning-web.mp4')
  try {
    await web.m.startRecording({ path: recording })
    await new Promise(resolve => setTimeout(resolve, 40_000))
    await web.m.stopRecording({ path: recording })
  } catch (error) {
    log(ctx, 'reel-recording.txt', `no recording: ${String(error)}\n`)
  }
  // Sought into its middle: at the offset, the game at 0.2.
  await web.m.openLink({
    link: `${ctx.stack.origin}/games/${setup.gameId}?angles=${videos.join(',')}&t=${offsetOf(reel.startMs + 5000).toFixed(1)}`
  })
  await startSampling(run)
  let inside: PlayerSample[] = []
  await eventually(async () => {
    inside = (await samples(run)).filter(one => one.reel != null)
    expect(inside.length, 'the reel, sought into').at.least(10)
  }, 60_000)
  // Mid-reel from its first frame drawn, not from its start, and on with
  // the game from there.
  const firstSeen = inside[0]
  expect(firstSeen.reelTime ?? 0, 'from the offset').within(1, REEL_MS / 1000)
  expect(inside.at(-1)!.reelTime ?? 0).greaterThan(firstSeen.reelTime ?? 0)
  expect(inside.at(-1)!.volume, 'quiet').at.most(0.21)
  expect(
    inside.every(one => one.reelMuted === one.muted),
    'the reel muted as the game is'
  ).equals(true)
  // Paused with the game.
  await web.m.pressKey({ key: 'Space' })
  await new Promise(resolve => setTimeout(resolve, 1500))
  const paused = (await samples(run)).at(-1)!
  if (paused.reel != null)
    expect(paused.reelPaused, 'paused with the game').equals(true)
  await web.m.pressKey({ key: 'Space' })
  // Sought out: gone, and the game back up within a second.
  await web.m.openLink({
    link: `${ctx.stack.origin}/games/${setup.gameId}?angles=${videos.join(',')}&t=${offsetOf(reel.startMs + REEL_MS + 20_000).toFixed(1)}`
  })
  await startSampling(run)
  await new Promise(resolve => setTimeout(resolve, 4000))
  const outside = await samples(run)
  expect(
    outside.some(one => one.reel != null),
    'no reel'
  ).equals(false)
  expect(outside.at(-1)!.volume).equals(1)
  log(
    ctx,
    'reel-audio-web.log',
    `\n## ${ctx.scenarioId}: the recorded grid, sought into the reel, paused, and sought out\n${sampleLines(inside, inside[0].at)}\n${sampleLines(outside, inside[0].at)}\n`
  )
}

/** E8: an undo posted 5 s after an end places nothing and uses no credit. */
async function undoInsideWindow(ctx: HarnessContext): Promise<void> {
  const setup = await sponsorWorld(ctx)
  const reelId = await acceptReel(setup)
  const live = await goLive(setup, 60 * 60_000, 180)
  try {
    const score = await scorer(setup)
    const ended = await score.endHalf()
    await eventually(async () => {
      const ends = await rows(
        setup,
        'select state from game_half_ends where game_id = $1',
        [setup.gameId]
      )
      expect(ends.map(row => row.state)).deep.equals(['waiting'])
    }, 5_000)
    await slots(setup, 'top of the 1st ended, waiting')
    await new Promise(resolve =>
      setTimeout(resolve, Math.max(0, ended + 5_000 - Date.now()))
    )
    await score.undoBatter()
    await new Promise(resolve => setTimeout(resolve, 15_000))
    expect(await placedFor(setup, 1, 'top')).deep.equals([])
    expect(await reelUsed(setup, reelId), 'no credit used').equals(0)
    expect((await setup.player.gameSponsors(setup.gameId)).reels).deep.equals(
      []
    )
    await slots(setup, 'undone at 5 s: nothing placed')
  } finally {
    await endLive(setup, live).catch(() => undefined)
  }
}

/**
 * E7, two tracks (intake answer 4): the interleague Dodgers @ Yankees going
 * live at its official start gets a pre-game reel from each team's league at
 * the same moment, one credit of each, and each team's player reads their
 * own league's track.
 */
async function twoTracks(ctx: HarnessContext): Promise<void> {
  const al = await sponsorWorld(ctx)
  const gameId = al.world.ids.dodgersAtYankees
  const nl: Sponsored = {
    ...al,
    league: al.world.ids.nationalLeague,
    admin: await clientOf(al.api, al.world.accounts.nlAdmin),
    player: await clientOf(al.api, al.world.accounts.dodgersPlayer),
    gameId
  }
  const game: Sponsored = { ...al, gameId }
  const reels = {
    [al.league]: await acceptReel(al),
    [nl.league]: await acceptReel(nl)
  }
  const live = await goLive(game, 20_000, 300)
  try {
    let placed: Array<{
      league_id: string
      reel_id: string | null
      starts_at: string
    }> = []
    await eventually(async () => {
      placed = (await rows(
        game,
        "select league_id, reel_id, starts_at from game_reel_placements where game_id = $1 and slot = 'pregame' order by league_id",
        [gameId]
      )) as typeof placed
      expect(placed, 'a pre-game reel from each league').length(2)
    }, 120_000)
    const tracks = Object.fromEntries(
      placed.map(row => [row.league_id, row.reel_id])
    )
    expect(tracks).deep.equals(reels)
    // The same moment for both: the official start, or just after a late
    // stream.
    const at = placed.map(row => new Date(row.starts_at).getTime())
    expect(at[0]).equals(at[1])
    expect(at[0]).at.least(live.startAt.getTime())
    for (const setup of [game, nl])
      await readSlots(
        setup,
        `${ctx.scenarioId}: Dodgers @ Yankees live, ${setup.league === nl.league ? 'National' : 'American'} League`
      )
    for (const setup of [al, nl]) {
      const read = await setup.player.gameSponsors(gameId)
      expect(read.leagueId, 'the player’s own league').equals(setup.league)
      expect(read.reels.map(reel => reel.reelId)).deep.equals([
        reels[setup.league]
      ])
    }
    for (const reelId of Object.values(reels))
      expect(await reelUsed(game, reelId), 'one credit of each league').equals(
        1
      )
  } finally {
    await endLive(game, live).catch(() => undefined)
  }
}

/** The reel's rect and the board's, and the tiles', in the page. */
async function placed(web: WebSession): Promise<{
  reel: number[] | null
  board: boolean
  tiles: number[][]
}> {
  return await web.web.evaluate(() => {
    const holder = document.querySelector<HTMLElement>(
      '[data-testid="sponsor-reel"]'
    )
    const rect = (element: Element): number[] => {
      const box = element.getBoundingClientRect()
      return [box.left, box.top, box.width, box.height]
    }
    return {
      reel: holder == null ? null : rect(holder),
      board:
        document.querySelector('[data-testid="scoreboard-overlay"]') != null,
      tiles: [...document.querySelectorAll('[role="img"]')]
        .filter(tile => tile.querySelector('video') != null)
        .map(rect)
    }
  })
}

/**
 * E9 on the web: the recorded reel game sought into its half-inning reel
 * in each layout sideways and on the card: the reel in the layout's space,
 * 16:9 and at most a third of the screen, the board hidden only where the
 * reel takes its place.
 */
async function layouts(ctx: HarnessContext): Promise<void> {
  const setup = await sponsorWorld(ctx)
  const game = await recordedReelGame(setup)
  const web = await playerOnWeb(setup)
  const at = (videoId: string): string =>
    game.offsetOf(videoId, game.reel.startMs + 2000).toFixed(1)
  const report: string[] = []
  const views: Array<{ name: string; link: string; count: number }> = [
    {
      name: 'card',
      link: `/games/${setup.gameId}?video=${game.videos[0]}&t=${at(game.videos[0])}`,
      count: 0
    },
    ...[1, 2, 3, 4].map(count => ({
      name: `landscape${count}`,
      link: `/games/${setup.gameId}?angles=${game.videos.slice(0, count).join(',')}&t=${at(game.videos[0])}`,
      count
    }))
  ]
  for (const view of views) {
    await web.m.openLink({ link: `${ctx.stack.origin}${view.link}` })
    let shown: Awaited<ReturnType<typeof placed>> | undefined
    await eventually(async () => {
      shown = await placed(web)
      expect(shown.reel, `the reel in ${view.name}`).not.equals(null)
    }, 60_000)
    const [x, y, w, h] = shown!.reel!
    expect(w / h, 'the reel’s shape').closeTo(16 / 9, 0.02)
    expect(w, 'at most a third of the width').at.most(DESKTOP.width / 3 + 1)
    const tiles = shown!.tiles
    if (view.count === 2) {
      // Under the right-hand angle, the board and the box still shown.
      const right = tiles.reduce((a, b) => (b[0] > a[0] ? b : a))
      expect(y).at.least(right[1] + right[3] - 1)
      expect(x).at.least(right[0] - 1)
      expect(shown!.board, 'the board stays').equals(true)
    } else if (view.count === 3) {
      expect(x + w).at.most(DESKTOP.width / 2 + 1)
      expect(y + h).at.most(DESKTOP.height / 2 + 1)
      expect(shown!.board, 'the board hidden').equals(false)
    } else if (view.count === 4) {
      const corner = tiles.reduce((a, b) => (b[0] + b[1] < a[0] + a[1] ? b : a))
      expect(x).at.least(corner[0] - 1)
      expect(y).at.least(corner[1] - 1)
      expect(x + w).at.most(corner[0] + corner[2] + 1)
      expect(shown!.board, 'the board hidden').equals(false)
    } else {
      expect(shown!.board, 'the board hidden').equals(false)
    }
    report.push(
      `${view.name}: reel ${[x, y, w, h].map(n => n.toFixed(1)).join(' ')} board ${String(shown!.board)}`
    )
    await web.m.takeScreenshot({
      path: ctx.artifact(`reel-${view.name}-web-after.png`)
    })
  }
  // The card's board is back after the reel.
  await web.m.openLink({
    link: `${ctx.stack.origin}/games/${setup.gameId}?video=${game.videos[0]}&t=${game.offsetOf(game.videos[0], game.reel.startMs + REEL_MS + 3000).toFixed(1)}`
  })
  await web.m.assertVisible({ id: 'scoreboard-overlay', timeout: 60_000 })
  expect((await placed(web)).reel).equals(null)
  writeFileSync(ctx.artifact('reel-layouts-web.txt'), `${report.join('\n')}\n`)
}

export default defineHarness({
  id: 'playback/sponsors/reels-web',
  title:
    "A league's sponsor reels are placed before games and after half-innings, and the web player plays them in its layout's reel space with the game at 20%",
  kind: 'e2e',
  covers: [
    'src/server/sponsors/reels.ts',
    'src/server/sponsors/sweeps.ts',
    'src/common/sponsors/halves.ts',
    'src/app/player/sponsors/**',
    'src/app/player/multiCam/playerLayout.ts',
    'src/app/player/PlayerSurface.tsx',
    'src/app/player/MultiCamView.tsx'
  ],
  stack: 'isolated',
  fixtures: ['sponsors'],
  exclusive: false,
  surfaces: {
    'web-chromium': {
      devices: [],
      // The stack's live cameras, and their recordings, are HEVC.
      browser: { role: 'browser', needs: ['video'], codecs: ['hevc'] }
    }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  sendsNoMail: true,
  // The stack's broadcaster encodes the four cameras before they publish.
  minutes: 40,
  guards: [],
  faults: ['blank-screen', 'hidden-element'],
  manual: false,
  scenarios: {
    'pregame-live': pregameLive,
    'two-tracks': twoTracks,
    'half-inning': halfInning,
    'undo-inside-window': undoInsideWindow,
    layouts
  }
})
