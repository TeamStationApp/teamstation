import type { EventName, Property } from '../../common/observability/contract'
import { WatchClock } from '../../common/observability/watch'
import { isLanding, onLandingEnd } from '../player/seekLanding'
import type { VideoEventName, VideoHandle } from '../player/videoHandle'

/** Passive observer: never seeks, pauses, starts, or changes player properties. */
export function watchPlayer(
  player: VideoHandle,
  video: string,
  selected: boolean,
  foreground: boolean,
  id: () => string,
  emit: (event: EventName, properties: Record<string, Property>) => void,
  now?: () => number
): {
  select: (value: boolean) => void
  foreground: (value: boolean) => void
  close: () => void
} {
  let clock: WatchClock | undefined
  // A held grid tile played, muted, only to finish a seek (`seekLanding`) is
  // not being watched: its play state and time are held back until it ends.
  let playing =
    !isLanding(player) &&
    (player.actuallyPlaying ?? (!player.paused && player.readyState >= 3))
  let buffering = false
  let seeking: number | undefined
  const state = (): void => {
    clock?.update({
      playing,
      buffering,
      selected,
      foreground,
      position: Math.max(
        0,
        Math.min(
          604800,
          Number.isFinite(player.currentTime) ? player.currentTime : 0
        )
      ),
      rate: Math.max(
        -16,
        Math.min(
          16,
          Number.isFinite(player.playbackRate) ? player.playbackRate : 1
        )
      )
    })
  }
  const start = (): void => {
    if (clock == null) {
      let watch: string
      try {
        watch = id()
      } catch {
        // Not counted, and the player plays on.
        return
      }
      clock = new WatchClock(video, watch, emit, now)
    }
    state()
  }
  const stop = (completed: boolean): void => {
    clock?.close(completed)
    clock = undefined
    playing = false
  }
  const handlers: Partial<Record<VideoEventName, () => void>> = {
    playing: () => {
      // A landing's own `playing`, queued behind the event it landed on, is
      // heard once it has paused the tile again: not playback either. A
      // phone's player says whether it plays (`actuallyPlaying`); its
      // `paused` is the wish, which a native report may run ahead of.
      if (isLanding(player) || !(player.actuallyPlaying ?? !player.paused))
        return
      playing = true
      buffering = false
      seeking = undefined
      start()
    },
    pause: () => {
      playing = false
      state()
    },
    waiting: () => {
      if (isLanding(player)) return
      buffering = true
      state()
    },
    seeking: () => {
      buffering = true
      state()
      // Native progress can acknowledge a seek before its seeked callback.
      // Capture the target at the transition so that callback ordering cannot lose it.
      const position = Math.max(
        0,
        Math.min(
          604800,
          Number.isFinite(player.currentTime) ? player.currentTime : 0
        )
      )
      if (seeking == null || Math.abs(position - seeking) > 0.5)
        clock?.seek(position)
      seeking = position
    },
    seeked: () => {
      buffering = false
      if (!isLanding(player)) playing = player.actuallyPlaying ?? !player.paused
      state()
    },
    timeupdate: state,
    ratechange: state,
    error: () => {
      playing = false
      state()
    },
    ended: () => {
      stop(true)
    },
    emptied: () => {
      stop(false)
    }
  }
  /** A landing over: left playing for the grid, it is watched from here. */
  const landed = (): void => {
    playing = player.actuallyPlaying ?? !player.paused
    if (!playing) {
      state()
      return
    }
    buffering = false
    seeking = undefined
    start()
  }
  start()
  for (const [event, handler] of Object.entries(handlers))
    player.addEventListener(event as VideoEventName, handler)
  const stopLanded = onLandingEnd(player, landed)
  return {
    select: value => {
      selected = value
      state()
    },
    foreground: value => {
      foreground = value
      state()
    },
    close: () => {
      stopLanded()
      for (const [event, handler] of Object.entries(handlers))
        player.removeEventListener(event as VideoEventName, handler)
      stop(false)
    }
  }
}
