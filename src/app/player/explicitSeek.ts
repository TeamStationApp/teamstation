import type { SeekKind } from '../../common/observability/contract'
import { markSeek } from './playbackSession'

/**
 * Explicit viewer seeks take precedence over anything the player was about to
 * do with the position by itself: a pending initial live join, or putting a
 * reloaded stream back where it was. Several of those can wait on one player.
 * Each is told how many seconds a step was asked to go: a player with nothing
 * loaded reads 0, so where it moves to does not say.
 */
type SeekListener = (stepSec?: number) => void
const listeners = new WeakMap<object, Set<SeekListener>>()

export function onExplicitSeek(
  video: object,
  listener: SeekListener
): () => void {
  const held = listeners.get(video) ?? new Set<SeekListener>()
  held.add(listener)
  listeners.set(video, held)
  return () => {
    held.delete(listener)
  }
}

/**
 * Shared by highlight selection and the player's seek gestures. `kind` is the
 * reason the playback telemetry gives the seek; `replace: false` keeps one a
 * caller already gave, a jump to live going through the scrub's seeks.
 * `stepSec` is how far a step was asked to go.
 */
export function seekTo(
  video: { currentTime: number },
  seconds: number,
  kind: SeekKind = 'other',
  replace = kind !== 'other',
  stepSec?: number
): void {
  markSeek(video, kind, replace)
  listeners.get(video)?.forEach(listener => {
    listener(stepSec)
  })
  video.currentTime = seconds
}
