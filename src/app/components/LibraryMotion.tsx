import React from 'react'
import { ReducedMotionConfig, ReduceMotion } from 'react-native-reanimated'

import { followsSystemMotion } from './useMotionPreference'

/**
 * Reanimated's own default for every animation that names no `reduceMotion`:
 * it reads the system's setting as it loads, and this has it play them in
 * full. Draws nothing. An entry point mounts it before `App`, as it takes
 * effect in an effect.
 */
export function LibraryMotion(): React.ReactElement | null {
  if (followsSystemMotion()) return null
  return <ReducedMotionConfig mode={ReduceMotion.Never} />
}
