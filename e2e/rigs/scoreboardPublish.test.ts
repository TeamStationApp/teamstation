import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { expect } from 'chai'
import { afterEach, describe, it } from 'mocha'
import { WebSocketServer } from 'ws'

import { WORKER_HEADER } from '../../src/server/scoreboard/scoreboardHub'
import { openOnOtherWorker, openOnWorker } from './scoreboardPublish'

/**
 * A socket server in this process whose upgrades name the "workers" given, in
 * turn, under `header` (the server's WORKER_HEADER unless a test says otherwise).
 */
async function stackLike(
  workers: Array<string | undefined>,
  header = WORKER_HEADER
): Promise<{
  url: string
  server: Server
}> {
  const server = createServer()
  const wss = new WebSocketServer({ noServer: true })
  let next = 0
  wss.on('headers', headers => {
    const worker = workers[next++ % workers.length]
    if (worker != null) headers.push(`${header}: ${worker}`)
  })
  wss.on('connection', socket => {
    socket.send(JSON.stringify({ hello: true }))
  })
  server.on('upgrade', (req, socket, head) => {
    if (req.url?.includes('refuse') === true) {
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
      return
    }
    wss.handleUpgrade(req, socket, head, ws => {
      wss.emit('connection', ws, req)
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return { url: `ws://127.0.0.1:${port}/api/v1/scoreboard/g/socket`, server }
}

describe('scoreboard sockets on a stack’s workers', function () {
  const servers: Server[] = []
  const sockets: Array<{ socket: { terminate: () => void } }> = []
  afterEach(async function () {
    for (const opened of sockets.splice(0)) opened.socket.terminate()
    for (const server of servers.splice(0))
      await new Promise(resolve => server.close(resolve))
  })

  it('reads the worker a socket landed on, and what it is sent', async function () {
    const { url, server } = await stackLike(['101'])
    servers.push(server)
    const opened = await openOnWorker(url)
    sockets.push(opened)
    expect(opened.worker).equals('101')
    for (let i = 0; i < 50 && opened.messages.length === 0; i++)
      await new Promise(resolve => setTimeout(resolve, 10))
    expect(opened.messages).deep.equals([{ hello: true }])
  })

  it('reads the worker from the server’s WORKER_HEADER, and from no other header', async function () {
    const named = await stackLike(['303'])
    servers.push(named.server)
    const opened = await openOnWorker(named.url)
    sockets.push(opened)
    expect(opened.worker).equals('303')
    const other = await stackLike(['404'], 'x-some-other-worker')
    servers.push(other.server)
    const unnamed = await openOnWorker(other.url)
    sockets.push(unnamed)
    expect(unnamed.worker).equals(undefined)
  })

  it('opens until a socket lands on another worker, closing the rest', async function () {
    const { url, server } = await stackLike(['101', '101', '202'])
    servers.push(server)
    const other = await openOnOtherWorker(url, '', '101')
    sockets.push(other)
    expect(other.worker).equals('202')
  })

  it('fails naming the missing header, or the one worker it kept landing on', async function () {
    const plain = await stackLike([undefined])
    servers.push(plain.server)
    let failure: unknown
    await openOnOtherWorker(plain.url, '', '101').catch((e: unknown) => {
      failure = e
    })
    expect(String(failure)).includes('names no worker')
    const one = await stackLike(['101'])
    servers.push(one.server)
    failure = undefined
    await openOnOtherWorker(one.url, '', '101', 3).catch((e: unknown) => {
      failure = e
    })
    expect(String(failure)).includes('3 sockets all landed on worker 101')
  })

  it('rejects a refused socket with its status', async function () {
    const { url, server } = await stackLike(['101'])
    servers.push(server)
    let failure: unknown
    await openOnWorker(url.replace('socket', 'refuse')).catch((e: unknown) => {
      failure = e
    })
    expect(String(failure)).includes('403')
  })
})
