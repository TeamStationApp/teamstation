import { execFileSync, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect } from 'chai'
import { after, before, describe, it } from 'mocha'

import {
  MEDIA_PLAYLIST,
  remuxToHlsArgs,
  VIDEO_FILE
} from '../../src/server/media/ffmpeg'
import { programmeArgs } from './remux'
import {
  rewritePlaylist,
  STREAM_ROUTE,
  type StreamSource,
  stripToVideo,
  videoTrackIdOf
} from './streamFaults'

/**
 * The `no-audio` strip against the real FFmpeg: a stripped map and segments
 * hold one stream, `video`, whose decode times, packets and frames are the
 * source's exactly, for H.264 and for the stack's HEVC programme, in the
 * `segments` layout and the `single-file` (byte-range) one. With
 * `STREAM_FAULTS_OUT=<dir>` it also writes the proving artifacts there.
 */

const FFMPEG = process.env.TS_FFMPEG ?? 'ffmpeg'
const FFPROBE = FFMPEG.replace(/ffmpeg$/, 'ffprobe')
const OUT = process.env.STREAM_FAULTS_OUT

/** Every probe, as its command line and its output, for `strip-probe.log`. */
const probeLog: string[] = []

function tool(dir: string, file: string, args: string[]): string {
  const result = spawnSync(file, args, { cwd: dir, encoding: 'utf8' })
  if (result.status !== 0)
    throw new Error(`${file} ${args.join(' ')}: ${result.stderr}`)
  return result.stdout
}

/** Runs a probe in `dir` and logs it as `$ <command>` and its output. */
function probe(dir: string, file: string, args: string[]): string {
  const result = spawnSync(file, args, { cwd: dir, encoding: 'utf8' })
  const name = file === FFMPEG ? 'ffmpeg' : 'ffprobe'
  probeLog.push(`$ ${name} ${args.join(' ')}`, result.stdout + result.stderr)
  if (result.status !== 0)
    throw new Error(`${name} ${args.join(' ')}: ${result.stderr}`)
  return result.stdout + result.stderr
}

/** The file's streams' types; an HLS playlist's programs list them again, so read `streams`. */
const streams = (dir: string, file: string): string[] =>
  (
    JSON.parse(
      probe(dir, FFPROBE, [
        ...['-v', 'error', '-show_entries', 'stream=codec_type'],
        ...['-of', 'json', file]
      ])
    ) as { streams: Array<{ codec_type: string }> }
  ).streams.map(row => row.codec_type)

const packets = (dir: string, file: string): string =>
  probe(dir, FFPROBE, [
    ...['-v', 'error', '-select_streams', 'v'],
    ...['-show_entries', 'packet=pts,dts', '-of', 'csv=p=0', file]
  ])

/** The md5 column of `ffmpeg -map 0:v -f framemd5`, one per frame. */
const frameMd5s = (dir: string, file: string): string[] =>
  probe(dir, FFMPEG, [
    '-v',
    'error',
    '-i',
    file,
    '-map',
    '0:v',
    '-f',
    'framemd5',
    '-'
  ])
    .split('\n')
    .filter(line => line !== '' && !line.startsWith('#'))
    .map(line => line.split(',').at(-1)!.trim())

/** The first video `tfdt` of a segment. */
function videoTfdt(segment: Buffer, track: number): number {
  const walk = (
    start: number,
    end: number,
    inTraf: boolean
  ): number | undefined => {
    let at = start
    let track0: number | undefined
    while (at + 8 <= end) {
      const size = segment.readUInt32BE(at)
      const type = segment.toString('latin1', at + 4, at + 8)
      if (type === 'moof' || type === 'traf') {
        const found = walk(at + 8, at + size, type === 'traf')
        if (found != null) return found
      }
      if (inTraf && type === 'tfhd') track0 = segment.readUInt32BE(at + 12)
      if (inTraf && type === 'tfdt' && track0 === track)
        return segment[at + 8] === 1
          ? Number(segment.readBigUInt64BE(at + 12))
          : segment.readUInt32BE(at + 12)
      at += size
    }
    return undefined
  }
  const found = walk(0, segment.length, false)
  if (found == null) throw new Error(`no tfdt of track ${track}`)
  return found
}

