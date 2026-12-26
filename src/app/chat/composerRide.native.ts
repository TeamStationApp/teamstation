import { useEffect, useState } from 'react'
import { findNodeHandle, Platform, TurboModuleRegistry } from 'react-native'
import {
  type SharedValue,
  useAnimatedReaction,
  useSharedValue
} from 'react-native-reanimated'
import { scheduleOnUI } from 'react-native-worklets'

import type { Spec } from './NativeComposerRide'

/** A view that has no native tag. */
export const NO_TAG = -1
/** Stamps start again after this many: only the latest is ever looked for. */
const STAMPS = 4096

/**
 * Places a conversation's views in the frame about to draw. Reanimated puts
 * the history's inset on screen through a commit of the shadow tree, which it
 * holds back from the start of any React commit until that one is mounted; the
 * keyboard does not wait, and neither does this. Both are worklets, and false means
 * the view's style, or a `scrollTo`, must do.
 */
export interface ComposerRide {
  /** The tag of the marker, and the stamp its style shows (`RideMark`). */
  mark: SharedValue<number>
  stamp: SharedValue<number>
  move: (tag: number, y: number, opacity: number) => boolean
  scroll: (tag: number, inset: number, offset: number) => boolean
}

function openRide(
  mark: SharedValue<number>,
  stamp: SharedValue<number>,
  told: SharedValue<number>,
  open: SharedValue<boolean>
): (ComposerRide & { release: () => void }) | undefined {
  const native =
    Platform.OS === 'android'
      ? TurboModuleRegistry.get<Spec>('TSComposerRide')
      : null
  if (native == null) return undefined
  // Taken from the module here, on React's runtime: a worklet can call a
  // function it was handed, but must not look one up on the module.
  const { move, scroll, release } = native
  const next = (): number => {
    'worklet'
    return (told.value % STAMPS) + 1
  }
  return {
    mark,
    stamp,
    move: (tag, y, opacity) => {
      'worklet'
      if (mark.value === NO_TAG || tag === NO_TAG) return false
      const now = next()
      if (!move(mark.value, now, tag, y, opacity, open.value)) return false
      told.value = now
      return true
    },
    scroll: (tag, inset, offset) => {
      'worklet'
      if (mark.value === NO_TAG || tag === NO_TAG) return false
      const now = next()
      if (!scroll(mark.value, now, tag, inset, offset, open.value)) return false
      told.value = now
      return true
    },
    release: () => {
      'worklet'
      open.value = false
      if (mark.value !== NO_TAG) release(mark.value)
    }
  }
}

/**
 * One conversation's ride, or nothing without the module. It is open while
 * `wanted`, which reads shared values only: the conversation is the one on
 * screen, or its composer is still coming down as it is left. Otherwise a
 * change is still told, and the module writes it and holds nothing.
 */
export function useComposerRide(
  wanted: () => boolean
): ComposerRide | undefined {
  const mark = useSharedValue(NO_TAG)
  const stamp = useSharedValue(0)
  const told = useSharedValue(0)
  const open = useSharedValue(false)
  const [ride] = useState(() => openRide(mark, stamp, told, open))
  // The marker is shown the last stamp of a motion alone: each one it shows is
  // a commit, and the module looks for no other.
  useAnimatedReaction(
    () => told.value,
    now => {
      // The next frame's own places are told after its callbacks have run.
      requestAnimationFrame(() => {
        'worklet'
        requestAnimationFrame(() => {
          'worklet'
          if (told.value === now) stamp.value = now
        })
      })
    }
  )
  // The first one stands for them all: a reaction begins again when a worklet
  // it holds is another, as it would be on each render.
  const [asked] = useState(() => wanted)
  useAnimatedReaction(asked, now => {
    if (now) {
      open.value = true
      return
    }
    // The motion's last places are told in this frame.
    requestAnimationFrame(() => {
      'worklet'
      if (!asked()) open.value = false
    })
  })
  useEffect(
    () => () => {
      if (ride != null) scheduleOnUI(ride.release)
    },
    [ride]
  )
  return ride
}

/** The native tag of a mounted view. */
export function tagOf(node: unknown): number {
  return node == null
    ? NO_TAG
    : (findNodeHandle(node as Parameters<typeof findNodeHandle>[0]) ?? NO_TAG)
}
