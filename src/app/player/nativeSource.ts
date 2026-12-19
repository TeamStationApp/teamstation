import type { ReactVideoSource } from 'react-native-video'

import { LIVE_DELAY_SEC } from './liveDelay'
import { AHEAD_SEC, BEHIND_SEC } from './multiCam/buffering'

/** What a phone's player is told about a source, besides its address. */
export interface NativeSourceOptions {
  /** A game still being written, watched on its own. */
  live: boolean
  aheadSec?: number
  /** What the player holds before it plays, at its first open and after a seek. */
  startSec?: number
  /**
   * What it holds before it plays again after running dry while playing;
   * left out, `startSec`.
   */
  rebufferSec?: number
  behindSec?: number
  heapShare?: number
  /**
   * Where to open the source, in seconds; at or below 0, or null, it opens
   * at its start as the player chooses.
   */
  openAtSec?: number | null
}

/**
 * The source as react-native-video takes it.
 *
 * Android takes its buffer and live settings with the source, so they are
 * built here once per address and setting — and a reload hands back this same
 * object, less its `startPosition`, so ExoPlayer keeps them.
 */
export function nativeSource(
  uri: string,
  options: NativeSourceOptions
): ReactVideoSource {
  const {
    live,
    aheadSec = AHEAD_SEC,
    startSec,
    rebufferSec,
    behindSec = BEHIND_SEC,
    heapShare,
    openAtSec
  } = options
  return {
    uri,
    // ExoPlayer prepares the source here, so its first picture and its start
    // buffer are at the moment rather than at 0. It counts this in the
    // source's equality, so the view builds it once per address.
    ...(openAtSec != null && openAtSec > 0
      ? { startPosition: Math.round(openAtSec * 1000) }
      : {}),
    bufferConfig: {
      // The same number twice keeps it topping up all the time, the way
      // hls.js does, rather than filling, draining to the lower mark and
      // filling again: half a minute ahead and twenty seconds behind, for
      // the single player and a grid's tiles alike.
      minBufferMs: aheadSec * 1000,
      maxBufferMs: aheadSec * 1000,
      backBufferDurationMs: behindSec * 1000,
      // ExoPlayer applies the first at its first open and after a seek, the
      // second only after it ran out while playing.
      ...(startSec == null ? {} : { bufferForPlaybackMs: startSec * 1000 }),
      ...(rebufferSec == null && startSec == null
        ? {}
        : {
            bufferForPlaybackAfterRebufferMs:
              (rebufferSec ?? startSec ?? 0) * 1000
          }),
      // Read only under `DependingOnMemory`: the library builds the buffer to
      // prefer time over size, so without it nothing but the seconds above
      // stops a player filling the heap.
      ...(heapShare == null ? {} : { maxHeapAllocationPercent: heapShare }),
      // ExoPlayer keeps a live game this far behind its newest footage, the
      // browser's cushion, instead of three segments (twelve seconds): long
      // enough to ride out a field whose uplink stops for a quarter of a
      // minute. Held at normal speed, so the sound never drifts in pitch to
      // win the time back.
      ...(live
        ? {
            live: {
              targetOffsetMs: LIVE_DELAY_SEC * 1000,
              minPlaybackSpeed: 1,
              maxPlaybackSpeed: 1
            }
          }
        : {})
    }
  }
}
