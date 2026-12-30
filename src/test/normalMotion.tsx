import { afterEach, beforeEach } from 'mocha'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ReducedMotionConfig, ReduceMotion } from 'react-native-reanimated'

/**
 * Runs the tests of the suite it is called in with the app's normal motion:
 * the test page otherwise holds Reanimated's animations still
 * (`scoringDomSetup.cjs`), each at its end at once.
 */
export function normalMotion(): void {
  let root: Root | undefined
  beforeEach(async function () {
    root = createRoot(document.createElement('div'))
    await act(async () => {
      root?.render(<ReducedMotionConfig mode={ReduceMotion.Never} />)
    })
  })
  afterEach(async function () {
    await act(async () => {
      root?.unmount()
    })
    root = undefined
  })
}
