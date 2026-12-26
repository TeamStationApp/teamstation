import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import {
  type AddressInfo,
  createServer,
  type Server,
  type Socket
} from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import type { MediaCatalogue, MediaIndex } from './stackMedia'
import { stackTestPatternLive } from './testPatternLive'

const URL = 'rtmp://ingest.example.test:1935/live/key-1.a'

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/** A catalogue with no angles, so every one asked for is encoded. */
const CATALOGUE = {} as unknown as MediaCatalogue
const INDEX = { testPattern: { angles: {} } } as unknown as MediaIndex

describe('the test pattern sent live, as a stack runs it', function () {
  let dir: string
  let ingest: Server
  let callers: Socket[]

  beforeEach(async function () {
    dir = await mkdtemp(join(tmpdir(), 'pattern-live-'))
    callers = []
    // An ingest that answers nobody, and hangs up when the test says.
    ingest = createServer(socket => {
      callers.push(socket)
      socket.on('error', () => undefined)
    })
    await new Promise<void>(resolve => {
      ingest.listen(0, '127.0.0.1', resolve)
    })
  })

  afterEach(async function () {
    for (const caller of callers) caller.destroy()
    await new Promise(resolve => ingest.close(resolve))
    await rm(dir, { recursive: true, force: true })
  })

  /** The stack's actions over a stand-in FFmpeg that says it has begun, then waits. */
  async function onStack(live?: Record<string, unknown>): Promise<{
    actions: ReturnType<typeof stackTestPatternLive>
  }> {
    const ffmpegPath = join(dir, 'ffmpeg')
    await writeFile(
      ffmpegPath,
      [
        '#!/bin/sh',
        'echo warming up >&2',
        "printf 'frame=1\\nout_time_us=100000\\nspeed=1x\\nprogress=continue\\n'",
        'exec sleep 60',
        ''
      ].join('\n')
    )
    await chmod(ffmpegPath, 0o755)
    return {
      actions: stackTestPatternLive({
        catalogue: () => CATALOGUE,
        index: async () => INDEX,
        config: () => ({ ffmpegPath, live }),
        broadcasts: {}
      })
    }
  }

  const ASK = { url: URL, label: 'Left', seconds: 60, mode: 'encode' }

  it('starts FFmpeg, reads what it says, and stops it', async function () {
    const { port } = ingest.address() as AddressInfo
    const { actions } = await onStack({ port })
    const sent = (await actions['test-pattern-live'](ASK)) as any
    expect(sent.id).match(/^tp[a-z0-9]+$/)
    const stopped = (await actions['broadcast-stop']({ id: sent.id })) as any
    expect(stopped.exit).equals(143)
    expect(stopped.stderr).deep.equals(['warming up'])
    // FFmpeg sends the classic form itself: nothing else calls the ingest.
    expect(callers).has.length(0)
  })

  it('sends Enhanced RTMP over its own connection to the ingest, and ends with it', async function () {
    const { port } = ingest.address() as AddressInfo
    const { actions } = await onStack({ port })
    const sent = (await actions['test-pattern-live']({
      ...ASK,
      codec: 'h264',
      flv: 'enhanced'
    })) as any
    // Only once the send has begun: an ingest gone before that is a refusal.
    let status: any
    for (let i = 0; i < 400; i++) {
      for (const caller of callers) caller.destroy()
      status = await actions['broadcast-status']({ id: sent.id })
      if (status.exit != null) break
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    expect(callers).has.length(1)
    expect(status.exit).not.equals(null)
    expect(status.events.map((one: any) => one.event)).includes('closed')
  })

  it('refuses on a stack with no live port', async function () {
    const { actions } = await onStack()
    expect(await actions['test-pattern-live'](ASK).catch(messageOf)).match(
      /server config has no live port/
    )
  })
})
