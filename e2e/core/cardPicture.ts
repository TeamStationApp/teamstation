import { spawn } from 'node:child_process'

import { toolPath } from './tools'

/**
 * Two pictures of an Apple TV, from the HDMI capture card attached to it. The
 * card serves the TV's picture as an RTSP stream, video included; FFmpeg reads
 * it once for the two pictures of a look.
 *
 * The card's address is a testing secret. FFmpeg is given it on its standard
 * input, never as an argument, so no process list shows it, and FFmpeg's own
 * text, which repeats it, never leaves this module: an error names one of a
 * fixed list of causes instead.
 */

/** How far apart the two pictures of a look are: not a whole number of seconds, so the burned-in milliseconds never nearly repeat. */
export const PICTURE_GAP_SEC = 1.3

/** How long the two pictures may take together, the connection included. */
export const CARD_LIMIT_MS = 10_000

/** The protocols an RTSP address needs, beside the pipe the script comes in on. */
const CARD_PROTOCOLS = 'pipe,rtsp,rtsps,rtp,tcp,tls,crypto'

const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a
])
/** A whole PNG's last chunk, which has no data. */
const PNG_END = Buffer.from([
  0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82
])

/** An address that cannot add a line or a directive to the script. */
const CARD_ADDRESS = /^rtsps?:\/\/[^\s'"\\\p{Cc}]+$/u

/** What FFmpeg says of a stream it could not read, and the cause an error gives for it. */
const CAUSES: ReadonlyArray<[RegExp, string]> = [
  [/connection refused/i, 'the connection was refused'],
  [/timed out/i, 'the connection timed out'],
  [
    /no route to host|network is unreachable|host is (?:down|unreachable)/i,
    'the host could not be reached'
  ],
  [
    /failed to resolve hostname|name or service not known|nodename nor servname/i,
    'its name did not resolve'
  ],
  [
    /401 unauthorized|403 forbidden|authorization failed|access denied/i,
    'access was refused'
  ],
  [/404 (?:stream )?not found|server returned 404/i, 'there is no such stream'],
  [
    /invalid data found|matches no streams|does not contain any stream|could not find codec/i,
    'the data was not video'
  ]
]

/** The script FFmpeg's concat reader takes on its standard input: the stream, and how to open it. */
export function cardScript(source: string): string {
  return [
    'ffconcat version 1.0',
    `file '${source}'`,
    'option rtsp_transport tcp',
    `option timeout ${CARD_LIMIT_MS * 1000}`,
    'option probesize 1000000',
    'option analyzeduration 1000000',
    ''
  ].join('\n')
}

/**
 * FFmpeg's arguments: the script from standard input, and two PNGs to
 * standard output. The first is a key frame and the second is decoded on from
 * it, so neither is pieced together from parts of frames.
 */
export function cardArgs(protocols = CARD_PROTOCOLS): string[] {
  return [
    ...['-nostdin', '-hide_banner', '-loglevel', 'error'],
    ...['-protocol_whitelist', protocols],
    ...['-f', 'concat', '-safe', '0', '-i', 'pipe:0'],
    '-an',
    '-vf',
    `select='if(isnan(prev_selected_t),key,gte(t-prev_selected_t,${PICTURE_GAP_SEC}))'`,
    ...['-fps_mode', 'passthrough', '-frames:v', '2'],
    ...['-c:v', 'png', '-f', 'image2pipe', 'pipe:1']
  ]
}

/** The whole PNGs in FFmpeg's output, in order. */
export function splitPngs(output: Buffer): Buffer[] {
  const starts: number[] = []
  let at = output.indexOf(PNG_SIGNATURE)
  while (at >= 0) {
    starts.push(at)
    at = output.indexOf(PNG_SIGNATURE, at + PNG_SIGNATURE.length)
  }
  return starts
    .map((start, index) => output.subarray(start, starts[index + 1]))
    .filter(png => png.subarray(-PNG_END.length).equals(PNG_END))
}

/** Why FFmpeg gave no two pictures, in words that hold nothing of what it said. */
function causeOf(said: string, code: number | null): string {
  const known = CAUSES.find(([pattern]) => pattern.test(said))
  return known?.[1] ?? `FFmpeg ended with exit ${String(code)}`
}

export interface CardOptions {
  /** How FFmpeg is started; a stand-in in the tests. */
  spawnTool?: typeof spawn
  ffmpeg?: string
  limitMs?: number
}

/**
 * The two pictures of one look, as PNGs `PICTURE_GAP_SEC` apart, from the
 * card's stream: one FFmpeg process and one connection. Rejects with a
 * sentence that never holds the address.
 */
export async function readCardPictures(
  url: string,
  options: CardOptions = {}
): Promise<[Uint8Array, Uint8Array]> {
  if (!CARD_ADDRESS.test(url)) {
    throw new Error('its address is not an rtsp:// or rtsps:// address')
  }
  const limitMs = options.limitMs ?? CARD_LIMIT_MS
  return await new Promise((resolve, reject) => {
    const child = (options.spawnTool ?? spawn)(
      options.ffmpeg ?? toolPath('ffmpeg'),
      cardArgs(),
      { stdio: ['pipe', 'pipe', 'pipe'] }
    )
    const chunks: Buffer[] = []
    let said = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`it gave no two pictures within ${limitMs / 1000} s`))
    }, limitMs)
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk))
    child.stderr.on('data', (chunk: Buffer) => {
      said = (said + chunk.toString('utf8')).slice(-4000)
    })
    child.on('error', () => {
      clearTimeout(timer)
      reject(new Error('FFmpeg could not start'))
    })
    child.on('close', code => {
      clearTimeout(timer)
      const pictures = splitPngs(Buffer.concat(chunks))
      if (pictures.length >= 2) {
        resolve([new Uint8Array(pictures[0]), new Uint8Array(pictures[1])])
      } else if (code !== 0) {
        reject(new Error(causeOf(said, code)))
      } else {
        reject(new Error(`it gave ${pictures.length} of the 2 pictures`))
      }
    })
    // FFmpeg may end before it has read the script: its exit says why.
    child.stdin.on('error', () => undefined)
    child.stdin.end(cardScript(url))
  })
}
