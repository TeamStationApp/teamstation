import { expect } from 'chai'
import { WebSocket } from 'ws'

import type { ScoreboardState } from '../../../../src/common/scoreboard'
import { WORKER_HEADER } from '../../../../src/server/scoreboard/scoreboardHub'
import { BlockedError } from '../../../core/result'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import {
  openOnWorker,
  publish,
  scoreboardSocketUrl,
  type WorkerSocket
} from '../../../rigs/scoreboardPublish'
import {
  boardKey,
  type Boards,
  controlOf,
  getJson,
  latest,
  ReferenceTimes,
  seedBoards,
  sleep,
  until,
  view
} from './boardSockets'

/**
 * A game's live board over the stack's own sockets (the old M1 E1, E2, E4
 * and E5): every viewer gets every published state in order, on whichever
 * of the API's workers holds it, a publisher who may not run the game and a
 * closed game are refused, the board survives the API restarting and the
 * store going down, its key expires, and the run list holds the games whose
 * boards are open. Nothing here draws: the browser is not opened.
 *
 * The spec holds its stack alone: `store-outage` stops the stack's Valkey
 * and `restart-keeps-board` its API, which would fail any scenario beside
 * them.
 */

/**
 * E1's publish: twenty partials from one publisher, which every viewer
 * (each a list of the states it was sent) receives in order, ending on
 * the stored board.
 */
async function twentyInOrder(
  ctx: HarnessContext,
  boards: Boards,
  gameId: string,
  viewers: Array<() => ScoreboardState[]>
): Promise<void> {
  const last = (states: ScoreboardState[]): ScoreboardState | undefined =>
    states.at(-1)
  await until('every viewer’s first state', () =>
    viewers.every(states => states().length > 0)
  )
  const socket = new WebSocket(
    scoreboardSocketUrl(ctx.stack.origin, gameId, 'publish'),
    { headers: { authorization: `Bearer ${boards.runner}` } }
  )
  await new Promise(resolve => socket.once('open', resolve))
  const partials = Array.from({ length: 20 }, (_, i) => ({
    balls: i % 4,
    outs: Math.floor(i / 4) % 3,
    numPitches: 100 + i
  }))
  for (const partial of partials) socket.send(JSON.stringify(partial))
  await until(
    'all 20 on every viewer',
    () => viewers.every(states => last(states())?.numPitches === 119),
    15_000
  )
  await sleep(300)
  socket.close()
  const wanted = partials.map(p => [p.numPitches, p.balls, p.outs])
  for (const [i, states] of viewers.entries()) {
    const got = states()
      .filter(state => state.numPitches >= 100)
      .map(state => [state.numPitches, state.balls, state.outs])
    expect(
      got,
      `viewer ${i} received all 20 states, in order, and nothing else new`
    ).deep.equals(wanted)
  }
  const board = await getJson(ctx, `/scoreboard/${gameId}`)
  for (const [i, states] of viewers.entries()) {
    expect(
      JSON.stringify(last(states())),
      `viewer ${i}'s last state equals GET /scoreboard/<id>`
    ).equals(JSON.stringify(board.body.state))
  }
}

/** E1: twelve viewers on one game, twenty partials from one publisher. */
async function twelveViewersInOrder(ctx: HarnessContext): Promise<void> {
  const boards = await seedBoards(ctx)
  const gameId = boards.games['-10m']
  const viewers = Array.from({ length: 12 }, () => view(ctx, gameId))
  try {
    await Promise.all(
      viewers.map(async one => {
        await one.open
      })
    )
    await twentyInOrder(
      ctx,
      boards,
      gameId,
      viewers.map(one => () => one.states)
    )
  } finally {
    for (const one of viewers) one.socket.close()
  }
}

/**
 * E1 across workers: the twelve viewers are held by more than one of the
 * API's workers (each socket's upgrade names its worker), and every one of
 * them still gets the twenty states in order.
 */
