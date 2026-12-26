/**
 * Test fixtures: a fragmented HEVC init segment, and media segments whose
 * pictures carry the wall-clock SEI the way a publisher writes it — a
 * prefix SEI NAL unit ahead of the picture (`src/common/wallClockSei.ts`).
 * Shared by the segment clock's tests and the ingest's.
 */

import { encodeWallClockSei } from '../../common/wallClockSei'
import { hvcCPath, hvcCWith, initWithConfig } from './holeFiller'

export function box(type: string, payload: Buffer): Buffer {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(payload.length + 8, 0)
  head.write(type, 4, 'latin1')
  return Buffer.concat([head, payload])
}

/**
 * A prefix SEI NAL unit holding one frame's wall clock, on the server's clock
 * unless `corrected` is false.
 */
export function wallClockNal(wallMs: number, corrected = true): Buffer {
  return Buffer.from(encodeWallClockSei('hevc', { wallMs, corrected }))
}

/** An IDR slice's worth of bytes, which no SEI reader should look inside. */
export const IDR_SLICE = Buffer.from([19 << 1, 1, 0xaf, 0, 0, 1, 0x42])

/**
 * The track ids of an init segment and of the pieces made for it: FFmpeg
 * numbers the tracks in the order it lists them.
 */
function trackIds(soundFirst: boolean): { picture: number; sound: number } {
  return soundFirst ? { picture: 2, sound: 1 } : { picture: 1, sound: 2 }
}

/**
 * An init segment with one HEVC video track at `timescale`, 4-byte NAL
 * lengths, and one sound track, listed after it unless `soundFirst`.
 */
export function hevcInit(
  timescale = 90_000,
  { soundFirst = false } = {}
): Buffer {
  const ids = trackIds(soundFirst)
  const tkhd = Buffer.alloc(16)
  tkhd.writeUInt32BE(ids.picture, 12)
  const mdhd = Buffer.alloc(16)
  mdhd.writeUInt32BE(timescale, 12)
  const hdlr = Buffer.alloc(12)
  hdlr.write('vide', 8, 'latin1')
  const hvcC = Buffer.alloc(23)
  hvcC[0] = 1
  hvcC[21] = 0xf0 | 3
  // stsd's version, flags and entry count, then one `hvc1` sample entry: 78
  // bytes of its own, and its `hvcC`.
  const stsdHead = Buffer.alloc(8)
  stsdHead.writeUInt32BE(1, 4)
  const hvc1 = box('hvc1', Buffer.concat([Buffer.alloc(78), box('hvcC', hvcC)]))
  const sound = Buffer.alloc(16)
  sound.writeUInt32BE(ids.sound, 12)
  const soundMdhd = Buffer.alloc(16)
  soundMdhd.writeUInt32BE(48_000, 12)
  const soundHdlr = Buffer.alloc(12)
  soundHdlr.write('soun', 8, 'latin1')
  const pictureTrak = box(
    'trak',
    Buffer.concat([
      box('tkhd', tkhd),
      box(
        'mdia',
        Buffer.concat([
          box('mdhd', mdhd),
          box('hdlr', hdlr),
          box('minf', box('stbl', box('stsd', Buffer.concat([stsdHead, hvc1]))))
        ])
      )
    ])
  )
  const soundTrak = box(
    'trak',
    Buffer.concat([
      box('tkhd', sound),
      box(
        'mdia',
        Buffer.concat([box('mdhd', soundMdhd), box('hdlr', soundHdlr)])
      )
    ])
  )
  return Buffer.concat([
    box('ftyp', Buffer.alloc(8)),
    box(
      'moov',
      Buffer.concat(
        soundFirst ? [soundTrak, pictureTrak] : [pictureTrak, soundTrak]
      )
    )
  ])
}

/** A picture after a piece's first: its NAL units, and when it is decoded. */
export interface LaterPicture {
  decodeSec: number
  nals: Buffer[]
}

/**
 * One media segment as the HLS writer leaves it: a `sidx`, a `moof` whose
 * sound run comes first and whose video run's first sample is `nals`
 * (length-prefixed), at decode time `decodeSec`, and the `mdat`. The pictures
 * in `later` follow it in the same run, each at its own decode time. Every
 * picture has a composition offset of `compositionSec`. `soundFirst` numbers
 * the tracks as {@link hevcInit} does.
 */
