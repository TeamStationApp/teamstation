import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect } from 'chai'
import { PNG } from 'pngjs'

import {
  NO_OVERRIDES,
  SCOREBOARD_BOARD_SIZE
} from '../../../../src/common/scoreboard'
import type { MasonPage } from '../../../core/masonPage'
import { sentAmong } from '../../../core/networkLog'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { expression, waitForCss } from '../../../core/webReads'
import { stackSql } from '../../../rigs/coach/coachApp'
import { override, publish } from '../../../rigs/scoreboardPublish'
import {
  boardKey,
  controlOf,
  publishAt,
  seedBoards,
  sleep,
  until
} from '../scoreboard-server/boardSockets'
import {
  anonymousSession,
  boardShows,
  drawn,
  notFoundShown,
  onGrounds,
  openPath,
  shot
} from './boardPage'
import { alphaFromGrounds, overGround, topLeft } from './pageAlpha'

/**
 * The scoreboard pages in a Mason browser against the stack (the old
 * E6 to E8): the transparent sample, a live board drawing what is published
 * within a second, a closed board's branded 404 and its quiet form, and the
 * sizes TS Director measures. Nothing here plays video or draws 3D, so any
 * of the mesh's browsers serves. Each page is opened by Mason and read
 * through it; the page is only read.
 */

const FIXTURES = join(__dirname, '../../../../src/app/scoreboard/fixtures')
const MEASURE_SCRIPT = join(
  __dirname,
  '../../../../mobile/apps/tsDirector/Packages/DirectorUI/Sources/DirectorUI/WebOverlayController.swift'
)

/** The computed backgrounds of the page's `html`, `body` and `#root`. */
async function backgroundsOf(web: MasonPage): Promise<string[]> {
  return await web.evaluate(() =>
    [
      document.documentElement,
      document.body,
      document.getElementById('root')
    ].map(node => (node == null ? '' : getComputedStyle(node).backgroundColor))
  )
}

const CLEAR = 'rgba(0, 0, 0, 0)'

/**
 * How many pixels differ between the two PNGs of any pair, all of one size,
 * outside `skip`'s boxes. Each pair is one picture and one capture over the
 * same ground, so a difference in alpha shows on one of them as one in colour
 * does. Two levels of a channel are let through: an alpha a few levels out of
 * 255 is too.
 */
function pixelsDiffering(
  pairs: Array<[Uint8Array, Uint8Array]>,
  /** Boxes, [x, y, width, height], whose pixels are not compared. */
  skip: number[][] = []
): number {
  const read = pairs.map(pair =>
    pair.map(png => PNG.sync.read(Buffer.from(png)))
  )
  const [first] = read[0]
  if (
    read.flat().some(png => png.data.length !== first.data.length) ||
    read.flat().some(png => png.width !== first.width)
  )
    return Infinity
  const skipped = (i: number): boolean => {
    const x = (i / 4) % first.width
    const y = Math.floor(i / 4 / first.width)
    return skip.some(
      ([left, top, width, height]) =>
        x >= left && x < left + width && y >= top && y < top + height
    )
  }
  let count = 0
  for (let i = 0; i < first.data.length; i += 4) {
    if (
      !skipped(i) &&
      // A few pixels of team-bar width change the gradient's rounded colour
      // channels by one or two levels.
      read.some(([one, two]) =>
        [i, i + 1, i + 2].some(at => Math.abs(one.data[at] - two.data[at]) > 2)
      )
    )
      count++
  }
  return count
}

/**
 * Where the board's face and each of its texts sit, to 1/100 px: the face
 * is the largest box in the board's background colour.
 */
