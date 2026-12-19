/**
 * Which players are landing a seek: playing, muted, only until the seek they
 * were sent on has finished, then paused again where it ended
 * (`landSilently`, `attachHls.ts`).
 *
 * On an iPhone, a seek made on a paused grid tile on Safari's own player
 * often never finishes, so a tile the grid holds is played, silently, while
 * it moves. Played like that it is not the viewer's playback: the grid must
 * not pause it mid-seek nor take it for a running tile, and neither the
 * playback telemetry nor the viewing analytics may count it. They ask here.
 *
 * Platform-neutral, keyed by object: the phone app's grid shares the hook
 * that reads it, and on a phone nothing ever lands.
 */

const landing = new WeakSet<object>()
const endListeners = new WeakMap<object, Set<() => void>>()

/**
 * What a Safari grid tile's landing answers for its element: the one place
 * that orders every play of a grid tile after its load's metadata and seek.
 */
export interface Lander {
  /**
   * Whether a play may start now. Before the load's metadata it may not: on
   * iOS 27 a seek written under a play called that early stands. Answering
   * no, the landing plays the load after its metadata and the seek written
   * there, and leaves a tile the grid wants playing once it has landed.
   */
  mayPlay: () => boolean
  /**
   * The grid holds a tile still seeking while it plays: the landing takes
   * that seek as its own and pauses the tile once it has landed, as paused
   * mid-seek it often never finishes. Whether it did.
   */
  holdSeek: () => boolean
}
const landers = new WeakMap<object, Lander>()

/** `player`'s landing answers for it from now on; returns its removal. */
export function setLander(player: object, lander: Lander): () => void {
  landers.set(player, lander)
  return () => {
    if (landers.get(player) === lander) landers.delete(player)
  }
}

/**
 * Whether `player` may be played now. Every play of a grid tile asks here
 * first: a tile without a landing (a phone's, any other player) always may.
 */
export function mayPlay(player: object): boolean {
  return landers.get(player)?.mayPlay() ?? true
}

/**
 * Hands a tile the grid now holds, still seeking while it plays, to its
 * landing instead of pausing it mid-seek. Whether the landing took it.
 */
export function landHeldSeek(player: object): boolean {
  return landers.get(player)?.holdSeek() ?? false
}

/** Whether `player` is landing a seek: playing only to finish it. */
export function isLanding(player: object): boolean {
  return landing.has(player)
}

/** `player` is played to land a seek; it is not the viewer's playback. */
export function startLanding(player: object): void {
  landing.add(player)
}

/**
 * `player`'s landing is over, its last act on the element done (paused where
 * it landed, or left playing for the grid), so `paused` is final: each
 * `onLandingEnd` listener is told.
 */
export function endLanding(player: object): void {
  if (!landing.delete(player)) return
  const listeners = endListeners.get(player)
  if (listeners == null) return
  for (const listener of [...listeners]) listener()
}

/** Calls `listener` at the end of each of `player`'s landings; returns its unsubscribe. */
export function onLandingEnd(player: object, listener: () => void): () => void {
  let listeners = endListeners.get(player)
  if (listeners == null) {
    listeners = new Set()
    endListeners.set(player, listeners)
  }
  const set = listeners
  set.add(listener)
  return () => {
    set.delete(listener)
  }
}