export function hevcSegment(
  decodeSec: number,
  nals: Buffer[],
  {
    timescale = 90_000,
    compositionSec = 0,
    soundFirst = false,
    later = []
  }: {
    timescale?: number
    compositionSec?: number
    soundFirst?: boolean
    later?: LaterPicture[]
  } = {}
): Buffer {
  const ids = trackIds(soundFirst)
  const pictures = [{ decodeSec, nals }, ...later]
  const samples = pictures.map(picture =>
    Buffer.concat(
      picture.nals.flatMap(nal => {
        const length = Buffer.alloc(4)
        length.writeUInt32BE(nal.length, 0)
        return [length, nal]
      })
    )
  )
  const ticks = (sec: number): number => Math.round(sec * timescale)
  // To the next picture; the last lasts one frame at 30 fps.
  const durations = pictures.map((picture, at) =>
    at + 1 < pictures.length
      ? ticks(pictures[at + 1].decodeSec) - ticks(picture.decodeSec)
      : ticks(1 / 30)
  )
  const sound = Buffer.alloc(4)
  const sidx = Buffer.alloc(32)
  sidx[0] = 1
  sidx.writeUInt32BE(timescale, 8)
  sidx.writeBigUInt64BE(BigInt(Math.round(decodeSec * timescale)), 12)

  const traf = (
    trackId: number,
    decode: bigint,
    sizes: number[],
    offset: number,
    composition: number
  ): Buffer => {
    const tfhd = Buffer.alloc(8)
    tfhd.writeUInt32BE(0x020000, 0)
    tfhd.writeUInt32BE(trackId, 4)
    const tfdt = Buffer.alloc(12)
    tfdt[0] = 1
    tfdt.writeBigUInt64BE(decode, 4)
    // A run of one sample leaves its duration out.
    const timed = sizes.length > 1
    const head = Buffer.alloc(12)
    head.writeUInt32BE(0x001 | (timed ? 0x100 : 0) | 0x200 | 0x800, 0)
    head[0] = 1
    head.writeUInt32BE(sizes.length, 4)
    head.writeInt32BE(offset, 8)
    const fields = sizes.map((size, at) => {
      const field = Buffer.alloc(timed ? 12 : 8)
      if (timed) field.writeUInt32BE(durations[at], 0)
      field.writeUInt32BE(size, field.length - 8)
      field.writeInt32BE(composition, field.length - 4)
      return field
    })
    const trun = Buffer.concat([head, ...fields])
    return box(
      'traf',
      Buffer.concat([box('tfhd', tfhd), box('tfdt', tfdt), box('trun', trun)])
    )
  }
  const build = (soundOffset: number, videoOffset: number): Buffer =>
    box(
      'moof',
      Buffer.concat([
        box('mfhd', Buffer.alloc(8)),
        traf(
          ids.sound,
          BigInt(Math.round(decodeSec * 48_000)),
          [sound.length],
          soundOffset,
          0
        ),
        traf(
          ids.picture,
          BigInt(ticks(decodeSec)),
          samples.map(sample => sample.length),
          videoOffset,
          ticks(compositionSec)
        )
      ])
    )
  const size = build(0, 0).length
  const moof = build(size + 8, size + 8 + sound.length)
  return Buffer.concat([
    box('sidx', sidx),
    moof,
    box('mdat', Buffer.concat([sound, ...samples]))
  ])
}

/** Parameter sets a publisher might send: `at` tells one camera's from another's. */
export function parameterSetNals(at: number): Buffer[] {
  return [32, 33, 34].map(type => Buffer.from([type << 1, 1, at, 0xaa]))
}

/** An HEVCDecoderConfigurationRecord holding `nals`. */
export function hvcCRecord(nals: Buffer[]): Buffer {
  const head = Buffer.alloc(23)
  head[0] = 1
  head[21] = 0xf0 | 3
  return hvcCWith(head, nals)
}

/**
 * {@link hevcInit}, at `timescale` and in the order `soundFirst` gives, with
 * `nals` in its `hvcC`, and sound described by `sound`.
 */