interface Layout {
  face: number[]
  parts: Record<string, number[]>
}
async function layoutOf(page: MasonPage): Promise<Layout> {
  await page.evaluate(async () => {
    await document.fonts.ready
  })
  await until(
    'the board drawn',
    async () =>
      await page.evaluate(() =>
        String(document.body.textContent).includes('VISITORS')
      )
  )
  await sleep(300)
  return await page.evaluate(() => {
    const round = (rect: DOMRect): number[] =>
      [rect.left, rect.top, rect.width, rect.height].map(
        value => Math.round(value * 100) / 100
      )
    const root = document.getElementById('root')
    if (root === null) return { face: [], parts: {} }
    const all = Array.from(root.querySelectorAll<HTMLElement>('*'))
    const faces = all
      .filter(
        node => getComputedStyle(node).backgroundColor === 'rgb(45, 45, 45)'
      )
      .map(node => node.getBoundingClientRect())
      .sort((a, b) => b.width * b.height - a.width * a.height)
    const parts: Record<string, number[]> = {}
    for (const node of all) {
      const text = String(node.textContent)
      if (node.children.length === 0 && text.trim() !== '') {
        const key = parts[text] === undefined ? text : `${text} (2)`
        parts[key] = round(node.getBoundingClientRect())
      }
    }
    return { face: faces.length === 0 ? [] : round(faces[0]), parts }
  })
}

/** Director's measuring script, as the Swift file has it, as one expression. */
function contentSizeScript(): string {
  const swift = readFileSync(MEASURE_SCRIPT, 'utf8')
  const match = /contentSizeScript = """\n([\s\S]*?)\n\s*"""/.exec(swift)
  if (match == null) throw new Error('contentSizeScript not found')
  return match[1].trim().replace(/;$/, '')
}

