/**
 * Whether a drawn node, or a view around it short of `within`, fades in: on
 * the web Reanimated plays an `entering` fade (`FADE_IN`) as a CSS animation
 * named for it.
 */
export function fadingIn(
  node: Element | null | undefined,
  within?: Element | null
): boolean {
  for (
    let at = node ?? null;
    at != null && at !== within;
    at = at.parentElement
  )
    if ((at as HTMLElement).style?.animationName === 'FadeIn') return true
  return false
}