export function configuredInit(
  nals: Buffer[],
  sound?: Buffer,
  { timescale = 90_000, soundFirst = false } = {}
): Buffer {
  const init = initWithConfig(
    hevcInit(timescale, { soundFirst }),
    hvcCRecord(nals)
  )
  if (sound == null) return init
  const length = Buffer.from([sound.length])
  const descriptors = Buffer.concat([
    Buffer.from([3, 0x80, 0x80, 0x80, 32, 0, 2, 0]),
    Buffer.from([4, 0x80, 0x80, 0x80, 20]),
    Buffer.alloc(13),
    Buffer.from([5]),
    length,
    sound,
    Buffer.from([6, 1, 2])
  ])
  const esds = box('esds', Buffer.concat([Buffer.alloc(4), descriptors]))
  const mp4a = box('mp4a', Buffer.concat([Buffer.alloc(28), esds]))
  const stsdHead = Buffer.alloc(8)
  stsdHead.writeUInt32BE(1, 4)
  const stsd = box('stsd', Buffer.concat([stsdHead, mp4a]))
  const trak = box('trak', box('mdia', box('minf', box('stbl', stsd))))
  const at = init.indexOf(Buffer.from('moov', 'latin1')) - 4
  const moovSize = init.readUInt32BE(at)
  const grown = Buffer.concat([init, trak])
  grown.writeUInt32BE(moovSize + trak.length, at)
  return grown
}

/** A video sequence header's FLV body, classic or Enhanced RTMP. */
export function hevcHeaderBody(
  kind: 'classic' | 'enhanced',
  nals: Buffer[]
): Buffer {
  const head =
    kind === 'classic'
      ? Buffer.from([0x1c, 0, 0, 0, 0])
      : Buffer.concat([Buffer.from([0x90]), Buffer.from('hvc1', 'latin1')])
  return Buffer.concat([head, hvcCRecord(nals)])
}

/** H.264 parameter sets a publisher might send: an SPS and a PPS, `at` apart. */
export function avcParameterSetNals(at: number): Buffer[] {
  return [
    Buffer.from([0x67, 0x64, 0x00, 0x28, at, 0xaa]),
    Buffer.from([0x68, at, 0xbb])
  ]
}

/** An AVCDecoderConfigurationRecord holding `nals`: its SPS, then its PPS. */
export function avcCRecord(nals: Buffer[]): Buffer {
  const sps = nals.filter(nal => (nal[0] & 0x1f) === 7)
  const pps = nals.filter(nal => (nal[0] & 0x1f) === 8)
  const listed = (units: Buffer[]): Buffer[] =>
    units.flatMap(unit => {
      const length = Buffer.alloc(2)
      length.writeUInt16BE(unit.length)
      return [length, unit]
    })
  const first = sps[0] ?? Buffer.from([0x67, 0x64, 0, 0x28])
  return Buffer.concat([
    Buffer.from([1, first[1], first[2], first[3], 0xff, 0xe0 | sps.length]),
    ...listed(sps),
    Buffer.from([pps.length]),
    ...listed(pps)
  ])
}

/**
 * {@link configuredInit}, but an H.264 track: an `avc1` sample entry whose
 * `avcC` holds `nals`.
 */
export function configuredAvcInit(nals: Buffer[], sound?: Buffer): Buffer {
  const hevc = configuredInit(parameterSetNals(0), sound)
  const path = hvcCPath(hevc)
  if (path == null) throw new Error('no hvcC to replace')
  const hvcC = path[path.length - 1]
  const entry = path[path.length - 2]
  const record = avcCRecord(nals)
  const grow = record.length - (hvcC.end - hvcC.start - hvcC.header)
  const out = Buffer.concat([
    hevc.subarray(0, hvcC.start),
    box('avcC', record),
    hevc.subarray(hvcC.end)
  ])
  for (const parent of path.slice(0, -1)) {
    out.writeUInt32BE(parent.end - parent.start + grow, parent.start)
  }
  out.write('avc1', entry.start + 4, 'latin1')
  return out
}

/** An H.264 sequence header's FLV body, classic (codec 7) or Enhanced RTMP. */
export function avcHeaderBody(
  kind: 'classic' | 'enhanced',
  nals: Buffer[]
): Buffer {
  const head =
    kind === 'classic'
      ? Buffer.from([0x17, 0, 0, 0, 0])
      : Buffer.concat([Buffer.from([0x90]), Buffer.from('avc1', 'latin1')])
  return Buffer.concat([head, avcCRecord(nals)])
}

/** An AAC sequence header's FLV body. */
export function soundHeaderBody(config: Buffer): Buffer {
  return Buffer.concat([Buffer.from([0xaf, 0]), config])
}