async function viewersAcrossWorkers(ctx: HarnessContext): Promise<void> {
  const boards = await seedBoards(ctx)
  const gameId = boards.games['-10m']
  const url = scoreboardSocketUrl(ctx.stack.origin, gameId, 'socket')
  const viewers: WorkerSocket[] = []
  try {
    for (let i = 0; i < 12; i++) viewers.push(await openOnWorker(url))
    const spread: Record<string, number> = {}
    for (const one of viewers) {
      if (one.worker == null) {
        throw new Error(
          `${url}: the socket names no worker (no ${WORKER_HEADER} header: is the stack's API started with TS_E2E_WORKER_HEADER=1?)`
        )
      }
      spread[one.worker] = (spread[one.worker] ?? 0) + 1
    }
    expect(
      Object.keys(spread).length,
      `the 12 viewers are spread across workers: ${JSON.stringify(spread)}`
    ).greaterThan(1)
    await twentyInOrder(
      ctx,
      boards,
      gameId,
      viewers.map(one => () => one.messages as ScoreboardState[])
    )
  } finally {
    for (const one of viewers) one.socket.close()
  }
}

/** E2: no token, a member who runs nothing, and closed games are refused. */
async function refusals(ctx: HarnessContext): Promise<void> {
  const boards = await seedBoards(ctx)
  const { games, other } = boards
  const gameId = games['-10m']
  const anonymous = await publish(ctx.stack.origin, gameId, '', { balls: 1 })
  expect(
    anonymous.closeCode,
    `publish with no token closes 4401: ${JSON.stringify(anonymous)}`
  ).equals(4401)
  // The other person is a plain member: the game is visible to them, but
  // they may not override it, so 4403 is refused for running, not for sight.
  const seen = await getJson(ctx, `/games/${gameId}`, other)
  expect(seen.status, 'the other person sees the game').equals(200)
  expect(seen.body?.scoreboard, 'with mayOverride false').deep.include({
    open: true,
    mayOverride: false
  })
  const outsider = await publish(ctx.stack.origin, gameId, other, {
    balls: 1
  })
  expect(
    outsider.closeCode,
    `publish with the other person's token closes 4403: ${JSON.stringify(outsider)}`
  ).equals(4403)
  for (const name of ['-4h', 'cancelled'] as const) {
    const viewer = view(ctx, games[name])
    try {
      await until(`the ${name} viewer to close`, () => viewer.close)
      expect(viewer.close, `a viewer on the ${name} game closes 4404`).equals(
        4404
      )
    } finally {
      viewer.socket.close()
    }
  }
  const closed = await getJson(ctx, `/scoreboard/${games['-4h']}`)
  expect(closed.status, 'GET /scoreboard/<-4h> is 404').equals(404)
}

/** Restarts the stack's API, or blocks naming the missing control route. */
async function restartApi(ctx: HarnessContext): Promise<void> {
  const control = ctx.stack.control
  if (control == null) {
    throw new BlockedError('this stack has no control routes to restart it')
  }
  try {
    await control.restartApi()
  } catch (error) {
    if (/ with 404\b/.test(String(error))) {
      throw new BlockedError(
        "the stack's fault server has no restart-api route, which this scenario restarts the API (SIGTERM, then a fresh start) with"
      )
    }
    throw error
  }
}

/** E4 steps 1–2: a viewer is closed 1001 on SIGTERM, and the board outlives it. */
async function restartKeepsBoard(ctx: HarnessContext): Promise<void> {
  const boards = await seedBoards(ctx)
  const gameId = boards.games['-10m']
  const first = view(ctx, gameId)
  await first.open
  await publish(ctx.stack.origin, gameId, boards.runner, { homeScore: 7 })
  await until('homeScore 7', () => latest(first)?.homeScore === 7)
  await restartApi(ctx)
  await until('the viewer to be closed', () => first.close)
  expect(first.close, 'the viewer is closed with 1001 on SIGTERM').equals(1001)
  await until(
    'the API',
    async () =>
      (await getJson(ctx, '/health').catch(() => ({ status: 0 }))).status ===
      200,
    60_000
  )
  const second = view(ctx, gameId)
  try {
    await until('a state', () => latest(second))
    expect(
      latest(second)?.homeScore,
      'a new viewer receives homeScore 7'
    ).equals(7)
  } finally {
    second.socket.close()
  }
}

