import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { get, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import express from 'express'
import { afterEach, describe, it } from 'mocha'

import { errorHandler } from '../middleware/withErrors'
import {
  hostReader,
  type JoinedRecording,
  joinPieces,
  piecesOf,
  sendJoined,
  spaceReader
} from './joinedRecording'

const HEAD = '#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-MAP:URI="init.mp4"\n'
const END = '#EXT-X-ENDLIST\n'
const seg = (n: number): string => `#EXTINF:6,\nseg00000${n}.m4s\n`

const PIECES = [
  { file: 'init.mp4', text: 'INIT' },
  { file: 'seg000000.m4s', text: 'first-segment' },
  { file: 'seg000001.m4s', text: 'second' },
  { file: 'seg000002.m4s', text: 'the-third' }
]
const WHOLE = PIECES.map(({ text }) => text).join('')

type Read = JoinedRecording['read']

const never = new AbortController().signal

describe('a recording joined from its pieces', function () {
  const closers: Array<() => void> = []
  afterEach(() => {
    for (const close of closers.splice(0)) close()
  })

  const read = async (
    { file }: { file: string },
    { offset, length }: { offset: number; length: number }
  ): Promise<Uint8Array> =>
    Buffer.from(
      PIECES.find(piece => piece.file === file)!.text.slice(
        offset,
        offset + length
      )
    )
  const recordingOf = (using: Read = read): JoinedRecording =>
    joinPieces(
      PIECES.map(({ file, text }) => ({ file, size: text.length })),
      using
    )

  /** Serves `recording`, and answers where. */
  const serve = async (
    recording: JoinedRecording,
    limits?: Parameters<typeof sendJoined>[4]
  ): Promise<string> => {
    const app = express()
    app.get('/file', (req, res, next) => {
      sendJoined(req, res, recording, 'Demo – café.mp4', limits).catch(next)
    })
    app.use(errorHandler)
    const server = app.listen(0, '127.0.0.1')
    closers.push(() => {
      server.closeAllConnections()
      server.close()
    })
    await new Promise(resolve => server.once('listening', resolve))
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/file`
  }

  /** What `console.error` is told while `work` runs. */
  const logged = async (work: () => Promise<void>): Promise<string[]> => {
    const lines: string[] = []
    const real = console.error
    console.error = (...args: unknown[]) => {
      lines.push(args.map(String).join(' '))
    }
    try {
      await work()
    } finally {
      console.error = real
    }
    return lines
  }

  it('lists the init segment, then each segment in the playlist’s order', function () {
    expect(piecesOf(HEAD + seg(0) + seg(1) + END)).deep.equals([
      'init.mp4',
      'seg000000.m4s',
      'seg000001.m4s'
    ])
    // A camera that came back goes on under the init segment it had.
    for (const join of [
      '#EXT-X-DISCONTINUITY\n',
      '#EXT-X-DISCONTINUITY\n#EXT-X-MAP:URI="init.mp4"\n'
    ])
      expect(piecesOf(HEAD + seg(0) + join + seg(1) + END)).deep.equals([
        'init.mp4',
        'seg000000.m4s',
        'seg000001.m4s'
      ])
  })

  it('says why a playlist’s pieces make no one file', function () {
    for (const [playlist, why] of [
      [HEAD + seg(0), 'open'],
      [HEAD, 'open'],
      [
        `${HEAD}${seg(0)}#EXT-X-DISCONTINUITY\n#EXT-X-MAP:URI="init000001.mp4"\n${seg(1)}${END}`,
        'changes'
      ],
      [HEAD + END, 'unknown'],
      [`#EXTM3U\n${seg(0)}${END}`, 'unknown'],
      [`${HEAD}#EXTINF:6,\n../../other/seg000000.m4s\n${END}`, 'unknown'],
      [
        `#EXTM3U\n#EXT-X-MAP:URI="https://x.example.test/init.mp4"\n${seg(0)}${END}`,
        'unknown'
      ],
      [
        `#EXTM3U\n#EXT-X-MAP:URI="init.mp4",BYTERANGE="4@0"\n${seg(0)}${END}`,
        'unknown'
      ],
      [
        `${HEAD}#EXTINF:6,\n#EXT-X-BYTERANGE:4@0\nseg000000.m4s\n${END}`,
        'unknown'
      ]
    ])
      expect(piecesOf(playlist), playlist).equals(why)
  })

  it('sends the whole of it, with its length and its name', async function () {
    const at = await serve(recordingOf())
    const answer = await fetch(at)
    expect(answer.status).equals(200)
    expect(answer.headers.get('content-type')).equals('video/mp4')
    expect(answer.headers.get('content-length')).equals(String(WHOLE.length))
    expect(answer.headers.get('accept-ranges')).equals('bytes')
    expect(answer.headers.get('cache-control')).equals('private, no-store')
    expect(answer.headers.get('content-disposition'))
      .includes('attachment')
      .includes("filename*=UTF-8''Demo%20%E2%80%93%20caf%C3%A9.mp4")
    expect(await answer.text()).equals(WHOLE)

    const head = await fetch(at, { method: 'HEAD' })
    expect(head.status).equals(200)
    expect(head.headers.get('content-length')).equals(String(WHOLE.length))
    expect(head.headers.get('etag')).equals(answer.headers.get('etag'))
    expect(await head.text()).equals('')
  })

  it('sends any range of it, reading only the pieces that hold it', async function () {
    const asked: string[] = []
    const at = await serve(
      recordingOf(async (piece, range) => {
        asked.push(`${piece.file} ${range.offset}+${range.length}`)
        return await read(piece, range)
      })
    )
    const size = WHOLE.length
    for (let start = 0; start < size; ++start)
      for (const end of [start, Math.min(start + 7, size - 1), size - 1]) {
        const answer = await fetch(at, {
          headers: { range: `bytes=${start}-${end}` }
        })
        expect(answer.status).equals(206)
        expect(answer.headers.get('content-range')).equals(
          `bytes ${start}-${end}/${size}`
        )
        expect(await answer.text()).equals(WHOLE.slice(start, end + 1))
      }
    asked.length = 0
    // The last of the second piece and the first of the third.
    await (await fetch(at, { headers: { range: 'bytes=15-18' } })).text()
    expect(asked).deep.equals(['seg000000.m4s 11+2', 'seg000001.m4s 0+2'])
    expect(
      await (await fetch(at, { headers: { range: 'bytes=-5' } })).text()
    ).equals('third')
  })

  it('goes on from a range only while it is the same recording', async function () {
    const at = await serve(recordingOf())
    const etag = (await fetch(at, { method: 'HEAD' })).headers.get('etag') ?? ''
    const ask = async (
      headers: Record<string, string>
    ): Promise<[number, string]> => {
      const answer = await fetch(at, { headers })
      return [answer.status, await answer.text()]
    }
    const range = 'bytes=20-'
    expect(await ask({ range, 'if-range': etag })).deep.equals([
      206,
      WHOLE.slice(20)
    ])
    expect(await ask({ range, 'if-range': '"another"' })).deep.equals([
      200,
      WHOLE
    ])
    // Several at once, or none that can be read, is answered with it all.
    for (const odd of ['bytes=0-1,5-6', 'bytes=x', 'items=0-1'])
      expect(await ask({ range: odd }), odd).deep.equals([200, WHOLE])
    const outside = await fetch(at, { headers: { range: 'bytes=900-' } })
    expect(outside.status).equals(416)
    expect(outside.headers.get('content-range')).equals(
      `bytes */${WHOLE.length}`
    )
    // Other lengths make another recording.
    expect(joinPieces([{ file: 'init.mp4', size: 5 }], read).etag).not.equals(
      joinPieces([{ file: 'init.mp4', size: 4 }], read).etag
    )
  })

  it('is a 503 when its first piece cannot be read, and is cut short by a later one', async function () {
    const secret = 'c'.repeat(32)
    const failing = (file: string): JoinedRecording =>
      recordingOf(async (piece, range) => {
        if (piece.file === file)
          throw new Error(`videos/vid_a-${secret}/${file} went away`)
        return await read(piece, range)
      })
    let lines = await logged(async () => {
      const answer = await fetch(await serve(failing('init.mp4')))
      expect(answer.status).equals(503)
      expect(answer.headers.get('content-disposition')).equals(null)
      expect(answer.headers.get('etag')).not.equals(recordingOf().etag)
      const body = await answer.text()
      expect(body).includes('Please try again').not.includes('vid_a')
    })
    expect(lines.join('\n')).includes('download failed').not.includes(secret)

    lines = await logged(async () => {
      const answer = await fetch(await serve(failing('seg000001.m4s')))
      expect(answer.status).equals(200)
      const broken = await answer.text().then(
        () => false,
        () => true
      )
      expect(broken, 'the client sees it broke off').equals(true)
    })
    expect(lines).length(1)
    expect(lines[0]).includes('seg000001.m4s').not.includes(secret)
  })

  it('stops reading for a client that has gone, and says nothing of it', async function () {
    let stopped: (() => void) | undefined
    const aborted = new Promise<void>(resolve => {
      stopped = resolve
    })
    const at = await serve(
      recordingOf(async (piece, range, signal) => {
        if (piece.file !== 'seg000000.m4s') return await read(piece, range)
        return await new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            stopped?.()
            reject(new Error('aborted'))
          })
        })
      })
    )
    const lines = await logged(async () => {
      const leaving = new AbortController()
      const answer = await fetch(at, { signal: leaving.signal })
      expect(answer.status).equals(200)
      leaving.abort()
      await aborted
      await new Promise(resolve => setTimeout(resolve, 20))
    })
    expect(lines).deep.equals([])
  })

  it('reads a long piece in stretches', async function () {
    const mb = 1024 * 1024
    const long = Buffer.alloc(9 * mb, 'a piece of no fixed length, ')
    const asked: string[] = []
    const at = await serve(
      joinPieces(
        [
          { file: 'init.mp4', size: 4 },
          { file: 'seg000000.m4s', size: long.length }
        ],
        async ({ file }, { offset, length }) => {
          asked.push(`${file} ${offset}+${length}`)
          return file === 'init.mp4'
            ? Buffer.from('INIT')
            : long.subarray(offset, offset + length)
        }
      )
    )
    const got = Buffer.from(await (await fetch(at)).arrayBuffer())
    expect(got.equals(Buffer.concat([Buffer.from('INIT'), long]))).equals(true)
    expect(asked).deep.equals([
      'init.mp4 0+4',
      `seg000000.m4s 0+${4 * mb}`,
      `seg000000.m4s ${4 * mb}+${4 * mb}`,
      `seg000000.m4s ${8 * mb}+${mb}`
    ])
    asked.length = 0
    const range = `bytes=${4 + mb}-${4 + 6 * mb}`
    const part = await fetch(at, { headers: { range } })
    expect(
      Buffer.from(await part.arrayBuffer()).equals(
        long.subarray(mb, 6 * mb + 1)
      )
    ).equals(true)
    expect(asked).deep.equals([
      `seg000000.m4s ${mb}+${4 * mb}`,
      `seg000000.m4s ${5 * mb}+${mb + 1}`
    ])
  })

  it('is a 503 when its first piece never answers', async function () {
    let stopped = false
    const at = await serve(
      recordingOf(async (_piece, _range, signal) => {
        signal.addEventListener('abort', () => {
          stopped = true
        })
        return await new Promise<Uint8Array>(() => undefined)
      }),
      { firstMs: 50 }
    )
    const lines = await logged(async () => {
      expect((await fetch(at)).status).equals(503)
    })
    expect(stopped, 'the read is ended').equals(true)
    expect(lines.join('\n')).includes('download failed')
  })

  it('reads nothing for a client that left before it began', async function () {
    let reads = 0
    const recording = recordingOf(async (piece, range) => {
      reads += 1
      return await read(piece, range)
    })
    const app = express()
    let arrived: (() => void) | undefined
    const asked = new Promise<void>(resolve => {
      arrived = resolve
    })
    const ended = new Promise<void>((resolve, reject) => {
      app.get('/file', (req, res) => {
        res.once('close', () => {
          sendJoined(req, res, recording, 'demo.mp4').then(resolve, reject)
        })
        arrived?.()
      })
    })
    const server = app.listen(0, '127.0.0.1')
    closers.push(() => {
      server.closeAllConnections()
      server.close()
    })
    await new Promise(resolve => server.once('listening', resolve))
    const { port } = server.address() as AddressInfo
    const leaving = new AbortController()
    const answer = fetch(`http://127.0.0.1:${port}/file`, {
      signal: leaving.signal
    }).catch(() => undefined)
    await asked
    leaving.abort()
    await answer
    await ended
    expect(reads).equals(0)
  })

  it('cuts a client that stays and stops reading', async function () {
    // More than the sockets between the two hold.
    const size = 32 * 1024 * 1024
    const recording = joinPieces(
      [
        { file: 'init.mp4', size: 4 },
        { file: 'seg000000.m4s', size }
      ],
      async (_piece, { length }) => Buffer.alloc(length)
    )
    const app = express()
    const ended = new Promise<void>((resolve, reject) => {
      app.get('/file', (req, res) => {
        sendJoined(req, res, recording, 'demo.mp4', { idleMs: 200 }).then(
          resolve,
          reject
        )
      })
    })
    const server = app.listen(0, '127.0.0.1')
    closers.push(() => {
      server.closeAllConnections()
      server.close()
    })
    await new Promise(resolve => server.once('listening', resolve))
    const { port } = server.address() as AddressInfo
    const lines = await logged(async () => {
      const answer = await new Promise<IncomingMessage>((resolve, reject) => {
        get(`http://127.0.0.1:${port}/file`, resolve).once('error', reject)
      })
      expect(answer.statusCode).equals(200)
      // Nothing reads it, and its place is given back all the same.
      answer.on('error', () => undefined)
      await ended
      answer.destroy()
    })
    expect(lines).deep.equals([])
  })

  it('reads a piece in the Space again past a passing failure, and no other', async function () {
    const space = {
      endpoint: 'https://space.example.test',
      region: 'test',
      bucket: 'test',
      accessKeyId: 'example',
      secretAccessKey: 'example'
    }
    const piece = { file: 'seg000000.m4s', size: 6 }
    const attempt = async (
      answers: Array<() => Response>,
      range = { offset: 0, length: 6 }
    ): Promise<{ got: string; asked: Array<string | null>; waits: number }> => {
      const asked: Array<string | null> = []
      let waits = 0
      const reader = spaceReader({
        space,
        video: { id: 'vid_a', spaceSecret: null },
        fetch: async (input, init) => {
          const url = input instanceof Request ? input.url : input.toString()
          expect(new URL(url).pathname).equals('/videos/vid_a/seg000000.m4s')
          asked.push(new Headers(init?.headers).get('range'))
          return (answers.length > 1 ? answers.shift()! : answers[0])()
        },
        sleep: async () => {
          waits += 1
        }
      })
      const got = await reader(piece, range, never).then(
        bytes => Buffer.from(bytes).toString(),
        (error: unknown) => String(error)
      )
      return { got, asked, waits }
    }
    const busy = (): Response => new Response('', { status: 503 })
    const whole = (): Response => new Response('abcdef')
    expect(await attempt([busy, busy, whole])).deep.equals({
      got: 'abcdef',
      asked: [null, null, null],
      waits: 2
    })
    expect(
      await attempt([() => new Response('cd', { status: 206 })], {
        offset: 2,
        length: 2
      })
    ).deep.equals({ got: 'cd', asked: ['bytes=2-3'], waits: 0 })
    // A store that ignored the range would send bytes that are not next.
    for (const [answer, says] of [
      [() => new Response('', { status: 404 }), 'answered 404'],
      [() => new Response('abc'), 'not the length']
    ] as const) {
      const { got, waits } = await attempt([answer])
      expect(got).includes(says)
      expect(waits).equals(0)
    }
    expect((await attempt([whole], { offset: 2, length: 2 })).got).includes(
      'answered 200'
    )
  })

  it('reads a piece on this host, and refuses one that has changed', async function () {
    const dir = await mkdtemp(join(tmpdir(), 'tsJoined-'))
    try {
      await writeFile(join(dir, 'seg000000.m4s'), 'abcdef')
      const reader = hostReader(file => join(dir, file))
      const piece = { file: 'seg000000.m4s', size: 9 }
      expect(
        Buffer.from(await reader(piece, { offset: 1, length: 3 })).toString()
      ).equals('bcd')
      const said = await reader(piece, { offset: 0, length: 9 }).then(
        () => '',
        (error: unknown) => String(error)
      )
      expect(said).includes('not the length')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
