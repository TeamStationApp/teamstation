import { act } from 'react'

/**
 * A Reanimated CSS fade a drawn view is given (`FadeView`): its keyframes'
 * start and end opacity and its length, as its props carry it. Reanimated
 * leaves CSS animations off the DOM under test (`IS_JEST`), so the props of
 * the animated component that drew the node are where it can be read.
 */
export interface DrawnFade {
  from: number
  to: number
  duration: number
  /** As the platform does when the fade has run to its end. */
  end: () => Promise<void>
}

interface Fiber {
  return: Fiber | null
  alternate: Fiber | null
  stateNode: unknown
  memoizedProps?: {
    style?: unknown
    onCSSAnimationEnd?: (event: {
      animationName: string
      elapsedTime: number
    }) => void
  }
}

interface FadeStyle {
  animationName?: {
    from: { opacity: number }
    to: { opacity: number }
  }
  animationDuration?: number
}

/** A style as drawn: its nested arrays merged, later entries winning. */
function flatten(style: unknown): FadeStyle {
  if (Array.isArray(style))
    return Object.assign({}, ...style.map(each => flatten(each))) as FadeStyle
  return typeof style === 'object' && style != null ? style : {}
}

/** The fade on this very node, if it has one. */
export function drawnFade(node: Element | null | undefined): DrawnFade | null {
  if (node == null) return null
  const keys = Object.keys(node)
  const fiberKey = keys.find(each => each.startsWith('__reactFiber$'))
  const propsKey = keys.find(each => each.startsWith('__reactProps$'))
  if (fiberKey == null || propsKey == null) return null
  const own = node as unknown as Record<string, unknown>
  // The node holds the fiber it was first drawn by, which may be the one
  // React keeps aside: the current one is the one drawn with its props now.
  let fiber = own[fiberKey] as Fiber | undefined
  if (fiber != null && fiber.memoizedProps !== own[propsKey])
    fiber = fiber.alternate ?? fiber
  for (; fiber != null; fiber = fiber.return ?? undefined) {
    // Past the components that drew this node, to one drawing another.
    if (fiber.stateNode instanceof Element && fiber.stateNode !== node) break
    const props = fiber.memoizedProps
    if (props?.onCSSAnimationEnd == null) continue
    const style = flatten(props.style)
    if (style.animationName == null) return null
    const ended = props.onCSSAnimationEnd
    return {
      from: style.animationName.from.opacity,
      to: style.animationName.to.opacity,
      duration: style.animationDuration ?? 0,
      end: async () => {
        await act(async () => {
          ended({ animationName: 'fade', elapsedTime: 0 })
        })
      }
    }
  }
  return null
}

/** The opacity a node rests at once its views' fades are done. */
export function drawnOpacity(
  node: Element | null | undefined,
  within?: Element | null
): number {
  let opacity = 1
  for (
    let at = node ?? null;
    at != null && at !== within;
    at = at.parentElement
  ) {
    const own = (at as HTMLElement).style?.opacity
    if (own != null && own !== '') opacity *= Number(own)
  }
  return opacity
}

/** Whether a node lies in a layer that is going: hidden from assistive tech. */
export function leaving(node: Element | null | undefined): boolean {
  return node?.closest('[aria-hidden="true"]') != null
}

/** Whether a node or a view around it, short of `within`, is fading in. */
export function fadingIn(
  node: Element | null | undefined,
  within?: Element | null
): boolean {
  for (
    let at = node ?? null;
    at != null && at !== within;
    at = at.parentElement
  ) {
    const fade = drawnFade(at)
    if (fade?.to === 1 && fade.from === 0) return true
  }
  return false
}

/**
 * Ends every fade out still running on the page, as the platform does when
 * each has run its course, and lets what they were holding go.
 */
export async function fadeDone(
  _act?: unknown,
  root: ParentNode = document
): Promise<void> {
  for (const node of root.querySelectorAll('[aria-hidden="true"]')) {
    const fade = drawnFade(node)
    if (fade?.to === 0) await fade.end()
  }
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 10))
  })
}
