/**
 * An incremental WebSocket frame decoder (RFC 6455) for one direction of a
 * socket the fault proxy pipes, so the recording (`chatRecording.ts`) can
 * count payload bytes and read the chat hints the server sends. It only
 * reads: the bytes it is fed are piped on unchanged by the proxy.
 *
 * The server direction starts with the upstream's raw HTTP response head;
 * the decoder reads it up to its blank line, across chunks and at most
 * `MAX_HEAD_BYTES`, and takes `status` from its status line. A status other
 * than 101 is a refusal: what follows is its body, never frames. A head
 * longer than the cap leaves `status` 0 and decodes nothing.
 *
 * Only text and binary data count toward `payloadBytes`: ping, pong and
 * close do not. A complete text message whose payload is JSON is handed to
 * `onJson`; a fragmented one is joined first. A message with RSV1 set (a
 * compressed one, which the stack's servers never negotiate) counts its
 * bytes and yields nothing.
 */

export const MAX_HEAD_BYTES = 16 * 1024
/** The longest text message the decoder keeps to read as JSON. */
export const MAX_TEXT_BYTES = 1024 * 1024

const OP_CONTINUATION = 0x0
const OP_TEXT = 0x1
const OP_BINARY = 0x2

export interface FrameDecoderOptions {
  /** Whether the stream starts with an HTTP response head: the server direction. */
  responseHead?: boolean
  /** Told of each complete text message whose payload parses as JSON. */
  onJson?: (value: unknown) => void
}

interface FrameHeader {
  fin: boolean
  rsv1: boolean
  opcode: number
  mask: Buffer | null
  length: number
}

export class FrameDecoder {
  /** The response head's status: 0 until it is read, or when it is too long. */
  status = 0
  /** Text and binary payload bytes seen so far. */
  payloadBytes = 0

  private readonly onJson: (value: unknown) => void
  /** Reading the response head, then frames; `dead` reads nothing more. */
  private stage: 'head' | 'frames' | 'dead'
  private pending: Buffer = Buffer.alloc(0)
  private frame: FrameHeader | null = null
  /** Payload bytes of the current frame read so far. */
  private read = 0
  /** The data message being received, across its fragments. */
  private message: {
    opcode: number
    compressed: boolean
    parts: Buffer[]
    size: number
  } | null = null

  constructor(options: FrameDecoderOptions = {}) {
    this.stage = options.responseHead === true ? 'head' : 'frames'
    this.onJson = options.onJson ?? (() => {})
  }

  /** Whether a 101 head has been read, or there was none to read. */
  get open(): boolean {
    return this.stage === 'frames'
  }

  feed(chunk: Buffer): void {
    if (this.stage === 'dead' || chunk.length === 0) return
    this.pending =
      this.pending.length === 0 ? chunk : Buffer.concat([this.pending, chunk])
    if (this.stage === 'head' && !this.readHead()) return
    while (this.stage === 'frames') {
      if (
        this.frame == null &&
        (this.pending.length === 0 || !this.readHeader())
      )
        return
      this.readPayload()
      // A frame still open waits for its payload's next chunk.
      if (this.frame != null) return
    }
  }

  /** Reads the response head when it is all here; false until then. */
  private readHead(): boolean {
    const end = this.pending.indexOf('\r\n\r\n')
    if (end < 0) {
      if (this.pending.length > MAX_HEAD_BYTES) this.die()
      return false
    }
    if (end + 4 > MAX_HEAD_BYTES) {
      this.die()
      return false
    }
    const line = this.pending.subarray(0, this.pending.indexOf('\r\n'))
    const status = /^HTTP\/\d(?:\.\d)? (\d{3})/.exec(line.toString('latin1'))
    this.status = status == null ? 0 : Number(status[1])
    if (this.status !== 101) {
      this.die()
      return false
    }
    this.pending = this.pending.subarray(end + 4)
    this.stage = 'frames'
    return true
  }

  private die(): void {
    this.stage = 'dead'
    this.pending = Buffer.alloc(0)
  }

