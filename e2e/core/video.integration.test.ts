import { spawn, type SpawnOptions, spawnSync } from 'node:child_process'
import { mkdtempSync, rmdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import { toolPath } from './tools'
import {
  decodeFirstFrame,
  eachGrayFrame,
  frames,
  peakLevel,
  type StreamTool
} from './video'

/**
 * A stand-in for FFmpeg, a real process: it logs `logBytes` to stderr, then
 * ` end`, then sends one 2×2 gray frame and exits. Its writes block once a
 * pipe nobody reads holds 64 KB, as FFmpeg's do when a long phone
 * recording's repeated timestamps log a line a frame.
 */
const standIn = (logBytes: number): StreamTool =>
  ((_file: string, _args: readonly string[], options: SpawnOptions) =>
    spawn(
      'sh',
      [
        '-c',
        `head -c ${logBytes} /dev/zero | tr '\\0' x >&2; printf ' end' >&2; printf '\\001\\002\\003\\004'`
      ],
      options
    )) as unknown as StreamTool

describe('the video layer: a real FFmpeg’s log', function () {
  it('reads past a log bigger than a pipe holds', async function () {
    this.timeout(10_000)
    const size = { width: 2, height: 2 }
    const big = 200 * 1024
    expect(
      await eachGrayFrame('e.mp4', size, () => undefined, standIn(big))
    ).equals(1)
    expect(
      await frames('e.mp4', { ...size, x: 0, y: 0 }, standIn(big))
    ).has.length(1)
    expect(
      await decodeFirstFrame('e.mp4', { pixFmt: 'gray' }, standIn(big))
    ).deep.equals(Uint8Array.from([1, 2, 3, 4]))
  })

  it('hears a 60 ms click in five silent seconds, and nothing in silence', function () {
    this.timeout(30_000)
    const dir = mkdtempSync(join(tmpdir(), 'peak-level-'))
    try {
      const sound = (name: string, source: string): string => {
        const file = join(dir, name)
        const made = spawnSync(
          toolPath('ffmpeg'),
          [
            ...['-hide_banner', '-f', 'lavfi', '-i', `${source}:d=5`],
            ...['-c:a', 'aac', file]
          ],
          { encoding: 'utf8' }
        )
        expect(made.status, made.stderr).equals(0)
        return file
      }
      const click = "aevalsrc='0.5*sin(2*PI*1000*t)*between(t,2,2.06)'"
      expect(peakLevel(sound('click.m4a', click))).greaterThan(-50)
      expect(peakLevel(sound('silence.m4a', 'aevalsrc=0'))).lessThan(-50)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('the video layer: a phone’s recording', function () {
  it('reads each frame once, however unevenly they were filmed', async function () {
    this.timeout(20_000)
    const dir = mkdtempSync(join(tmpdir(), 'uneven-film-'))
    const film = join(dir, 'uneven.mp4')
    try {
      // 14 frames over two seconds, some 1/60 s apart and some far: a phone
      // films a frame when its screen changes. FFmpeg takes it for 60 a second.
      const made = spawnSync(
        toolPath('ffmpeg'),
        [
          ...['-nostdin', '-loglevel', 'error', '-f', 'lavfi'],
          ...['-i', 'testsrc2=size=64x64:rate=60:duration=2'],
          '-vf',
          "select='eq(n,0)+between(n,30,36)+eq(n,50)+between(n,90,93)+eq(n,110)'",
          ...['-fps_mode', 'passthrough', '-c:v', 'libx264'],
          ...['-pix_fmt', 'yuv420p', film]
        ],
        { encoding: 'utf8' }
      )
      expect(made.status, made.stderr).equals(0)
      expect(
        await frames(film, { width: 64, height: 64, x: 0, y: 0 })
      ).has.length(14)
    } finally {
      rmSync(film, { force: true })
      rmdirSync(dir)
    }
  })
})