function ffmpegMissing(): string | undefined {
  const result = spawnSync(FFMPEG, ['-version'], { encoding: 'utf8' })
  return result.status === 0 ? undefined : `${FFMPEG} does not run`
}

describe('the no-audio strip, with the real FFmpeg', function () {
  this.timeout(180_000)
  let root: string

  before(function () {
    const missing = ffmpegMissing()
    if (missing != null) {
      // The gate's integration tier has FFmpeg: there its absence is a failure.
      if (process.env.GATE_INTEGRATION === '1')
        throw new Error(`streamFaults.integration needs FFmpeg: ${missing}`)
      console.log(`skipping the stream fault strip: ${missing}`)
      this.skip()
    }
    root = mkdtempSync(join(tmpdir(), 'stream-faults-integration-'))
  })

  after(function () {
    if (root != null) rmSync(root, { recursive: true, force: true })
    if (OUT != null && probeLog.length > 0)
      writeFileSync(join(OUT, 'strip-probe.log'), `${probeLog.join('\n')}\n`)
  })

  /** `init.mp4`, `src1.m4s` and `src2.m4s` stripped, and the checks every sample passes. */
  function stripAndCheck(dir: string, expectedTfdt?: number): void {
    const read = (name: string): Buffer => readFileSync(join(dir, name))
    const init = read('init.mp4')
    const track = videoTrackIdOf(init)
    const source = ['init.mp4', 'src1.m4s', 'src2.m4s'].map(read)
    const stripped = source.map(bytes => stripToVideo(bytes, track))
    writeFileSync(join(dir, 'in1.mp4'), Buffer.concat(source.slice(0, 2)))
    writeFileSync(join(dir, 'out1.mp4'), Buffer.concat(stripped.slice(0, 2)))
    writeFileSync(join(dir, 'source.mp4'), Buffer.concat(source))
    writeFileSync(join(dir, 'video-only.mp4'), Buffer.concat(stripped))
    probeLog.push(`# ${dir.split('/').at(-1)}: video track ${track}`)

    expect(streams(dir, 'in1.mp4')).deep.equals(['video', 'audio'])
    expect(streams(dir, 'out1.mp4')).deep.equals(['video'])
    const tfdt = videoTfdt(stripped[1], track)
    expect(tfdt).equals(videoTfdt(source[1], track))
    if (expectedTfdt != null) expect(tfdt).equals(expectedTfdt)
    probeLog.push(
      `# src1 video tfdt: source ${videoTfdt(source[1], track)}, stripped ${tfdt}`
    )
    const sourcePackets = packets(dir, 'in1.mp4')
    expect(sourcePackets.trim().split('\n').length).greaterThan(30)
    expect(packets(dir, 'out1.mp4')).equals(sourcePackets)
    const sourceFrames = frameMd5s(dir, 'in1.mp4')
    expect(frameMd5s(dir, 'out1.mp4')).deep.equals(sourceFrames)
    expect(
      probe(dir, FFMPEG, [
        '-v',
        'error',
        '-i',
        'video-only.mp4',
        '-f',
        'null',
        '-'
      ])
    ).equals('')
  }

  it('keeps the H.264 sample’s video exactly, with no sound', function () {
    const dir = join(root, 'h264')
    mkdirSync(dir)
    tool(dir, FFMPEG, [
      ...['-hide_banner', '-loglevel', 'error', '-y'],
      ...['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=30'],
      ...[
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:sample_rate=48000',
        '-t',
        '8'
      ],
      ...[
        '-c:v',
        'libx264',
        '-g',
        '60',
        '-keyint_min',
        '60',
        '-sc_threshold',
        '0'
      ],
      ...[
        '-c:a',
        'aac',
        '-f',
        'hls',
        '-hls_time',
        '2',
        '-hls_segment_type',
        'fmp4'
      ],
      ...[
        '-hls_fmp4_init_filename',
        'init.mp4',
        '-hls_segment_filename',
        'src%d.m4s'
      ],
      ...['-hls_playlist_type', 'vod', 'index.m3u8']
    ])
    stripAndCheck(dir, 30720)
    if (OUT != null) {
      copyFileSync(join(dir, 'source.mp4'), join(OUT, 'strip-source.mp4'))
      copyFileSync(
        join(dir, 'video-only.mp4'),
        join(OUT, 'strip-video-only.mp4')
      )
    }
  })

  /** The stack's programme (`programmeArgs`), HEVC with B-frames and 440 Hz AAC. */
  function programme(dir: string): void {
    const args = programmeArgs(8, 'programme.mp4')
    tool(dir, FFMPEG, args)
  }

  it('keeps the HEVC programme’s video exactly in the segments layout', function () {
    const dir = join(root, 'hevc')
    mkdirSync(dir)
    programme(dir)
    tool(dir, FFMPEG, [
      ...[
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-i',
        'programme.mp4',
        '-c',
        'copy'
      ],
      ...['-f', 'hls', '-hls_time', '2', '-hls_segment_type', 'fmp4'],
      ...[
        '-hls_fmp4_init_filename',
        'init.mp4',
        '-hls_segment_filename',
        'src%d.m4s'
      ],
      ...['-hls_playlist_type', 'vod', 'index.m3u8']
    ])
    stripAndCheck(dir)
  })

  it('keeps the HEVC programme’s video exactly in the single-file layout, each range cut and stripped', function () {
    const dir = join(root, 'single')
    mkdirSync(dir)
    programme(dir)
    const out = join(dir, 'single')
    mkdirSync(out)
    execFileSync(
      FFMPEG,
      remuxToHlsArgs({
        input: join(dir, 'programme.mp4'),
        outDir: out,
        segmentSeconds: 2,
        layout: 'single-file'
      })
    )
    const original = readFileSync(join(out, MEDIA_PLAYLIST), 'utf8')
    expect(original).match(/#EXT-X-MAP:URI="video\.mp4",BYTERANGE="\d+@0"/)
    expect(original).includes('#EXT-X-BYTERANGE:')
    const movie = readFileSync(join(out, VIDEO_FILE))
    const sources: StreamSource[] = []
    const rewritten = rewritePlaylist(
      original,
      `file://${out}/${MEDIA_PLAYLIST}`,
      source => sources.push(source) - 1
    )
    expect(rewritten).not.equals(null)
    expect(rewritten!.text).not.includes('BYTERANGE')
    expect(sources[0].kind).equals('map')
    expect(rewritten!.segments).equals(sources.length - 1)
    const slices = sources.map(source => {
      expect(source.url).equals(`file://${out}/${VIDEO_FILE}`)
      return movie.subarray(source.offset, source.offset! + source.length!)
    })
    const track = videoTrackIdOf(slices[0])
    const nameOf = (n: number): string => (n === 0 ? 'init.mp4' : `${n}.m4s`)
    for (const [kind, pieces] of [
      ['cut', slices],
      ['stripped', slices.map(slice => stripToVideo(slice, track))]
    ] as const) {
      mkdirSync(join(out, kind))
      pieces.forEach((piece, n) => {
        writeFileSync(join(out, kind, nameOf(n)), piece)
      })
      writeFileSync(
        join(out, kind, MEDIA_PLAYLIST),
        rewritten!.text.replace(
          // Each URI is `<route><n>/<name>`: the name is the range's file's.
          new RegExp(`${STREAM_ROUTE}(\\d+)/[^\\s"]+`, 'g'),
          (_all, n: string) => nameOf(Number(n))
        )
      )
    }
    probeLog.push(
      `# single-file: ${sources.length - 1} ranges of ${VIDEO_FILE}, video track ${track}`
    )
    const originalFrames = frameMd5s(out, MEDIA_PLAYLIST)
    expect(originalFrames.length).equals(240)
    expect(frameMd5s(out, `cut/${MEDIA_PLAYLIST}`)).deep.equals(originalFrames)
    expect(frameMd5s(out, `stripped/${MEDIA_PLAYLIST}`)).deep.equals(
      originalFrames
    )
    expect(streams(out, `stripped/${MEDIA_PLAYLIST}`)).deep.equals(['video'])
    expect(streams(out, MEDIA_PLAYLIST)).deep.equals(['video', 'audio'])
  })
})