/** E4's key check: a written board's key in the store expires within 2 h. */
async function boardKeyExpiry(ctx: HarnessContext): Promise<void> {
  const control = controlOf(ctx, 'reads the board key in its Valkey')
  const boards = await seedBoards(ctx)
  const gameId = boards.games['-10m']
  const written = await publish(ctx.stack.origin, gameId, boards.runner, {
    homeScore: 7
  })
  expect(
    written.delivered,
    `the publish lands: ${JSON.stringify(written)}`
  ).equals(true)
  const key = await boardKey(ctx, gameId)
  const read = await control.valkey(key)
  expect(read.type, `${key} is the board's hash`).equals('hash')
  expect(read.pttl, `${key}'s PTTL is above 0 and at most 2 h`).within(
    1,
    2 * 3_600_000
  )
}

/**
 * E4 steps 3–4: the board through a store outage. With the stack's Valkey
 * stopped, the board reads 503, the game's detail still answers with no
 * board, health and lists answer, a new viewer is refused 1011, and no worker
 * is re-forked. Once it is back, a publish lands and a new viewer, which
 * reconnects after 1011 as the board page does, is sent it. The store
 * really stops: the fault server cannot read the board key while it is
 * down. Valkey keeps its keys across a stop (it saves on shutdown) but never
 * its scripts, so the one that comes back holds none, and every board write
 * is the store's script: the publish landing is the script reloaded after
 * NOSCRIPT.
 */
async function storeOutage(ctx: HarnessContext): Promise<void> {
  const control = controlOf(ctx, 'stops and starts its Valkey')
  const apiLog = control.apiLog
  if (apiLog == null) {
    throw new BlockedError(
      "the stack's control has no api-log route, which this scenario reads the API primary's re-forks from"
    )
  }
  const boards = await seedBoards(ctx)
  const { runner } = boards
  const gameId = boards.games['-10m']
  const times = new ReferenceTimes()
  const first = await publish(ctx.stack.origin, gameId, runner, {
    homeScore: 7
  })
  expect(first.delivered, `homeScore 7 lands: ${JSON.stringify(first)}`).equals(
    true
  )
  const key = await boardKey(ctx, gameId)
  const stored = await control.valkey(key)
  expect(stored.type, `${key} is the board's hash`).equals('hash')
  // The fault server stamps the log by the stack's clock: a margin either side.
  const logSince = Date.now() - 2000
  let down = false
  try {
    await control.store('down')
    down = true
    const unreadable = await control.valkey(key).then(
      () => false,
      () => true
    )
    expect(
      unreadable,
      `${key} cannot be read while the store is down: Valkey stopped`
    ).equals(true)
    const board = await until(
      'GET /scoreboard/<id> to answer 503',
      async () => {
        const read = await getJson(ctx, `/scoreboard/${gameId}`)
        return read.status === 503 ? read : undefined
      },
      15_000,
      250
    )
    expect(board.status, 'GET /scoreboard/<id> answers 503').equals(503)
    const detail = await getJson(ctx, `/games/${gameId}`, runner)
    expect(
      { status: detail.status, scoreboard: detail.body?.scoreboard },
      'GET /games/<id> answers 200 with scoreboard: null'
    ).deep.equals({ status: 200, scoreboard: null })
    const health = await getJson(ctx, '/health')
    // An ordinary list read: the API keeps answering without the scoreboard.
    const list = await getJson(ctx, '/teams', runner)
    expect(
      [health.status, list.status],
      'GET /health and GET /teams answer 200'
    ).deep.equals([200, 200])
    const refused = view(ctx, gameId)
    try {
      await until('the refused viewer to close', () => refused.close)
      expect(refused.close, 'a viewer is refused with 1011').equals(1011)
    } finally {
      refused.socket.close()
    }

    await control.store('up')
    down = false
    const upAt = Date.now()
    // Viewers and publishers are refused with 1011 for a moment after the
    // store is back, until each worker's client has reconnected. A publish
    // counts once its socket stayed open through the send and the stored
    // board says homeScore 8.
    const refusals: Array<number | undefined> = []
    await until(
      'a publish that lands',
      async () => {
        const outcome = await publish(ctx.stack.origin, gameId, runner, {
          homeScore: 8
        })
        if (!outcome.delivered) {
          refusals.push(outcome.closeCode)
          return undefined
        }
        const stored = await getJson(ctx, `/scoreboard/${gameId}`)
        return stored.status === 200 && stored.body?.state?.homeScore === 8
          ? true
          : undefined
      },
      60_000,
      250
    )
    console.log(
      `publishes refused before one landed: ${refusals.length}` +
        (refusals.length > 0
          ? ` (close ${[...new Set(refusals)].join(', ')})`
          : '')
    )
    // Each worker's client comes back on its own schedule, so the worker a
    // new viewer lands on may still be refusing: it reconnects, a quarter
    // second apart, as the board page does.
    let third = view(ctx, gameId)
    let openedAt = Date.now()
    const viewerRefusals: Array<number | undefined> = []
    try {
      await until(
        'a new viewer to receive homeScore 8',
        () => {
          if (latest(third)?.homeScore === 8) return true
          if (third.close != null && Date.now() - openedAt >= 250) {
            viewerRefusals.push(third.close)
            third.socket.close()
            third = view(ctx, gameId)
            openedAt = Date.now()
          }
          return undefined
        },
        60_000
      )
    } finally {
      third.socket.close()
    }
    console.log(
      `viewers refused before one was served: ${viewerRefusals.length}` +
        (viewerRefusals.length > 0
          ? ` (close ${[...new Set(viewerRefusals)].join(', ')})`
          : '')
    )
    times.note(
      "a new viewer receiving homeScore 8 after the store's return",
      Date.now() - upAt,
      10_000
    )
    const lines = await apiLog(logSince)
    const reforks = lines.filter(line =>
      /exited .*replacing it/.test(line.text)
    )
    expect(
      reforks.map(line => line.text),
      'no worker exits: the primary logs no re-fork'
    ).deep.equals([])
  } finally {
    if (down) await control.store('up')
  }
  times.settle()
}

