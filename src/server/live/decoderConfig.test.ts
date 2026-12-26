import { expect } from 'chai'
import { describe, it } from 'mocha'

import {
  avcHeaderOf,
  configurationOfInit,
  type DecoderConfiguration,
  headerConfiguration,
  hevcHeaderOf,
  publishDiffers,
  silenceFor,
  soundHeaderOf
} from './decoderConfig'
import {
  avcHeaderBody,
  avcParameterSetNals,
  configuredAvcInit,
  configuredInit,
  hevcHeaderBody,
  hevcInit,
  parameterSetNals,
  soundHeaderBody
} from './frameWallFixture'

const SOUND = Buffer.from([0x11, 0x90])
const OTHER_SOUND = Buffer.from([0x12, 0x10])

describe('what the picture in a sequence header is decoded with', function () {
  const hevc = (nals: Buffer[]): string | undefined =>
    headerConfiguration({
      hevcHeader: hevcHeaderOf(hevcHeaderBody('enhanced', nals))
    })
  const avc = (nals: Buffer[]): string | undefined =>
    headerConfiguration({
      avcHeader: avcHeaderOf(avcHeaderBody('classic', nals))
    })

  it('is the same for the same parameter sets, in any order and with any SEI', function () {
    const [vps, sps, pps] = parameterSetNals(1)
    const sei = Buffer.from([39 << 1, 1, 4, 9])
    expect(hevc([vps, sps, pps])).not.equals(undefined)
    expect(hevc([pps, sei, sps, vps])).equals(hevc([vps, sps, pps]))
    expect(avc(avcParameterSetNals(1))).equals(
      avc([...avcParameterSetNals(1)].reverse())
    )
  })

  it('differs with any parameter set, and with the codec', function () {
    const [vps, sps, pps] = parameterSetNals(1)
    for (const other of [
      [parameterSetNals(2)[0], sps, pps],
      [vps, parameterSetNals(2)[1], pps],
      [vps, sps, parameterSetNals(2)[2]]
    ])
      expect(hevc(other)).not.equals(hevc([vps, sps, pps]))
    const [avcSps, avcPps] = avcParameterSetNals(1)
    expect(avc([avcSps, avcParameterSetNals(2)[1]])).not.equals(
      avc([avcSps, avcPps])
    )
    expect(avc([avcSps, avcPps])).not.equals(hevc([vps, sps, pps]))
  })

  it('says nothing for no header, one with no parameter set, or a damaged one', function () {
    expect(headerConfiguration({})).equals(undefined)
    expect(hevc([])).equals(undefined)
    for (const damaged of [Buffer.from([1]), Buffer.alloc(24, 0xff)]) {
      expect(headerConfiguration({ hevcHeader: damaged })).equals(undefined)
      expect(headerConfiguration({ avcHeader: damaged })).equals(undefined)
    }
  })
})