/** E6: the sample is transparent, reserves its numeric columns, and asks for no session. */
async function sampleBoard(ctx: HarnessContext): Promise<void> {
  const session = await anonymousSession(
    ctx,
    { width: 1280, height: 720 },
    true
  )
  const since = await session.network.mark()
  const page = await openPath(ctx, session, '/scoreboard-sample')
  await session.network.settled({ idleMs: 500 })
  const board = await boardShows(page, 'the sample', one => one.drawn)
  expect(board).deep.include({
    away: 'VISITORS',
    awayScore: '2',
    home: 'PIONEERS',
    homeScore: '3',
    count: '2-1',
    outs: 1
  })
  expect(await backgroundsOf(page)).deep.equals([CLEAR, CLEAR, CLEAR])
  const alpha = alphaFromGrounds(await onGrounds(session))
  expect(alpha.values[600 * alpha.width + 1000], 'alpha at (1000, 600)').equals(
    0
  )
  const box = await page.evaluate(() => {
    const board = document.querySelector('[data-scoreboard="board"]')
    if (board === null) return []
    const rect = board.getBoundingClientRect()
    return [rect.left, rect.top, rect.width, rect.height]
  })
  expect(box.slice(0, 2)).deep.equals([0, 0])
  expect(box[2]).closeTo(701, 2)
  expect(box[3]).equals(SCOREBOARD_BOARD_SIZE.height)
  const asked = await sentAmong(
    session.network,
    { url: '/auth/me' },
    '/scoreboard-sample',
    { since }
  )
  expect(asked.map(({ path }) => path)).deep.equals([])
  await shot(ctx, session, 'sample')

  // 1.0's component, recorded from 1.0's `Scoreboard.tsx` (at 25f9496e) with
  // the same state in the same browser, in the 1920 × 1080 window B was
  // measured in (1.0's sizes grow with the window; the port's do not).
  const wide = await anonymousSession(ctx, { width: 1920, height: 1080 })
  const ported = await openPath(ctx, wide, '/scoreboard-sample')
  await boardShows(ported, 'the sample', one => one.drawn)
  const v1Layout: Layout = JSON.parse(
    readFileSync(join(FIXTURES, 'scoreboardV1Layout.json'), 'utf8')
  )
  const portedLayout = await layoutOf(ported)
  // The board draws in Inter, which the app ships, where 1.0 drew in a
  // Helvetica Neue that fell back to Arial (2770e3861): each part is where
  // 1.0 put it, give or take its letters' widths across, and a pixel down.
  expect(Object.keys(portedLayout.parts), 'the parts 1.0 drew').deep.equals(
    Object.keys(v1Layout.parts)
  )
  for (const [name, drawnBox, v1] of [
    ['face', portedLayout.face, v1Layout.face],
    ...Object.keys(v1Layout.parts).map(key => [
      key,
      portedLayout.parts[key],
      v1Layout.parts[key]
    ])
  ] as Array<[string, number[], number[]]>) {
    const [x, y, width, height] = drawnBox
    const [x1, y1, width1, height1] = v1
    if (['A. RIVERA', 'J. WILSON', 'VISITORS', 'PIONEERS'].includes(name))
      expect(Math.abs(x - x1), `${name} across`).lessThan(7)
    if (['VISITORS', 'PIONEERS'].includes(name))
      expect(Math.abs(width - width1), `${name} wide`).lessThan(7)
    expect(Math.abs(y - y1), `${name} down`).lessThan(1.5)
    expect(Math.abs(height - height1), `${name} high`).lessThan(1.5)
  }
  expect(Math.ceil(v1Layout.face[2])).equals(SCOREBOARD_BOARD_SIZE.width)
  expect(Math.ceil(v1Layout.face[3])).equals(SCOREBOARD_BOARD_SIZE.height)
  const clip = SCOREBOARD_BOARD_SIZE
  const v1Png = readFileSync(join(FIXTURES, 'scoreboardV1.png'))
  const { black, white } = await onGrounds(wide)
  writeFileSync(ctx.artifact('sample-ported.png'), topLeft(white, clip))
  // Every pixel but the letters: each part's box, where 1.0 put it and where
  // it is now, and a pixel round.
  const letters = Object.keys(v1Layout.parts).map(key => {
    const [x, y, width, height] = portedLayout.parts[key]
    const [x1, y1, width1, height1] = v1Layout.parts[key]
    const left = Math.floor(Math.min(x, x1)) - 1
    const top = Math.floor(Math.min(y, y1)) - 1
    return [
      left,
      top,
      Math.ceil(Math.max(x + width, x1 + width1)) + 1 - left,
      Math.ceil(Math.max(y + height, y1 + height1)) + 1 - top
    ]
  })
  // The wider numeric columns move the right-hand artwork. Keep comparing
  // the original team bars and the left edge of the board pixel by pixel.
  letters.push([185, 0, clip.width - 185, clip.height])
  const differing = pixelsDiffering(
    [
      [overGround(v1Png, 0), topLeft(black, clip)],
      [overGround(v1Png, 255), topLeft(white, clip)]
    ],
    letters
  )
  // Antialiasing on the turned bases and round dots differs from one drawing
  // of 1.0 to the next by about 200 pixels; layout does not.
  expect(differing, 'pixels differing in the original team-bar area').lessThan(
    (185 * clip.height) / 100
  )
}

/** E7.1: a live board draws the seeded names and 0–0 before anything is published. */
async function liveFirstState(ctx: HarnessContext): Promise<void> {
  const boards = await seedBoards(ctx)
  const session = await anonymousSession(ctx)
  const page = await openPath(
    ctx,
    session,
    `/scoreboard/${boards.games['+1h']}`
  )
  const board = await boardShows(page, 'the first state', one => one.drawn)
  expect(board).deep.include({
    away: boards.awayTeam,
    home: boards.homeTeam,
    awayScore: '0',
    homeScore: '0',
    count: '0-0',
    outs: 0
  })
}

