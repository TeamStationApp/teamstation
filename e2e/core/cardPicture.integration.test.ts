import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { before, describe, it } from 'mocha'
import { PNG } from 'pngjs'

import {
  CARD_LIMIT_MS,
  cardArgs,
  cardScript,
  PICTURE_GAP_SEC,
  readCardPictures,
  splitPngs
} from './cardPicture'

/** The FFmpeg the runner hands over, which `npm run e2e.install` installs: by path, never the machine's own. */
const FFMPEG = join(
  __dirname,
  '../runner/node_modules/ffmpeg-static',
  process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
)

/** A loopback port nothing listens on: one just let go of. */
async function closedPort(): Promise<number> {
  const server = createServer()
  await new Promise<void>(resolve => {
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address() as { port: number }
  await new Promise(resolve => server.close(resolve))
  return port
}

describe('the capture card read with the installed FFmpeg', function () {
  before(function () {
    expect(existsSync(FFMPEG), 'run npm run e2e.install first').equals(true)
  })

  it('refuses an address nothing answers at, within the limit and without naming it', async function () {
    const port = await closedPort()
    const started = Date.now()
    const error = await readCardPictures(
      `rtsp://viewer:hunter2@127.0.0.1:${port}/tv`,
      { ffmpeg: FFMPEG }
    ).then(
      () => new Error('no refusal'),
      (reason: unknown) => reason as Error
    )
    expect(Date.now() - started).lessThan(CARD_LIMIT_MS)
    expect(error.message).equals('the connection was refused')
    for (const part of [String(port), '127.0.0.1', 'viewer', 'hunter2'])
      expect(error.message).not.contains(part)
  })

  it('takes two whole pictures 1.3 s apart, from a key frame on, by the script and the arguments the card gets', function () {
    const dir = mkdtempSync(join(tmpdir(), 'card-picture-'))
    const video = join(dir, 'moving.mp4')
    try {
      // Its grey steps up by 2 a frame at 30 a second, so a picture's shade
      // says which frame it is.
      const made = spawnSync(FFMPEG, [
        ...['-nostdin', '-loglevel', 'error', '-f', 'lavfi'],
        ...[
          '-i',
          "color=black:s=320x180:r=30:d=3,geq=lum='16+2*N':cb=128:cr=128"
        ],
        ...['-c:v', 'libx264', '-qp', '0', '-g', '10', '-pix_fmt', 'yuv420p'],
        ...['-y', video]
      ])
      expect(made.status, String(made.stderr)).equals(0)
      // Only an RTSP address passes `readCardPictures`; its own script and
      // arguments are run here on a file.
      const read = spawnSync(FFMPEG, cardArgs('file,pipe'), {
        // Named with its protocol: a bare path is taken as relative to the pipe.
        input: cardScript(`file:${video}`),
        maxBuffer: 1 << 26
      })
      expect(read.status, String(read.stderr)).equals(0)
      const pictures = splitPngs(read.stdout).map(png => PNG.sync.read(png))
      expect(pictures.map(p => [p.width, p.height])).deep.equals([
        [320, 180],
        [320, 180]
      ])
      const shade = (png: PNG): number => png.data[(90 * 320 + 160) * 4]
      // Two steps of luma a frame, over the 219 a full range is spread on.
      const frames = ((shade(pictures[1]) - shade(pictures[0])) * 219) / 255 / 2
      expect(shade(pictures[0])).lessThan(3)
      expect(frames / 30).closeTo(PICTURE_GAP_SEC, 0.07)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
