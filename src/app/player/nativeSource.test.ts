import { expect } from 'chai'
import { describe, it } from 'mocha'

import { LIVE_DELAY_SEC } from './liveDelay'
import { TILE_BUFFER } from './multiCam/buffering'
import { nativeSource } from './nativeSource'

const URI = 'https://media.example.test/videos/vid_00000000/master.m3u8'

describe('the source a phone’s player is given (U30)', function () {
  it('carries half a minute ahead and twenty seconds behind for the single player, and the live cushion 45 s back', function () {
    expect(nativeSource(URI, { live: true })).deep.equals({
      uri: URI,
      bufferConfig: {
        minBufferMs: 30_000,
        maxBufferMs: 30_000,
        backBufferDurationMs: 20_000,
        live: {
          targetOffsetMs: 45_000,
          minPlaybackSpeed: 1,
          maxPlaybackSpeed: 1
        }
      }
    })
    expect(LIVE_DELAY_SEC * 1000).equals(45_000)
    expect(nativeSource(URI, { live: false }).bufferConfig).deep.equals({
      minBufferMs: 30_000,
      maxBufferMs: 30_000,
      backBufferDurationMs: 20_000
    })
  })

  it('carries a grid tile’s buffer, its start and its share of the heap', function () {
    expect(
      nativeSource(URI, { live: false, ...TILE_BUFFER }).bufferConfig
    ).deep.equals({
      minBufferMs: 30_000,
      maxBufferMs: 30_000,
      bufferForPlaybackMs: 2000,
      bufferForPlaybackAfterRebufferMs: 5000,
      backBufferDurationMs: 20_000,
      maxHeapAllocationPercent: 0.15
    })
  })

  it('opens at the moment it is given, in milliseconds, and at its start for none', function () {
    const plain = nativeSource(URI, { live: false, ...TILE_BUFFER })
    const opened = nativeSource(URI, {
      live: false,
      ...TILE_BUFFER,
      openAtSec: 12.5
    })
    expect(opened.startPosition).equals(12_500)
    // Rounded to the millisecond ExoPlayer takes.
    expect(
      nativeSource(URI, { live: false, openAtSec: 7.0004 }).startPosition
    ).equals(7000)
    // The buffer and the live settings beside it are untouched.
    expect(opened.uri).equals(URI)
    expect(opened.bufferConfig).deep.equals(plain.bufferConfig)
    expect(
      nativeSource(URI, { live: true, openAtSec: 3 }).bufferConfig
    ).deep.equals(nativeSource(URI, { live: true }).bufferConfig)
    for (const openAtSec of [0, -4, null, undefined]) {
      const source = nativeSource(URI, { live: false, openAtSec })
      expect(source).not.have.property('startPosition')
      expect(source).deep.equals(nativeSource(URI, { live: false }))
    }
  })
})

describe('the start and restart a phone tile is told', function () {
  const config = (
    options: Parameters<typeof nativeSource>[1]
  ): Record<string, unknown> =>
    nativeSource(URI, options).bufferConfig as Record<string, unknown>

  it('carries each number for its own case', function () {
    expect(config({ live: false, ...TILE_BUFFER })).deep.include({
      bufferForPlaybackMs: 2000,
      bufferForPlaybackAfterRebufferMs: 5000
    })
    expect(config({ live: false, startSec: 2, rebufferSec: 5 })).deep.include({
      bufferForPlaybackMs: 2000,
      bufferForPlaybackAfterRebufferMs: 5000
    })
  })

  it('restarts on the start when no restart is given', function () {
    expect(config({ live: false, startSec: 2 })).deep.include({
      bufferForPlaybackMs: 2000,
      bufferForPlaybackAfterRebufferMs: 2000
    })
  })

  it('carries a restart alone, and neither when neither is given', function () {
    const restartOnly = config({ live: false, rebufferSec: 5 })
    expect(restartOnly.bufferForPlaybackAfterRebufferMs).equals(5000)
    expect(restartOnly).not.have.property('bufferForPlaybackMs')
    const neither = config({ live: false })
    expect(neither).not.have.property('bufferForPlaybackMs')
    expect(neither).not.have.property('bufferForPlaybackAfterRebufferMs')
    // The single player's settings are the ones it had.
    expect(neither).deep.equals({
      minBufferMs: 30_000,
      maxBufferMs: 30_000,
      backBufferDurationMs: 20_000
    })
  })
})
