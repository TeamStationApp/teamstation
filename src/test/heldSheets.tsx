import { AccessibilityInfo, Platform } from 'react-native'

const query = AccessibilityInfo.isReduceMotionEnabled
const subscribe = AccessibilityInfo.addEventListener

/** Answers Reduce Motion as asked, to each view that asks after this. */
export function preferMotion(reduced: boolean): void {
  AccessibilityInfo.isReduceMotionEnabled = async () => reduced
  AccessibilityInfo.addEventListener = () => ({ remove: () => undefined })
}

/** Puts the platform's own answer back. */
export function restoreMotion(): void {
  AccessibilityInfo.isReduceMotionEnabled = query
  AccessibilityInfo.addEventListener = subscribe
}

/** Runs as on `os`; the function returned puts the web back. */
export function onPlatform(os: 'ios' | 'android'): () => void {
  const was = Object.getOwnPropertyDescriptor(Platform, 'OS')!
  Object.defineProperty(Platform, 'OS', { ...was, value: os })
  return () => {
    Object.defineProperty(Platform, 'OS', was)
  }
}

/**
 * Ends the animation of every modal on the page, as a browser does and jsdom
 * does not: a modal on its way out then reports its dismissal.
 */
export function endModalAnimations(): void {
  for (const modal of document.querySelectorAll('[aria-modal="true"]'))
    for (
      let node: Element | null = modal;
      node != null && node !== document.body;
      node = node.parentElement
    )
      // React listens for whichever name it took jsdom to have.
      for (const name of ['animationend', 'webkitAnimationEnd'])
        node.dispatchEvent(new window.Event(name, { bubbles: true }))
}
