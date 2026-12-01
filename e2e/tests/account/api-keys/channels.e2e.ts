import { expect } from 'chai'
import WebSocket from 'ws'

import { GAME_SOCKET_PROTOCOL } from '../../../../src/common/gameSocket'
import { defineHarness, type HarnessContext } from '../../../core/spec'
import { keysOn } from './stackApi'

/**
 * A person's API keys on the three channels that are not plain HTTP, against
 * the stack's server (the old `src/test/apiKeyChannels.e2e.ts`, which ran
 * against a local `npm start`): the game socket, the scoreboard hub and
 * dictation's upgrade. Its upstream is never reached: only the upgrade is
 * tried. Each socket is opened from this process to the stack's origin with
 * the key as its bearer; nothing runs in a browser.
 */

/** How an upgrade ended: refused with a status, or open. */
async function upgrade(
  url: string,
  token: string
): Promise<{ status: number } | { ws: WebSocket }> {
  return await new Promise(resolve => {
    const ws = new WebSocket(url, {
      headers: { authorization: `Bearer ${token}` }
    })
    ws.on('unexpected-response', (_req, res) => {
      resolve({ status: res.statusCode ?? 0 })
      ws.terminate()
    })
    ws.on('open', () => {
      resolve({ ws })
    })
    ws.on('error', () => undefined)
  })
}

/** The close code a socket ends with, or `open` if it stays up 1.5 s. */
async function closeOf(ws: WebSocket): Promise<number | 'open'> {
  return await new Promise(resolve => {
    const timer = setTimeout(() => {
      resolve('open')
    }, 1500)
    ws.on('close', code => {
      clearTimeout(timer)
      resolve(code)
    })
  })
}

/** The coach's three keys and a game of the team's, a few minutes off. */
async function keysAndGames(ctx: HarnessContext): Promise<{
  socketOrigin: string
  elsewhere: string
  reader: string
  writer: string
  game: string
  live: string
}> {
  const keys = await keysOn(ctx)
  const elsewhere = await keys.make('Teams only', ['team:read'])
  const reader = await keys.make('Game reader', ['gameEvents:read'])
  const writer = await keys.make('Game writer', ['gameEvents:write'])
  const schedule = async (minutes: number): Promise<string> => {
    // A game starting a few minutes from now, so its scoreboard is open to
    // a publisher.
    const scheduled = await keys.api(
      'POST',
      `/teams/${encodeURIComponent(keys.team)}/games`,
      {
        games: [
          {
            opponent: { name: `Demo Owls ${keys.world.nonce}` },
            side: 'home',
            startAt: new Date(Date.now() + minutes * 60_000).toISOString()
          }
        ]
      }
    )
    expect(scheduled.status).equals(200)
    return ((await scheduled.json()) as { results: Array<{ gameId: string }> })
      .results[0].gameId
  }
  return {
    socketOrigin: ctx.stack.origin.replace(/\/+$/, '').replace(/^http/, 'ws'),
    elsewhere,
    reader,
    writer,
    game: await schedule(60),
    live: await schedule(5)
  }
}

export default defineHarness({
  id: 'account/api-keys/channels',
  title:
    'An API key opens the game socket, the scoreboard hub and dictation only as its permissions allow',
  kind: 'e2e',
  covers: [
    'src/server/routes/apiKeys.ts',
    'src/server/auth/apiKeyFamilies.ts',
    'src/server/socket/gameSocket.ts',
    'src/server/socket/bindUpgrades.ts',
    'src/server/scoreboard/scoreboardHub.ts',
    'src/server/dictation/route.ts',
    'src/server/dictation/scopes.ts'
  ],
  stack: 'isolated',
  fixtures: ['team-with-roster'],
  exclusive: false,
  surfaces: { 'web-chromium': { devices: [] } },
  services: [],
  apps: [],
  secrets: [],
  costUsd: 0,
  minutes: 2,
  guards: [],
  faults: [],
  manual: false,
  scenarios: {
    'game-socket': async ctx => {
      const { socketOrigin, elsewhere, reader, game } = await keysAndGames(ctx)
      const refused = await upgrade(`${socketOrigin}/socket`, elsewhere)
      expect(refused, 'team read only: upgrade').deep.equals({ status: 403 })
      const opened = await upgrade(`${socketOrigin}/socket`, reader)
      if (!('ws' in opened)) throw new Error('game events read was refused')
      const reply = await new Promise<unknown>(resolve => {
        opened.ws.once('message', data => {
          resolve(JSON.parse((data as Buffer).toString('utf8')))
        })
        opened.ws.send(
          JSON.stringify({
            type: 'subscribe',
            gameId: game,
            id: 's1',
            protocol: GAME_SOCKET_PROTOCOL
          })
        )
      })
      opened.ws.close()
      expect(reply, 'game events read: subscribe').deep.equals({
        type: 'subscribed',
        gameId: game,
        id: 's1'
      })
    },
    'scoreboard-hub': async ctx => {
      const { socketOrigin, elsewhere, reader, writer, live } =
        await keysAndGames(ctx)
      const board = `${socketOrigin}/api/v1/scoreboard/${encodeURIComponent(live)}`
      for (const [what, path, token, want] of [
        ['game events read: publisher', 'publish', reader, 4403],
        ['game events read: dashboard', 'dashboard', reader, 4403],
        ['team read only: timeline', 'socket?timeline=1', elsewhere, 4403],
        ['game events write: publisher', 'publish', writer, 'open'],
        ['game events read: timeline', 'socket?timeline=1', reader, 'open']
      ] as const) {
        const socket = await upgrade(`${board}/${path}`, token)
        if (!('ws' in socket)) {
          expect(socket, what).deep.equals(want)
          continue
        }
        const closed = await closeOf(socket.ws)
        socket.ws.close()
        expect(closed, what).equals(want)
      }
    },
    'dictation-upgrade': async ctx => {
      const { socketOrigin, reader, writer } = await keysAndGames(ctx)
      expect(
        await upgrade(`${socketOrigin}/api/v1/dictation`, reader),
        'game events read: upgrade'
      ).deep.equals({ status: 403 })
      const dictating = await upgrade(
        `${socketOrigin}/api/v1/dictation`,
        writer
      )
      if ('ws' in dictating) dictating.ws.close()
      expect(
        'ws' in dictating ? 'open' : dictating,
        'game events write: upgrade'
      ).equals('open')
    }
  }
})
