import { expect } from 'chai'
import jpeg from 'jpeg-js'
import { describe, it } from 'mocha'

import {
  decodeRaster,
  encodePng,
  GLASS_SHIMMER_LEVELS,
  maxChannelDelta,
  pngFromJpeg,
  roundHalfEven,
  stillApartFromGlass
} from './rasterImage'

const pixels = Buffer.from([255, 0, 0, 255, 0, 255, 0, 128])

function sampleJpeg(): Buffer {
  const { data } = jpeg.encode(
    { width: 2, height: 2, data: Buffer.alloc(16, 200) },
    100
  )
  return Buffer.from(data)
}

describe('rasterImage', function () {
  it('reads a PNG back exactly as it was written', function () {
    const raster = decodeRaster(encodePng(2, 1, pixels))
    expect(raster).includes({ format: 'PNG', width: 2, height: 1 })
    expect(raster.mode).equals('RGBA')
    expect(raster.data.equals(pixels)).equals(true)
  })

  it('reads a JPEG as RGBA with its stored channels named', function () {
    const raster = decodeRaster(sampleJpeg())
    expect(raster).includes({ format: 'JPEG', mode: 'RGB', width: 2 })
    expect(raster.data.length).equals(16)
  })

  it('refuses a PNG with no end chunk', function () {
    const png = encodePng(2, 1, pixels)
    expect(() => decodeRaster(png.subarray(0, -12))).throws('Truncated PNG')
  })

  it('refuses a JPEG with no end marker', function () {
    expect(() => decodeRaster(sampleJpeg().subarray(0, -2))).throws(
      'Truncated JPEG'
    )
  })

  it('refuses anything else', function () {
    expect(() => decodeRaster(Buffer.from('No image'))).throws(
      'Unknown image codec'
    )
  })

  it('converts a JPEG to a PNG holding the same pixels', function () {
    const source = sampleJpeg()
    const { png, decodedPixelsEqual, decodedPixelSha256 } = pngFromJpeg(source)
    expect(decodedPixelsEqual).equals(true)
    expect(decodedPixelSha256).matches(/^[0-9a-f]{64}$/)
    expect(decodeRaster(png).data.equals(decodeRaster(source).data)).equals(
      true
    )
  })

  it('rounds a half to the even neighbour', function () {
    expect([0.5, 1.5, 2.5, 3.5].map(roundHalfEven)).deep.equals([0, 2, 2, 4])
    expect([1.4, 1.6, 3].map(roundHalfEven)).deep.equals([1, 2, 3])
  })

  it('counts glass shimmer as still, and movement or alpha as change', function () {
    const still = decodeRaster(encodePng(2, 1, pixels))
    const shimmer = Buffer.from(pixels)
    shimmer[1] += GLASS_SHIMMER_LEVELS
    shimmer[4] += 11
    expect(
      stillApartFromGlass(still, decodeRaster(encodePng(2, 1, shimmer)))
    ).equals(true)
    const moved = Buffer.from(pixels)
    moved[1] += GLASS_SHIMMER_LEVELS + 1
    expect(
      stillApartFromGlass(still, decodeRaster(encodePng(2, 1, moved)))
    ).equals(false)
    const faded = Buffer.from(pixels)
    faded[7] = 127
    expect(
      stillApartFromGlass(still, decodeRaster(encodePng(2, 1, faded)))
    ).equals(false)
    expect(
      stillApartFromGlass(
        still,
        decodeRaster(encodePng(1, 1, pixels.subarray(0, 4)))
      )
    ).equals(false)
  })

  it('measures the largest colour channel move between two frames', function () {
    const still = decodeRaster(encodePng(2, 1, pixels))
    expect(maxChannelDelta(still, still)).equals(0)
    const one = Buffer.from(pixels)
    one[0] -= 3
    expect(maxChannelDelta(still, decodeRaster(encodePng(2, 1, one)))).equals(3)
    const many = Buffer.from(pixels)
    many[1] += 2
    many[2] += 17
    many[5] -= 2
    many[6] += 2
    expect(maxChannelDelta(still, decodeRaster(encodePng(2, 1, many)))).equals(
      17
    )
  })

  it('refuses frames whose alpha or size differ', function () {
    const still = decodeRaster(encodePng(2, 1, pixels))
    const faded = Buffer.from(pixels)
    faded[7] = 127
    expect(maxChannelDelta(still, decodeRaster(encodePng(2, 1, faded)))).equals(
      undefined
    )
    const tall = Buffer.concat([pixels, pixels])
    expect(maxChannelDelta(still, decodeRaster(encodePng(4, 1, tall)))).equals(
      undefined
    )
    expect(maxChannelDelta(still, decodeRaster(encodePng(2, 2, tall)))).equals(
      undefined
    )
  })
})