describe("whether a publish can share a recording's init segment", function () {
  const held = configurationOfInit(configuredInit(parameterSetNals(1), SOUND))!

  it("reads an init segment's parameter sets and sound", function () {
    expect(held.parameterSets).length(3)
    expect(held.sound?.equals(SOUND)).equals(true)
  })

  it('reads an init segment with no sound track as having none', function () {
    const silent = configurationOfInit(configuredInit(parameterSetNals(1)))
    expect(silent?.parameterSets).length(3)
    expect(silent?.sound).equals(undefined)
  })

  it('finds no sound in an esds without a decoder configuration', function () {
    const init = configuredInit(parameterSetNals(1), SOUND)
    // The tag of the configuration, which comes after its length's own byte.
    init[init.indexOf(SOUND) - 2] = 7
    const config = configurationOfInit(init)
    expect(config?.parameterSets).length(3)
    expect(config?.sound).equals(undefined)
  })

  it('leaves out anything that is not a parameter set', function () {
    const sei = Buffer.from([39 << 1, 1, 9])
    const withSei = configurationOfInit(
      configuredInit([...parameterSetNals(1), sei])
    )
    expect(withSei?.parameterSets).deep.equals(held.parameterSets)
  })

  it('says nothing of an init segment with no hvcC, or a damaged one', function () {
    expect(configurationOfInit(Buffer.alloc(0))).equals(undefined)
    expect(configurationOfInit(Buffer.from('not a box'))).equals(undefined)
    const damaged = hevcInit()
    const hvcC = damaged.indexOf(Buffer.from('hvcC', 'latin1'))
    damaged[hvcC + 4 + 22] = 40
    expect(configurationOfInit(damaged)).equals(undefined)
  })

  for (const kind of ['classic', 'enhanced'] as const) {
    it(`finds the record in a ${kind} sequence header`, function () {
      const body = hevcHeaderBody(kind, parameterSetNals(1))
      const heard = (header: Buffer): boolean =>
        publishDiffers(held, {
          hevcHeader: hevcHeaderOf(header),
          soundHeader: SOUND
        })
      expect(heard(body)).equals(false)
      expect(heard(hevcHeaderBody(kind, parameterSetNals(2)))).equals(true)
    })
  }

  it('takes nothing else for a sequence header', function () {
    expect(hevcHeaderOf(undefined)).equals(undefined)
    expect(hevcHeaderOf(Buffer.from([0x1c, 0, 0, 0, 0]))).equals(undefined)
    const coded = hevcHeaderBody('classic', parameterSetNals(1))
    coded[1] = 1
    expect(hevcHeaderOf(coded), 'a picture').equals(undefined)
    const h264 = hevcHeaderBody('classic', parameterSetNals(1))
    h264[0] = 0x17
    expect(hevcHeaderOf(h264), 'H.264').equals(undefined)
    const av1 = hevcHeaderBody('enhanced', parameterSetNals(1))
    av1.write('av01', 1, 'latin1')
    expect(hevcHeaderOf(av1), 'another fourcc').equals(undefined)
    const framePacket = hevcHeaderBody('enhanced', parameterSetNals(1))
    framePacket[0] = 0x91
    expect(hevcHeaderOf(framePacket), 'a coded frame').equals(undefined)
  })

  it('reads an AAC sequence header and nothing else', function () {
    expect(soundHeaderOf(soundHeaderBody(SOUND))?.equals(SOUND)).equals(true)
    expect(soundHeaderOf(undefined)).equals(undefined)
    expect(soundHeaderOf(Buffer.from([0xaf, 0]))).equals(undefined)
    expect(soundHeaderOf(Buffer.from([0xaf, 1, 1])), 'sound').equals(undefined)
    expect(soundHeaderOf(Buffer.from([0x2f, 0, 1])), 'MP3').equals(undefined)
  })

  it('has nothing to say a publish matches before a header arrives', function () {
    expect(publishDiffers(held, {})).equals(true)
  })

  it('takes an unreadable header for a difference', function () {
    const cut = hevcHeaderOf(
      hevcHeaderBody('classic', parameterSetNals(1))
    )!.subarray(0, 26)
    expect(publishDiffers(held, { hevcHeader: cut })).equals(true)
  })

  const header = hevcHeaderOf(hevcHeaderBody('classic', parameterSetNals(1)))

  it('compares sound when both sides have shown it', function () {
    expect(
      publishDiffers(held, { hevcHeader: header, soundHeader: SOUND })
    ).equals(false)
    expect(
      publishDiffers(held, { hevcHeader: header, soundHeader: OTHER_SOUND })
    ).equals(true)
  })

  it('takes only a sound header as sound, whatever the metadata says', function () {
    expect(publishDiffers(held, { hevcHeader: header })).equals(true)
    expect(
      publishDiffers(held, { hevcHeader: header, says: { noSound: false } })
    ).equals(true)
    expect(
      publishDiffers(held, { hevcHeader: header, says: { noSound: true } })
    ).equals(true)
    expect(
      publishDiffers(held, {
        hevcHeader: header,
        soundHeader: SOUND,
        says: { noSound: true }
      }),
      'its header outranks its metadata'
    ).equals(false)
  })

  it('takes sound the recording never had for a difference', function () {
    const silent = configurationOfInit(configuredInit(parameterSetNals(1)))!
    expect(
      publishDiffers(silent, { hevcHeader: header, soundHeader: SOUND })
    ).equals(true)
    expect(publishDiffers(silent, { hevcHeader: header })).equals(false)
    expect(
      publishDiffers(silent, { hevcHeader: header, says: { noSound: false } }),
      'metadata is no sound'
    ).equals(false)
  })
})