/** E5: the run list is the open games, soonest first. */
async function runList(ctx: HarnessContext): Promise<void> {
  const { games, runner } = await seedBoards(ctx)
  const answer = await getJson(
    ctx,
    '/events?scope=run&lookbackHours=2&limit=20',
    runner
  )
  expect(answer.status).equals(200)
  const ids = (answer.body as Array<{ gameId: string }>).map(e => e.gameId)
  const wanted = (
    ['-10m', '+1h', '+2h', '+3h', '+4h', '+5h', '+6h'] as const
  ).map(name => games[name])
  expect(
    ids,
    'GET /events is the -10m game through +6h, soonest first'
  ).deep.equals(wanted)
  expect(ids, 'the -4h game and the cancelled game are absent')
    .not.include(games['-4h'])
    .and.not.include(games.cancelled)
}

export default defineHarness({
  id: 'playback/scoreboard-server/viewers',
  title:
    'Every viewer gets a board’s states in order, refusals are named, and the board outlives a restart',
  kind: 'e2e',
  covers: [
    'src/server/scoreboard/**',
    'src/server/routes/scoreboard.ts',
    'src/common/scoreboard.ts'
  ],
  stack: 'isolated',
  fixtures: ['scoreboard-games'],
  exclusive: true,
  surfaces: {
    // Sockets and API reads only: the browser on a droplet is never opened.
    'web-chromium': { devices: [], browser: { role: 'browser', needs: [] } }
  },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 3,
  guards: [],
  faults: ['socket-drop'],
  manual: false,
  sendsNoMail: true,
  scenarios: {
    'twelve-viewers-in-order': twelveViewersInOrder,
    'viewers-across-workers': viewersAcrossWorkers,
    refusals,
    'restart-keeps-board': restartKeepsBoard,
    'board-key-expiry': boardKeyExpiry,
    'store-outage': storeOutage,
    'run-list': runList
  }
})