  /** Reads a frame's header when it is all here; false until then. */
  private readHeader(): boolean {
    const bytes = this.pending
    if (bytes.length < 2) return false
    const masked = (bytes[1] & 0x80) !== 0
    const short = bytes[1] & 0x7f
    let offset = 2
    let length = short
    if (short === 126) {
      if (bytes.length < 4) return false
      length = bytes.readUInt16BE(2)
      offset = 4
    } else if (short === 127) {
      if (bytes.length < 10) return false
      length = Number(bytes.readBigUInt64BE(2))
      offset = 10
    }
    if (bytes.length < offset + (masked ? 4 : 0)) return false
    const mask = masked ? Buffer.from(bytes.subarray(offset, offset + 4)) : null
    this.frame = {
      fin: (bytes[0] & 0x80) !== 0,
      rsv1: (bytes[0] & 0x40) !== 0,
      opcode: bytes[0] & 0x0f,
      mask,
      length
    }
    this.read = 0
    this.pending = bytes.subarray(offset + (masked ? 4 : 0))
    this.startMessage(this.frame)
    return true
  }

  private startMessage(frame: FrameHeader): void {
    if (frame.opcode === OP_TEXT || frame.opcode === OP_BINARY) {
      this.message = {
        opcode: frame.opcode,
        compressed: frame.rsv1,
        parts: [],
        size: 0
      }
    }
  }

  /** Whether the current frame carries data: text, binary or their continuation. */
  private get isData(): boolean {
    const opcode = this.frame!.opcode
    return (
      opcode === OP_TEXT ||
      opcode === OP_BINARY ||
      (opcode === OP_CONTINUATION && this.message != null)
    )
  }

  private readPayload(): void {
    const frame = this.frame!
    const take = Math.min(frame.length - this.read, this.pending.length)
    const piece = this.pending.subarray(0, take)
    this.pending = this.pending.subarray(take)
    if (this.isData) {
      this.payloadBytes += take
      const message = this.message!
      if (
        message.opcode === OP_TEXT &&
        !message.compressed &&
        message.size + take <= MAX_TEXT_BYTES
      ) {
        message.parts.push(this.unmask(piece, frame.mask, this.read))
      }
      message.size += take
    }
    this.read += take
    if (this.read === frame.length) this.endFrame()
  }

  private endFrame(): void {
    const frame = this.frame!
    const data = this.isData
    this.frame = null
    if (!data || !frame.fin) return
    const message = this.message!
    this.message = null
    if (
      message.opcode !== OP_TEXT ||
      message.compressed ||
      message.size > MAX_TEXT_BYTES
    )
      return
    let value: unknown
    try {
      value = JSON.parse(Buffer.concat(message.parts).toString('utf8'))
    } catch {
      return
    }
    this.onJson(value)
  }

  private unmask(piece: Buffer, mask: Buffer | null, from: number): Buffer {
    if (mask == null) return Buffer.from(piece)
    const out = Buffer.alloc(piece.length)
    for (let i = 0; i < piece.length; i++)
      out[i] = piece[i] ^ mask[(from + i) % 4]
    return out
  }
}

/**
 * One WebSocket frame, masked when `mask` is given, as a client sends it:
 * for tests and stand-ins that speak to the decoder.
 */
export function encodeFrame(
  opcode: number,
  payload: Buffer | string,
  options: { fin?: boolean; rsv1?: boolean; mask?: Buffer } = {}
): Buffer {
  const body = Buffer.from(payload)
  const first =
    (options.fin === false ? 0 : 0x80) |
    (options.rsv1 === true ? 0x40 : 0) |
    opcode
  const maskBit = options.mask == null ? 0 : 0x80
  let header: Buffer
  if (body.length < 126) {
    header = Buffer.from([first, maskBit | body.length])
  } else if (body.length < 65536) {
    header = Buffer.alloc(4)
    header[0] = first
    header[1] = maskBit | 126
    header.writeUInt16BE(body.length, 2)
  } else {
    header = Buffer.alloc(10)
    header[0] = first
    header[1] = maskBit | 127
    header.writeBigUInt64BE(BigInt(body.length), 2)
  }
  if (options.mask == null) return Buffer.concat([header, body])
  const masked = Buffer.from(body.map((byte, i) => byte ^ options.mask![i % 4]))
  return Buffer.concat([header, options.mask, masked])
}
