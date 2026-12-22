import { after, before } from 'mocha'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { AccessibilityInfo } from 'react-native'

import { ReducedCrossFade } from '../app/components/ReducedCrossFade'

const query = AccessibilityInfo.isReduceMotionEnabled
const listen = AccessibilityInfo.addEventListener

/**
 * Answers Reduce Motion as asked, until `restoreMotion`. The last answer is
 * remembered (`useMotionPreference`), so a view drawn after this starts from
 * it, as one drawn after the app's first does.
 */
export async function preferMotion(reduced: boolean): Promise<void> {
  AccessibilityInfo.isReduceMotionEnabled = async () => reduced
  AccessibilityInfo.addEventListener = () => ({ remove: () => undefined })
  await settle()
}

/** Puts the page's own answer back, and has it remembered. */
export async function restoreMotion(): Promise<void> {
  if (AccessibilityInfo.isReduceMotionEnabled === query) return
  AccessibilityInfo.isReduceMotionEnabled = query
  AccessibilityInfo.addEventListener = listen
  await settle()
}

/**
 * Turns Reduce Motion off for every test of the suite that calls it: with it
 * on, a page fades out before it draws what it has read.
 */
export function withMotion(): void {
  before(async () => {
    await preferMotion(false)
  })
  after(async () => {
    await restoreMotion()
  })
}

/** Has a view ask the setting, which every view drawn after it remembers. */
async function settle(): Promise<void> {
  const root = createRoot(document.createElement('div'))
  await act(async () => {
    root.render(<ReducedCrossFade shows="">{null}</ReducedCrossFade>)
    await new Promise(resolve => setTimeout(resolve, 0))
  })
  await act(async () => {
    root.unmount()
  })
}
