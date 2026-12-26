import { useSyncExternalStore } from 'react'

/**
 * Which pinned pill bands (and sticky sections) carry the header's glass
 * right now, so the band and the header draw as one pane: while one does,
 * the shell's header draws no material and no lower line of its own, and
 * the band's pane draws both.
 *
 * A band reports here once its pane has started to grow, and only while its
 * scene is the stack's top (`useSceneTop`). Both platforms report: the
 * browser from its paint, the phone from the animation thread's reaction.
 */
const pinned = new Set<object>()
/** Pages mid cross-fade, under which the header draws its own glass. */
const holds = new Set<object>()
const listeners = new Set<() => void>()
/** Whether the last change was a handback, which fades (`glassHandback`). */
let handback = false

/**
 * `handback` for a change made because the band's scene stopped or started
 * being the stack's top (a push over it, its pop, a Back to it): the pane
 * and the header then fade their glass and line across. A change made by the
 * scroll happens where the pane lies exactly over the header, and swaps at
 * once, unseen.
 */
export function markPinned(key: object, on: boolean, handover = false): void {
  if (pinned.has(key) === on) return
  if (on) pinned.add(key)
  else pinned.delete(key)
  handback = handover
  for (const listener of listeners) listener()
}

/**
 * While on, the header draws its own glass and line whatever is pinned: a
 * page that fades out where it was and in where it goes (`usePageKeyboard`,
 * with Reduce Motion on) takes its bands' panes with it, and the header must
 * not go bare meanwhile. The bands do not read it (`usePinned`), so their
 * panes stay as they are and fade with the page. Both changes are handbacks,
 * which fade.
 */
export function holdHeaderGlass(key: object, on: boolean): void {
  if (holds.has(key) === on) return
  if (on) holds.add(key)
  else holds.delete(key)
  // Nothing pinned: the header has its own glass either way.
  if (pinned.size === 0) return
  handback = true
  for (const listener of listeners) listener()
}

/**
 * Whether the last change of what is pinned was a handback, read as the
 * change renders: those fade, the scroll's swap does not.
 */
export function isHandback(): boolean {
  return handback
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Whether `key`'s band carries the glass, or with no key, whether any does. */
export function usePinned(key?: object): boolean {
  return useSyncExternalStore(
    subscribe,
    () => (key == null ? pinned.size > 0 : pinned.has(key)),
    () => false
  )
}

const ignore = (): (() => void) => () => undefined

/**
 * Whether any band carries the header's glass, and no fading page has the
 * header hold its own (`holdHeaderGlass`), for the shell's header only: with
 * `watch` false it neither subscribes nor reads, and answers false, so a
 * header of an overlay keeps its own glass over whatever is pinned.
 */
export function useGlassCarried(watch: boolean): boolean {
  return useSyncExternalStore(
    watch ? subscribe : ignore,
    () => watch && pinned.size > 0 && holds.size === 0,
    () => false
  )
}
