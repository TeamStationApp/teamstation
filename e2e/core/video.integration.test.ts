import { spawn, type SpawnOptions } from 'node:child_process'

import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  decodeFirstFrame,
  eachGrayFrame,
  frames,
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
})