describe("whether an H.264 publish can share a recording's init segment", function () {
  const held = configurationOfInit(
    configuredAvcInit(avcParameterSetNals(1), SOUND)
  )!
  const header = (
    at: number,
    kind: 'classic' | 'enhanced' = 'classic'
  ): Buffer | undefined =>
    avcHeaderOf(avcHeaderBody(kind, avcParameterSetNals(at)))

  it("reads an avc1 init segment's SPS and PPS as H.264, and an hvc1 one as HEVC", function () {
    expect(held.family).equals('h264')
    expect(held.parameterSets).deep.equals(
      avcParameterSetNals(1)
        .map(nal => nal.toString('hex'))
        .sort()
    )
    expect(held.sound?.equals(SOUND)).equals(true)
    expect(
      configurationOfInit(configuredInit(parameterSetNals(1)))?.family
    ).equals('hevc')
  })

  it('leaves out anything in an avcC that is not a parameter set', function () {
    const init = configuredAvcInit([
      ...avcParameterSetNals(1),
      Buffer.from([0x67, 0x42, 0, 0x1e, 9, 9])
    ])
    // The second SPS, made an SEI where only parameter sets belong.
    init[init.indexOf(Buffer.from([0x67, 0x42, 0, 0x1e, 9, 9]))] = 0x06
    expect(configurationOfInit(init)?.parameterSets).deep.equals(
      held.parameterSets
    )
  })

  it('says nothing of a damaged avcC', function () {
    const damaged = configuredAvcInit(avcParameterSetNals(1))
    const avcC = damaged.indexOf(Buffer.from('avcC', 'latin1'))
    // The SPS's length, now running past the end of the box.
    damaged.writeUInt16BE(0x4000, avcC + 4 + 6)
    expect(configurationOfInit(damaged)).equals(undefined)
  })

  for (const kind of ['classic', 'enhanced'] as const) {
    it(`finds the record in a ${kind} H.264 sequence header`, function () {
      expect(
        publishDiffers(held, { avcHeader: header(1, kind), soundHeader: SOUND })
      ).equals(false)
      expect(
        publishDiffers(held, { avcHeader: header(2, kind), soundHeader: SOUND })
      ).equals(true)
    })
  }

  it('takes no other packet for an H.264 sequence header', function () {
    expect(avcHeaderOf(undefined)).equals(undefined)
    expect(avcHeaderOf(Buffer.from([0x17, 0, 0, 0, 0]))).equals(undefined)
    const coded = avcHeaderBody('classic', avcParameterSetNals(1))
    coded[1] = 1
    expect(avcHeaderOf(coded), 'a picture').equals(undefined)
    const hevc = hevcHeaderBody('classic', parameterSetNals(1))
    expect(avcHeaderOf(hevc), 'HEVC').equals(undefined)
    expect(
      avcHeaderOf(hevcHeaderBody('enhanced', parameterSetNals(1))),
      'the hvc1 fourcc'
    ).equals(undefined)
    const frame = avcHeaderBody('enhanced', avcParameterSetNals(1))
    frame[0] = 0x91
    expect(avcHeaderOf(frame), 'a coded frame').equals(undefined)
  })

  it("compares the header of the recording's own codec", function () {
    const hevcHeader = hevcHeaderOf(
      hevcHeaderBody('classic', parameterSetNals(1))
    )
    expect(
      publishDiffers(held, { hevcHeader, soundHeader: SOUND }),
      'an H.264 recording and only an HEVC header'
    ).equals(true)
    const hevcHeld = configurationOfInit(
      configuredInit(parameterSetNals(1), SOUND)
    )!
    expect(
      publishDiffers(hevcHeld, { avcHeader: header(1), soundHeader: SOUND }),
      'an HEVC recording and only an H.264 header'
    ).equals(true)
    expect(
      publishDiffers(held, {
        avcHeader: header(1)!.subarray(0, 8),
        soundHeader: SOUND
      }),
      'a cut header'
    ).equals(true)
  })
})

describe('the silence for a publish with no sound', function () {
  const none = { says: { noSound: true } }
  const STANDARD = { sampleRate: 48000, channelLayout: 'stereo' }
  const held = (sound?: Buffer): DecoderConfiguration => ({
    family: 'hevc',
    parameterSets: [],
    sound
  })

  it("matches the recording's sample rate and channels", function () {
    expect(silenceFor(held(SOUND), none)).deep.equals(STANDARD)
    expect(silenceFor(held(Buffer.from([0x12, 0x08])), none)).deep.equals({
      sampleRate: 44100,
      channelLayout: 'mono'
    })
    expect(silenceFor(held(Buffer.from([0x11, 0xb0])), none)).deep.equals({
      sampleRate: 48000,
      channelLayout: '5.1'
    })
  })

  it('falls back to 48 kHz stereo for a spelling it cannot read', function () {
    // A rate given in full, and channels left to a program config element.
    expect(silenceFor(held(Buffer.from([0x17, 0x80])), none)).deep.equals(
      STANDARD
    )
  })

  it('is 48 kHz stereo with no part to follow, whatever a publish that has shown no sound says', function () {
    expect(silenceFor(undefined, {}), 'it said nothing').deep.equals(STANDARD)
    expect(silenceFor(undefined, none), 'it said none').deep.equals(STANDARD)
    expect(
      silenceFor(undefined, { says: { noSound: false } }),
      'it named sound and showed none'
    ).deep.equals(STANDARD)
  })

  it('is left out of a part with no sound track, which nothing can join', function () {
    expect(silenceFor(held(), none), 'an older recording').equals(undefined)
    expect(silenceFor(held(Buffer.from([0x11])), none), 'unreadable').equals(
      undefined
    )
  })

  it('is for a publish that has shown no sound', function () {
    expect(silenceFor(held(SOUND), {}), 'it said nothing').deep.equals(STANDARD)
    expect(
      silenceFor(held(SOUND), { says: { noSound: false } }),
      'it named sound and showed none'
    ).deep.equals(STANDARD)
    expect(
      silenceFor(held(SOUND), { soundHeader: SOUND, ...none }),
      'its header outranks its metadata'
    ).equals(undefined)
    expect(
      silenceFor(undefined, { soundHeader: SOUND }),
      'on a first publish too'
    ).equals(undefined)
  })
})
