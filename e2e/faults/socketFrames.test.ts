import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  encodeFrame as wsFrame,
  FrameDecoder,
  MAX_HEAD_BYTES,
  MAX_TEXT_BYTES
} from './socketFrames'

const HEAD_101 =
  'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'
const MASK = Buffer.from([1, 2, 3, 4])

function decoder(responseHead = false): {
  decoder: FrameDecoder
  json: unknown[]
} {
  const json: unknown[] = []
  return {
    decoder: new FrameDecoder({
      responseHead,
      onJson: value => json.push(value)
    }),
    json
  }
}

/** Feeds `bytes` one byte at a time. */
function trickle(target: FrameDecoder, bytes: Buffer): void {
  for (let i = 0; i < bytes.length; i++) target.feed(bytes.subarray(i, i + 1))
}

describe('the WebSocket frame decoder', function () {
  it('decodes 7-bit, 16-bit and 64-bit lengths, masked and unmasked', function () {
    const small = JSON.stringify({ n: 1 })
    const middle = JSON.stringify({ n: 2, pad: 'x'.repeat(300) })
    const large = JSON.stringify({ n: 3, pad: 'y'.repeat(70_000) })
    for (const mask of [undefined, MASK]) {
      const { decoder: d, json } = decoder()
      d.feed(
        Buffer.concat([
          wsFrame(1, small, { mask }),
          wsFrame(1, middle, { mask }),
          wsFrame(1, large, { mask })
        ])
      )
      expect(json.map(value => (value as { n: number }).n)).deep.equals([
        1, 2, 3
      ])
      expect(d.payloadBytes).equals(small.length + middle.length + large.length)
    }
  })

  it('decodes frames split across chunks and packed several to a chunk', function () {
    const { decoder: d, json } = decoder()
    const bytes = Buffer.concat([
      wsFrame(1, '{"a":1}', { mask: MASK }),
      wsFrame(1, '{"b":2}', { mask: MASK }),
      wsFrame(1, `{"c":"${'z'.repeat(200)}"}`, { mask: MASK })
    ])
    trickle(d, bytes)
    expect(json).deep.equals([{ a: 1 }, { b: 2 }, { c: 'z'.repeat(200) }])
  })

  it('counts text and binary payloads and skips ping, pong and close', function () {
    const { decoder: d, json } = decoder()
    d.feed(
      Buffer.concat([
        wsFrame(9, 'ping'),
        wsFrame(1, 'not json'),
        wsFrame(2, Buffer.from([1, 2, 3])),
        wsFrame(10, 'pong'),
        wsFrame(1, ''),
        wsFrame(8, Buffer.from([3, 232]))
      ])
    )
    expect(d.payloadBytes).equals('not json'.length + 3)
    expect(json).deep.equals([])
  })

  it('counts an RSV1 frame and yields nothing, and joins a fragmented message first', function () {
    const { decoder: d, json } = decoder()
    d.feed(wsFrame(1, '{"compressed":true}', { rsv1: true }))
    expect([d.payloadBytes, json]).deep.equals([19, []])
    d.feed(
      Buffer.concat([
        wsFrame(1, '{"type":', { fin: false }),
        wsFrame(9, 'between'),
        wsFrame(0, '"chat",', { fin: false }),
        wsFrame(0, '"seq":4}', { fin: false })
      ])
    )
    expect(json).deep.equals([])
    // An empty last fragment, alone in its chunk, ends the message.
    d.feed(wsFrame(0, ''))
    expect(json).deep.equals([{ type: 'chat', seq: 4 }])
    expect(d.payloadBytes).equals(19 + '{"type":"chat","seq":4}'.length)
  })

  it('counts a text message too long to read and yields nothing for it', function () {
    const { decoder: d, json } = decoder()
    const text = JSON.stringify({ pad: 'q'.repeat(MAX_TEXT_BYTES) })
    d.feed(wsFrame(1, text))
    d.feed(wsFrame(0, 'stray continuation'))
    expect([d.payloadBytes, json]).deep.equals([text.length, []])
  })

  it('reads the 101 head first, split across chunks, and the frames behind it in the same chunk', function () {
    const { decoder: d, json } = decoder(true)
    const bytes = Buffer.concat([
      Buffer.from(HEAD_101),
      wsFrame(
        1,
        '{"type":"chat","conversationId":"cnv_1","seq":7,"kind":"post"}'
      )
    ])
    d.feed(bytes.subarray(0, 20))
    expect([d.status, d.open]).deep.equals([0, false])
    d.feed(bytes.subarray(20))
    expect([d.status, d.open]).deep.equals([101, true])
    expect(json).deep.equals([
      { type: 'chat', conversationId: 'cnv_1', seq: 7, kind: 'post' }
    ])
  })

  it('takes a refusal head and its body as no frames', function () {
    const { decoder: d, json } = decoder(true)
    const body = wsFrame(1, '{"looks":"like a frame"}')
    d.feed(
      Buffer.concat([
        Buffer.from(
          `HTTP/1.1 400 Bad Request\r\ncontent-length: ${body.length}\r\n\r\n`
        ),
        body
      ])
    )
    d.feed(body)
    expect([d.status, d.payloadBytes, json, d.open]).deep.equals([
      400,
      0,
      [],
      false
    ])
  })

  it('gives a head over 16 KiB status 0 and no frames', function () {
    for (const ended of [false, true]) {
      const { decoder: d, json } = decoder(true)
      const head = `HTTP/1.1 101 Switching Protocols\r\nx-pad: ${'p'.repeat(MAX_HEAD_BYTES)}${ended ? '\r\n\r\n' : ''}`
      d.feed(Buffer.from(head))
      d.feed(wsFrame(1, '{"a":1}'))
      expect([d.status, d.payloadBytes, json]).deep.equals([0, 0, []])
    }
    const { decoder: d } = decoder(true)
    d.feed(Buffer.from('nonsense\r\n\r\n'))
    expect(d.status).equals(0)
  })

  it('counts a client frame fed as the upgrade head before the first socket chunk', function () {
    const { decoder: d } = decoder()
    d.feed(Buffer.alloc(0))
    d.feed(wsFrame(1, 'hello', { mask: MASK }))
    d.feed(wsFrame(2, Buffer.alloc(200), { mask: MASK }))
    expect(d.payloadBytes).equals(205)
  })
})