/** E7.2: a published partial reaches the page within 1 s. */
async function publishReachesPage(ctx: HarnessContext): Promise<void> {
  const boards = await seedBoards(ctx)
  const gameId = boards.games['+1h']
  const session = await anonymousSession(ctx)
  const page = await openPath(ctx, session, `/scoreboard/${gameId}`)
  await boardShows(page, 'the first state', one => one.drawn)
  const asked = Date.now()
  await page.url()
  const answer = Date.now() - asked
  // The page watches its own board, every frame, from before the publish:
  // the time then holds one answer of Mason's, and no poll's round trips.
  const watch = page.evaluate(async (withinMs: number) => {
    const until = Date.now() + withinMs
    const lit = (name: string): string =>
      Array.from(
        document.querySelectorAll<HTMLElement>(`[data-scoreboard="${name}"]`)
      )
        .map(node => node.dataset.lit === 'true')
        .join()
    while (Date.now() < until) {
      const count = document.querySelector('[data-scoreboard="count"]')
      if (
        count !== null &&
        count.textContent === '3-2' &&
        lit('out').split('true').length - 1 === 2 &&
        [lit('base1'), lit('base2'), lit('base3')].join() === 'true,false,true'
      )
        return true
      await new Promise(resolve => requestAnimationFrame(resolve))
    }
    return false
  }, 10_000)
  // Awaited below; a publish that fails first is the error to report.
  watch.catch(() => undefined)
  const published = await publishAt(ctx, gameId, boards.runner, {
    balls: 3,
    strikes: 2,
    outs: 2,
    base1: true,
    base3: true
  })
  const shown = await watch
  const took = Date.now() - published.sentAt
  published.done()
  console.log(
    `shown ${took} ms after the publish; one read of the page answers in ${answer} ms`
  )
  expect(shown, '3-2, two outs, first and third').equals(true)
  expect(took, `shown ${took} ms after the publish`).lessThan(1000)
  expect(await drawn(page)).deep.include({
    count: '3-2',
    outs: 2,
    bases: [true, false, true]
  })
  await shot(ctx, session, 'live')
}

/** The board keeps its width through radar packets, score changes and both wipes. */
async function keepsWidth(ctx: HarnessContext): Promise<void> {
  const boards = await seedBoards(ctx)
  const id = boards.games['-10m']
  const session = await anonymousSession(ctx)
  const page = await openPath(ctx, session, `/scoreboard/${id}`)
  const send = async (fields: Record<string, unknown>): Promise<void> => {
    const packet = await publishAt(ctx, id, boards.runner, fields)
    packet.done()
  }
  const part = (name: string): string => `[data-scoreboard="${name}"]`
  const width = async (): Promise<number> =>
    await page.evaluate((css: string) => {
      const node = document.querySelector(css)
      if (node === null) throw new Error(`no ${css} on the page`)
      return node.getBoundingClientRect().width
    }, part('board'))
  const text = async (name: string): Promise<string | null> =>
    await page.evaluate((css: string) => {
      const node = document.querySelector(css)
      if (node === null) throw new Error(`no ${css} on the page`)
      return node.textContent
    }, part(name))
  await boardShows(page, 'live board', board => board.drawn)
  await page.evaluate(async () => {
    await document.fonts.ready
  })
  const baseline = await width()
  for (const [n, speed] of [9, 44, 88, 100, 0].entries()) {
    await send({
      pitchSpeed: speed,
      inning: n === 0 ? 9 : 10,
      homeScore: n === 0 ? 9 : 10,
      batterName: n === 4 ? '' : 'B'.repeat(128),
      pitcherName: n === 4 ? '' : 'P'.repeat(128)
    })
    await until(
      `pitch ${speed}`,
      async () => (await text('pitchSpeed')) === `${speed}MPH`
    )
    expect(await width(), `pitch ${speed}`).equals(baseline)
  }
  await send({
    batterName: 'Batter',
    batterNumHits: 1,
    batterAtBats: 2,
    exitVelocity: 55
  })
  await waitForCss(session, part('exitSpeed'))
  expect(await text('exitSpeed')).equals('Exit: 55 MPH')
  expect(await width()).equals(baseline)
  await send({ batterNumHits: 2, batterAtBats: 3 })
  await waitForCss(session, part('exitSpeed'), { hidden: true, timeout: 8000 })
  expect(await text('batterLine')).equals('2-3')
  expect(await width()).equals(baseline)
}

/** E7.3: a closed board shows the branded 404. */
async function closedBoard(ctx: HarnessContext): Promise<void> {
  const boards = await seedBoards(ctx)
  const session = await anonymousSession(ctx)
  const page = await openPath(
    ctx,
    session,
    `/scoreboard/${boards.games['-4h']}`
  )
  await until('the branded 404', async () => await notFoundShown(page))
  await shot(ctx, session, 'notFound')
}

