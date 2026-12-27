import { expect } from 'chai'
import { afterEach, beforeEach, describe, it } from 'mocha'

import { MAX_POSTER_BYTES } from '../../common/chatContent'
import { readPicked } from './chatFiles'

/** A video element that does as it is told, and a canvas that remembers. */
interface Stand {
  width: number
  height: number
  duration: number
  /** The bytes of a frame encoded at a quality, or no frame at all. */
  encoded: (quality: number, side: number) => number | undefined
  /** Whether a seek ever ends. */
  seeks: boolean
}

describe('a video’s poster in a browser', () => {
  const restores: Array<() => void> = []
  const log: string[] = []
  let stand: Stand
  let videos = 0

  beforeEach(() => {
    log.length = 0
    videos = 0
    stand = {
      width: 1920,
      height: 1080,
      duration: 6,
      encoded: () => 30_000,
      seeks: true
    }
    const doc = document as unknown as { createElement: unknown }
    const url = URL as unknown as Record<string, unknown>
    const before = {
      create: doc.createElement,
      make: url.createObjectURL,
      revoke: url.revokeObjectURL
    }
    restores.push(() => {
      doc.createElement = before.create
      url.createObjectURL = before.make
      url.revokeObjectURL = before.revoke
    })
    url.createObjectURL = () => 'blob:clip'
    url.revokeObjectURL = () => {
      log.push('revoked')
    }
    doc.createElement = (tag: string) => {
      if (tag === 'canvas') {
        const canvas = {
          width: 0,
          height: 0,
          getContext: () => ({
            drawImage: (
              _: unknown,
              x: number,
              y: number,
              w: number,
              h: number
            ) => {
              log.push(`draw ${x},${y} ${w}x${h}`)
            }
          }),
          toBlob: (
            answer: (blob: Blob | null) => void,
            type: string,
            quality: number
          ) => {
            const size = stand.encoded(
              quality,
              Math.max(canvas.width, canvas.height)
            )
            answer(
              size == null ? null : new Blob([new Uint8Array(size)], { type })
            )
          }
        }
        return canvas
      }
      videos += 1
      const listeners = new Map<string, () => void>()
      const later = (name: string): void => {
        setTimeout(() => listeners.get(name)?.(), 1)
      }
      return {
        videoWidth: stand.width,
        videoHeight: stand.height,
        duration: stand.duration,
        addEventListener: (name: string, listener: () => void) => {
          listeners.set(name, listener)
        },
        removeAttribute: (name: string) => {
          log.push(`without ${name}`)
        },
        load: () => {
          log.push('dropped')
        },
        get src() {
          return ''
        },
        set src(_: string) {
          later('loadedmetadata')
        },
        get currentTime() {
          return 0
        },
        set currentTime(seconds: number) {
          log.push(`seek ${seconds}`)
          if (stand.seeks) later('seeked')
        }
      }
    }
  })
  afterEach(() => {
    for (const restore of restores.splice(0)) restore()
  })
  const clip = (name = 'clip.mp4'): File =>
    new File([new Uint8Array([1])], name, { type: 'video/mp4' })

  it('is the frame at one second, from the one element that reads its size', async () => {
    const [picked] = await readPicked([clip()])
    expect(picked).deep.includes({
      width: 1920,
      height: 1080,
      durationMs: 6000
    })
    const { bytes, ...poster } = picked.poster!
    expect(bytes).has.length(30_000)
    expect(poster).deep.equals({
      contentType: 'image/jpeg',
      width: 480,
      height: 270
    })
    expect(videos).equals(1)
    expect(log).deep.equals([
      'seek 1',
      'draw 0,0 480x270',
      'without src',
      'dropped',
      'revoked'
    ])
  })

  it('is the middle of a short video, and never larger than the video', async () => {
    Object.assign(stand, { duration: 0.8, width: 90, height: 160 })
    const [picked] = await readPicked([clip()])
    expect(log).includes('seek 0.4')
    expect(picked.poster).includes({ width: 90, height: 160 })
  })

  it('is encoded smaller until it fits, and left off if it never does', async () => {
    const tried: string[] = []
    stand.encoded = (quality, side) => {
      tried.push(`${quality} ${side}`)
      return side === 360 ? MAX_POSTER_BYTES : MAX_POSTER_BYTES + 1
    }
    const [picked] = await readPicked([clip()])
    expect(tried).deep.equals(['0.7 480', '0.5 480', '0.5 360'])
    expect(picked.poster).includes({ width: 360, height: 203 })
    for (const size of [MAX_POSTER_BYTES + 1, undefined]) {
      stand.encoded = () => size
      const [none] = await readPicked([clip()])
      expect(none).not.has.property('poster')
      expect(none.width).equals(1920)
    }
  })

  it('is left off at the end of the wait, which keeps the size', async () => {
    stand.seeks = false
    const [picked] = await readPicked([clip()], 40)
    expect(picked.width).equals(1920)
    expect(picked).not.has.property('poster')
    expect(log.slice(-3)).deep.equals(['without src', 'dropped', 'revoked'])
  })
})