/** E7.4: a quiet closed board paints nothing at all. */
async function quietClosedBoard(ctx: HarnessContext): Promise<void> {
  const boards = await seedBoards(ctx)
  const session = await anonymousSession(ctx)
  const page = await openPath(
    ctx,
    session,
    `/scoreboard/${boards.games['-4h']}?quiet=1`
  )
  await sleep(1500)
  expect(await notFoundShown(page)).equals(false)
  expect(await backgroundsOf(page)).deep.equals([CLEAR, CLEAR, CLEAR])
  const { values } = alphaFromGrounds(await onGrounds(session))
  const highest = values.reduce((max, alpha) => Math.max(max, alpha), 0)
  console.log(`the highest alpha of ${values.length} pixels is ${highest}`)
  expect(highest, 'the highest alpha on the page').equals(0)
}

/**
 * E7.5: an open board switches to the branded 404 at its 60 s check once the
 * board closes. A board closes once its key is gone from the store and its
 * game started over 2 h ago. The stack's control reads its Valkey but
 * deletes nothing, so the key is made to go by the store's own rule: a write
 * sets it to expire 72 h after the game's start at the latest. A first
 * publish writes the key (an opened board draws the game's own state and
 * writes none); with the start then moved to 45 s short of 72 h ago, a second
 * publish leaves the key under a minute, and the game is long past its 2 h.
 */
async function closesWhileOpen(ctx: HarnessContext): Promise<void> {
  const control = controlOf(ctx, 'reads the board key in its Valkey')
  const boards = await seedBoards(ctx)
  const gameId = boards.games['+1h']
  const session = await anonymousSession(ctx)
  const page = await openPath(ctx, session, `/scoreboard/${gameId}`)
  await boardShows(page, 'the first state', one => one.drawn)
  const key = await boardKey(ctx, gameId)
  const first = await publish(ctx.stack.origin, gameId, boards.runner, {
    balls: 1
  })
  expect(
    first.delivered,
    `the first publish lands: ${JSON.stringify(first)}`
  ).equals(true)
  expect((await control.valkey(key)).type, `${key} is the board's hash`).equals(
    'hash'
  )
  await stackSql(
    ctx,
    `update games set start_at = now() - interval '72 hours' + interval '45 seconds' where id = $1`,
    [gameId]
  )
  const written = await publish(ctx.stack.origin, gameId, boards.runner, {
    balls: 2
  })
  expect(
    written.delivered,
    `the publish after the start moved lands: ${JSON.stringify(written)}`
  ).equals(true)
  const set = await control.valkey(key)
  expect(set.type, `${key} is the board's hash`).equals('hash')
  expect(set.pttl, `${key} now expires within a minute`).within(1, 60_000)
  await until(
    `${key} to expire`,
    async () => (await control.valkey(key)).pttl === -2,
    90_000,
    1000
  )
  const since = Date.now()
  await until(
    'the open page to switch to the 404',
    async () => await notFoundShown(page),
    75_000,
    250
  )
  console.log(
    `switched ${Math.round((Date.now() - since) / 1000)} s after the key expired`
  )
}

/** E8: Director measures the sample, a long-named live board and a quiet closed page. */
async function directorMeasures(ctx: HarnessContext): Promise<void> {
  const boards = await seedBoards(ctx)
  const gameId = boards.games['-10m']
  const long = 'L'.repeat(40)
  const set = await override(ctx.stack.origin, gameId, boards.runner, {
    ...NO_OVERRIDES,
    overrideTeamEnabled: true,
    overrideTeam: { homeTeam: long, awayTeam: long }
  })
  expect(
    set.replies.some(reply => 'error' in (reply as object)),
    JSON.stringify(set)
  ).equals(false)
  // A batter and a pitcher, as the sample has, so the board draws all its
  // rows whatever has been scored on this game before.
  const named = await publishAt(ctx, gameId, boards.runner, {
    batterName: 'A. RIVERA',
    pitcherName: 'J. WILSON'
  })
  named.done()
  const pages: Array<{
    name: string
    path: string
    ready: (p: MasonPage) => Promise<unknown>
  }> = [
    {
      name: 'sample',
      path: '/scoreboard-sample',
      ready: async p => await boardShows(p, 'the sample', one => one.drawn)
    },
    {
      name: 'live, 40-character names',
      path: `/scoreboard/${gameId}`,
      ready: async p =>
        await boardShows(p, 'the long names', one => one.home === long)
    },
    {
      name: 'quiet closed',
      path: `/scoreboard/${boards.games['-4h']}?quiet=1`,
      ready: async () => {
        await sleep(1500)
      }
    }
  ]
  // Where Director lays a page out to measure it: Output's width, at least
  // 2160 high (`measureContent`, WebOverlayController.swift).
  const viewport = { width: 1920, height: 2160 }
  for (const one of pages) {
    const session = await anonymousSession(ctx, viewport)
    const page = await openPath(ctx, session, one.path)
    await one.ready(page)
    await page.evaluate(async () => {
      await document.fonts.ready
    })
    await sleep(100)
    const size = await expression<number[]>(session, contentSizeScript())
    if (one.name.startsWith('live, 40')) {
      // The longer team name carries the board past B. The height stays.
      expect(size[0], one.name).to.be.greaterThan(SCOREBOARD_BOARD_SIZE.width)
      expect(size[1], one.name).equals(SCOREBOARD_BOARD_SIZE.height)
      const boxes = await page.evaluate(() => {
        const box = (name: string): number[] => {
          const node = document.querySelector(`[data-scoreboard="${name}"]`)
          // Page code: Sucrase's helpers are not there, so no `?.`.
          const team = node == null ? null : node.parentElement
          if (node == null || team == null) return []
          const rect = team.getBoundingClientRect()
          const text = node.getBoundingClientRect()
          return [rect.width, rect.x, text.width]
        }
        return { away: box('awayTeam'), home: box('homeTeam') }
      })
      expect(boxes.away[0], 'name boxes match').equals(boxes.home[0])
      expect(boxes.away[1], 'name boxes share a left edge').equals(
        boxes.home[1]
      )
      expect(boxes.home[2], 'the long name is not clipped').to.be.greaterThan(
        400
      )
    } else if (one.name === 'sample') {
      expect(size[0]).closeTo(701, 2)
      expect(size[1]).equals(SCOREBOARD_BOARD_SIZE.height)
    } else {
      expect(
        size,
        `${one.name} at ${viewport.width} × ${viewport.height}`
      ).deep.equals([SCOREBOARD_BOARD_SIZE.width, SCOREBOARD_BOARD_SIZE.height])
    }
    await session.close()
  }
  await override(ctx.stack.origin, gameId, boards.runner, NO_OVERRIDES)
}

export default defineHarness({
  id: 'playback/scoreboard-pages/board-pages',
  title:
    'The scoreboard pages draw the sample, a live board within a second, and a closed board’s 404',
  kind: 'e2e',
  covers: [
    'src/app/scoreboard/ScoreboardBoard.tsx',
    'src/app/scoreboard/ScoreboardPage.tsx',
    'src/app/scoreboard/ScoreboardNotFound.tsx',
    'src/app/scoreboard/scoreboardSocket.ts',
    'src/app/scoreboard/scoreboardRoute.ts'
  ],
  stack: 'isolated',
  fixtures: ['scoreboard-games'],
  exclusive: false,
  surfaces: {
    // The board draws no 3D and plays no video: any browser of the mesh.
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 6,
  guards: [],
  faults: [],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'sample-board': sampleBoard,
    'live-first-state': liveFirstState,
    'publish-reaches-page': publishReachesPage,
    'keeps-width': keepsWidth,
    'closed-board-404': closedBoard,
    'quiet-closed-board': quietClosedBoard,
    'closes-while-open': closesWhileOpen,
    'director-measures': directorMeasures
  }
})
